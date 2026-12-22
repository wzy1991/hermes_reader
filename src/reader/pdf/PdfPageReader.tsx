/**
 * PDF 原版页面阅读引擎（Canvas + 透明文字层）。
 * 专为纯图片扫描版 PDF、复杂版式 PDF、含图表/公式 PDF 设计。
 * - 渲染：每页一个 PdfPageView（高分辨率 Canvas + pdf.js 文字层 + 高亮层）
 * - 滚动模式（默认）：所有页纵向排列、等高槽位，只挂载视口附近的页（几百页也不卡）；滚轮原生滚动
 * - 翻页模式：单页居中或双栏并排（随窗口宽度与 layoutPrefs.columns 自动适配）；点击两侧 / 滚轮翻页
 * - 键盘：方向键、PageUp/Down、空格由阅读器外壳统一处理（经 next/prev/scrollLines），本组件只补 Home/End
 * - 导航与目录：解析 PDF 原始书签 Outline，无书签时自动分段生成分页目录
 * - 进度存储：以 "pdf:<页码>" 格式持久化到 last_read_cfi
 * - 文字：有重排全文（flowDoc）时，选区 / 高亮 / 搜索闪烁都用 flow 范围，与重排模式共用同一套标注
 * - 搜索 / 正文抽取 / 当前章节由 PdfReader 基于重排文本代理
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { loadPdfjs, pdfDocumentOptions } from '@/import/pdfMeta'
import LoadingState from '@/components/LoadingState'
import { readFile } from '@/storage/fileStore'
import { THEME_COLORS } from '../layoutPrefs'
import { isTypingTarget } from '../shortcuts'
import { HIGHLIGHT_COLORS, type EngineProps, type ReaderHandle, type SearchHit, type SelectionInfo, type TocItem } from '../types'
import { decodeFlow, encodeRange, type FlowDoc, type Mark } from '../flow/flowDoc'
import { offsetAt } from './textAlign'
import { pdfToc, pdfChapterTarget } from './pdfToc'
import PdfPageView, { type PageMap } from './PdfPageView'

interface Props extends EngineProps {
  isScanned?: boolean
  /** 重排全文（含每页起点）；为空时文字层只能复制，不能标注 */
  flowDoc: FlowDoc | null
}

/** 滚动模式：页与页的间距、首尾留白 */
const GAP_Y = 16
const PAD = 16

const parseInitialPage = (pos: string | null | undefined, maxPages: number) => {
  const m = pos?.match(/^pdf:(\d+)/)
  return m ? Math.min(Math.max(1, Number(m[1])), maxPages) : 1
}

/** DOM 选区端点 → 文字层 span 与其中的字符位置 */
function pointOf(node: Node, offset: number, edge: 'start' | 'end'): { span: HTMLElement; k: number } | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const span = node.parentElement?.closest<HTMLElement>('[data-i]')
    return span ? { span, k: offset } : null
  }
  const el = node as HTMLElement
  if (el.dataset?.i) return { span: el, k: offset > 0 ? (el.textContent?.length ?? 0) : 0 }
  // 端点落在文字层容器上：取相邻的 span
  const kids = [...el.childNodes] as HTMLElement[]
  if (edge === 'start') {
    for (let x = offset; x < kids.length; x++) if (kids[x]?.dataset?.i) return { span: kids[x]!, k: 0 }
  } else {
    for (let x = offset - 1; x >= 0; x--) if (kids[x]?.dataset?.i) return { span: kids[x]!, k: kids[x]!.textContent?.length ?? 0 }
  }
  return null
}

const PdfPageReader = forwardRef<ReaderHandle, Props>(function PdfPageReader(props, ref) {
  const { filePath, prefs, flowDoc, highlights, flash } = props
  const host = useRef<HTMLDivElement>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [pdf, setPdf] = useState<any>(null)
  const [numPages, setNumPages] = useState(0)
  const [page, setPage] = useState(1)
  /** 首页高宽比：滚动模式按它给每页分配等高槽位 */
  const [ratio, setRatio] = useState(1.414)
  /** 滚动模式挂载的页码范围 [from, to] */
  const [vis, setVis] = useState<[number, number]>([1, 1])
  const scroller = useRef<HTMLDivElement>(null)
  /** 滚动模式的位置（页序号，含小数），换窗口尺寸 / 切换模式时据此复位 */
  const pageFloat = useRef(0)
  const pageRef = useRef(1)
  pageRef.current = page
  const scroll = prefs.readMode === 'scroll'
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [slow, setSlow] = useState(false)
  const [containerSize, setContainerSize] = useState({
    w: typeof window !== 'undefined' ? window.innerWidth : 1000,
    h: typeof window !== 'undefined' ? window.innerHeight : 700,
  })
  /** 已渲染页的字符 → 全文偏移映射 */
  const toc = useRef<TocItem[]>([])
  const pageMaps = useRef(new Map<number, PageMap>())

  const cb = useRef(props)
  cb.current = props
  /** 只在挂载时读取初始位置（与 FlowReader 一致），避免位置变化触发整本重新加载 */
  const initialPos = useRef(props.initialPos)

  // 1. 加载 PDF 文档
  useEffect(() => {
    let cancelled = false
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let task: any = null
    setPdf(null)
    setLoadError(null)
    setSlow(false)
    const timeout = setTimeout(() => { if (!cancelled) setSlow(true) }, 12000)

    ;(async () => {
      try {
        const [pdfjs, bytes] = await Promise.all([loadPdfjs(), readFile(filePath)])
        if (cancelled) return

        task = pdfjs.getDocument({
          ...pdfDocumentOptions(),
          data: bytes.slice(),
        })
        const doc = await task.promise
        if (cancelled) return

        const total = doc.numPages
        const fallbackPage = Math.max(1, Math.min(total, Math.round((cb.current.initialProgress ?? 0) * (total - 1)) + 1))
        const requested = initialPos.current ? parseInitialPage(initialPos.current, total) : fallbackPage
        const vp = (await doc.getPage(requested)).getViewport({ scale: 1 })
        if (cancelled) return
        const start = initialPos.current ? parseInitialPage(initialPos.current, total) : fallbackPage
        setRatio(vp.height / vp.width || 1.414)
        pageFloat.current = start - 1
        setNumPages(total)
        pageRef.current = start
        setPage(start)
        setPdf(doc)
        clearTimeout(timeout)
        // 立即上报一次位置：从重排切回原版后不翻页也能记住"原版模式"，下次打开仍是原版
        cb.current.onRelocate({ pos: `pdf:${start}`, progress: total > 1 ? (start - 1) / (total - 1) : 0, chapter: `第 ${start} 页 / 共 ${total} 页` })

        // 提取目录
        try {
          const items = await pdfToc(doc, total)
          if (cancelled) return
          toc.current = items
          cb.current.onToc(items)
          const current = pageRef.current
          cb.current.onRelocate({ pos: `pdf:${current}`, progress: total > 1 ? (current - 1) / (total - 1) : 0, chapter: items.find((t) => t.target === pdfChapterTarget(items, current))?.label ?? `第 ${current} 页 / 共 ${total} 页`, chapterTarget: pdfChapterTarget(items, current) })
        } catch {
          /* 目录解析失败不阻塞正文 */
        }
      } catch (err) {
        clearTimeout(timeout)
        if (!cancelled) {
          console.error('PDF 加载失败:', err)
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      }
    })()

    return () => {
      cancelled = true
      clearTimeout(timeout)
      // pdf.js v6 的文档对象没有 destroy()，需通过加载任务释放（同时会终止未完成的加载）
      void task?.destroy()
    }
  }, [filePath, loadAttempt])

  const retryDocument = () => {
    if (numPages) initialPos.current = `pdf:${pageRef.current}`
    setLoadAttempt((n) => n + 1)
  }

  // 2. 监听容器尺寸
  useEffect(() => {
    const el = host.current
    if (!el) return
    if (el.clientWidth && el.clientHeight) {
      setContainerSize({ w: el.clientWidth, h: el.clientHeight })
    }
    const ro = new ResizeObserver(([entry]) => {
      if (entry) {
        setContainerSize({
          w: Math.floor(entry.contentRect.width || el.clientWidth),
          h: Math.floor(entry.contentRect.height || el.clientHeight),
        })
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const isSpread = !scroll && prefs.columns === 2 && containerSize.w >= 720
  const step = isSpread ? 2 : 1
  const c = THEME_COLORS[prefs.theme]
  const availW = Math.max(100, containerSize.w - prefs.margin * 2 - 32)
  const availH = Math.max(100, containerSize.h - 72)
  const pageW = isSpread ? Math.max(80, (availW - 24) / 2) : availW
  const shown = isSpread && page + 1 <= numPages ? [page, page + 1] : [page]
  // 滚动模式的等高槽位
  const slotW = Math.min(availW, 1000)
  const slotH = Math.round(slotW * ratio)
  const strideY = slotH + GAP_Y

  // 3. 汇报位置
  const report = useCallback(
    (p: number) => {
      const progress = numPages > 1 ? (p - 1) / (numPages - 1) : 0
      const chapterTarget = pdfChapterTarget(toc.current, p)
      const chapter = toc.current.find((t) => t.target === chapterTarget)?.label ?? `第 ${p} 页 / 共 ${numPages} 页`
      cb.current.onRelocate({ pos: `pdf:${p}`, progress, chapter, chapterTarget })
    },
    [numPages],
  )

  const turnTo = useCallback(
    (targetPage: number) => {
      initialPos.current = `pdf:${Math.max(1, targetPage)}`
      if (!pdf || !numPages) return
      const p = Math.max(1, Math.min(numPages, targetPage))
      pageRef.current = p
      setPage(p)
      pageFloat.current = p - 1
      if (scroll && scroller.current) scroller.current.scrollTop = PAD + (p - 1) * strideY
      report(p)
    },
    [pdf, numPages, scroll, strideY, report],
  )

  /** 滚动模式：由 scrollTop 推出当前页（视口上方 30% 处所在页）与挂载范围 */
  const syncScroll = useCallback(() => {
    const s = scroller.current
    if (!s || !numPages) return
    const clamp = (n: number) => Math.max(1, Math.min(numPages, n))
    pageFloat.current = Math.max(0, (s.scrollTop - PAD) / strideY)
    const p = clamp(Math.floor((s.scrollTop - PAD + s.clientHeight * 0.3) / strideY) + 1)
    const from = clamp(Math.floor((s.scrollTop - PAD) / strideY))
    const to = clamp(Math.floor((s.scrollTop - PAD + s.clientHeight) / strideY) + 2)
    setVis((v) => (v[0] === from && v[1] === to ? v : [from, to]))
    if (p !== pageRef.current) {
      pageRef.current = p
      setPage(p)
      report(p)
    }
  }, [numPages, strideY, report])

  // 进入滚动模式 / 槽位尺寸变化：回到同一位置
  useLayoutEffect(() => {
    const s = scroller.current
    if (!scroll || !pdf || !s) return
    s.scrollTop = PAD + pageFloat.current * strideY
    syncScroll()
  }, [scroll, pdf, strideY, syncScroll])

  const scrollRaf = useRef(0)
  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), [])
  const onScroll = () => {
    if (scrollRaf.current) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0
      syncScroll()
    })
  }

  // 4. 高亮 + 搜索闪烁标记（与重排模式相同的 flow 范围）
  const marks = useMemo<Mark[]>(() => {
    const m: Mark[] = []
    for (const h of highlights) {
      const r = decodeFlow(h.cfi)
      if (r) m.push({ ...r, id: h.id, color: HIGHLIGHT_COLORS[h.color]?.fill ?? '#e8b94a' })
    }
    const f = decodeFlow(flash)
    if (f) m.push({ ...f, id: 'flash', color: '#c4553a' })
    return m
  }, [highlights, flash])

  const onMap = useCallback((num: number, map: PageMap | null) => {
    if (map) pageMaps.current.set(num, map)
    else pageMaps.current.delete(num)
  }, [])

  // 5. 交互
  const scrollByPx = (dy: number) => scroller.current?.scrollBy({ top: dy, behavior: 'smooth' })
  const screenPx = () => Math.max(60, (scroller.current?.clientHeight ?? 0) - 60)
  const next = useCallback(() => (scroll ? void scrollByPx(screenPx()) : turnTo(pageRef.current + step)), [scroll, page, step, turnTo])
  const prev = useCallback(() => (scroll ? void scrollByPx(-screenPx()) : turnTo(pageRef.current - step)), [scroll, page, step, turnTo])

  /** 当前 DOM 选区 → flow 范围（端点所在页需已与全文对齐） */
  const selectionInfo = (via: SelectionInfo['via'], x?: number, y?: number): SelectionInfo | null => {
    const sel = window.getSelection()
    const doc = cb.current.flowDoc
    if (!sel || sel.isCollapsed || !doc || !host.current?.contains(sel.anchorNode)) return null
    const range = sel.getRangeAt(0)
    const resolve = (node: Node, offset: number, edge: 'start' | 'end') => {
      const pt = pointOf(node, offset, edge)
      const num = Number(pt?.span.closest<HTMLElement>('.textLayer')?.dataset.page)
      const map = pageMaps.current.get(num)
      return pt && map ? offsetAt(map.align, Number(pt.span.dataset.i), pt.k, edge) : null
    }
    const a = resolve(range.startContainer, range.startOffset, 'start')
    const b = resolve(range.endContainer, range.endOffset, 'end')
    if (a == null || b == null || b <= a) return null
    const rect = range.getBoundingClientRect()
    return { range: encodeRange(a, b), text: doc.text.slice(a, b).trim(), x: x ?? rect.left + rect.width / 2, y: y ?? rect.top, via }
  }

  const onMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button, input, select, a')) return
    const el = host.current
    if (!el) return
    const info = selectionInfo('select')
    if (info) return cb.current.onSelect(info)
    // 点击高亮（高亮层不接收事件，按坐标命中）
    const hit = [...el.querySelectorAll<HTMLElement>('[data-hl]')].find((d) => {
      const r = d.getBoundingClientRect()
      return d.dataset.hl !== 'flash' && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
    })
    const h = hit && cb.current.highlights.find((x) => x.id === hit.dataset.hl)
    if (h) return cb.current.onHighlightClick(h, e.clientX, e.clientY)
    cb.current.onSelect(null)
    // 点在文字上（可能是双击选词的第一下）不翻页
    if ((e.target as HTMLElement).closest('.textLayer span')) return
    if (scroll) return cb.current.onCenterTap()
    const rect = el.getBoundingClientRect()
    const rx = (e.clientX - rect.left) / rect.width
    if (rx < 0.25) prev()
    else if (rx > 0.75) next()
    else cb.current.onCenterTap()
  }

  const onContextMenu = (e: React.MouseEvent) => {
    const info = selectionInfo('contextmenu', e.clientX, e.clientY)
    if (!info) return // 没有可标注的选区时保留系统菜单（复制等）
    e.preventDefault()
    cb.current.onSelect(info)
  }

  // 翻页模式：滚轮翻页（节流）；滚动模式交给浏览器原生滚动
  const wheelLock = useRef(0)
  const onWheel = (e: React.WheelEvent) => {
    if (scroll || e.ctrlKey || e.metaKey || e.altKey) return
    const now = Date.now()
    if (now - wheelLock.current < 280 || Math.abs(e.deltaY) < 12) return
    wheelLock.current = now
    if (e.deltaY > 0) next()
    else prev()
  }

  // 补充按键：其余快捷键已由阅读器外壳的 window 监听处理，这里不能重复转发
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
      const act = { Home: () => turnTo(1), End: () => turnTo(numPages) }[e.key]
      if (!act) return
      e.preventDefault()
      act()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [turnTo, numPages])

  useImperativeHandle(
    ref,
    () => ({
      getPosition() {
        if (!pdf) return initialPos.current
        if (scroll) syncScroll()
        return numPages ? `pdf:${pageRef.current}` : initialPos.current
      },
      goTo(target: string) {
        const m = target.match(/^pdf:(\d+)/)
        if (m?.[1]) turnTo(parseInt(m[1], 10))
      },
      next,
      prev,
      scrollLines: (dir) => (scroll ? void scrollByPx(dir * 80) : dir > 0 ? next() : prev()),
      clearSelection: () => window.getSelection()?.removeAllRanges(),
      // 以下三项由 PdfReader 基于重排文本代理
      async search(): Promise<SearchHit[]> {
        return []
      },
      async extractChapters() {
        return []
      },
      async currentChapter() {
        return null
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turnTo, next, prev, scroll, syncScroll, numPages, pdf],
  )

  const pagesInView: number[] = []
  for (let n = vis[0]; n <= Math.min(vis[1], numPages); n++) pagesInView.push(n)

  return (
    <div
      ref={host}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden transition-colors select-none"
      style={{ background: c.bg, color: c.fg }}
      onMouseUp={onMouseUp}
      onContextMenu={onContextMenu}
      onWheel={onWheel}
    >
      {!pdf && !loadError && (
        <div className="absolute inset-0 z-10 flex items-center overflow-auto bg-inherit">
          <LoadingState label={slow ? 'PDF 加载时间较长，可继续等待或重试…' : '正在打开 PDF 并恢复页码…'} onRetry={slow ? retryDocument : undefined} />
        </div>
      )}

      {loadError && (
        <div className="absolute inset-0 z-10 grid place-items-center px-8 text-center text-sm text-danger">
          <LoadingState label="" error={`无法打开此 PDF：${loadError}`} onRetry={retryDocument} />
        </div>
      )}

      {pdf && scroll && (
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" style={{ overflowAnchor: 'none' }} onScroll={onScroll}>
          <div className="relative mx-auto" style={{ width: slotW, height: PAD * 2 + numPages * strideY - GAP_Y }}>
            {pagesInView.map((n) => (
              <div key={n} className="absolute left-0 flex justify-center" style={{ top: PAD + (n - 1) * strideY, width: slotW, height: slotH }}>
                <PdfPageView pdf={pdf} num={n} maxW={slotW} maxH={slotH} flowDoc={flowDoc} marks={marks} onMap={onMap} />
              </div>
            ))}
          </div>
        </div>
      )}

      {pdf && !scroll && (
        <div className="relative flex min-h-0 flex-1 items-center justify-center gap-6 p-4">
          {/* 按槽位作 key：翻页时复用画布，避免整页闪白 */}
          {shown.map((n, slot) => (
            <PdfPageView key={slot} pdf={pdf} num={n} maxW={pageW} maxH={availH} flowDoc={flowDoc} marks={marks} onMap={onMap} />
          ))}
        </div>
      )}

      {/* 底部信息条 */}
      {pdf && numPages > 0 && (
        <div className="pointer-events-none absolute right-0 bottom-3 left-0 flex items-center justify-center gap-3 font-mono text-xs text-ink-2">
          <span>
            {shown.length > 1 ? `${page}–${page + 1}` : page} / {numPages}
          </span>
          <span className="rounded bg-ink/[0.06] px-1.5 py-0.5 text-[9px]">
            {props.isScanned ? '扫描版·原版阅读' : '原版页面'}
          </span>
        </div>
      )}
    </div>
  )
})

export default PdfPageReader
