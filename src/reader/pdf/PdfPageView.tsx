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

const ignorable = (e: unknown) => {
  const name = (e as { name?: string })?.name
  return name === 'RenderingCancelledException' || name === 'AbortException'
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

  // 画面 + 文字层
  useEffect(() => {
    let cancelled = false
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let textLayer: any = null
    setText(null)
    ;(async () => {
      const page = await pdf.getPage(num)
      if (cancelled) return
      const unscaled = page.getViewport({ scale: 1 })
      const scale = Math.max(0.1, Math.min(maxW / unscaled.width, maxH / unscaled.height))
      const viewport = page.getViewport({ scale })
      const w = Math.floor(viewport.width)
      const h = Math.floor(viewport.height)
      setSize({ w, h })

      // 同一画布不能并发渲染：等上一次（已取消的）渲染真正结束
      await lastRender.current?.promise.catch(() => {})
      const cv = canvas.current
      const ctx = cv?.getContext('2d')
      if (cancelled || !cv || !ctx) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
      cv.width = Math.floor(viewport.width * dpr)
      cv.height = Math.floor(viewport.height * dpr)
      cv.style.width = `${w}px`
      cv.style.height = `${h}px`
      const task = page.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined })
      lastRender.current = task

      const [pdfjs, tc] = await Promise.all([loadPdfjs(), page.getTextContent()])
      const el = layer.current
      if (cancelled || !el) return
      el.replaceChildren()
      el.style.setProperty('--total-scale-factor', String(scale))
      textLayer = new pdfjs.TextLayer({ textContentSource: tc, container: el, viewport })
      await textLayer.render()
      if (cancelled) return
      const divs: HTMLElement[] = textLayer.textDivs
      divs.forEach((d, i) => (d.dataset.i = String(i)))
      setText({ items: [...textLayer.textContentItemsStr], divs: [...divs] })
      await task.promise
    })().catch((e: unknown) => {
      if (!ignorable(e)) console.error(`渲染第 ${num} 页错误:`, e)
    })
    return () => {
      cancelled = true
      lastRender.current?.cancel()
      textLayer?.cancel()
    }
  }, [pdf, num, maxW, maxH])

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
      style={size ? { width: size.w, height: size.h } : undefined}
    >
      <canvas ref={canvas} className="block" />
      <div className="pointer-events-none absolute inset-0">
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
      <div ref={layer} className="textLayer" data-page={num} />
    </div>
  )
}
