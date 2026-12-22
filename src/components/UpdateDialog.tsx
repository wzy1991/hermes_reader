import { useEffect, useRef, useState } from 'react'
import { APP_VERSION, checkForUpdates, openRelease, type UpdateResult } from '@/updates/releases'

export default function UpdateDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<UpdateResult | null>(null)
  const [checking, setChecking] = useState(true)
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setChecking(true)
    setError('')
    setResult(null)
    void checkForUpdates(controller.signal).then((next) => {
      if (!controller.signal.aborted) setResult(next)
    }).catch((e: unknown) => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '检查失败，请稍后重试')
    }).finally(() => { if (!controller.signal.aborted) setChecking(false) })
    return () => controller.abort()
  }, [attempt])

  const open = async () => {
    if (!result?.latest) return
    setOpening(true)
    setError('')
    try { await openRelease(result.latest.version) }
    catch (e) { setError(e instanceof Error ? e.message : '无法打开系统浏览器，请稍后重试') }
    finally { setOpening(false) }
  }

  return (
    <dialog ref={dialog} aria-labelledby="update-title" onCancel={onClose}
      className="glass fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100%-2rem))] overflow-y-auto p-6 text-ink backdrop:bg-ink/25 backdrop:backdrop-blur-sm">
      <div className="flex items-center justify-between gap-4">
        <h2 id="update-title" className="text-base font-semibold">检查更新</h2>
        <button onClick={onClose} aria-label="关闭检查更新" className="rounded px-2 py-1 text-ink-2 hover:bg-muted">✕</button>
      </div>
      <p className="mt-2 text-sm text-ink-2">知阅 · 当前版本 v{result?.currentVersion ?? APP_VERSION}</p>
      <div role="status" aria-live="polite" aria-busy={checking} className="mt-5 text-sm">
        {checking ? '正在检查新版本…' : result && (
          !result.latest ? '暂时没有已发布的正式版本。' : result.updateAvailable ? `发现新版本 v${result.latest.version}` : '当前已是最新版本。'
        )}
      </div>
      {error && <p role="alert" className="mt-3 break-words text-sm text-danger">{error}</p>}
      {result?.updateAvailable && result.latest && <>
        <p className="mt-2 text-sm text-ink-2">{result.latest.installerReady
          ? '前往发布页下载 Windows 安装包，关闭知阅后运行安装包完成更新。'
          : '新版本的安装包尚未就绪，可查看发布页面或稍后重新检查。'}</p>
        {result.latest.notes && <section className="mt-4 rounded-lg bg-muted p-3">
          <h3 className="mb-2 text-sm font-medium">更新说明</h3>
          <p className="max-h-52 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-2">{result.latest.notes}</p>
        </section>}
      </>}
      <div className="mt-6 flex flex-wrap justify-end gap-2 text-sm">
        <button onClick={() => setAttempt((n) => n + 1)} disabled={checking}
          className="rounded-lg border border-line px-3 py-2 disabled:opacity-50">{checking ? '检查中…' : error ? '重试' : '重新检查'}</button>
        {result?.updateAvailable && result.latest && <button onClick={() => void open()} disabled={opening}
          className="btn-primary rounded-lg px-3 py-2 disabled:opacity-50">{opening ? '正在打开…' : result.latest.installerReady ? '前往下载新版' : '查看发布页面'}</button>}
      </div>
    </dialog>
  )
}
