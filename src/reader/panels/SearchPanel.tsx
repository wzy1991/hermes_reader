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
  const [hits, setHits] = useState<SearchHit[]>([])
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    const term = q.trim()
    if (!term) return setHits([])
    const ac = new AbortController()
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const r = await search(term, ac.signal)
        if (!ac.signal.aborted) {
          setHits(r)
          setActive(0)
        }
      } finally {
        if (!ac.signal.aborted) setBusy(false)
      }
    }, 300)
    return () => {
      clearTimeout(t)
      ac.abort()
    }
  }, [q, search])

  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(hits.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter' && hits[active]) onJump(hits[active]!)
    else if (e.key === 'Escape') onClose()
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-center bg-canvas/60 pt-[12vh] backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex max-h-[70vh] w-[640px] max-w-[92vw] flex-col overflow-hidden glass">
        <div className="flex items-center gap-3 border-b border-line px-5">
          <span className="font-mono text-[10px] tracking-[0.2em] text-accent uppercase">Find</span>
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder="在全书中检索…"
            className="flex-1 bg-transparent py-4 text-lg outline-none placeholder:text-ink-3"
          />
          <span className="font-mono text-[11px] text-ink-3">{busy ? '检索中…' : q.trim() ? `${hits.length}${hits.length >= 300 ? '+' : ''} 处` : 'Esc'}</span>
        </div>
        <ul ref={list} className="overflow-y-auto">
          {hits.map((h, i) => (
            <li key={i} data-i={i}>
              <button
                onMouseEnter={() => setActive(i)}
                onClick={() => onJump(h)}
                className={`grid w-full grid-cols-[132px_1fr] gap-4 border-b border-line/50 px-5 py-3 text-left text-sm ${i === active ? 'bg-muted' : ''}`}
              >
                <span className="truncate font-mono text-[11px] text-ink-3">{h.chapter || '—'}</span>
                <span className="line-clamp-2 leading-relaxed text-ink-2"><Excerpt text={h.excerpt} q={q.trim()} /></span>
              </button>
            </li>
          ))}
          {!busy && q.trim() && !hits.length && <li className="px-5 py-10 text-center text-ink-3">全书未找到「{q.trim()}」</li>}
        </ul>
      </div>
    </div>
  )
}
