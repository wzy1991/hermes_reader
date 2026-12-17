/**
 * 数据备份对话框：导出整库备份（zip）/ 从备份覆盖恢复。
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { saveExport } from '@/graph/export'
import { friendly } from '@/ai/errors'
import { createBackup, defaultDeps, readBackup, restoreBackup, type Manifest } from './backup'

const stamp = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

export default function BackupDialog({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, setPending] = useState<{ file: File; manifest: Manifest } | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [busy, onClose])

  const run = async (fn: () => Promise<void>) => {
    setMsg(null)
    try {
      await fn()
    } catch (e) {
      setMsg({ ok: false, text: friendly(e) })
    } finally {
      setBusy(null)
    }
  }

  const doExport = () =>
    run(async () => {
      setBusy('准备…')
      const blob = await createBackup(await defaultDeps(), setBusy)
      setMsg({ ok: true, text: await saveExport(`zhiyue-backup-${stamp()}.zip`, blob, 'application/zip') })
    })

  const pick = (file: File) =>
    run(async () => {
      setBusy('读取备份…')
      const deps = await defaultDeps()
      const { manifest } = await readBackup(file, deps.schema)
      setPending({ file, manifest })
    })

  const doRestore = () =>
    run(async () => {
      if (!pending) return
      const deps = await defaultDeps()
      await restoreBackup(pending.file, deps, setBusy)
      setBusy('完成，正在重新载入…')
      const { flushDb } = await import('@/db/driver')
      await flushDb()
      location.reload()
    })

  const m = pending?.manifest
  const modal = (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-canvas/70 backdrop-blur-sm" onMouseDown={() => !busy && onClose()}>
      <div className="glass w-[440px] max-w-[calc(100vw-32px)] p-6" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="数据备份">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-base font-semibold">数据备份</h2>
          <button onClick={onClose} disabled={!!busy} className="text-ink-3 hover:text-ink disabled:opacity-40" aria-label="关闭">✕</button>
        </div>
        <p className="mb-5 text-[12.5px] leading-relaxed text-ink-2">
          备份包含全部书籍文件、阅读进度、高亮与笔记、图谱和问答索引。<b className="text-ink">不包含 AI 设置与 API Key</b>，恢复时保留本机设置。
        </p>

        {!pending ? (
          <div className="grid grid-cols-2 gap-3">
            <button onClick={doExport} disabled={!!busy} className="rounded-xl border border-accent/40 px-4 py-3 text-sm text-accent transition hover:bg-accent/10 disabled:opacity-50">
              导出备份
            </button>
            <button onClick={() => input.current?.click()} disabled={!!busy} className="rounded-xl border border-line px-4 py-3 text-sm text-ink-2 transition hover:border-ink-2 hover:text-ink disabled:opacity-50">
              从备份恢复…
            </button>
            <input
              ref={input}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void pick(f)
              }}
            />
          </div>
        ) : (
          <div className="rounded-xl border border-amber/40 bg-amber/[0.05] p-4 text-[13px]">
            <p className="font-medium text-amber">确认用此备份覆盖当前书库？</p>
            <p className="mt-2 text-ink-2">
              备份时间 {m && new Date(m.createdAt).toLocaleString('zh-CN')}
              <br />
              {m?.counts.books ?? 0} 本书 · {m?.counts.highlights ?? 0} 条高亮 · {m?.files ?? 0} 个文件
            </p>
            <p className="mt-2 text-[12px] text-ink-3">当前书库的书籍、进度与标注将被替换且无法撤销；建议先导出一份当前备份。</p>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setPending(null)} disabled={!!busy} className="rounded-lg px-3 py-1.5 text-xs text-ink-2 hover:text-ink disabled:opacity-50">
                取消
              </button>
              <button onClick={doRestore} disabled={!!busy} className="rounded-lg border border-amber/60 px-3 py-1.5 text-xs text-amber transition hover:bg-amber/10 disabled:opacity-50">
                覆盖恢复
              </button>
            </div>
          </div>
        )}

        {busy && <p className="mt-4 font-mono text-[11px] tracking-wider text-ink-3">{busy}</p>}
        {msg && <p className={`mt-4 text-[12.5px] ${msg.ok ? 'text-accent' : 'text-danger'}`}>{msg.text}</p>}
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}
