/**
 * 全书搜索（Ctrl+K）：命令面板式浮层，防抖检索、可中途取消、跨章命中，↑↓ 选择 Enter 跳转。
 */
import { useEffect, useRef, useState } from 'react'
import type { SearchHit } from '../types'

interface Props {
  search: (q: string, signal: AbortSignal) => Promise<SearchHit[]>
  onJump: (h: SearchHit) => void
  onClose: () => void
}

/** 高亮片段中的关键词 */
function Excerpt({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0 || !q) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded bg-accent/25 text-accent">{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  )
}

export default function SearchPanel({ search, onJump, onClose }: Props) {
  const [q, setQ] = useState('')
  const [result, setResult] = useState<{ term: string; hits: SearchHit[]; error?: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const term = q.trim()
  const current = result?.term === term ? result : null
  const busy = !!term && !current
  const hits = !busy && term ? current?.hits ?? [] : []
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    const term = q.trim()
    if (!term) return
    const ac = new AbortController()
    const t = setTimeout(async () => {
      try {
        const r = await search(term, ac.signal)
        if (!ac.signal.aborted) {
          setResult({ term, hits: r })
          setActive(0)
        }
      } catch (e) {
        if (!ac.signal.aborted) setResult({ term, hits: [], error: `搜索失败：${e instanceof Error ? e.message : String(e)}` })
      }
    }, 300)
    return () => {
      clearTimeout(t)
      ac.abort()
    }
  }, [q, search, attempt])

  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.max(0, Math.min(hits.length - 1, a + 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter' && hits[active]) onJump(hits[active]!)
    else if (e.key === 'Escape') onClose()
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-center bg-canvas/60 pt-[12vh] backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="全书搜索" aria-modal="true" className="flex max-h-[70vh] w-[640px] max-w-[92vw] flex-col overflow-hidden glass">
        <div className="flex items-center gap-3 border-b border-line px-5">
          <span className="font-mono text-xs tracking-[0.2em] text-accent uppercase">Find</span>
          <input
            autoFocus
            value={q}
            onChange={(e) => { setQ(e.target.value); setResult(null); setActive(0) }}
            aria-label="搜索关键词"
            onKeyDown={onKey}
            placeholder="在全书中检索…"
            className="min-w-0 flex-1 bg-transparent py-4 text-lg outline-none placeholder:text-ink-3"
          />
          <span role="status" className="shrink-0 font-mono text-xs text-ink-2">{busy ? '搜索中…' : current?.error ? '搜索失败' : term ? `${hits.length}${hits.length >= 300 ? '+' : ''} 处` : 'Esc'}</span>
        </div>
        <ul ref={list} aria-busy={busy} className="overflow-y-auto">
          {busy && <li className="px-5 py-10 text-center text-sm text-ink-2">正在搜索全书，请稍候…</li>}
          {current?.error && <li role="alert" className="px-5 py-8 text-center text-sm text-ink-2">{current.error}<button className="ml-3 rounded border border-line px-3 py-1 text-accent" onClick={() => { setResult(null); setAttempt((n) => n + 1) }}>重试</button></li>}
          {hits.map((h, i) => (
            <li key={i} data-i={i}>
              <button
                onMouseEnter={() => setActive(i)}
                onClick={() => onJump(h)}
                className={`grid w-full grid-cols-1 gap-2 border-b border-line/50 px-5 py-3 text-left text-sm sm:grid-cols-[132px_1fr] sm:gap-4 ${i === active ? 'bg-muted' : ''}`}
              >
                <span className="break-words font-mono text-xs text-ink-2">{h.chapter || '—'}</span>
                <span className="line-clamp-2 leading-relaxed text-ink-2"><Excerpt text={h.excerpt} q={q.trim()} /></span>
              </button>
            </li>
          ))}
          {current && !current.error && term && !hits.length && <li className="px-5 py-10 text-center text-ink-2">全书未找到「{term}」</li>}
        </ul>
      </div>
    </div>
  )
}
