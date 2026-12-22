/**
 * 左侧栏：目录 / 书签 / 标注（书级读书笔记 + 高亮 + 批注 + 导出）/ 关联（跨书概念提示 + 相关书）。
 */
import { useEffect, useRef, useState } from 'react'
import type { BookmarkRow, HighlightRow } from '@/db/annotations'
import { HIGHLIGHT_COLORS, type TocItem } from '../types'
import type { CrossHint, RelatedBook } from '@/cross/queries'
import { NODE_TYPES } from '@/graph/types'
import { useInterfacePrefs } from '../interfacePrefs'

export type SidebarTab = 'toc' | 'bookmarks' | 'notes' | 'cross'
type Tab = SidebarTab

interface Props {
  toc: TocItem[]
  chapter: string
  chapterTarget?: string
  bookmarks: BookmarkRow[]
  highlights: HighlightRow[]
  onGo: (target: string) => void
  onDeleteBookmark: (id: string) => void
  onEditHighlight: (h: HighlightRow) => void
  tab: Tab
  onTab: (t: Tab) => void
  hints: CrossHint[]
  related: RelatedBook[]
  onOpenBook: (bookId: string, target?: string) => void
  /** 书级读书笔记（Markdown） */
  note: string
  onNote: (md: string) => void
  onExportNotes: () => void
  onOpenSummary?: () => void
}

const fmt = (t: number) => new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export default function Sidebar({ toc, chapter, chapterTarget, bookmarks, highlights, onGo, onDeleteBookmark, onEditHighlight, tab, onTab: setTab, hints, related, onOpenBook, note, onNote, onExportNotes, onOpenSummary }: Props) {
  const [ui, setUi] = useInterfacePrefs()
  const drag = useRef<{ x: number; width: number } | null>(null)
  const active = chapterTarget ? toc.findIndex((t) => t.target === chapterTarget) : toc.findIndex((t) => t.label === chapter)
  const activeItem = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (tab !== 'toc' || active < 0) return
    const item = activeItem.current
    const box = list.current
    if (!item || !box) return
    const r = item.getBoundingClientRect()
    const bounds = box.getBoundingClientRect()
    if (r.top < bounds.top || r.bottom > bounds.bottom) item.scrollIntoView({ block: 'nearest' })
  }, [active, tab, toc])
  const [showAll, setShowAll] = useState(false)
  const tabs: { k: Tab; t: string; n?: number }[] = [
    { k: 'toc', t: '目录' },
    { k: 'bookmarks', t: '书签', n: bookmarks.length },
    { k: 'notes', t: '笔记', n: highlights.length },
    { k: 'cross', t: '关联', n: hints.length },
  ]
  return (
    <aside style={{ width: ui.sidebarWidth, maxWidth: 'calc(100vw - 32px)' }} className="relative flex shrink-0 flex-col border-r border-line bg-surface/95 backdrop-blur-xl">
      <div
        role="separator" tabIndex={0} aria-label="调整侧栏宽度" aria-orientation="vertical"
        aria-valuemin={240} aria-valuemax={520} aria-valuenow={ui.sidebarWidth}
        title="拖动调整宽度，或使用左右方向键"
        className="absolute inset-y-0 right-0 z-10 w-1.5 touch-none cursor-col-resize hover:bg-accent/30 focus-visible:bg-accent/30"
        onPointerDown={(e) => { e.preventDefault(); drag.current = { x: e.clientX, width: ui.sidebarWidth }; e.currentTarget.setPointerCapture(e.pointerId) }}
        onPointerMove={(e) => { if (drag.current) setUi({ sidebarWidth: drag.current.width + e.clientX - drag.current.x }) }}
        onPointerUp={() => { drag.current = null }}
        onPointerCancel={() => { drag.current = null }}
        onLostPointerCapture={() => { drag.current = null }}
        onKeyDown={(e) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
          e.preventDefault(); e.stopPropagation()
          setUi({ sidebarWidth: e.key === 'Home' ? 240 : e.key === 'End' ? 520 : ui.sidebarWidth + (e.key === 'ArrowLeft' ? -10 : 10) })
        }}
      />
      <nav className="flex border-b border-line" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.k}
            role="tab"
            aria-selected={tab === t.k}
            onClick={() => setTab(t.k)}
            className={`flex-1 border-b-2 py-3 text-sm transition ${tab === t.k ? 'border-accent text-ink' : 'border-transparent text-ink-2 hover:text-ink'}`}
          >
            {t.t}
            {!!t.n && <span className="ml-1.5 font-mono text-xs text-ink-3">{t.n}</span>}
          </button>
        ))}
      </nav>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto py-2">
        {tab === 'toc' &&
          (toc.length ? (
            toc.map((t, i) => (
              <button
                key={i}
                ref={i === active ? activeItem : undefined}
                aria-current={i === active ? 'location' : undefined}
                title={t.label}
                onClick={() => onGo(t.target)}
                style={{ paddingLeft: 20 + Math.min(t.depth, 6) * 14 }}
                className={`block w-full whitespace-normal break-words py-2.5 pr-4 text-left text-sm leading-relaxed transition hover:bg-muted ${i === active ? 'bg-accent/10 font-medium text-accent shadow-[inset_3px_0_var(--color-accent)]' : t.depth ? 'text-ink-2' : ''}`}
              >
                {t.label}
              </button>
            ))
          ) : (
            <p className="px-5 py-8 text-sm text-ink-3">本书没有目录</p>
          ))}

        {tab === 'bookmarks' &&
          (bookmarks.length ? (
            bookmarks.map((b) => (
              <div key={b.id} className="group flex items-start gap-2 px-5 py-2.5 hover:bg-muted">
                <button onClick={() => onGo(b.cfi)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-sm">{b.label || '书签'}</p>
                  <p className="font-mono text-xs text-ink-3">{fmt(b.created_at)}</p>
                </button>
                <button onClick={() => onDeleteBookmark(b.id)} className="text-xs text-ink-3 opacity-0 group-hover:opacity-100 hover:text-accent" aria-label="删除书签">✕</button>
              </div>
            ))
          ) : (
            <p className="px-5 py-8 text-sm leading-relaxed text-ink-3">Ctrl+D 为当前页添加书签</p>
          ))}

        {tab === 'notes' && (
          <div className="border-b border-line/60 px-4 pt-2 pb-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium text-ink">整书笔记</span>
              <div className="flex items-center gap-1.5">
                {onOpenSummary && (
                  <button
                    onClick={onOpenSummary}
                    title="查看或生成 AI 全书深度总结"
                    className="rounded-md border border-line px-2 py-0.5 text-xs text-accent transition hover:border-accent/60 hover:text-ink"
                  >
                    📑 全书总结
                  </button>
                )}
                <button onClick={onExportNotes} title="导出本书笔记、标注与 AI 章节要点" className="rounded-md border border-line px-2 py-0.5 text-xs text-ink-2 transition hover:border-accent/60 hover:text-ink">
                  导出 Markdown
                </button>
              </div>
            </div>
            <textarea
              value={note}
              onChange={(e) => onNote(e.target.value)}
              placeholder="写下整本书的想法、摘要、待查问题……（自动保存，支持 Markdown）"
              rows={4}
              className="w-full resize-y rounded-lg border border-line bg-canvas/50 px-2.5 py-2 text-xs leading-relaxed outline-none placeholder:text-ink-3 focus:border-accent/50"
            />
          </div>
        )}
        {tab === 'notes' && highlights.length > 0 && (
          <div className="px-4 pt-3 pb-1 font-mono text-xs tracking-[0.12em] text-ink-3">高亮与批注 · {highlights.length}（新的在前）</div>
        )}
        {tab === 'notes' &&
          (highlights.length ? (
            [...highlights]
              .sort((a, b) => b.created_at - a.created_at)
              .map((h) => (
                <div key={h.id} className="group relative border-b border-line/40 py-3 pr-4 pl-6 hover:bg-muted">
                  <span className="absolute top-3 bottom-3 left-3 w-[3px] rounded-full" style={{ background: HIGHLIGHT_COLORS[h.color].fill }} />
                  <button onClick={() => onGo(h.cfi)} className="block w-full text-left">
                    <p className="line-clamp-3 text-sm leading-relaxed">{h.text}</p>
                    {h.note && <p className="mt-1.5 border-l border-line pl-2 text-xs leading-relaxed text-ink-2">{h.note}</p>}
                    <p className="mt-1.5 truncate font-mono text-xs text-ink-3">
                      {fmt(h.created_at)}
                      {h.chapter ? ` · ${h.chapter}` : ''}
                    </p>
                  </button>
                  <button onClick={() => onEditHighlight(h)} className="mt-1 font-mono text-xs text-ink-3 hover:text-ink">
                    {h.note ? '编辑批注' : '添加批注'}
                  </button>
                </div>
              ))
          ) : (
            <p className="px-5 py-8 text-sm leading-relaxed text-ink-3">选中文字即可高亮或批注</p>
          ))}

        {tab === 'cross' && (
          <div className="px-4 py-2">
            <div className="mb-2 font-mono text-xs tracking-[0.16em] text-ink-3">本章 · 跨书概念</div>
            {hints.length === 0 ? (
              <p className="py-3 text-xs leading-relaxed text-ink-3">本章暂无跨书关联。为两本以上的书生成图谱后，在书架点击「重建跨书关联」。</p>
            ) : (
              <ul className="space-y-2">
                {(showAll ? hints : hints.slice(0, 6)).map((h, i) => (
                  <li key={i}>
                    <button onClick={() => onOpenBook(h.peerBook, h.peerTarget)} className="w-full rounded-lg border border-line bg-canvas/40 p-3 text-left transition hover:border-amber/60">
                      <div className="flex items-center gap-1.5 text-[0.8125rem]">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: NODE_TYPES[h.peerType]?.color }} />
                        <b className="font-medium">{h.nodeName}</b>
                        {h.peerName !== h.nodeName && <span className="truncate text-ink-3">≈ {h.peerName}</span>}
                      </div>
                      <div className="mt-1.5 text-xs leading-relaxed text-ink-2">
                        {h.fuller ? '在' : '也见于'}《<span className="text-amber">{h.peerTitle}</span>》「{h.peerChapter}」{h.fuller ? '有更完整论述' : ''}
                        <span className="ml-1 font-mono text-xs text-ink-3">{h.peerCount} 处</span>
                      </div>
                      {h.peerSummary && <div className="mt-1 line-clamp-2 text-xs text-ink-3">{h.peerSummary}</div>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {hints.length > 6 && !showAll && <button onClick={() => setShowAll(true)} className="mt-2 text-xs text-ink-3 hover:text-ink">显示全部 {hints.length} 条</button>}

            {related.length > 0 && (
              <>
                <div className="mt-6 mb-2 font-mono text-xs tracking-[0.16em] text-ink-3">相关书 · 按概念重合度</div>
                <ul className="space-y-1">
                  {related.map((r) => (
                    <li key={r.bookId}>
                      <button onClick={() => onOpenBook(r.bookId)} className="w-full rounded-md px-2 py-2 text-left hover:bg-muted">
                        <div className="flex items-center gap-2 text-[0.8125rem]"><span className="truncate">《{r.title}》</span><span className="ml-auto font-mono text-xs text-amber">{Math.round(r.score * 100)}</span></div>
                        <div className="mt-0.5 truncate text-xs text-ink-3">{r.shared.join(' · ')}</div>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
