/**
 * 选区浮层（就地展示 AI 结果）与高亮浮层。
 * - 新选区两行：第一行是 AI 动作（翻译 / 解释 / 大白话 / 讨论），结果在下方流式展开，
 *   读者不必离开正文；第二行是高亮、批注、加入图谱、隐私。
 * - 结果下方可以"展开到 AI 面板"、"存入笔记"、"复制"。
 * - 已有高亮：改色 / 编辑批注 / 删除
 * 定位在选区上方，空间不够时翻到下方，不越出窗口。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { HighlightColor, HighlightRow } from '@/db/annotations'
import type { SelectionMode } from '@/ai/prompts'
import { friendly } from '@/ai/errors'
import Markdown from '@/ai/ui/Markdown'
import { runSelection, type BookCtx } from '@/ai/tasks'
import { HIGHLIGHT_COLORS, type SelectionInfo } from '../types'

export type MenuState =
  | { kind: 'selection'; sel: SelectionInfo }
  | { kind: 'highlight'; h: HighlightRow; x: number; y: number; editNote?: boolean }

interface Props {
  state: MenuState
  /** 当前书与章节，AI 动作需要 */
  ctx: BookCtx
  onHighlight: (color: HighlightColor, note?: string) => void
  onGraph: (text: string) => void
  onPrivate: (text: string) => void
  onRecolor: (h: HighlightRow, c: HighlightColor) => void
  onSaveNote: (h: HighlightRow, note: string) => void
  onDelete: (h: HighlightRow) => void
  /** 把当前结果送入右侧 AI 面板（长文、多轮追问时使用） */
  onExpand: (mode: SelectionMode, text: string) => void
  /** 把选区与结果存入读书笔记 */
  onSaveToNote: (text: string) => void
  onClose: () => void
}

const MODES: { id: SelectionMode; label: string }[] = [
  { id: 'translate', label: '翻译' },
  { id: 'explain', label: '解释' },
  { id: 'plain', label: '大白话' },
  { id: 'discuss', label: '讨论' },
]

interface AiResult {
  mode: SelectionMode
  out: string
  label?: string
  err?: string
  busy: boolean
}

export default function SelectionMenu({ state, ctx, onHighlight, onGraph, onPrivate, onRecolor, onSaveNote, onDelete, onExpand, onSaveToNote, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: -9999, top: -9999 })
  const [noteMode, setNoteMode] = useState(state.kind === 'highlight' && !!state.editNote)
  const [note, setNote] = useState(state.kind === 'highlight' ? (state.h.note ?? '') : '')
  const [ai, setAi] = useState<AiResult | null>(null)
  const abort = useRef<AbortController>(undefined)

  useEffect(() => () => abort.current?.abort(), [])

  const saveNote = () => (state.kind === 'highlight' ? onSaveNote(state.h, note.trim()) : onHighlight('yellow', note.trim()))

  const x = state.kind === 'selection' ? state.sel.x : state.x
  const y = state.kind === 'selection' ? state.sel.y : state.y
  const below = state.kind === 'selection' && state.sel.via === 'contextmenu'

  // 结果流式增长时高度会变，需要重新定位
  const aiKey = ai ? `${ai.busy}|${ai.out.length}|${ai.err ?? ''}` : ''
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    let top = below ? y + 4 : y - h - 10
    if (top < 8) top = y + 24
    if (top + h > window.innerHeight - 8) top = window.innerHeight - h - 8
    const left = Math.min(window.innerWidth - w - 8, Math.max(8, below ? x : x - w / 2))
    setPos({ left, top })
  }, [x, y, below, noteMode, aiKey])

  /** 对选中文字发起 AI 动作，结果在浮层内流式显示 */
  const runAi = (mode: SelectionMode) => {
    if (state.kind !== 'selection') return
    const text = state.sel.text
    abort.current?.abort()
    const ac = (abort.current = new AbortController())
    setAi({ mode, out: '', busy: true })
    runSelection(
      mode,
      text,
      ctx,
      (full) => {
        if (!ac.signal.aborted) setAi((s) => (s ? { ...s, out: full } : s))
      },
      ac.signal,
    )
      .then((r) => {
        if (!ac.signal.aborted) setAi((s) => (s ? { ...s, out: r.text, label: r.label, busy: false } : s))
      })
      .catch((e) => {
        if (!ac.signal.aborted) setAi((s) => (s ? { ...s, err: friendly(e), busy: false } : s))
      })
  }

  const copy = (t: string) => {
    void navigator.clipboard.writeText(t)
    onClose()
  }

  const btn = 'rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap transition hover:bg-muted hover:text-ink'
  const colors = (cur: HighlightColor | null, pick: (c: HighlightColor) => void) => (
    <div className="flex items-center gap-1.5 px-2">
      {(Object.keys(HIGHLIGHT_COLORS) as HighlightColor[]).map((c) => (
        <button
          key={c}
          title={HIGHLIGHT_COLORS[c].label}
          aria-label={`高亮：${HIGHLIGHT_COLORS[c].label}`}
          onClick={() => pick(c)}
          className={`h-4 w-4 rounded-full transition hover:scale-125 ${cur === c ? 'ring-2 ring-ink ring-offset-1 ring-offset-surface' : ''}`}
          style={{ background: HIGHLIGHT_COLORS[c].fill }}
        />
      ))}
    </div>
  )

  return (
    <div
      ref={box}
      role="dialog"
      aria-label={state.kind === 'selection' ? '选中文字的操作' : '高亮操作'}
      style={pos}
      onMouseDown={(e) => e.stopPropagation()}
      className="fixed z-50 glass overflow-hidden text-ink"
    >
      {noteMode ? (
        <div className="w-80 p-3">
          <textarea
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey) saveNote()
              if (e.key === 'Escape') onClose()
              e.stopPropagation()
            }}
            rows={4}
            placeholder="写下批注…（Ctrl+Enter 保存）"
            className="w-full resize-none rounded-lg border border-line bg-canvas p-2 text-sm leading-relaxed outline-none focus:border-accent"
          />
          <div className="mt-2 flex justify-end gap-2 text-sm">
            <button onClick={onClose} className="px-3 py-1 text-ink-2 hover:text-ink">取消</button>
            <button onClick={saveNote} className="btn-primary rounded-md px-3 py-1 font-medium">
              保存
            </button>
          </div>
        </div>
      ) : state.kind === 'selection' ? (
        <div className="w-[360px] max-w-[calc(100vw-16px)]">
          {/* 第一行：AI 动作 */}
          <div className="flex flex-wrap items-center gap-0.5 p-1.5">
            {MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => runAi(m.id)}
                aria-pressed={ai?.mode === m.id}
                className={`${btn} ${ai?.mode === m.id ? 'bg-accent/10 font-medium text-accent' : 'text-ink-2'}`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* AI 结果：就地展开 */}
          {ai && (
            <div className="border-t border-line px-3 py-2.5">
              {ai.err ? (
                <p className="text-xs leading-relaxed text-danger">{ai.err}</p>
              ) : ai.out ? (
                <div className="max-h-60 overflow-y-auto text-[13px] leading-relaxed">
                  <Markdown text={ai.out} />
                </div>
              ) : (
                <p className="text-xs text-ink-3">正在{MODES.find((m) => m.id === ai.mode)?.label}…</p>
              )}
              {ai.label && !ai.busy && <p className="mt-1.5 font-mono text-[10px] text-ink-3">{ai.label}</p>}
              {!ai.busy && !ai.err && ai.out && (
                <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                  <button
                    onClick={() => onExpand(ai.mode, state.sel.text)}
                    className="rounded-md border border-line px-2.5 py-1 text-ink-2 transition hover:border-accent/50 hover:text-ink"
                  >
                    展开到 AI 面板
                  </button>
                  <button
                    onClick={() => (onSaveToNote(`\n\n> ${state.sel.text}\n\n${ai.out}`), onClose())}
                    className="rounded-md border border-line px-2.5 py-1 text-ink-2 transition hover:border-accent/50 hover:text-ink"
                  >
                    存入笔记
                  </button>
                  <button
                    onClick={() => copy(ai.out)}
                    className="rounded-md border border-line px-2.5 py-1 text-ink-2 transition hover:border-accent/50 hover:text-ink"
                  >
                    复制结果
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 第二行：高亮与标注 */}
          <div className="flex flex-wrap items-center gap-0.5 border-t border-line p-1.5">
            {colors(null, (c) => onHighlight(c))}
            <span className="mx-1 h-4 w-px bg-line" />
            <button className={`${btn} text-ink-2`} onClick={() => setNoteMode(true)}>批注</button>
            <button className={`${btn} text-ink-2`} onClick={() => copy(state.sel.text)}>复制原文</button>
            <button className={`${btn} text-ink-2`} onClick={() => (onGraph(state.sel.text), onClose())}>加入图谱</button>
            <button
              className={`${btn} text-ink-2`}
              title="该段落不会出现在任何云端请求中"
              onClick={() => onPrivate(state.sel.text)}
            >
              隐私
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-0.5 p-1.5">
          <div className="px-1">{colors(state.h.color, (c) => onRecolor(state.h, c))}</div>
          <button className={`${btn} text-ink-2`} onClick={() => setNoteMode(true)}>{state.h.note ? '编辑批注' : '批注'}</button>
          <button className={`${btn} text-ink-2`} onClick={() => copy(state.h.text)}>复制</button>
          <button className={`${btn} text-danger`} onClick={() => onDelete(state.h)}>删除</button>
        </div>
      )}
    </div>
  )
}
