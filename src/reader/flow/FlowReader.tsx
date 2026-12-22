/**
 * 流式阅读引擎（TXT / PDF 重排），两种阅读方式：
 * - 滚动（默认）：纵向连续滚动。同时渲染「上一章 + 当前章 + 下一章」，滚到哪章窗口就跟到哪章，
 *   换窗口时以首个可见段落为锚点保持画面不跳；位置取视口顶部第一个字。
 * - 翻页：正文容器固定高度 + CSS 多栏，溢出的栏向右排布；翻页 = 横向滚动一个"页宽 + 栏距"。单/双栏只是栏宽不同。
 * 所有定位都基于字符偏移，所以调字号/栏数/窗口大小/阅读方式后回到同一个字。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FONT_STACKS, readingPadding, THEME_COLORS } from '../layoutPrefs'
import { HIGHLIGHT_COLORS, type EngineProps, type ReaderHandle } from '../types'
import { chapterIndexFor, decodeFlow, encodeOffset, encodeRange, flowChapters, searchFlow, segmentParagraph, type FlowDoc, type Mark } from './flowDoc'
import { caretAt, offsetFromDom, rangeAtOffset } from './dom'
import { loadFlowDoc } from './loadFlowDoc'
import LoadingState from '@/components/LoadingState'

const GAP = 64 // 栏距 px
/** 滚动模式下位置上报的最小间隔（上报会让外壳重渲染） */
const REPORT_MS = 200

interface Props extends EngineProps {
  format: 'txt' | 'pdf'
  /** 加载失败（如扫描版 PDF 无文字层）时通知外层，由外层决定回退方式 */
  onLoadError?: (e: unknown) => void
}

const FlowReader = forwardRef<ReaderHandle, Props>(function FlowReader(props, ref) {
  const { bookId, filePath, format, prefs, highlights, flash } = props
  const scroll = prefs.readMode === 'scroll'
  const [doc, setDoc] = useState<FlowDoc | null>(null)
  const [loadMsg, setLoadMsg] = useState('正在打开…')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [chapter, setChapter] = useState(0)
  const [page, setPage] = useState(0)
  const pageRef = useRef(0)
  const [pageCount, setPageCount] = useState(1)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [relayout, setRelayout] = useState(0) // 同章内跳转 / 切换阅读方式时强制重新定位
  const [lightbox, setLightbox] = useState<string | null>(null)

  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox])

  const frame = useRef<HTMLDivElement>(null)
  const article = useRef<HTMLElement>(null)
  /** 当前阅读位置（全文偏移）——重排时据此复位 */
  const cur = useRef(decodeFlow(props.initialPos)?.start ?? 0)
  /** Layout-generated scroll events must not replace an explicit target before the user moves. */
  const lockedOffset = useRef<number | null>(cur.current)
  const releasePosition = () => { lockedOffset.current = null }
  /** 待跳转：数字 = 偏移；'last' = 本章最后一页（仅翻页模式） */
  const pending = useRef<number | 'last' | null>(cur.current)
  /** 滚动模式的画面锚点：视口顶部第一个段落的起始偏移及其相对视口顶部的位置 */
  const anchor = useRef<{ s: number; top: number } | null>(null)
  // 回调放进 ref，避免作为依赖触发重排
  const cb = useRef(props)
  cb.current = props

  // ---- 加载 ----
  useEffect(() => {
    let alive = true
    setLoadError(null)
    setLoadMsg('正在打开…')
    loadFlowDoc(bookId, format, filePath, (d, t) => alive && setLoadMsg(`正在重排 ${Math.round(d / t * 100)}%`))
      .then((d) => {
        if (!alive) return
        setChapter(chapterIndexFor(d, cur.current))
        setDoc(d)
        cb.current.onToc(d.chapters.map((c) => ({ label: c.title, target: encodeOffset(c.start), depth: 0 })))
      })
      .catch((e) => {
        if (!alive) return
        setLoadError(`无法打开：${e instanceof Error ? e.message : e}`)
        cb.current.onLoadError?.(e)
      })
    return () => {
      alive = false
    }
  }, [bookId, format, filePath, loadAttempt])

  // ---- 尺寸 ----
  useEffect(() => {
    const el = frame.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e!.contentRect.width), h: Math.floor(e!.contentRect.height) }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 切换阅读方式：回到同一个字（布局阶段处理，下面两个定位 effect 在同一轮内消费 pending，避免先闪到顶部）
  const modeRef = useRef(prefs.readMode)
  useLayoutEffect(() => {
    if (modeRef.current === prefs.readMode) return
    modeRef.current = prefs.readMode
    pending.current = cur.current
    anchor.current = null
    if (doc) setChapter(chapterIndexFor(doc, cur.current))
    setRelayout((n) => n + 1)
  }, [prefs.readMode, doc])

  const cols = !scroll && prefs.columns === 2 && size.w >= 720 ? 2 : 1
  const colW = Math.max(200, (size.w - (cols - 1) * GAP) / cols)
  const stride = size.w + GAP
  const lineH = prefs.fontSize * prefs.lineHeight

  // 排版或窗口变化按字符复位；章节窗口换入换出仍用段落锚点保持画面。
  const geometry = [size.w, size.h, prefs.fontSize, prefs.lineHeight, prefs.lineWidth, prefs.fontFamily, prefs.margin, cols].join(':')
  const previousGeometry = useRef(geometry)
  useLayoutEffect(() => {
    if (previousGeometry.current === geometry) return
    previousGeometry.current = geometry
    if (pending.current === null) pending.current = cur.current
    anchor.current = null
  }, [geometry])

  const refreshLayout = useCallback(() => {
    if (pending.current === null) pending.current = cur.current
    anchor.current = null
    setRelayout((n) => n + 1)
  }, [])
  useEffect(() => {
    document.fonts?.addEventListener('loadingdone', refreshLayout)
    return () => document.fonts?.removeEventListener('loadingdone', refreshLayout)
  }, [refreshLayout])

  /** 渲染的章节窗口：滚动模式前后各多渲染一章，章与章无缝衔接 */
  const lo = scroll ? Math.max(0, chapter - 1) : chapter
  const hi = scroll && doc ? Math.min(doc.chapters.length - 1, chapter + 1) : chapter

  /** 偏移 → 页号（以文章左边为原点，滚动无关） */
  const pageForOffset = useCallback(
    (o: number) => {
      const a = article.current
      const r = a && rangeAtOffset(a, o)
      if (!a || !r || !stride) return 0
      const rect = r.getBoundingClientRect()
      return Math.max(0, Math.floor((rect.left - a.getBoundingClientRect().left + 1) / stride))
    },
    [stride],
  )

  /** 当前页第一个可见字符的偏移 */
  const offsetOfPage = useCallback(
    (p: number): number | null => {
      const a = article.current
      if (!a) return null
      const base = a.getBoundingClientRect().left
      const lo = p * stride - 1
      const hi = lo + size.w
      for (const el of a.querySelectorAll<HTMLElement>('[data-s]')) {
        const rects = [...el.getClientRects()]
        const idx = rects.findIndex((r) => r.left - base >= lo && r.left - base < hi)
        if (idx === -1) continue
        if (idx === 0) return Number(el.dataset.s)
        const r = rects[idx]!
        const c = caretAt(r.left + 2, r.top + r.height / 2)
        return (c && offsetFromDom(c.node, c.offset)) ?? Number(el.dataset.s)
      }
      return null
    },
    [stride, size.w],
  )

  const report = useCallback(
    (o: number) => {
      if (!doc) return
      cb.current.onRelocate({
        pos: encodeOffset(o),
        progress: doc.text.length ? o / doc.text.length : 0,
        chapter: doc.chapters[chapterIndexFor(doc, o)]?.title ?? '',
        chapterTarget: encodeOffset(doc.chapters[chapterIndexFor(doc, o)]?.start ?? 0),
      })
    },
    [doc],
  )

  // ---- 翻页模式：排版/章节变化后重新计算页数并复位到目标偏移 ----
  useLayoutEffect(() => {
    const f = frame.current
    if (scroll || !doc || !f || !size.w) return
    f.scrollTop = 0
    const count = Math.max(1, Math.round((f.scrollWidth + GAP) / stride))
    setPageCount(count)
    const t = pending.current ?? cur.current
    pending.current = null
    const p = t === 'last' ? count - 1 : Math.min(count - 1, pageForOffset(t))
    pageRef.current = p
    setPage(p)
    f.scrollLeft = p * stride
    const o = t === 'last' ? (offsetOfPage(p) ?? doc.chapters[chapter]!.start) : t
    cur.current = o
    report(o)
  }, [scroll, doc, chapter, geometry, stride, colW, relayout, pageForOffset, offsetOfPage, report])

  // ---- 滚动模式 ----

  /** 视口顶部第一个可见的字：返回其偏移，以及所在段落作为锚点 */
  const visibleTop = useCallback((): { o: number; s: number; top: number } | null => {
    const f = frame.current
    const a = article.current
    if (!f || !a) return null
    const base = f.getBoundingClientRect().top
    const els = a.querySelectorAll<HTMLElement>('[data-s]')
    let l = 0
    let h = els.length - 1
    let ans = -1
    while (l <= h) {
      const mid = (l + h) >> 1
      if (els[mid]!.getBoundingClientRect().bottom > base + 1) {
        ans = mid
        h = mid - 1
      } else l = mid + 1
    }
    if (ans < 0) return null
    const el = els[ans]!
    const r = el.getBoundingClientRect()
    const s = Number(el.dataset.s)
    let o = s
    if (r.top < base) {
      // 段落跨过视口顶部：取顶部那一行的第一个字
      const c = caretAt(a.getBoundingClientRect().left + 2, base + Math.min(lineH / 2, r.bottom - base - 1))
      const x = c && el.contains(c.node) ? offsetFromDom(c.node, c.offset) : null
      if (x != null) o = x
    }
    return { o, s, top: r.top - base }
  }, [lineH])

  // 窗口/排版变化后：先处理跳转，否则按锚点还原画面
  useLayoutEffect(() => {
    const f = frame.current
    const a = article.current
    if (!scroll || !doc || !f || !a || !size.w) return
    const base = f.getBoundingClientRect().top
    const t = pending.current
    pending.current = null
    if (typeof t === 'number') {
      lockedOffset.current = t
      const r = rangeAtOffset(a, t)
      if (t === 0) f.scrollTop = 0
      else if (r) {
        const isHeading = r.startContainer.parentElement?.closest('h2')
        f.scrollTop += r.getBoundingClientRect().top - base - (isHeading ? 36 : 8)
      }
      cur.current = t
      report(t)
    } else if (anchor.current) {
      const el = a.querySelector<HTMLElement>(`[data-s="${anchor.current.s}"]`)
      if (el) f.scrollTop += el.getBoundingClientRect().top - base - anchor.current.top
    }
    const v = visibleTop()
    if (v) anchor.current = { s: v.s, top: v.top }
  }, [scroll, doc, lo, hi, geometry, relayout, report, visibleTop])

  const scrollRaf = useRef(0)
  const lastTop = useRef(0)
  const lastReport = useRef(0)
  const reportTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => (cancelAnimationFrame(scrollRaf.current), clearTimeout(reportTimer.current)), [])

  const onScroll = () => {
    if (!scroll || scrollRaf.current || pending.current !== null || lockedOffset.current !== null) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0
      if (lockedOffset.current !== null) return
      const f = frame.current
      const v = visibleTop()
      if (!f || !doc || !v) return
      anchor.current = { s: v.s, top: v.top }
      cur.current = v.o
      const down = f.scrollTop >= lastTop.current
      lastTop.current = f.scrollTop
      // 窗口跟随：视口顶部所在章为中心；快到窗口底/顶（短章节）时朝滚动方向提前扩展
      let c = chapterIndexFor(doc, v.o)
      if (down && hi < doc.chapters.length - 1 && f.scrollHeight - f.scrollTop - f.clientHeight < f.clientHeight) c = Math.max(c, hi)
      if (!down && lo > 0 && f.scrollTop < f.clientHeight) c = Math.min(c, lo)
      if (c !== chapter) setChapter(c)
      // 节流上报位置
      const now = Date.now()
      clearTimeout(reportTimer.current)
      if (now - lastReport.current >= REPORT_MS) {
        lastReport.current = now
        report(v.o)
      } else reportTimer.current = setTimeout(() => ((lastReport.current = Date.now()), report(cur.current)), REPORT_MS)
    })
  }

  const scrollByPx = (dy: number) => {
    releasePosition()
    frame.current?.scrollBy({ top: dy, behavior: 'smooth' })
  }
  const screen = () => Math.max(lineH, (frame.current?.clientHeight ?? 0) - lineH * 2)

  /** 用户翻页（翻页模式） */
  const turnTo = useCallback(
    (p: number) => {
      if (!doc || pending.current !== null) return
      if (p < 0) {
        if (chapter > 0) {
          pending.current = 'last'
          setChapter(chapter - 1)
        }
        return
      }
      if (p >= pageCount) {
        if (chapter < doc.chapters.length - 1) {
          pending.current = doc.chapters[chapter + 1]!.start
          setChapter(chapter + 1)
        }
        return
      }
      pageRef.current = p
      setPage(p)
      if (frame.current) frame.current.scrollLeft = p * stride
      const o = offsetOfPage(p)
      if (o != null) {
        cur.current = o
        report(o)
      }
    },
    [doc, chapter, pageCount, stride, offsetOfPage, report],
  )

  const goTo = useCallback(
    (target: string) => {
      const d = decodeFlow(target)
      if (!doc || !d) return
      const offset = Math.max(0, Math.min(doc.text.length, d.start))
      const c = chapterIndexFor(doc, offset)
      pending.current = offset
      lockedOffset.current = offset
      anchor.current = null
      setChapter(c)
      setRelayout((n) => n + 1)
    },
    [doc, chapter],
  )

  useImperativeHandle(
    ref,
    () => ({
      getPosition: () => encodeOffset(typeof pending.current === 'number' ? pending.current : scroll ? lockedOffset.current ?? visibleTop()?.o ?? cur.current : cur.current),
      goTo,
      next: () => (scroll ? scrollByPx(screen()) : turnTo(pageRef.current + 1)),
      prev: () => (scroll ? scrollByPx(-screen()) : turnTo(pageRef.current - 1)),
      scrollLines: (dir) => (scroll ? scrollByPx(dir * lineH * 3) : turnTo(pageRef.current + dir)),
      clearSelection: () => window.getSelection()?.removeAllRanges(),
      async search(q) {
        if (!doc) return []
        return searchFlow(doc, q).map((h) => ({ target: encodeRange(h.start, h.end), chapter: doc.chapters[h.chapter]?.title ?? '', excerpt: h.excerpt }))
      },
      async extractChapters() {
        return doc ? flowChapters(doc) : []
      },
      async currentChapter() {
        const c = doc?.chapters[chapterIndexFor(doc, cur.current)]
        return c && doc ? { title: c.title, text: doc.text.slice(c.start, c.end) } : null
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [goTo, turnTo, page, doc, scroll, lineH, visibleTop],
  )

  // ---- 高亮 + 搜索闪烁标记 ----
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

  // 段落节点只在内容/标注变化时重建：滚动上报位置引起的外壳重渲染不会重新对比上千个段落
  const paras = useMemo(() => {
    if (!doc || !doc.chapters[lo] || !doc.chapters[hi]) return null
    return doc.paras.slice(doc.chapters[lo]!.p0, doc.chapters[hi]!.p1).map((p, idx) => {
      const pText = doc.text.slice(p.start, p.end)
      const isDivider = /^[\s*—\-_=·•]{3,}$/.test(pText.trim())
      const isSignature = /^(?:——|——\s*|--\s*)/.test(pText.trim()) || (pText.length < 24 && /^(?:二[〇一二三四五六七八九0-9]{3}年|19\d{2}|20\d{2})/.test(pText.trim()))
      const isCjk = /[\u4e00-\u9fa5\u3040-\u30ff]/.test(pText)

      if (p.image) {
        return (
          <figure
            key={`${p.start}_${idx}`}
            data-s={p.start}
            className="my-6 flex flex-col items-center justify-center [break-inside:avoid] select-none"
          >
            <div className="group relative max-w-full overflow-hidden rounded-lg border border-line bg-ink/10 shadow-sm transition hover:shadow-md">
              <img
                src={p.image.src}
                alt={p.image.alt || '书籍插图'}
                loading="lazy"
                decoding="async"
                onLoad={refreshLayout}
                onClick={() => setLightbox(p.image!.src)}
                className="max-h-[65vh] max-w-full cursor-zoom-in object-contain transition duration-200 group-hover:scale-[1.01]"
              />
              <span className="pointer-events-none absolute right-2 bottom-2 rounded bg-canvas/75 px-1.5 py-0.5 font-mono text-[10px] text-ink-2 opacity-0 backdrop-blur transition group-hover:opacity-100">
                点击放大 🔍
              </span>
            </div>
            {pText && (
              <figcaption className="mt-2 text-center text-xs text-ink-2 font-serif italic">
                {pText}
              </figcaption>
            )}
          </figure>
        )
      }

      // PDF 每十页自动分节，旧缓存可能把整段正文也标成了标题。
      const heading = p.heading && (format !== 'pdf' || (pText.length <= 48 && !/[。！？.!?]$/.test(pText.trim())))
      const Block = heading ? 'h2' : 'p'
      let paraClass: string
      if (heading) {
        paraClass = 'indent-0 mt-[2.4em] mb-[1.2em] first:mt-0 text-center text-balance font-semibold text-[1.45em] leading-[1.45] tracking-wide [break-after:avoid] select-text'
      } else if (isDivider) {
        paraClass = 'indent-0 my-[1.2em] text-center tracking-[0.5em] text-ink-2/60 font-mono select-text'
      } else if (isSignature) {
        paraClass = 'indent-0 mb-[0.6em] text-right pr-4 text-ink-2 font-serif text-[0.95em] select-text'
      } else {
        paraClass = isCjk ? 'mb-[0.7em] indent-[2em] select-text' : 'mb-[0.7em] indent-[1.5em] select-text'
      }

      return (
        <Block
          key={`${p.start}_${idx}`}
          data-s={p.start}
          className={paraClass}
        >
          {segmentParagraph(p.start, p.end, marks).map((s) => {
            const t = doc.text.slice(s.from, s.to)
            const m = s.marks[s.marks.length - 1]
            if (!m) return t
            const isFlash = m.id === 'flash'
            return (
              <span
                key={s.from}
                data-hl={m.id}
                className={isFlash ? 'animate-pulse rounded-sm' : 'cursor-pointer rounded-sm'}
                style={{ background: `${m.color}${isFlash ? '88' : '55'}`, boxShadow: isFlash ? `0 0 0 2px ${m.color}` : undefined }}
              >
                {t}
              </span>
            )
          })}
        </Block>
      )
    })
  }, [doc, lo, hi, marks, refreshLayout, format])

  // ---- 交互 ----
  const selectionInfo = (via: 'select' | 'contextmenu', x?: number, y?: number) => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !article.current?.contains(sel.anchorNode)) return null
    const range = sel.getRangeAt(0)
    const a = offsetFromDom(range.startContainer, range.startOffset)
    const b = offsetFromDom(range.endContainer, range.endOffset)
    if (a == null || b == null || b <= a) return null
    const rect = range.getBoundingClientRect()
    return { range: encodeRange(a, b), text: sel.toString().trim(), x: x ?? rect.left + rect.width / 2, y: y ?? rect.top, via }
  }

  const onMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button, input, select, a')) return
    const info = selectionInfo('select')
    if (info) return cb.current.onSelect(info)
    // 点击高亮
    const hl = (e.target as HTMLElement).closest<HTMLElement>('[data-hl]')?.dataset.hl
    const h = hl && hl !== 'flash' ? highlights.find((x) => x.id === hl) : undefined
    if (h) return cb.current.onHighlightClick(h, e.clientX, e.clientY)
    cb.current.onSelect(null)
    if (scroll) return cb.current.onCenterTap()
    // 翻页模式无选区的点击：左 25% 上一页 / 右 25% 下一页 / 中间召唤工具条
    const fr = frame.current!.getBoundingClientRect()
    const rx = (e.clientX - fr.left) / fr.width
    if (rx < 0.25) turnTo(pageRef.current - 1)
    else if (rx > 0.75) turnTo(pageRef.current + 1)
    else cb.current.onCenterTap()
  }

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    cb.current.onSelect(selectionInfo('contextmenu', e.clientX, e.clientY))
  }

  // 翻页模式：滚轮翻页（节流）；滚动模式交给浏览器原生滚动
  const wheelLock = useRef(0)
  const onWheel = (e: React.WheelEvent) => {
    if (scroll || e.ctrlKey || e.metaKey || e.altKey) return
    const now = Date.now()
    if (now - wheelLock.current < 280 || Math.abs(e.deltaY) < 12) return
    wheelLock.current = now
    turnTo(pageRef.current + (e.deltaY > 0 ? 1 : -1))
  }

  const c = THEME_COLORS[prefs.theme]

  return (
    <div
      className="relative min-h-0 flex-1 transition-colors"
      style={{ background: c.bg, color: c.fg, padding: readingPadding(prefs) }}
    >
      <div
        ref={frame}
        className={scroll ? 'h-full w-full overflow-x-hidden overflow-y-auto' : 'h-full w-full overflow-hidden'}
        style={scroll ? { overflowAnchor: 'none' } : undefined}
        onMouseUp={onMouseUp}
        onContextMenu={onContextMenu}
        onWheel={onWheel}
        onWheelCapture={(e) => { if (!e.ctrlKey && !e.metaKey) releasePosition() }}
        onPointerDown={releasePosition}
        onTouchStart={releasePosition}
        onKeyDownCapture={(e) => { if (['Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) releasePosition() }}
        onScroll={onScroll}
      >
        {doc && paras ? (
          <article
            ref={article}
            className={scroll ? 'mx-auto py-10 select-text' : 'h-full select-text'}
            style={{
              ...(scroll ? { maxWidth: `${prefs.lineWidth}em` } : { width: size.w || '100%', columnWidth: colW, columnGap: GAP, columnFill: 'auto' as const }),
              fontSize: prefs.fontSize,
              lineHeight: prefs.lineHeight,
              fontFamily: FONT_STACKS[prefs.fontFamily],
              textAlign: 'justify',
              lineBreak: 'strict',
              wordBreak: 'break-word',
              overflowWrap: 'break-word',
              orphans: 2,
              widows: 2,
            }}
          >
            {paras}
            {scroll && hi === doc.chapters.length - 1 && <p className="pt-16 pb-8 text-center font-mono text-[11px] tracking-[0.3em] opacity-40">— 全书完 —</p>}
          </article>
        ) : (
          <div className="flex h-full items-center"><LoadingState label={loadMsg} error={loadError} onRetry={loadError ? () => setLoadAttempt((n) => n + 1) : undefined} /></div>
        )}
      </div>
      {doc && !scroll && (
        <div className="pointer-events-none absolute right-0 bottom-2 left-0 text-center font-mono text-[10px] tracking-[0.15em] opacity-40">
          {page + 1} / {pageCount}
        </div>
      )}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/80 backdrop-blur-md p-4 animate-in fade-in duration-150"
          onClick={() => setLightbox(null)}
        >
          <img
            src={lightbox}
            alt="插图大图"
            className="max-h-[92vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
          />
          <button
            onClick={() => setLightbox(null)}
            className="absolute top-4 right-4 rounded-full bg-ink/[0.1] text-ink hover:bg-ink/10 transition text-sm leading-none h-8 w-8 flex items-center justify-center"
            title="关闭大图 (Esc)"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  )
})

export default FlowReader
