import { afterEach, expect, it, vi } from 'vitest'
import {
  clearSession, currentSession, desktopLogin, downloadDriveBook, driveFileLink, DriveLoginExpired, driveThumbnail,
  linkedDriveBook, listDriveBooks, login, scanDriveBooks,
} from '@/import/googleDrive'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...args: Parameters<typeof fetch>) => fetch(...args) }))

const session = { token: 'test-token', expiresAt: Infinity }
const signal = new AbortController().signal
const book = { id: '123', name: '图书.PDF', mimeType: 'application/pdf', resourceKey: 'test-key' }
afterEach(() => {
  vi.unstubAllGlobals()
  invoke.mockReset()
  clearSession()
})

it('桌面 OAuth 只在首次登录时传入客户端文件，401 后静默刷新一次', async () => {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
  invoke.mockResolvedValueOnce({ token: 'old', expires_in: 3600 })
    .mockResolvedValueOnce({ token: 'fresh', expires_in: 3600 })
  const auth = await desktopLogin(signal, { clientFile: new File(['{}'], 'client.json') })
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ files: [book] }))
  vi.stubGlobal('fetch', fetch)
  expect((await listDriveBooks(auth, signal)).books).toEqual([book])
  expect(invoke).toHaveBeenNthCalledWith(1, 'login_to_drive', expect.objectContaining({ clientJson: '{}', interactive: true }))
  expect(invoke).toHaveBeenNthCalledWith(2, 'login_to_drive', expect.objectContaining({ clientJson: null, interactive: false }))
  expect(fetch.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer fresh')
  expect(auth.token).toBe('fresh')
})

it('已撤销的桌面授权需重新登录，不自动弹出浏览器', async () => {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
  invoke.mockRejectedValueOnce('login_required')
  await expect(listDriveBooks({ token: 'old', expiresAt: 0 }, signal)).rejects.toBeInstanceOf(DriveLoginExpired)
  expect(invoke).toHaveBeenCalledOnce()
  expect(invoke.mock.calls[0][1].interactive).toBe(false)
})

it('浏览器端只接受已同意云盘只读范围且未取消的授权', async () => {
  const scope = 'https://www.googleapis.com/auth/drive.readonly'
  const initTokenClient = vi.fn((_config: { callback: (value: object) => void }) => ({ requestAccessToken: vi.fn() }))
  vi.stubGlobal('window', { google: { accounts: { oauth2: { initTokenClient } } } })
  const controller = new AbortController()
  const start = (granted: string, cancel = false) => {
    const promise = login('client', controller.signal)
    const [config] = initTokenClient.mock.lastCall!
    expect(config).toMatchObject({ client_id: 'client', scope, include_granted_scopes: false })
    if (cancel) controller.abort()
    config.callback({ scope: granted, access_token: 'token', expires_in: 3600 })
    return promise
  }
  await expect(start('email')).rejects.toThrow('读取云盘')
  expect(currentSession()).toBeUndefined()
  await expect(start(scope)).resolves.toMatchObject({ token: 'token' })
  clearSession()
  await expect(start(scope, true)).rejects.toThrow()
  expect(currentSession()).toBeUndefined()
})

it('私有链接通过 OAuth 获取元数据和资源密钥，并遵守下载限制', async () => {
  const link = driveFileLink('https://drive.google.com/open?id=123&resourcekey=test-key')!
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...book, resourceKey: undefined }))
    .mockResolvedValueOnce(Response.json({ ...book, capabilities: { canDownload: false } }))
  vi.stubGlobal('fetch', fetch)
  expect(await linkedDriveBook(link, session, signal)).toEqual(book)
  const [url, init] = fetch.mock.calls[0]
  expect(new URL(url).pathname).toBe('/drive/v3/files/123')
  expect(init.headers.get('X-Goog-Drive-Resource-Keys')).toBe('123/test-key')
  expect(init.headers.get('Authorization')).toBe('Bearer test-token')
  await expect(linkedDriveBook(link, session, signal)).rejects.toThrow('不允许下载')
})

it('只接受云盘文件链接，并保留链接访问所需的资源密钥', () => {
  expect(driveFileLink('https://drive.google.com/open?id=123&resourcekey=abc')?.preview)
    .toBe('https://drive.google.com/file/d/123/preview?resourcekey=abc')
  expect(driveFileLink('https://drive.google.com/file/d/123/view')?.view)
    .toBe('https://drive.google.com/file/d/123/view')
  expect(driveFileLink('https://drive.google.com.evil.example/file/d/123')).toBeUndefined()
  expect(driveFileLink('https://drive.google.com/drive/folders/123')).toBeUndefined()
})

it('按页列出可识别的图书，排除原生文档与无关文件', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ files: [
    book, { ...book, mimeType: 'application/vnd.google-apps.document' }, { ...book, name: 'banner.png' },
  ], nextPageToken: 'next' }))
  vi.stubGlobal('fetch', fetch)
  expect(await listDriveBooks(session, signal, 'page')).toEqual({ books: [book], next: 'next', incomplete: false })
  const [url, init] = fetch.mock.calls[0]
  expect(new URL(url).searchParams.get('pageToken')).toBe('page')
  expect(init.headers.get('Authorization')).toBe('Bearer test-token')
})

it('下载所选文件时保留文件名、字节与访问密钥', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('%PDF'))
  vi.stubGlobal('fetch', fetch)
  const file = await downloadDriveBook(book, session, signal)
  expect(file.name).toBe(book.name)
  expect(await file.text()).toBe('%PDF')
  const [url, init] = fetch.mock.calls[0]
  expect(new URL(url).searchParams.get('alt')).toBe('media')
  expect(init.headers.get('X-Goog-Drive-Resource-Keys')).toBe('123/test-key')
})

it('令牌失效时提示重新连接', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
  await expect(listDriveBooks(session, signal)).rejects.toBeInstanceOf(DriveLoginExpired)
})

it('按已接收字节报告进度，拒绝空文件或不完整的下载', async () => {
  const progress = vi.fn()
  const fetch = vi.fn().mockResolvedValueOnce(new Response('abcd'))
    .mockResolvedValueOnce(new Response('abc')).mockResolvedValueOnce(new Response(''))
  vi.stubGlobal('fetch', fetch)
  const sized = { ...book, size: '4' }
  await downloadDriveBook(sized, session, signal, progress)
  expect(progress).toHaveBeenLastCalledWith(4, 4)
  await expect(downloadDriveBook(sized, session, signal)).rejects.toThrow('文件大小')
  await expect(downloadDriveBook(sized, session, signal)).rejects.toThrow('为空')
})

it('封面令牌只发给指定的 Google 图片域名', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('cover', { headers: { 'content-type': 'image/jpeg' } }))
  vi.stubGlobal('fetch', fetch)
  await driveThumbnail('https://lh3.googleusercontent.com.example.org/picture', session, signal)
  expect(fetch).not.toHaveBeenCalled()
  const blob = await driveThumbnail('https://lh3.googleusercontent.com/picture', session, signal)
  expect(await blob?.text()).toBe('cover')
  expect(fetch).toHaveBeenCalledOnce()
})

it('自动翻过空页，并在跨盘搜索不完整时扫描共享云盘', async () => {
  const responses = [
    { files: [], nextPageToken: 'page2' },
    { files: [book], incompleteSearch: true },
    { files: [] },
    { drives: [{ id: 'team' }] },
    { files: [{ ...book, id: 'shared' }] },
  ]
  const fetch = vi.fn(async (_url: string) => Response.json(responses.shift()))
  vi.stubGlobal('fetch', fetch)
  const found: string[] = []
  await scanDriveBooks(session, signal, books => found.push(...books.map(b => b.id)))
  expect(found).toEqual(['123', 'shared'])
  const urls = fetch.mock.calls.map(([url]) => new URL(url))
  expect(urls[1].searchParams.get('pageToken')).toBe('page2')
  expect(urls[4].searchParams.get('driveId')).toBe('team')
})
