/**
 * EPUB 阅读引擎：epub.js 渲染，两种阅读方式：
 * - 滚动（默认）：flow 'scrolled' + continuous 管理器，章节首尾相接纵向连续滚动，滚轮原生滚动
 * - 翻页：flow 'paginated'；双栏 spread always/none（窗口窄于 720px 自动单栏）
 * 切换阅读方式需要换 epub.js 的视图管理器，因此重建渲染并回到同一 CFI。
 * - 位置：CFI；排版改变后 display(同一 CFI)，语义位置不变
 * - 高亮：rendition.annotations，按 props 差量同步
 * - 选区/右键/点击/按键：从 iframe 内转发给阅读器外壳
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import ePub, { type Book, type Contents, type Rendition } from 'epubjs'
import type { HighlightRow } from '@/db/annotations'
import { readFile } from '@/storage/fileStore'
import { FONT_STACKS, readingPadding, THEME_COLORS, type LayoutPrefs } from '../layoutPrefs'
import { scrollDirection } from '../scrollDir'
import { HIGHLIGHT_COLORS, type EngineProps, type ReaderHandle, type SearchHit, type TocItem } from '../types'
import { createNavigationQueue } from '../navigation'
import { chapterForHref, chapterItemForHref, flattenToc } from './epubToc'
import { pointCfi, visibleCfi } from './readingAnchor'
import LoadingState from '@/components/LoadingState'

/** 注入 iframe 的网页字体（父页面的 @import 不会进入 iframe） */
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;600&family=Noto+Sans+SC:wght@400;600&display=swap'

/**
 * 滚动模式下正文块在 iframe 内水平居中（与 TXT / PDF 的居中限宽保持一致）。
 * 不能用 themes.override('margin')：epub.js 每次 resize / 重排都会把 body 的 margin 重置为 0（非 !important），
 * 覆盖掉居中设置，于是关闭目录导致宽度变化后正文就"左移"了。这里用样式表 !important 兜底。
 */
const SCROLL_CENTER_CSS = `
body {
  margin-left: auto !important;
  margin-right: auto !important;
  /* 外层已提供页边距，去掉 epub.js 按窗口宽度追加的左右留白。 */
  padding-inline: 0 !important;
}
`

/**
 * 注入 iframe 的媒体与排版防破坏保护样式：
 * 1. 图片、图表、SVG 强制自适应并禁止跨栏截断（break-inside: avoid）
 * 2. 标题层级比例保护与防孤行（break-after: avoid）
 * 3. 代码块、表格水平滚动与防跨栏截断
 * 4. 引用块与边框质感保持
 */
const READER_PROTECT_CSS = `
/* --- 媒体与插图防截断保护 --- */
img, svg, picture, video, figure {
  max-width: 100% !important;
  height: auto !important;
  object-fit: contain !important;
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  -webkit-column-break-inside: avoid !important;
  box-sizing: border-box !important;
}

figure {
  margin: 1.2em auto !important;
  text-align: center !important;
}

figcaption {
  font-size: 0.85em !important;
  opacity: 0.75 !important;
  margin-top: 0.5em !important;
  text-align: center !important;
}

/* --- 标题层级比例与防孤行 --- */
h1, h2, h3, h4, h5, h6 {
  break-after: avoid !important;
  page-break-after: avoid !important;
  -webkit-column-break-after: avoid !important;
  font-weight: 600 !important;
  margin-top: 1.4em !important;
  margin-bottom: 0.6em !important;
  text-wrap: balance !important;
}
h1 { font-size: 1.65em !important; line-height: 1.25 !important; }
h2 { font-size: 1.4em !important; line-height: 1.3 !important; }
h3 { font-size: 1.2em !important; line-height: 1.35 !important; }
h4, h5, h6 { font-size: 1.1em !important; line-height: 1.4 !important; }

/* --- 表格与代码块防截断 --- */
table {
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  -webkit-column-break-inside: avoid !important;
  max-width: 100% !important;
  margin: 1.2em auto !important;
  border-collapse: collapse !important;
}

pre, code {
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  -webkit-column-break-inside: avoid !important;
}

pre {
  max-width: 100% !important;
  overflow-x: auto !important;
  white-space: pre-wrap !important;
  word-break: break-word !important;
  padding: 0.75em 1em !important;
  border-radius: 6px !important;
  background-color: rgba(128, 128, 128, 0.08) !important;
  line-height: 1.5 !important;
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace !important;
  font-size: 0.9em !important;
}

/* --- 引用块 --- */
blockquote {
  border-left: 3px solid currentColor !important;
  padding-left: 1em !important;
  margin-left: 0 !important;
  margin-right: 0 !important;
  opacity: 0.88 !important;
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  -webkit-column-break-inside: avoid !important;
}

/* --- 段落换行与孤行控制 --- */
p {
  line-height: var(--zy-line-height) !important;
  line-break: strict;
  orphans: 2;
  widows: 2;
  word-break: break-word;
  overflow-wrap: break-word;
}
`

/**
 * 图片：懒加载，并按 width / height 属性预留宽高比。
 * - 章节的渲染要等 iframe 的 load 事件，而 load 会等所有图片；远程图片慢时整章都会被拖住。懒加载后章节先出来，图片随后补上。
 * - 图片晚到时若没有预留版面，上方章节会突然变高，把正在看的位置推走（跳转后"跑偏"的原因之一）。
 */
function reserveImages(doc: Document) {
  for (const img of doc.querySelectorAll('img')) {
    img.loading = 'lazy'
    img.decoding = 'async'
    const w = Number(img.getAttribute('width'))
    const h = Number(img.getAttribute('height'))
    if (w > 0 && h > 0) img.style.aspectRatio = `${w} / ${h}`
  }
}

function applyPrefs(r: Rendition, p: LayoutPrefs) {
  const c = THEME_COLORS[p.theme]
  r.themes.override('color', c.fg, true)
  r.themes.override('background', c.bg, true)
  r.themes.override('font-size', `${p.fontSize}px`, true)
  r.themes.override('line-height', String(p.lineHeight), true)
  r.themes.override('--zy-line-height', String(p.lineHeight), true)
  r.themes.override('font-family', FONT_STACKS[p.fontFamily], true)
  if (p.readMode === 'scroll') {
    // 宽窗口下限制行长（居中见 SCROLL_CENTER_CSS）
    r.themes.override('max-width', `${p.lineWidth}em`, true)
  } else {
    // 翻页模式下清除滚动模式的限制，避免破坏分栏与宽度
    ;(r.themes as unknown as { removeOverride(name: string): void }).removeOverride('max-width')
  }
}

type Loc = { start: { cfi: string; href: string } }

/** epub.js 的 Section 类型声明不完整，这里只声明用到的成员 */
type SpineItem = {
  href: string
  document: Document
  load: (l: unknown) => Promise<unknown>
  find: (q: string) => { cfi: string; excerpt: string }[]
  cfiFromRange: (r: Range) => string
  unload: () => void
}
const spineItems = (b: Book) => (b.spine as unknown as { spineItems: SpineItem[] }).spineItems
const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, dd, dt'

/** epub.js 内部视图（类型未导出，只声明用到的成员） */
type EpubView = { section?: { index: number }; displayed?: boolean; iframe?: HTMLIFrameElement; locationOf?: (t: string) => { top: number } }
type EpubManager = {
  container?: HTMLElement
  views?: { find: (s: unknown) => EpubView | undefined }
  /** 上方章节变高时的位置补偿（连续滚动）；跳转等待期间关闭，由对齐步骤统一定位 */
  counter?: (bounds: unknown) => void
}
const managerOf = (r: Rendition) => (r as unknown as { manager?: EpubManager }).manager
/** 目标章节已渲染完成时的视图；尚未渲染返回 undefined */
const renderedView = (r: Rendition, section: unknown): EpubView | undefined => managerOf(r)?.views?.find(section)
const spineGet = (b: Book, target: string): unknown => (b.spine as unknown as { get: (t: string) => unknown }).get(target)
/** 目标在章节内的纵向位置（相对 iframe 视口）；章节未就绪时按章节顶部处理 */
const locationTop = (view: EpubView, target: string): number => {
  try {
    return view.locationOf?.(target)?.top ?? 0
  } catch {
    return 0
  }
}

/** 滚动容器末尾留出一屏的空白：靠近全书末尾的章节也能被对齐到视口顶部（否则会被滚动上限卡住） */
const padTail = (c: HTMLElement | null | undefined, h: number) => {
  if (c) c.style.paddingBottom = `${h}px`
}

/** 跳转后保持目标位置的时长：版面连续这么久不再变动即视为稳定；最长不超过 SETTLE_MAX_MS */
const SETTLE_MS = 1200
const SETTLE_MAX_MS = 10000
/** 用户主动滚动的输入：出现时立即停止保持，把控制权还给用户 */
const USER_INPUT = ['wheel', 'touchstart', 'mousedown'] as const

const EpubReader = forwardRef<ReaderHandle, EngineProps>(function EpubReader(props, ref) {
  const { prefs, highlights, flash } = props
  const host = useRef<HTMLDivElement>(null)
  const rendition = useRef<Rendition | null>(null)
  const book = useRef<Book | null>(null)
  const toc = useRef<TocItem[]>([])
  const applied = useRef(new Map<string, string>()) // cfi → `${id}:${color}`
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reload, setReload] = useState(0)
  const [navBusy, setNavBusy] = useState(false)
  const [navError, setNavError] = useState<{ message: string; retry: () => void } | null>(null)
  const [slow, setSlow] = useState(false)
  const ready = useRef(false)
  const navigationFailed = useRef(false)
  // Keep the semantic target across page rounding and layout changes, until the user moves.
  const anchor = useRef(pointCfi(props.initialPos))
  useEffect(() => {
    setSlow(false)
    if (status !== 'loading' && !navBusy) return
    const timeout = setTimeout(() => setSlow(true), 12000)
    return () => clearTimeout(timeout)
  }, [status, navBusy, reload])
  const cb = useRef(props)
  cb.current = props
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const scroll = prefs.readMode === 'scroll'
  /** 最近位置：切换阅读方式重建渲染后回到这里 */
  const lastCfi = useRef(props.initialPos)
  /** 当前的跳转保持任务（滚动模式）；存在时由它负责定位，其他重排不再抢位置 */
  const hold = useRef<{ stop: () => void } | null>(null)
  const holding = useRef(false)
  const navSeq = useRef(0)
  const navigation = useRef(createNavigationQueue())
  /** 尚未完成的跳转数：期间的位置恢复（排版、尺寸变化）不能把位置拉回旧的 CFI */
  const navPending = useRef(0)

  // 滚动方向：epub.js 的阅读进度按位置刻度更新，小幅滚动时不变，所以直接监听滚动容器。
  // 滚动位置会被 epub.js 在布局时短暂拉回，因此每隔一小段时间采样一次，只有累计位移超过阈值才算方向。
  const scrollBase = useRef<number | null>(null)
  useEffect(() => {
    if (status !== 'ready') return
    const c = host.current?.querySelector<HTMLElement>('.epub-container')
    scrollBase.current = c ? c.scrollTop : null // 渲染完成时的位置（恢复上次位置）不算方向
  }, [status])
  useEffect(() => {
    const el = host.current
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const sample = (t: HTMLElement) => {
      timer = undefined
      const top = t.scrollTop
      if (scrollBase.current === null) {
        scrollBase.current = top
        return
      }
      const dir = scrollDirection(scrollBase.current, top)
      if (dir) {
        scrollBase.current = top
        cb.current.onScrollDir?.(dir)
      }
    }
    const onScroll = (e: Event) => {
      const t = e.target
      // 跳转保持期间的位置变化是程序造成的，不算用户的滚动方向
      if (holding.current || !(t instanceof HTMLElement) || timer !== undefined) return
      timer = setTimeout(() => sample(t), 150)
    }
    el.addEventListener('scroll', onScroll, { capture: true, passive: true })
    el.addEventListener('wheel', userNavigation, { passive: true })
    el.addEventListener('touchstart', userNavigation, { passive: true })
    el.addEventListener('pointerdown', userNavigation, { passive: true })
    return () => {
      clearTimeout(timer)
      el.removeEventListener('scroll', onScroll, { capture: true })
      el.removeEventListener('wheel', userNavigation)
      el.removeEventListener('touchstart', userNavigation)
      el.removeEventListener('pointerdown', userNavigation)
    }
  }, [])

  const cancelHold = () => hold.current?.stop()

  const cancelNavigation = () => {
    navSeq.current++
    navigation.current.cancel()
    cancelHold()
  }

  const userNavigation = () => {
    anchor.current = undefined
    cancelNavigation()
  }

  const trackNav = (r: Rendition, action: (isCurrent: () => boolean) => Promise<void>, target: string, replace = true) => {
    navPending.current++
    setNavBusy(true)
    setNavError(null)
    navigationFailed.current = false
    const seq = navSeq.current
    let failed = false
    void navigation.current.run(action, replace).catch((e) => {
      failed = true
      if (rendition.current !== r || seq !== navSeq.current) return
      navigationFailed.current = true
      setNavError({ message: `章节加载失败：${e instanceof Error ? e.message : String(e)}`, retry: () => trackNav(r, action, target, replace) })
    }).finally(() => {
      if (rendition.current !== r) return
      navPending.current--
      if (navPending.current === 0) {
        setNavBusy(false)
        if (!failed) r.reportLocation()
      }
    })
  }

  const turn = (dir: 1 | -1) => {
    const r = rendition.current
    if (!r || !ready.current) return
    anchor.current = undefined
    cancelHold()
    navSeq.current++
    // 翻页保留每次按键，避免长按产生相互重叠的 display。
    trackNav(r, async () => { if (rendition.current === r) await (dir > 0 ? r.next() : r.prev()) }, dir > 0 ? 'next' : 'prev', false)
  }

  /** 跳转：先由 epub.js 定位到章节，完成后等版面稳定，再对齐目标。seq 用于丢弃已被新跳转覆盖的任务 */
  const navigate = (r: Rendition, section: unknown, target: string, seq: number, attempt: number) => {
    trackNav(r, async (isCurrent) => {
      if (rendition.current !== r || seq !== navSeq.current) return
      await r.display(target)
      if (section && isCurrent() && rendition.current === r && seq === navSeq.current) holdTarget(r, section, target, seq, attempt)
    }, target)
  }

  /**
   * 跳转后等版面稳定，再把目标对齐到视口顶部。
   * 章节按需渲染时，上方章节会陆续变高，epub.js 的位置补偿会有偏差，目标会被推走；
   * 这里不逐帧改滚动（那样会反复触发 epub.js 的视图回收），而是等高度连续一段时间不变后校正一次。
   * 等待期间关闭 epub.js 的补偿（否则它会在对齐之后再次移动位置）。
   * 目标视图若被 epub.js 回收，重新跳转一次（最多两次）；用户自己滚动或发起新跳转时立即停止。
   */
  const holdTarget = (r: Rendition, section: unknown, target: string, seq: number, attempt: number) => {
    const view = renderedView(r, section)
    const c = host.current?.querySelector<HTMLElement>('.epub-container')
    const frame = view?.iframe
    if (!view || !c || !frame) return
    cancelHold()
    holding.current = true
    const m = managerOf(r)
    if (m) m.counter = () => {}
    const started = performance.now()
    let height = c.scrollHeight
    let changedAt = started
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      if (m) delete m.counter
      for (const ev of USER_INPUT) c.removeEventListener(ev, stop, { capture: true })
      if (hold.current?.stop === stop) hold.current = null
      holding.current = false
      if (scrollBase.current !== null) scrollBase.current = c.scrollTop
      if (ready.current && rendition.current === r) r.reportLocation()
    }
    const finish = () => {
      // 保持取消监听直到最后一次校正完成，防止用户已滚动后被拉回。
      if (m) delete m.counter
      timer = setTimeout(() => {
        if (seq === navSeq.current && rendition.current === r && frame.isConnected) align()
        stop()
      }, 400)
    }
    const align = () => {
      const top = frame.getBoundingClientRect().top + locationTop(view, target) - c.getBoundingClientRect().top
      if (Math.abs(top) > 2) c.scrollTop += top
    }
    const check = () => {
      if (seq !== navSeq.current) return stop()
      if (!frame.isConnected) {
        stop()
        if (attempt < 2) navigate(r, section, target, seq, attempt + 1)
        return
      }
      const now = performance.now()
      if (c.scrollHeight !== height) {
        height = c.scrollHeight
        changedAt = now
        align() // 版面每变一次就校正一次（不是逐帧）
      }
      if (now - changedAt >= SETTLE_MS || now - started >= SETTLE_MAX_MS) {
        align()
        return finish()
      }
      timer = setTimeout(check, 100)
    }
    for (const ev of USER_INPUT) c.addEventListener(ev, stop, { capture: true, passive: true })
    hold.current = { stop }
    align() // 立即给出准确落点，后续只在内容高度变化时补偿。
    check()
  }

  const currentCfi = () => (rendition.current?.currentLocation() as unknown as Loc | undefined)?.start?.cfi

  // ---- 加载（阅读方式变化时重建） ----
  useEffect(() => {
    let cancelled = false
    let opened: Book | null = null
    const initial = anchor.current || lastCfi.current || undefined
    ready.current = false
    cancelNavigation()
    navigation.current = createNavigationQueue()
    navPending.current = 0
    setNavBusy(false)
    setNavError(null)
    navigationFailed.current = false
    setStatus('loading')
    ;(async () => {
      try {
        const bytes = await readFile(props.filePath)
        if (cancelled || !host.current) return
        const b = ePub(bytes.slice().buffer as ArrayBuffer)
        opened = b
        book.current = b
        await b.opened
        if (cancelled || !host.current) return
        const scrolled = prefsRef.current.readMode === 'scroll'
        const r = b.renderTo(host.current, {
          width: '100%',
          height: '100%',
          ...(scrolled ? { flow: 'scrolled', manager: 'continuous', spread: 'none' } : { flow: 'paginated', spread: prefsRef.current.columns === 2 ? 'always' : 'none', minSpreadWidth: 720 }),
          allowScriptedContent: false,
        })
        rendition.current = r
        applyPrefs(r, prefsRef.current)

        // iframe 内事件转发与保护样式注入
        r.hooks.content.register((contents: Contents) => {
          contents.addStylesheet(FONT_CSS)
          contents.addStylesheetCss(READER_PROTECT_CSS, 'hermes-protect-css')
          if (scrolled) contents.addStylesheetCss(SCROLL_CENTER_CSS, 'hermes-center-css')
          const doc = contents.document
          // iframe 事件不会冒泡到外层 document，显式上报阅读操作，并向外层 window 派发事件以便关闭各类下拉/弹窗面板。
          for (const event of ['scroll', 'wheel', 'pointerdown', 'touchstart', 'keydown']) {
            doc.addEventListener(event, () => cb.current.onActivity?.(), { capture: true, passive: true })
          }
          const forwardPointerToParent = () => {
            window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
            window.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
          }
          doc.addEventListener('pointerdown', forwardPointerToParent, { capture: true, passive: true })
          reserveImages(doc)
          const frameRect = () => (contents.window.frameElement as HTMLElement).getBoundingClientRect()
          doc.addEventListener('contextmenu', (e) => {
            e.preventDefault()
            const sel = contents.window.getSelection()
            if (!sel || sel.isCollapsed) return cb.current.onSelect(null)
            const fr = frameRect()
            cb.current.onSelect({
              range: contents.cfiFromRange(sel.getRangeAt(0)),
              text: sel.toString().trim(),
              x: fr.left + e.clientX,
              y: fr.top + e.clientY,
              via: 'contextmenu',
            })
          })
          // 用户自己操作正文时，立即结束跳转保持
          doc.addEventListener('keydown', (e) => {
            if (e.key === 'Home' || e.key === 'End') userNavigation()
            else cancelHold()
            cb.current.onKey(e)
          })
          doc.addEventListener('wheel', (e) => {
            if (prefsRef.current.readMode === 'scroll') userNavigation()
            else cancelHold()
            onWheel(e)
          }, { passive: true })
          doc.addEventListener('mousedown', userNavigation, { passive: true })
          doc.addEventListener('touchstart', userNavigation, { passive: true })
          doc.addEventListener('mouseup', (e) => {
            if (e.button !== 0) return
            const sel = contents.window.getSelection()
            if (sel && !sel.isCollapsed) return // 交给 'selected'
            cb.current.onSelect(null)
            if (prefsRef.current.readMode === 'scroll') return cb.current.onCenterTap()
            const hostRect = host.current!.getBoundingClientRect()
            const x = frameRect().left + e.clientX
            const rx = (x - hostRect.left) / hostRect.width
            if (rx < 0.25) turn(-1)
            else if (rx > 0.75) turn(1)
            else cb.current.onCenterTap()
          })
        })

        r.on('selected', (cfiRange: string, contents: Contents) => {
          const sel = contents.window.getSelection()
          if (!sel || sel.isCollapsed) return
          const rect = sel.getRangeAt(0).getBoundingClientRect()
          const fr = (contents.window.frameElement as HTMLElement).getBoundingClientRect()
          cb.current.onSelect({ range: cfiRange, text: sel.toString().trim(), x: fr.left + rect.left + rect.width / 2, y: fr.top + rect.top, via: 'select' })
        })

        const reportLocation = (loc: Loc) => {
          if (cancelled || !ready.current || navigationFailed.current || rendition.current !== r || navPending.current > 0 || holding.current) return
          const cfi = anchor.current || loc.start.cfi
          let range: Range | undefined
          try { range = r.getRange(cfi) } catch { /* 个别 CFI 尚未出现在视图中 */ }
          const item = chapterItemForHref(toc.current, loc.start.href, range)
          lastCfi.current = cfi
          cb.current.onRelocate({
            pos: cfi,
            progress: b.locations.length() ? b.locations.percentageFromCfi(cfi) : cb.current.initialProgress ?? 0,
            chapter: item?.label ?? '',
            chapterTarget: item?.target,
          })
        }
        r.on('relocated', reportLocation)

        const nav = await b.loaded.navigation
        if (cancelled) return
        toc.current = flattenToc(nav.toc as never)
        cb.current.onToc(toc.current)

        await r.display(initial)
        if (cancelled) return
        if (scrolled) {
          padTail(host.current?.querySelector<HTMLElement>('.epub-container'), host.current?.clientHeight ?? 0)
          if (initial) holdTarget(r, spineGet(b, initial), initial, navSeq.current, 0)
        }
        ready.current = true
        setStatus('ready')
        r.reportLocation()
        // 后台生成位置索引后再报一次，得到准确百分比
        void b.locations.generate(1600).then(() => {
          if (cancelled) return
          const loc = r.currentLocation() as unknown as Loc | undefined
          if (loc?.start) reportLocation(loc)
        }).catch((e) => { if (!cancelled) console.warn('[EpubReader] 生成阅读位置索引失败', e) })
      } catch (e) {
        console.error(e)
        if (!cancelled) setStatus('error')
      }
    })()
    return () => {
      const r = rendition.current
      // Sample before destruction; currentLocation can lag behind a wheel event.
      if (r && ready.current && !anchor.current && navPending.current === 0 && !holding.current && host.current) {
        lastCfi.current = visibleCfi(r, host.current) || currentCfi() || lastCfi.current
      }
      anchor.current = anchor.current || pointCfi(lastCfi.current)
      ready.current = false
      cancelled = true
      cancelNavigation()
      opened?.destroy()
      rendition.current = null
      book.current = null
      applied.current.clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.filePath, prefs.readMode, reload])

  // 容器尺寸变化（如隐藏/展开菜单栏、侧栏展开/收起、窗口缩放）时自适应调整
  useEffect(() => {
    const el = host.current
    if (!el || status !== 'ready') return
    let t: ReturnType<typeof setTimeout>
    // 只在尺寸真的变化时重排（ResizeObserver 挂载时会先回调一次，那次不需要处理）
    let w = el.clientWidth
    let h = el.clientHeight
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === w && el.clientHeight === h) return
      const widthChanged = Math.abs(el.clientWidth - w) > 1
      w = el.clientWidth
      h = el.clientHeight
      clearTimeout(t)
      t = setTimeout(() => {
        const r = rendition.current
        if (!r) return
        r.resize(w, h)
        if (scroll) {
          padTail(host.current?.querySelector<HTMLElement>('.epub-container'), h)
          // 滚动模式下正文就地适应新尺寸，绝不重新 display 导致白屏
          return
        }
        // 翻页模式下：若只是高度变化（如隐藏/展开菜单栏），当前页完全不变，不重载
        if (!widthChanged) return
        // 翻页模式下宽度变化：平滑对齐当前页
        const cfi = lastCfi.current ?? currentCfi()
        if (cfi && !hold.current && navPending.current === 0) {
          trackNav(r, async () => { await r.display(cfi) }, cfi)
        }
      }, 100)
    })
    ro.observe(el)
    return () => (ro.disconnect(), clearTimeout(t))
  }, [status, scroll])

  // 翻页模式：滚轮翻页（节流）；滚动模式交给原生滚动
  const wheelLock = useRef(0)
  const onWheel = (e: WheelEvent) => {
    if (prefsRef.current.readMode === 'scroll' || e.ctrlKey || e.metaKey || e.altKey) return
    const now = Date.now()
    if (now - wheelLock.current < 280 || Math.abs(e.deltaY) < 12) return
    wheelLock.current = now
    turn(e.deltaY > 0 ? 1 : -1)
  }

  // ---- 排版变化：优雅平滑更新，避免白屏重载 ----
  const laidOut = useRef(prefs)
  useEffect(() => {
    const r = rendition.current
    if (!r || status !== 'ready' || laidOut.current === prefs) return
    const prev = laidOut.current
    laidOut.current = prefs

    // 纯 CSS 注入即时更新（主题颜色、字体、字号、行距），零空白
    applyPrefs(r, prefs)

    if (!scroll && prev.columns !== prefs.columns) {
      r.spread(prefs.columns === 2 ? 'always' : 'none', 720)
    }

    const container = host.current?.querySelector<HTMLElement>('.epub-container')
    const restoreCfi = lastCfi.current ?? currentCfi()
    const atStart = container?.scrollTop === 0

    // 页边距改变时微调容器尺寸
    if (prev.margin !== prefs.margin) {
      requestAnimationFrame(() => {
        const el = host.current
        if (el && rendition.current === r) {
          r.resize(el.clientWidth, el.clientHeight)
        }
      })
    }

    // 滚动模式下：文字就地更新，通过微调滚动位置保持当前段落对齐，绝不重载 display 导致白屏
    const textChanged = prev.fontSize !== prefs.fontSize || prev.lineHeight !== prefs.lineHeight || prev.fontFamily !== prefs.fontFamily
    if (scroll) {
      if (!atStart && (textChanged || prev.lineWidth !== prefs.lineWidth || prev.margin !== prefs.margin) && restoreCfi && container) {
        const frameId = requestAnimationFrame(() => {
          if (rendition.current !== r || hold.current || navPending.current > 0) return
          const section = book.current ? spineGet(book.current, restoreCfi) : undefined
          const view = renderedView(r, section)
          const frame = view?.iframe
          if (view && frame && frame.isConnected) {
            const top = frame.getBoundingClientRect().top + locationTop(view, restoreCfi) - container.getBoundingClientRect().top
            if (Math.abs(top) > 2) {
              container.scrollTop += top
            }
          }
        })
        return () => cancelAnimationFrame(frameId)
      }
      return
    }

    // 翻页模式下：只有当字号、分栏改变导致页码重排时，才在需要时定位当前页
    const pageLayoutChanged = textChanged || prev.columns !== prefs.columns
    if (pageLayoutChanged && restoreCfi && navPending.current === 0 && !hold.current) {
      requestAnimationFrame(() => {
        const el = host.current
        if (!el || rendition.current !== r) return
        r.resize(el.clientWidth, el.clientHeight)
        trackNav(r, async () => { await r.display(restoreCfi) }, restoreCfi)
      })
    }
  }, [prefs, status, scroll])

  // ---- 高亮差量同步 ----
  useEffect(() => {
    const r = rendition.current
    if (!r || status !== 'ready') return
    const want = new Map(highlights.map((h) => [h.cfi, h]))
    for (const [cfi, key] of applied.current) {
      const h = want.get(cfi)
      if (!h || `${h.id}:${h.color}` !== key) {
        r.annotations.remove(cfi, 'highlight')
        applied.current.delete(cfi)
      }
    }
    for (const h of want.values()) {
      if (applied.current.has(h.cfi)) continue
      r.annotations.highlight(
        h.cfi,
        { id: h.id },
        (e: MouseEvent) => {
          const cur = cb.current.highlights.find((x: HighlightRow) => x.id === h.id)
          if (cur) cb.current.onHighlightClick(cur, e.clientX, e.clientY)
        },
        'zy-hl',
        { fill: HIGHLIGHT_COLORS[h.color].fill, 'fill-opacity': '0.38' },
      )
      applied.current.set(h.cfi, `${h.id}:${h.color}`)
    }
  }, [highlights, status])

  // ---- 搜索命中闪烁 ----
  useEffect(() => {
    const r = rendition.current
    if (!r || !flash || status !== 'ready') return
    r.annotations.highlight(flash, {}, undefined, 'zy-flash', { fill: '#c4553a', 'fill-opacity': '0.5' })
    return () => r.annotations.remove(flash, 'highlight')
  }, [flash, status])

  useImperativeHandle(ref, () => ({
    goTo(t) {
      const r = rendition.current
      if (!r || !ready.current) return
      // 后发的跳转覆盖先发的：较早的跳转不再定位
      const seq = ++navSeq.current
      cancelHold()
      anchor.current = pointCfi(t)
      lastCfi.current = anchor.current || t
      const section = scroll && book.current ? spineGet(book.current, t) : undefined
      if (!section) {
        // 翻页模式，或无法识别的目标：沿用 epub.js 的跳转
        trackNav(r, async () => { if (rendition.current === r && seq === navSeq.current) await r.display(t) }, t)
        return
      }
      navigate(r, section, t, seq, 0)
    },
    next: () => turn(1),
    prev: () => turn(-1),
    scrollLines(dir) {
      const r = rendition.current
      if (!r) return
      if (!scroll) return turn(dir)
      userNavigation()
      // continuous 管理器的滚动容器
      const box = (r as unknown as { manager?: { container?: HTMLElement } }).manager?.container
      box?.scrollBy({ top: dir * prefs.fontSize * prefs.lineHeight * 3, behavior: 'smooth' })
    },
    clearSelection: () => {
      const iframes = host.current?.querySelectorAll('iframe') ?? []
      iframes.forEach((f) => f.contentWindow?.getSelection()?.removeAllRanges())
    },
    /** 逐章加载并搜索，可中途取消；跨章命中 */
    async search(q, signal) {
      const b = book.current
      if (!q.trim()) return []
      if (!b || !ready.current) throw new Error('书籍尚未加载完成，请稍后重试')
      const hits: SearchHit[] = []
      for (const item of spineItems(b)) {
        if (signal.aborted) break
        try {
          await item.load(b.load.bind(b))
          if (signal.aborted) throw new DOMException('aborted', 'AbortError')
          const found = item.find(q.trim())
          const chapter = chapterForHref(toc.current, item.href)
          for (const f of found) hits.push({ target: f.cfi, chapter, excerpt: f.excerpt.trim() })
        } finally { item.unload() }
        if (hits.length >= 300) break
      }
      return hits
    },
    /** 逐个 spine 项加载，取块级元素文本，并为每段生成 CFI 范围（引用回跳用） */
    async extractChapters(signal) {
      const b = book.current
      if (!b) return []
      const out: { title: string; paras: { text: string; target: string }[] }[] = []
      for (const [i, item] of spineItems(b).entries()) {
        if (signal.aborted) throw new DOMException('aborted', 'AbortError')
        await item.load(b.load.bind(b))
        const doc = item.document
        const blocks = Array.from(doc.querySelectorAll(BLOCKS)).filter((el) => !el.querySelector(BLOCKS))
        const paras: { text: string; target: string }[] = []
        for (const el of blocks) {
          const text = el.textContent?.trim()
          if (!text) continue
          try {
            const range = doc.createRange()
            range.selectNodeContents(el)
            paras.push({ text, target: item.cfiFromRange(range) })
          } catch {
            /* 个别节点无法生成 CFI，跳过 */
          }
        }
        item.unload()
        if (paras.length) out.push({ title: chapterForHref(toc.current, item.href) || `第 ${i + 1} 部分`, paras })
      }
      return out
    },
    async currentChapter() {
      const b = book.current
      const href = (rendition.current?.currentLocation() as unknown as Loc | undefined)?.start?.href
      const item = b && href ? spineItems(b).find((s) => s.href === href) : undefined
      if (!b || !item) return null
      await item.load(b.load.bind(b))
      const text = item.document.body?.textContent?.replace(/\n{3,}/g, '\n\n').trim() ?? ''
      item.unload()
      return { title: chapterForHref(toc.current, item.href) || '当前章节', text }
    },
  }))

  const c = THEME_COLORS[prefs.theme]
  return (
    <div className="relative min-h-0 flex-1 transition-colors" style={{ background: c.bg, padding: readingPadding(prefs) }}>
      <div ref={host} className="h-full w-full" />
      {(status !== 'ready' || navBusy || navError) && (
        <div className="absolute inset-0 z-10 flex items-center overflow-y-auto" style={{ background: c.bg, color: c.fg }}>
          <LoadingState
            label={slow ? '加载时间较长，请稍候，或重试加载…' : navBusy ? '正在加载章节…' : '正在准备正文并恢复阅读位置…'}
            error={status === 'error' ? '无法打开此 EPUB，请重试' : navError?.message}
            onRetry={navError ? navError.retry : status === 'error' || slow ? () => setReload((n) => n + 1) : undefined}
          />
        </div>
      )}
    </div>
  )
})

export default EpubReader
