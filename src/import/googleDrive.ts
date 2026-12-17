import { isTauri } from '@/lib/env'
import { httpFetch } from '@/ai/http'

const scope = 'https://www.googleapis.com/auth/drive.readonly'
const filesUrl = 'https://www.googleapis.com/drive/v3/files'

export function driveFileLink(input: string) {
  try {
    const url = new URL(input.trim())
    if (url.origin !== 'https://drive.google.com') return
    const id = url.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1]
      ?? (url.pathname === '/open' ? url.searchParams.get('id') : null)
    if (!id || !/^[\w-]+$/.test(id)) return
    const key = url.searchParams.get('resourcekey')
    if (key && !/^[\w-]+$/.test(key)) return
    const suffix = key ? '?' + new URLSearchParams({ resourcekey: key }) : ''
    const base = 'https://drive.google.com/file/d/' + id
    return { id, resourceKey: key || undefined, view: base + '/view' + suffix, preview: base + '/preview' + suffix }
  } catch { return }
}

interface Identity {
  initTokenClient(config: {
    client_id: string
    scope: string
    include_granted_scopes: boolean
    callback: (response: { access_token?: string; expires_in: number; scope?: string }) => void
    error_callback: () => void
  }): { requestAccessToken: () => void }
}

function identity() {
  return (window as Window & { google?: { accounts?: { oauth2?: Identity } } }).google?.accounts?.oauth2
}

let loading: Promise<void> | undefined
export function loadDriveLogin() {
  if (identity()) return Promise.resolve()
  return loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    const fail = () => {
      clearTimeout(timer)
      script.remove()
      loading = undefined
      reject(new Error('无法加载 Google 登录服务，请检查网络后重试。'))
    }
    const timer = window.setTimeout(fail, 20000)
    script.src = 'https://accounts.google.com/gsi/client'
    script.onload = () => {
      clearTimeout(timer)
      if (identity()) resolve()
      else fail()
    }
    script.onerror = fail
    document.head.append(script)
  })
}

export interface DriveSession { token: string; expiresAt: number }
let session: DriveSession | undefined
export const currentSession = () => session && session.expiresAt > Date.now() ? session : undefined
export function clearSession() { session = undefined }

export async function desktopConfigured() {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<boolean>('drive_configured')
}

function saveSession(token: string, lifetime: number) {
  if (!token || !Number.isFinite(lifetime) || lifetime <= 0) {
    throw new DriveLoginExpired('Google 授权已过期，请重新连接。')
  }
  return session = { token, expiresAt: Date.now() + lifetime * 1000 }
}

export async function desktopLogin(signal: AbortSignal, options: { clientFile?: File; interactive?: boolean } = {}): Promise<DriveSession> {
  const { clientFile, interactive = true } = options
  const { invoke } = await import('@tauri-apps/api/core')
  if (clientFile && clientFile.size > 64 * 1024) throw new Error('请选择 Google OAuth 桌面客户端 JSON 文件。')
  const clientJson = clientFile ? await clientFile.text() : null
  signal.throwIfAborted()
  const requestId = crypto.randomUUID()
  const cancel = () => { void invoke('cancel_drive_login', { requestId }).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const result = await invoke<{ token: string; expires_in: number }>('login_to_drive', {
      requestId, clientJson, interactive,
    })
    signal.throwIfAborted()
    return saveSession(result.token, result.expires_in)
  } catch (e) {
    if (e === 'login_required') throw new DriveLoginExpired('请重新登录 Google 账号。')
    throw e
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function forgetDesktopLogin() {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('forget_drive_login')
  clearSession()
}

export function login(clientId: string, signal: AbortSignal): Promise<DriveSession> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const api = identity()
    if (!api) throw new Error('请重新加载 Google 登录服务。')
    api.initTokenClient({
      client_id: clientId,
      scope,
      include_granted_scopes: false,
      callback: (result) => {
        if (signal.aborted) return reject(signal.reason)
        if (!result.access_token || !result.scope?.split(' ').includes(scope)) {
          reject(new Error('需要允许读取云盘文件才能打开图书。'))
          return
        }
        try { resolve(saveSession(result.access_token, Number(result.expires_in))) }
        catch (e) { reject(e) }
      },
      error_callback: () => reject(new Error('授权窗口已关闭或被拦截。请允许弹窗后重新连接。')),
    }).requestAccessToken()
  })
}

export interface DriveBook {
  id: string
  name: string
  mimeType: string
  capabilities?: { canDownload?: boolean }
  resourceKey?: string
  size?: string
  modifiedTime?: string
  thumbnailLink?: string
}

export class DriveLoginExpired extends Error {}

// Scanning and opening a book can encounter the same expired token.
const refreshing = new WeakMap<DriveSession, Promise<DriveSession>>()

async function request(url: URL, auth: DriveSession, signal: AbortSignal, book?: Pick<DriveBook, 'id' | 'resourceKey'>) {
  async function send() {
    const headers = new Headers({ Authorization: 'Bearer ' + auth.token })
    if (book?.resourceKey) headers.set('X-Goog-Drive-Resource-Keys', book.id + '/' + book.resourceKey)
    return httpFetch(url.toString(), { headers, signal })
  }
  const original = auth.token
  let response = auth.expiresAt > Date.now() ? await send() : undefined
  if ((!response || response.status === 401) && isTauri()) {
    signal.throwIfAborted()
    if (original === auth.token) {
      let refresh = refreshing.get(auth)
      if (!refresh) {
        refresh = desktopLogin(signal, { interactive: false }).finally(() => refreshing.delete(auth))
        refreshing.set(auth, refresh)
      }
      Object.assign(auth, await refresh)
    }
    signal.throwIfAborted()
    response = await send()
  }
  if (!response || response.status === 401) throw new DriveLoginExpired('授权已过期，请重新连接。')
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error?.message || '云盘请求失败（' + response.status + '）')
  }
  return response
}

const bookFields = 'id,name,mimeType,resourceKey,size,modifiedTime,thumbnailLink,capabilities/canDownload'
const supported = (book: DriveBook) => !book.mimeType.startsWith('application/vnd.google-apps.')
  && /\.(epub|pdf|txt|mobi|azw3)$/i.test(book.name)

export async function linkedDriveBook(link: NonNullable<ReturnType<typeof driveFileLink>>, auth: DriveSession, signal: AbortSignal) {
  const url = new URL(filesUrl + '/' + encodeURIComponent(link.id))
  url.search = new URLSearchParams({ fields: bookFields, supportsAllDrives: 'true' }).toString()
  const response = await request(url, auth, signal, link)
  const book: DriveBook = await response.json()
  if (!supported(book)) throw new Error('此链接指向的文件格式暂不支持阅读。')
  if (book.capabilities?.canDownload === false) throw new Error('此文件不允许下载。')
  return { ...book, resourceKey: book.resourceKey || link.resourceKey }
}

export async function listDriveBooks(auth: DriveSession, signal: AbortSignal, pageToken?: string, corpus: 'user' | 'allDrives' | 'drive' = 'allDrives', driveId?: string) {
  const url = new URL(filesUrl)
  url.search = new URLSearchParams({
    q: "trashed = false and mimeType != 'application/vnd.google-apps.folder'",
    spaces: 'drive',
    corpora: corpus,
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    pageSize: '1000',
    orderBy: 'modifiedTime desc',
    fields: 'incompleteSearch,nextPageToken,files(' + bookFields + ')',
  }).toString()
  if (driveId) url.searchParams.set('driveId', driveId)
  if (pageToken) url.searchParams.set('pageToken', pageToken)
  const response = await request(url, auth, signal)
  const page: { files: DriveBook[]; nextPageToken?: string; incompleteSearch?: boolean } = await response.json()
  return {
    books: page.files.filter(supported),
    next: page.nextPageToken,
    incomplete: !!page.incompleteSearch,
  }
}

export async function scanDriveBooks(auth: DriveSession, signal: AbortSignal, onBooks: (books: DriveBook[]) => void) {
  async function scan(corpus: 'user' | 'allDrives' | 'drive', driveId?: string) {
    let cursor: string | undefined
    let incomplete = false
    do {
      const page = await listDriveBooks(auth, signal, cursor, corpus, driveId)
      signal.throwIfAborted()
      onBooks(page.books)
      incomplete ||= page.incomplete
      cursor = page.next
    } while (cursor)
    return incomplete
  }
  if (!await scan('allDrives')) return
  // Google may return a partial cross-drive search. Query each corpus separately.
  await scan('user')
  let cursor: string | undefined
  do {
    const url = new URL('https://www.googleapis.com/drive/v3/drives')
    url.search = 'pageSize=100&fields=nextPageToken,drives(id)'
    if (cursor) url.searchParams.set('pageToken', cursor)
    const response = await request(url, auth, signal)
    const page: { drives: { id: string }[]; nextPageToken?: string } = await response.json()
    for (const drive of page.drives) await scan('drive', drive.id)
    cursor = page.nextPageToken
  } while (cursor)
}

export async function driveThumbnail(link: string, auth: DriveSession, signal: AbortSignal) {
  // Never attach a Drive token to an arbitrary URL from file metadata.
  const url = new URL(link)
  if (url.origin !== 'https://lh3.googleusercontent.com' || auth.expiresAt <= Date.now()) return
  const response = await httpFetch(url.href, {
    headers: { Authorization: 'Bearer ' + auth.token }, signal, redirect: 'error',
  })
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) return
  return response.blob()
}

export async function downloadDriveBook(book: DriveBook, auth: DriveSession, signal: AbortSignal,
  onProgress?: (received: number, total: number) => void) {
  const url = new URL(filesUrl + '/' + encodeURIComponent(book.id))
  url.search = 'alt=media&supportsAllDrives=true'
  const response = await request(url, auth, signal, book)
  if (!response.body) throw new Error('云盘没有返回文件内容，请重试。')
  const reader = response.body.getReader()
  const total = Number(book.size) || Number(response.headers.get('content-length')) || 0
  const chunks: BlobPart[] = []
  let received = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value as BlobPart)
      received += value.byteLength
      onProgress?.(received, total)
    }
  } finally {
    reader.releaseLock()
  }
  if (!received) throw new Error('云盘文件为空，无法阅读。')
  if (book.size && received !== Number(book.size)) throw new Error('下载的文件大小与云盘记录不符，请刷新列表后重试。')
  return new File(chunks, book.name, { type: book.mimeType })
}
