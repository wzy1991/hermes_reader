/**
 * 单个 PDF 原版页：Canvas 画面 + 高亮层 + pdf.js 透明文字层（可选中）。
 * 有重排全文时把文字层逐字对齐到全文偏移（见 textAlign.ts），高亮 / 搜索闪烁 / 选区都用与重排模式相同的 flow 范围。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { loadPdfjs } from '@/import/pdfMeta'
import { pdfPageOffset, type FlowDoc, type Mark } from '../flow/flowDoc'
import { alignPage, itemRuns, type PageAlign } from './textAlign'

export interface PageMap {
  align: PageAlign
  divs: HTMLElement[]
}

interface Props {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdf: any
  num: number
  maxW: number
  maxH: number
  flowDoc: FlowDoc | null
  marks: Mark[]
  /** 注册 / 注销本页的字符 → 全文偏移映射，供选区换算 */
  onMap(num: number, map: PageMap | null): void
}

interface Rect {
  key: string
  id: string
  color: string
  x: number
  y: number
  w: number
  h: number
}

export default function PdfPageView({ pdf, num, maxW, maxH, flowDoc, marks, onMap }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lastRender = useRef<any>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [text, setText] = useState<{ items: string[]; divs: HTMLElement[] } | null>(null)
  const [rects, setRects] = useState<Rect[]>([])

  const [attempt, setAttempt] = useState(0)
  const renderKey = `${num}:${maxW}:${maxH}:${attempt}`
  const [renderState, setRenderState] = useState<{ key: string; phase: 'loading' | 'ready' | 'empty' | 'error'; message?: string }>({ key: '', phase: 'loading' })
  const phase = renderState.key === renderKey ? renderState.phase : 'loading'
  const [textWarning, setTextWarning] = useState<string | null>(null)
  const [slow, setSlow] = useState(false)

  // Raster completion, blank pages and failure are separate states. Text-layer failure does not hide a readable page.
  useEffect(() => {
    let cancelled = false
    let textLayer: any = null
    let renderTask: any = null
    setText(null)
    setRects([])
    layer.current?.replaceChildren()
    setTextWarning(null)
    setSlow(false)
    setRenderState({ key: renderKey, phase: 'loading' })
    const timeout = setTimeout(() => { if (!cancelled) setSlow(true) }, 12000)
    ;(async () => {
      const page = await pdf.getPage(num)
      if (cancelled) return
      const unscaled = page.getViewport({ scale: 1 })
      const scale = Math.max(0.1, Math.min(maxW / unscaled.width, maxH / unscaled.height))
      const viewport = page.getViewport({ scale })
      const w = Math.floor(viewport.width)
      const h = Math.floor(viewport.height)
      setSize({ w, h })
      await lastRender.current?.promise.catch(() => {})
      if (cancelled) return
      const cv = canvas.current
      const ctx = cv?.getContext('2d')
      if (!cv || !ctx) throw new Error('无法创建页面画布，请重试')
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
      cv.width = Math.floor(viewport.width * dpr)
      cv.height = Math.floor(viewport.height * dpr)
      cv.style.width = `${w}px`
      cv.style.height = `${h}px`
      renderTask = page.render({ canvas: cv, canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
      lastRender.current = renderTask
      await renderTask.promise
      if (cancelled) return
      clearTimeout(timeout)
      setRenderState({ key: renderKey, phase: 'ready' })
      try {
        const [pdfjs, tc, ops] = await Promise.all([loadPdfjs(), page.getTextContent(), page.getOperatorList()])
        const el = layer.current
        if (cancelled || !el) return
        // No text alone is not evidence of a blank page: scanned images and diagrams have drawing operators.
        if (!ops.fnArray.length && !tc.items.some((item: { str?: string }) => item.str?.trim())) {
          setRenderState({ key: renderKey, phase: 'empty' })
        }
        el.replaceChildren()
        el.style.setProperty('--total-scale-factor', String(scale))
        textLayer = new pdfjs.TextLayer({ textContentSource: tc, container: el, viewport })
        await textLayer.render()
        if (cancelled) return
        const divs: HTMLElement[] = textLayer.textDivs
        divs.forEach((d, i) => (d.dataset.i = String(i)))
        setText({ items: [...textLayer.textContentItemsStr], divs: [...divs] })
      } catch {
        if (!cancelled) setTextWarning('文字层暂不可用，原版页面仍可阅读')
      }
    })().catch((e: unknown) => {
      if (!cancelled) setRenderState({ key: renderKey, phase: 'error', message: e instanceof Error ? e.message : String(e) })
    }).finally(() => clearTimeout(timeout))
    return () => {
      cancelled = true
      clearTimeout(timeout)
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [pdf, num, maxW, maxH, attempt, renderKey])

  // 文字层 ⇄ 全文对齐
  const align = useMemo(() => {
    if (!flowDoc?.pages || !text) return null
    const from = pdfPageOffset(flowDoc, num) ?? 0
    const to = num < flowDoc.pages.length ? flowDoc.pages[num]! : flowDoc.text.length
    return alignPage(text.items, flowDoc.text, from, to)
  }, [flowDoc, text, num])

  useEffect(() => {
    onMap(num, align && text ? { align, divs: text.divs } : null)
    return () => onMap(num, null)
  }, [num, align, text, onMap])

  // 高亮矩形：按文本项拆成字符区间，用 Range 量出在页面上的位置
  useLayoutEffect(() => {
    const box = wrap.current
    if (!align || !text || !box) return setRects([])
    const base = box.getBoundingClientRect()
    const out: Rect[] = []
    const range = document.createRange()
    for (const m of marks) {
      for (const run of itemRuns(align, m.start, m.end)) {
        const node = text.divs[run.item]?.firstChild
        if (!node || node.nodeType !== Node.TEXT_NODE) continue
        const len = node.textContent?.length ?? 0
        range.setStart(node, Math.min(run.from, len))
        range.setEnd(node, Math.min(run.to, len))
        for (const r of range.getClientRects()) {
          if (r.width < 0.5) continue
          out.push({ key: `${m.id}:${out.length}`, id: m.id, color: m.color, x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height })
        }
      }
    }
    setRects(out)
  }, [align, text, marks, size])

  return (
    <div
      ref={wrap}
      className="relative shrink-0 overflow-hidden rounded-lg bg-white shadow-[0_12px_36px_rgb(0_0_0/0.45)] ring-1 ring-line"
      style={{ width: size?.w ?? maxW, height: size?.h ?? maxH }}
      aria-label={`PDF 第 ${num} 页`} aria-busy={phase === 'loading'}
    >
      <canvas ref={canvas} className="block" style={{ visibility: phase === 'loading' || phase === 'error' ? 'hidden' : 'visible' }} />
      <div className="pointer-events-none absolute inset-0" hidden={phase !== 'ready'}>
        {rects.map((r) => {
          const flash = r.id === 'flash'
          return (
            <div
              key={r.key}
              data-hl={r.id}
              className={`absolute rounded-[2px] mix-blend-multiply ${flash ? 'animate-pulse' : ''}`}
              style={{ left: r.x, top: r.y, width: r.w, height: r.h, background: `${r.color}${flash ? '99' : '66'}`, boxShadow: flash ? `0 0 0 2px ${r.color}` : undefined }}
            />
          )
        })}
      </div>
      <div ref={layer} className="textLayer" data-page={num} hidden={phase !== 'ready'} />
      {(phase === 'loading' || phase === 'error' || phase === 'empty') && (
        <div role={phase === 'error' ? 'alert' : 'status'} className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white px-6 text-center text-sm text-slate-700">
          {phase === 'loading' && <span aria-hidden="true" className="size-5 rounded-full border-2 border-slate-200 border-t-sky-700 motion-safe:animate-spin" />}
          <p>{phase === 'loading' ? `正在加载第 ${num} 页…` : phase === 'empty' ? `第 ${num} 页为空白页（已加载完成）` : `第 ${num} 页加载失败`}</p>
          {phase === 'error' && <p className="max-w-full break-words text-xs">{renderState.message}</p>}
          {phase === 'loading' && slow && <p className="text-xs">页面处理时间较长，可继续等待或重试。</p>}
          {(phase === 'error' || (phase === 'loading' && slow)) && <button onClick={() => setAttempt((n) => n + 1)} className="rounded-lg border border-slate-300 px-4 py-2 text-sky-800 hover:bg-slate-50">重试此页</button>}
        </div>
      )}
      {phase === 'ready' && <span role="status" className="sr-only">第 {num} 页已加载</span>}
      {textWarning && phase === 'ready' && <div role="status" className="absolute inset-x-2 bottom-2 rounded bg-white/95 p-2 text-xs text-slate-700">{textWarning}<button className="ml-2 text-sky-800 underline" onClick={() => setAttempt((n) => n + 1)}>重试</button></div>}
    </div>
  )
}
