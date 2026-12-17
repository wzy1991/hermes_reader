import { useEffect, useRef, useState } from 'react'
import DriveGrid, { driveSize } from './DriveGrid'
import type { BookRow } from '@/db/books'
import { importFile } from '@/import/importBook'
import { isTauri } from '@/lib/env'
import {
  clearSession, currentSession, downloadDriveBook, driveFileLink, DriveLoginExpired,
  desktopConfigured, desktopLogin, forgetDesktopLogin, linkedDriveBook, scanDriveBooks,
  loadDriveLogin, login, type DriveBook, type DriveSession,
} from '@/import/googleDrive'

type ReadSource = DriveBook | NonNullable<ReturnType<typeof driveFileLink>>
const configuredId = import.meta.env.VITE_GOOGLE_DRIVE_CLIENT_ID?.trim()
const button = 'rounded-lg border border-line px-3 py-2 text-xs hover:bg-muted disabled:opacity-50'

export default function DriveDialog({ onClose, onRead }: { onClose: () => void; onRead: (book: BookRow) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const clientInput = useRef<HTMLInputElement>(null)
  const [clientId, setClientId] = useState(() => configuredId || localStorage.getItem('drive-client-id') || '')
  const [auth, setAuth] = useState(currentSession)
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [clientFile, setClientFile] = useState<File>()
  const [configured, setConfigured] = useState(false)
  const [link, setLink] = useState('')
  const [preview, setPreview] = useState<ReturnType<typeof driveFileLink>>()
  const [linkError, setLinkError] = useState('')
  const [books, setBooks] = useState<DriveBook[]>([])
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [showLink, setShowLink] = useState(false)
  const [readingId, setReadingId] = useState<string>()
  const [retry, setRetry] = useState<ReadSource>()
  const [canCancel, setCanCancel] = useState(false)
  const scan = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)

  useEffect(() => {
    dialog.current?.showModal()
    return () => {
      active.current?.abort()
      scan.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (auth) return
    let live = true
    if (isTauri()) {
      desktopConfigured().then(value => { if (live) setConfigured(value) })
        .catch(e => { if (live) setError(String(e)) })
    } else {
      loadDriveLogin().then(() => { if (live) setReady(true) })
        .catch(e => { if (live) setError(e.message) })
    }
    return () => { live = false }
  }, [auth, attempt])

  function failed(e: unknown) {
    if (e instanceof DriveLoginExpired) {
      clearSession()
      setAuth(undefined)
      setBooks([])
      scan.current?.abort()
      active.current?.abort()
      setBusy('')
      setReadingId(undefined)
      setCanCancel(false)
      setRetry(undefined)
      setScanError('')
    }
    setError(e instanceof Error ? e.message : String(e))
  }

  async function list(session: DriveSession) {
    const controller = new AbortController()
    scan.current?.abort()
    scan.current = controller
    setScanning(true)
    setScanError('')
    try {
      await scanDriveBooks(session, controller.signal, found => {
        if (found.length) setBooks(previous => {
          const byId = new Map(previous.map(book => [book.id, book]))
          for (const book of found) byId.set(book.id, book)
          return Array.from(byId.values())
        })
      })
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof DriveLoginExpired) failed(e)
      else setScanError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!controller.signal.aborted) setScanning(false)
    }
  }

  useEffect(() => {
    if (auth) void list(auth)
    return () => scan.current?.abort()
  }, [auth])

  async function connect() {
    setError('')
    setBusy('等待 Google 授权…')
    const controller = new AbortController()
    active.current = controller
    try {
      const session = isTauri()
        ? await desktopLogin(controller.signal, { clientFile })
        : await login(clientId.trim(), controller.signal)
      if (controller.signal.aborted) return
      if (!isTauri() && !configuredId) localStorage.setItem('drive-client-id', clientId.trim())
      setClientFile(undefined)
      setAuth(session)
    } catch (e) {
      if (!controller.signal.aborted) failed(e)
    } finally { if (!controller.signal.aborted) setBusy('') }
  }

  async function disconnect() {
    scan.current?.abort()
    setScanning(false)
    setBusy('正在清除本机授权…')
    try {
      if (isTauri()) await forgetDesktopLogin()
      if (clientInput.current) clientInput.current.value = ''
      clearSession(); setAuth(undefined); setBooks([]); setScanError('')
      setShowLink(false); setRetry(undefined); setError(''); setConfigured(false); setClientFile(undefined)
      setLink(''); setLinkError('')
    } catch (e) { failed(e) } finally { setBusy('') }
  }

  async function read(source: ReadSource) {
    if (!auth || busy) return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setReadingId(source.id)
    setRetry(undefined)
    setCanCancel(true)
    setBusy('正在读取文件信息…')
    setError('')
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const resetTimer = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 45000)
    }
    resetTimer()
    try {
      const book = 'name' in source ? source : await linkedDriveBook(source, auth, signal)
      signal.throwIfAborted()
      setBusy('正在下载《' + book.name + '》…')
      let lastUpdate = 0
      const file = await downloadDriveBook(book, auth, signal, (received, total) => {
        resetTimer()
        const now = Date.now()
        if (now - lastUpdate < 150 && received !== total) return
        lastUpdate = now
        const progress = total ? Math.min(100, Math.floor(received / total * 100)) + '%' : driveSize(received)
        setBusy('已下载 ' + progress + ' · ' + book.name)
      })
      clearTimeout(timer)
      signal.throwIfAborted()
      setCanCancel(false)
      setBusy('正在导入并打开《' + book.name + '》…')
      const result = await importFile(file)
      signal.throwIfAborted()
      if (result.status === 'error') throw new Error(result.message)
      onRead(result.book)
    } catch (e) {
      if (signal.aborted && !timedOut) return
      setRetry(source)
      failed(timedOut ? new Error('下载超时，请检查网络后重试。') : e)
    } finally {
      clearTimeout(timer)
      if (active.current === controller) {
        setReadingId(undefined)
        setCanCancel(false)
        setBusy('')
      }
    }
  }

  const layout = auth
    ? 'h-[92vh] w-[min(95vw,96rem)] overflow-auto bg-surface open:flex open:flex-col'
    : preview ? 'w-[min(94vw,68rem)] overflow-auto p-5' : 'w-[min(92vw,32rem)] overflow-auto p-5'
  return <dialog ref={dialog} onCancel={onClose} aria-labelledby="drive-title"
    className={`glass fixed inset-0 m-auto max-h-[92vh] text-ink backdrop:bg-black/30 ${layout}`}>
    <header className={`flex shrink-0 flex-wrap items-center gap-2 ${auth ? 'border-b border-line px-4 py-3 sm:px-5' : 'mb-4'}`}>
      <h2 id="drive-title" className="mr-auto flex items-center gap-2 font-semibold">
        <svg className="size-5 text-accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M7 19a5 5 0 0 1-1-9.9A7 7 0 0 1 19.5 11a4.1 4.1 0 0 1-.5 8Z" />
        </svg>
        Google 云盘图书
      </h2>
      {auth && <>
        {scanning && <span role="status" className="text-xs text-ink-3">已找到 {books.length} 本，继续扫描中…</span>}
        <button className={button} aria-expanded={showLink} onClick={() => setShowLink(!showLink)}>通过链接打开</button>
        <button className={button} disabled={!!busy} onClick={disconnect}>{isTauri() ? '断开并清除本机配置' : '断开连接'}</button>
      </>}
      <button className={button} onClick={onClose}>关闭</button>
    </header>
    {preview ? <div className="grid gap-2">
      <div className="flex items-center justify-between gap-3 text-xs">
        <button className={button} onClick={() => setPreview(undefined)}>返回选书</button>
        <a href={preview.view} target="_blank" rel="noreferrer" className="text-accent underline">在 Google 云盘中打开</a>
      </div>
      <iframe title="Google 云盘图书预览" src={preview.preview} className="h-[68vh] w-full rounded-lg border border-line" />
    </div> : <>
    {!auth ? <div className="grid gap-3">
      <p className="text-sm leading-relaxed text-ink-2">
        登录后只读访问 Google 云盘，自动查找 EPUB、PDF、TXT、MOBI 和 AZW3。选中的图书会下载到本地书架。
      </p>
      {isTauri() ? <>
        {!configured && <label className="grid gap-2 rounded-lg bg-muted p-3 text-xs leading-relaxed">
          <strong>首次使用 · 导入 OAuth 客户端</strong>
          <span>在 Google Cloud 启用 Google Drive API，创建「桌面应用」OAuth 客户端，下载并选择 JSON 文件。</span>
          <input ref={clientInput} type="file" accept=".json,application/json" disabled={!!busy}
            className="min-w-0 file:mr-2 file:cursor-pointer file:rounded-md file:bg-surface file:px-3 file:py-1.5"
            onChange={e => { setClientFile(e.target.files?.[0]); setError('') }} />
        </label>}
        <p className="text-xs text-ink-2">{configured ? '已保存本机授权。若要更换账号，请先清除授权。' : '请在系统浏览器中选择 Google 账号并允许只读访问。'}</p>
      </> : !configuredId && <label className="grid gap-2 text-xs">
        Google OAuth 客户端 ID（Web 应用）
        <input value={clientId} disabled={!!busy} onChange={e => setClientId(e.target.value)} placeholder="…apps.googleusercontent.com"
          className="rounded-lg border border-line bg-surface p-2" />
        <span>请启用 Google Drive API，并将 {location.origin} 加入 Web 客户端的已获授权 JavaScript 来源。</span>
      </label>}
      <button className="btn-primary rounded-lg p-2 text-sm disabled:opacity-50"
        disabled={!!busy || (isTauri() ? !configured && !clientFile : !ready || !clientId.trim())}
        onClick={connect}>{configured ? '继续访问 Google 云盘' : '使用 Google 账号授权登录'}</button>
      {isTauri() && (configured || error) && <button className={button} disabled={!!busy} onClick={disconnect}>清除本机授权和配置</button>}
      {!isTauri() && !ready && error && <button className={button} onClick={() => { setError(''); setAttempt(n => n + 1) }}>重新加载登录服务</button>}
    </div> : null}
    {(!auth || showLink) && <details open={!!auth} className={auth ? 'shrink-0 border-b border-line bg-canvas px-5 py-3' : 'mt-4'}>
    <summary className={auth ? 'hidden' : 'cursor-pointer text-xs text-ink-2'}>预览公开的 PDF 链接</summary>
    <form className="mt-3 grid gap-2" onSubmit={e => {
      e.preventDefault()
      const file = driveFileLink(link)
      if (!file) { setLinkError('请粘贴单个 Google 云盘文件的链接。'); return }
      setLinkError('')
      if (auth) void read(file)
      else setPreview(file)
    }}>
      <label className="grid gap-2 text-sm">Google 云盘文件链接
        <input placeholder="粘贴云盘中的文件链接" value={link} onChange={e => setLink(e.target.value)}
          className="rounded-lg border border-line bg-surface p-2" />
      </label>
      <span className="text-xs text-ink-2">在 Google 云盘中选中图书，点「分享 → 复制链接」。{!auth && '私有图书请先授权登录。'}</span>
      <button className={button} disabled={!link.trim() || !!busy}>{auth ? '打开图书' : '打开预览'}</button>
      {linkError && <span role="alert" className="text-xs text-danger">{linkError}</span>}
    </form></details>}
    {isTauri() && !auth && <details className="mt-3">
      <summary className="cursor-pointer text-xs text-ink-2">从本机同步目录选书</summary>
      <label className="mt-3 grid gap-2 text-sm">选择本机文件
        <input type="file" accept=".epub,.pdf,.txt,.mobi,.azw3" disabled={!!busy} onChange={async e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          const controller = new AbortController()
          active.current = controller
          setError('')
          setBusy('正在打开图书…')
          const result = await importFile(file)
          if (controller.signal.aborted) return
          setBusy('')
          if (result.status === 'error') setError(result.message)
          else onRead(result.book)
        }} />
      </label>
    </details>}
    </>}
    {busy && <div role="status" className="flex shrink-0 items-center gap-2 bg-accent/10 px-4 py-2 text-sm text-accent">
      <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" />
      <span className="min-w-0 flex-1 truncate" title={busy}>{busy}</span>
      {canCancel && <button className="shrink-0 text-xs underline" onClick={() => active.current?.abort()}>取消下载</button>}
    </div>}
    {error && <div role="alert" className="flex shrink-0 items-center gap-3 bg-danger/5 px-4 py-2 text-sm text-danger">
      <span className="max-h-20 min-w-0 flex-1 overflow-auto break-all">{error}</span>
      {auth && retry && <button className={button} onClick={() => void read(retry)}>重试阅读</button>}
    </div>}
    {auth && <>
      {scanError && <div className="flex shrink-0 items-center gap-2 px-5 pt-2 text-xs text-danger">
        <span className="flex-1 truncate" title={scanError}>部分图书加载失败 · {scanError}</span>
        <button className={button} onClick={() => void list(auth)}>重新获取图书</button>
      </div>}
      <DriveGrid auth={auth} books={books} scanning={scanning} working={!!busy} readingId={readingId} onRead={read} />
    </>}
  </dialog>
}
