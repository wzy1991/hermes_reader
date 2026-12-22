/**
 * 阅读器外壳：
 * - 按格式选择引擎（EPUB → epub.js；TXT/PDF → 流式重排引擎）
 * - 管理侧栏（目录/书签/标注）、全书搜索、排版面板、选区菜单、沉浸模式、快捷键
 * - 进度与排版设置持久化到 books 表，标注持久化到 highlights / bookmarks 表
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushDb } from '@/db/driver'
import { saveProgress, type BookRow } from '@/db/books'
import {
  addBookmark, addHighlight, deleteBookmark, deleteHighlight, getBookNote, listBookmarks, listHighlights, saveBookNote, updateHighlight,
  type BookmarkRow, type HighlightColor, type HighlightRow,
} from '@/db/annotations'
import { isTauri } from '@/lib/env'
import { DEFAULT_PREFS, stepFontSize } from './layoutPrefs'
import { useLayoutPrefs } from './useLayoutPrefs'
import { adjacentChapter } from './navigation'
import { createProgressSaver } from './progressSaver'
import { actionForKey, isTypingTarget } from './shortcuts'
import type { ReaderHandle, Relocation, SearchHit, SelectionInfo, TocItem } from './types'
import ReaderToolbar from './ReaderToolbar'
import EpubReader from './epub/EpubReader'
import FlowReader from './flow/FlowReader'
import PdfReader from './pdf/PdfReader'
import Sidebar from './panels/Sidebar'
import SearchPanel from './panels/SearchPanel'
import SelectionMenu, { type MenuState } from './panels/SelectionMenu'
import AiPanel, { type AiTab, type SelectionRequest } from '@/ai/ui/AiPanel'
import type { SelectionMode } from '@/ai/prompts'
import GraphView from '@/graph/GraphView'
import { addManualNode } from '@/graph/store'
import { addPrivatePassage, setBookPrivacy, usePrivacy } from '@/privacy/privacy'
import { hintsForChapter, relatedBooks, type CrossHint, type RelatedBook } from '@/cross/queries'
import ShortcutHelp from './panels/ShortcutHelp'
import { friendly } from '@/ai/errors'
import type { SidebarTab } from './panels/Sidebar'
import CommandPalette, { type Command } from '@/components/CommandPalette'
import { useReadingTimer } from './useReadingTimer'
import GoalReachedModal from './panels/GoalReachedModal'
import ReadingStatsDialog from '@/components/ReadingStatsDialog'

/** Tauri 下沉浸模式同时切换窗口全屏 */
async function setFullscreen(v: boolean) {
  if (!isTauri()) return
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  await getCurrentWindow().setFullscreen(v)
}

/** 右侧 AI 面板宽度：每台电脑各自记住（本机偏好，不写入书籍数据） */
const TOOLBAR_KEY = 'hermes_reader_toolbar_visible'
function readToolbarVisible(): boolean {
  try { return localStorage.getItem(TOOLBAR_KEY) !== 'hidden' }
  catch { return true }
}

const AI_WIDTH_KEY = 'hermes_ai_width'
const AI_WIDTH_MIN = 300
const AI_WIDTH_MAX = 640
const clampAiWidth = (w: number) => Math.min(AI_WIDTH_MAX, Math.max(AI_WIDTH_MIN, w))
function readAiWidth(): number {
  try {
    const n = Number(localStorage.getItem(AI_WIDTH_KEY))
    if (Number.isFinite(n) && n > 0) return clampAiWidth(n)
  } catch {
    /* 无存储时使用默认宽度 */
  }
  return 380
}

interface ReaderProps {
  book: BookRow
  /** 打开时直接跳到此处并闪烁（跨书提示跳转） */
  jumpTo?: string | null
  initialAiTab?: AiTab
  onBack: () => void
  onOpenBook: (bookId: string, target?: string) => void
}

export default function Reader({ book, jumpTo, initialAiTab, onBack, onOpenBook }: ReaderProps) {
  const [prefs, updatePrefs, flushPrefs] = useLayoutPrefs(book)
  const engine = useRef<ReaderHandle>(null)

  const [toc, setToc] = useState<TocItem[]>([])
  const [loc, setLoc] = useState<Relocation>({ pos: book.last_read_cfi ?? '', progress: book.progress, chapter: '' })
  const [highlights, setHighlights] = useState<HighlightRow[]>([])
  const [bookmarks, setBookmarks] = useState<BookmarkRow[]>([])
  const [note, setNote] = useState('')

  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 1200)
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1200px)')
    const onChange = () => { if (!wide.matches) setSidebar(false) }
    wide.addEventListener('change', onChange)
    return () => wide.removeEventListener('change', onChange)
  }, [])
  const [searchOpen, setSearchOpen] = useState(false)
  const [layoutOpen, setLayoutOpen] = useState(false)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [immersive, setImmersive] = useState(false)
  const [toolbarShown, setToolbarShown] = useState(false)
  /** 非沉浸模式菜单栏只由用户手动控制，本机记住显隐偏好。 */
  const [toolbarVisible, setToolbarVisible] = useState(readToolbarVisible)
  useEffect(() => {
    try { localStorage.setItem(TOOLBAR_KEY, toolbarVisible ? 'visible' : 'hidden') }
    catch { /* 无存储时仅本次生效 */ }
  }, [toolbarVisible])
  const toggleToolbar = useCallback(() => {
    setLayoutOpen(false)
    if (immersive) setToolbarShown((v) => !v)
    else setToolbarVisible((v) => !v)
  }, [immersive])
  const openLayout = () => {
    if (immersive) setToolbarShown(true)
    else setToolbarVisible(true)
    setLayoutOpen(true)
  }
  const [flash, setFlash] = useState<string | null>(jumpTo ?? null)
  const [toast, showToast] = useState<string | null>(null)
  const [aiOpen, setAiOpen] = useState(!!initialAiTab) // 默认收起，外部显式指定时自动展开
  const [aiTab, setAiTab] = useState<AiTab>(initialAiTab ?? 'companion')
  const [aiReq, setAiReq] = useState<SelectionRequest | null>(null)
  const [aiAsk, setAiAsk] = useState<{ id: number; text: string } | null>(null)
  const [graphOpen, setGraphOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [aiWidth, setAiWidth] = useState(readAiWidth)
  const [sideTab, setSideTab] = useState<SidebarTab>('toc')
  const [hints, setHints] = useState<CrossHint[]>([])
  const [related, setRelated] = useState<RelatedBook[]>([])
  const privacy = usePrivacy()
  const isPrivate = privacy.books.has(book.id)

  const timer = useReadingTimer({ bookId: book.id, bookTitle: book.title })
  const [statsOpen, setStatsOpen] = useState(false)

  const handleRestartTimer = async () => {
    await timer.restartSession()
    showToast('已重新开始本次阅读计时')
  }

  const timerProps = {
    elapsedMs: timer.elapsedMs,
    targetMinutes: timer.targetMinutes,
    isRunning: timer.isRunning,
    completed: timer.completed,
    onSetTarget: timer.setTarget,
    onToggleRunning: timer.toggleRunning,
    onRestartSession: () => void handleRestartTimer(),
    onOpenStats: () => setStatsOpen(true),
  }

  // 跨书跳转进来的闪烁提示稍后消失
  useEffect(() => {
    if (!jumpTo) return
    const t = setTimeout(() => setFlash((f) => (f === jumpTo ? null : f)), 3000)
    return () => clearTimeout(t)
  }, [jumpTo])

  // 跨书提示：随章节刷新（图谱页关闭后也刷新，可能刚重建过）
  useEffect(() => {
    if (graphOpen) return
    let alive = true
    void hintsForChapter(book.id, loc.chapter).then((h) => alive && setHints(h))
    return () => {
      alive = false
    }
  }, [book.id, loc.chapter, graphOpen])
  useEffect(() => {
    if (!graphOpen) void relatedBooks(book.id).then(setRelated)
  }, [book.id, graphOpen])

  useEffect(() => {
    void listHighlights(book.id).then(setHighlights)
    void listBookmarks(book.id).then(setBookmarks)
    void getBookNote(book.id).then(setNote)
  }, [book.id])

  // 书级读书笔记：输入防抖保存，离开阅读器时立即保存未落库的内容
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const notePending = useRef<string | null>(null)
  const flushNote = useCallback(() => {
    clearTimeout(noteTimer.current)
    if (notePending.current == null) return Promise.resolve()
    const md = notePending.current
    notePending.current = null
    return saveBookNote(book.id, md)
  }, [book.id])
  const onNote = (md: string) => {
    setNote(md)
    notePending.current = md
    clearTimeout(noteTimer.current)
    noteTimer.current = setTimeout(() => void flushNote(), 600)
  }
  useEffect(() => () => void flushNote(), [flushNote])
  const onExportNotes = async () => {
    try {
      await flushNote()
      const { exportNotes } = await import('@/notes/exportNotes')
      showToast(await exportNotes(book.id))
    } catch (e) {
      showToast(`导出失败：${friendly(e)}`)
    }
  }

  // 退出阅读器时恢复窗口
  useEffect(() => () => void setFullscreen(false), [])

  // 位置变化：防抖合并并顺序落库；离开页面立即保存最后一个快照。
  const progressSaver = useMemo(() => createProgressSaver(async (r) => { await saveProgress(book.id, r.pos, r.progress); await flushDb() }), [book.id])
  useEffect(() => {
    const flush = () => void Promise.all([progressSaver.flush(), flushPrefs()]).then(flushDb)
      .catch((e) => console.warn('[Reader] 保存阅读数据失败', e))
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [progressSaver, flushPrefs])
  const backToLibrary = async () => {
    try { await Promise.all([progressSaver.flush(), flushPrefs(), flushNote(), timer.persistSession()]); await flushDb(); onBack() }
    catch (e) { showToast('保存失败：' + friendly(e)) }
  }
  const onRelocate = useCallback(
    (r: Relocation) => {
      setLoc(r)
      progressSaver.update(r)
    },
    [progressSaver],
  )

  useEffect(() => {
    if (!toast) return
    const timeout = setTimeout(() => showToast(null), 2200)
    return () => clearTimeout(timeout)
  }, [toast])

  const go = useCallback((target: string) => {
    setMenu(null)
    engine.current?.clearSelection()
    engine.current?.goTo(target)
  }, [])

  const neighbors = useMemo(() => {
    const current = loc.chapterTarget ?? toc.find((t) => t.label === loc.chapter)?.target
    return { [-1]: adjacentChapter(toc, current, -1), 1: adjacentChapter(toc, current, 1) }
  }, [toc, loc.chapterTarget, loc.chapter])
  const goChapter = useCallback((dir: 1 | -1) => {
    const item = neighbors[dir]
    if (item) go(item.target)
  }, [neighbors, go])

  const chapterButton = (dir: 1 | -1) => {
    const item = neighbors[dir]
    const label = dir < 0 ? '上一章' : '下一章'
    return (
      <button
        aria-label={label}
        title={item ? `${label} · ${item.label}（Alt + ${dir < 0 ? '↑' : '↓'}）` : label}
        disabled={!item}
        onClick={() => goChapter(dir)}
        className="grid size-7 place-items-center rounded-md enabled:hover:bg-muted enabled:hover:text-accent disabled:opacity-30"
      >
        <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d={dir < 0 ? 'm15 18-6-6 6-6' : 'm9 18 6-6-6-6'} />
        </svg>
      </button>
    )
  }

  /** 跳转并闪烁提示（搜索命中、AI 引用共用） */
  const jumpFlash = useCallback(
    (target: string) => {
      go(target)
      setFlash(target)
      setTimeout(() => setFlash((f) => (f === target ? null : f)), 2400)
    },
    [go],
  )
  const jumpToHit = (h: SearchHit) => {
    setSearchOpen(false)
    jumpFlash(h.target)
  }

  const openAiWithTab = (targetTab: AiTab) => {
    setAiTab(targetTab)
    setAiOpen(true)
  }

  const askAi = (mode: SelectionMode, text: string) => {
    setMenu(null)
    engine.current?.clearSelection()
    setAiTab(mode === 'translate' ? 'translate' : 'companion')
    setAiOpen(true)
    setAiReq((r) => ({ id: (r?.id ?? 0) + 1, mode, text }))
  }

  /** 收起选区菜单，并清掉原生选区（EPUB 的选区在 iframe 内，外层点击不会自动清除） */
  const dismissSelection = () => {
    setMenu(null)
    engine.current?.clearSelection()
  }

  const toggleImmersive = useCallback(() => {
    void setFullscreen(!immersive)
    showToast(immersive ? null : '点击正文中央显示工具栏，按 Esc 退出沉浸阅读')
    setToolbarShown(false)
    setLayoutOpen(false)
    setImmersive(!immersive)
  }, [immersive])

  const toggleSidebar = useCallback(() => {
    if (immersive) toggleImmersive()
    setSidebar((open) => immersive || !open)
  }, [immersive, toggleImmersive])

  const bookmarked = bookmarks.find((b) => b.cfi === loc.pos)
  const toggleBookmark = useCallback(async () => {
    if (!loc.pos) return
    if (bookmarked) {
      await deleteBookmark(bookmarked.id)
      setBookmarks((bs) => bs.filter((b) => b.id !== bookmarked.id))
    } else {
      const label = `${loc.chapter || '书签'} · ${(loc.progress * 100).toFixed(1)}%`
      const row = await addBookmark(book.id, loc.pos, label)
      setBookmarks((bs) => [row, ...bs])
      showToast('已添加书签')
    }
  }, [loc, bookmarked, book.id])

  // ---- 快捷键（窗口 + iframe 转发共用） ----
  const state = useRef({ menu, searchOpen, layoutOpen, immersive, toolbarShown, graphOpen, helpOpen, paletteOpen })
  state.current = { menu, searchOpen, layoutOpen, immersive, toolbarShown, graphOpen, helpOpen, paletteOpen }
  const onKey = useCallback(
    (e: KeyboardEvent) => {
      const a = actionForKey(e, isTypingTarget(e.target))
      if (!a) return
      const s = state.current
      if (s.paletteOpen) return // 命令面板自己处理按键
      if (s.graphOpen) return // 图谱页自己处理按键
      if (s.searchOpen && a !== 'escape' && a !== 'search') return // 搜索框自己处理
      if ((s.helpOpen || s.layoutOpen || s.menu) && ['prev', 'next', 'lineUp', 'lineDown', 'prevChapter', 'nextChapter'].includes(a)) return
      if (e.defaultPrevented) return
      e.preventDefault()
      switch (a) {
        case 'search': return setSearchOpen(true)
        case 'fontUp': return updatePrefs((p) => stepFontSize(p, 1))
        case 'fontDown': return updatePrefs((p) => stepFontSize(p, -1))
        case 'bookmark': return void toggleBookmark()
        case 'sidebar': return toggleSidebar()
        case 'immersive': return toggleImmersive()
        case 'ai': return setAiOpen((v) => !v)
        case 'graph': return setGraphOpen(true)
        case 'help': return setHelpOpen((v) => !v)
        case 'palette': return setPaletteOpen(true)
        case 'prevChapter': return goChapter(-1)
        case 'nextChapter': return goChapter(1)
        case 'prev': return engine.current?.prev()
        case 'next': return engine.current?.next()
        case 'lineUp': return engine.current?.scrollLines(-1)
        case 'lineDown': return engine.current?.scrollLines(1)
        case 'escape':
          // 由内到外逐层收起：菜单 → 搜索 → 排版面板 → 沉浸工具条
          if (s.helpOpen) return setHelpOpen(false)
          if (s.menu) return (setMenu(null), engine.current?.clearSelection())
          if (s.searchOpen) return setSearchOpen(false)
          if (s.layoutOpen) return setLayoutOpen(false)
          if (s.immersive && s.toolbarShown) return setToolbarShown(false)
          if (s.immersive) return toggleImmersive()
          if (window.innerWidth < 1200) setSidebar(false)
          return
      }
    },
    [updatePrefs, toggleBookmark, toggleImmersive, toggleSidebar, goChapter],
  )
  useEffect(() => {
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onKey])

  // ---- 标注操作 ----
  const createHighlight = async (color: HighlightColor, note?: string) => {
    if (menu?.kind !== 'selection') return
    const row = await addHighlight(book.id, menu.sel.range, menu.sel.text, color, note || null, loc.chapter)
    setHighlights((hs) => [...hs, row])
    setMenu(null)
    engine.current?.clearSelection()
  }
  const recolor = async (h: HighlightRow, color: HighlightColor) => {
    await updateHighlight(h.id, { color })
    setHighlights((hs) => hs.map((x) => (x.id === h.id ? { ...x, color } : x)))
    setMenu(null)
  }
  const saveNote = async (h: HighlightRow, note: string) => {
    await updateHighlight(h.id, { note: note || null })
    setHighlights((hs) => hs.map((x) => (x.id === h.id ? { ...x, note: note || null } : x)))
    setMenu(null)
  }
  const removeHighlight = async (h: HighlightRow) => {
    await deleteHighlight(h.id)
    setHighlights((hs) => hs.filter((x) => x.id !== h.id))
    setMenu(null)
  }

  const togglePrivacy = async () => {
    await setBookPrivacy(book.id, !isPrivate)
    showToast(isPrivate ? '已关闭隐私模式' : '隐私模式已开启：本书不再发起任何云端调用')
  }

  const engineProps = {
    bookId: book.id,
    filePath: book.file_path,
    initialPos: jumpTo ?? book.last_read_cfi,
    initialProgress: book.progress,
    prefs,
    highlights,
    flash,
    onActivity: timer.recordActivity,
    onToc: setToc,
    onRelocate,
    onSelect: (s: SelectionInfo | null) => setMenu(s ? { kind: 'selection', sel: s } : null),
    onHighlightClick: (h: HighlightRow, x: number, y: number) => setMenu({ kind: 'highlight', h, x, y }),
    onCenterTap: () => {
      setLayoutOpen(false)
      if (state.current.immersive) setToolbarShown((v) => !v)
    },
    onKey,
  }

  const showToolbar = immersive ? toolbarShown : toolbarVisible
  const searchFn = useMemo(() => (q: string, s: AbortSignal) => engine.current?.search(q, s) ?? Promise.reject(new Error('阅读器尚未就绪，请稍后重试')), [])

  /** 拖动 AI 面板左边缘调整宽度；松开时记住宽度 */
  const startAiResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = aiWidth
    let w = startW
    const move = (ev: PointerEvent) => {
      w = clampAiWidth(startW + (startX - ev.clientX))
      setAiWidth(w)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      try {
        localStorage.setItem(AI_WIDTH_KEY, String(w))
      } catch {
        /* 无存储时仅本次有效 */
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  /** 命令面板里的全部操作（与工具条、快捷键对应） */
  const commands: Command[] = [
    { id: 'toc', group: '导航', label: '目录与批注', shortcut: 'Ctrl B', run: toggleSidebar },
    { id: 'search', group: '导航', label: '全书检索', shortcut: 'Ctrl K', run: () => setSearchOpen(true) },
    { id: 'prev-chapter', group: '导航', label: '上一章', shortcut: 'Alt ↑', run: () => goChapter(-1) },
    { id: 'next-chapter', group: '导航', label: '下一章', shortcut: 'Alt ↓', run: () => goChapter(1) },
    { id: 'back', group: '导航', label: '返回书架', run: () => void backToLibrary() },
    { id: 'bookmark', group: '标注', label: bookmarked ? '移除当前书签' : '添加书签', shortcut: 'Ctrl D', run: () => void toggleBookmark() },
    { id: 'toolbar', group: '导航', label: showToolbar ? '隐藏菜单栏' : '展开菜单栏', run: toggleToolbar },
    { id: 'layout', group: '排版', label: '打开排版设置', run: openLayout },
    { id: 'font-up', group: '排版', label: '增大字号', shortcut: 'Ctrl +', run: () => updatePrefs((p) => stepFontSize(p, 1)) },
    { id: 'font-down', group: '排版', label: '减小字号', shortcut: 'Ctrl -', run: () => updatePrefs((p) => stepFontSize(p, -1)) },
    { id: 'ai', group: 'AI', label: aiOpen ? '收起 AI 面板' : '打开 AI 伴读', shortcut: 'Alt A', run: () => setAiOpen((v) => !v) },
    { id: 'ai-translate', group: 'AI', label: '本章全文翻译', run: () => openAiWithTab('translate') },
    { id: 'ai-summary', group: 'AI', label: '全书深度总结', run: () => openAiWithTab('summary') },
    { id: 'ai-qa', group: 'AI', label: '全书问答', run: () => openAiWithTab('qa') },
    { id: 'graph', group: '更多', label: '本书概念知识图谱', shortcut: 'Ctrl G', run: () => setGraphOpen(true) },
    { id: 'privacy', group: '更多', label: isPrivate ? '关闭本书隐私模式' : '开启本书隐私模式', run: () => void togglePrivacy() },
    { id: 'immersive', group: '更多', label: immersive ? '退出沉浸阅读' : '沉浸阅读', shortcut: 'F11', run: toggleImmersive },
    { id: 'timer-toggle', group: '阅读', label: timer.isRunning ? '暂停本次阅读计时' : '继续本次阅读计时', run: timer.toggleRunning },
    { id: 'timer-restart', group: '阅读', label: '重新开始本次阅读计时', run: () => void handleRestartTimer() },
    { id: 'reading-stats', group: '更多', label: '阅读时长与记录统计', run: () => setStatsOpen(true) },
    { id: 'help', group: '更多', label: '快捷键列表', shortcut: '?', run: () => setHelpOpen(true) },
  ]

  // 左键在阅读器任意位置按下（菜单内部已阻止冒泡）即收起菜单与选区；右键保留选区，供右键菜单使用
  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-reader-theme={prefs.theme}
      onMouseDown={(e) => (e.button === 0 ? dismissSelection() : menu && setMenu(null))}
    >
      {showToolbar && (
        <ReaderToolbar
          title={book.title}
          chapter={loc.chapter}
          prefs={prefs}
          floating={immersive}
          sidebarOpen={sidebar && !immersive}
          bookmarked={!!bookmarked}
          layoutOpen={layoutOpen}
          setLayoutOpen={setLayoutOpen}
          onPrefs={updatePrefs}
          onResetPrefs={() => updatePrefs(() => DEFAULT_PREFS)}
          onBack={() => void backToLibrary()}
          onSidebar={toggleSidebar}
          onSearch={() => setSearchOpen(true)}
          onBookmark={() => void toggleBookmark()}
          onImmersive={toggleImmersive}
          aiOpen={aiOpen}
          onAi={() => setAiOpen((v) => !v)}
          onGraph={() => setGraphOpen(true)}
          privateMode={isPrivate}
          onPrivacy={togglePrivacy}
          onPalette={() => setPaletteOpen(true)}
          onHelp={() => setHelpOpen(true)}
          onHide={toggleToolbar}
          timerProps={timerProps}
          onOpenStats={() => setStatsOpen(true)}
        />
      )}
      {!showToolbar && !immersive && (
        <button
          onClick={toggleToolbar}
          aria-label="展开菜单栏"
          title="展开菜单栏"
          className="absolute top-2 left-2 z-40 grid size-8 place-items-center rounded-lg border border-line bg-surface/90 text-ink-2 shadow-sm transition hover:bg-muted hover:text-ink"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      )}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {sidebar && !immersive && (
          <div className="flex h-full shrink-0 max-[1199px]:absolute max-[1199px]:inset-y-0 max-[1199px]:left-0 max-[1199px]:z-30 max-[1199px]:shadow-2xl">
            <button className="fixed inset-0 -z-10 bg-black/15 min-[1200px]:hidden" aria-label="收起侧栏" onClick={() => setSidebar(false)} />
            <Sidebar
              toc={toc}
              chapterTarget={loc.chapterTarget}
              chapter={loc.chapter}
              bookmarks={bookmarks}
              highlights={highlights}
              onGo={(target) => {
                go(target)
                if (window.innerWidth < 1200) setSidebar(false)
              }}
              onDeleteBookmark={async (id) => {
                await deleteBookmark(id)
                setBookmarks((bs) => bs.filter((b) => b.id !== id))
              }}
              tab={sideTab}
              onTab={setSideTab}
              hints={hints}
              related={related}
              onOpenBook={onOpenBook}
              note={note}
              onNote={onNote}
              onExportNotes={() => void onExportNotes()}
              onOpenSummary={() => openAiWithTab('summary')}
              onEditHighlight={(h) => {
                go(h.cfi)
                setMenu({ kind: 'highlight', h, x: window.innerWidth / 2, y: window.innerHeight / 3, editNote: true })
              }}
            />
          </div>
        )}
        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {book.format === 'epub' ? (
            <EpubReader ref={engine} {...engineProps} />
          ) : book.format === 'pdf' ? (
            <PdfReader ref={engine} {...engineProps} />
          ) : (
            <FlowReader ref={engine} format={book.format} {...engineProps} />
          )}
          {!immersive && (
            <footer className="flex h-10 shrink-0 items-center gap-3 border-t border-line/70 bg-surface/70 px-4 text-xs text-ink-2">
              {toc.length > 0 && (
                <nav aria-label="章节导航" className="flex shrink-0 items-center gap-1">
                  {chapterButton(-1)}
                  {chapterButton(1)}
                </nav>
              )}
              <button onClick={toggleSidebar} className="min-w-0 flex-1 truncate text-left hover:text-accent" title="切换目录">
                {loc.chapter || book.title}
              </button>
              {hints.length > 0 && !(sidebar && sideTab === 'cross') && (
                <button
                  onClick={() => (setSidebar(true), setSideTab('cross'))}
                  className="shrink-0 rounded-md bg-amber-soft px-2 py-1 text-amber hover:underline"
                >
                  {new Set(hints.map((h) => h.node)).size} 个跨书关联
                </button>
              )}
              <progress className="h-1 w-[20%] overflow-hidden rounded-full appearance-none [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:bg-accent" value={loc.progress} max={1} aria-label="全书进度" />
              <span className="w-12 text-right font-mono tabular-nums">{(loc.progress * 100).toFixed(1)}%</span>
            </footer>
          )}
        </main>
        {aiOpen && (
          // 宽屏时与正文并排、宽度可拖动；窄窗口（<1200px）时以抽屉覆盖在正文右侧
          <div
            className={`flex h-full w-[var(--ai-w)] max-w-[calc(100%-2rem)] shrink-0 ${book.format === 'pdf' ? 'absolute inset-y-0 right-0 z-30 shadow-2xl' : 'relative max-[1199px]:absolute max-[1199px]:inset-y-0 max-[1199px]:right-0 max-[1199px]:z-30 max-[1199px]:shadow-2xl'}`}
            style={{ '--ai-w': `${aiWidth}px` } as React.CSSProperties}
          >
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整 AI 面板宽度"
              onPointerDown={startAiResize}
              className="absolute inset-y-0 left-0 z-10 w-1.5 -translate-x-1/2 cursor-col-resize transition hover:bg-accent/30"
            />
            <AiPanel
              bookId={book.id}
              title={book.title}
              author={book.author}
              chapter={loc.chapter}
              engine={engine}
              request={aiReq}
              question={aiAsk}
              activeTab={aiTab}
              onTabChange={setAiTab}
              privateMode={isPrivate}
              onCite={jumpFlash}
              onClose={() => setAiOpen(false)}
              onSaveToNote={(extra) => {
                const next = (note ? note.trimEnd() + '\n' : '') + extra
                onNote(next)
                showToast('已存入读书笔记')
              }}
            />
          </div>
        )}
      </div>

      {searchOpen && <SearchPanel search={searchFn} onJump={jumpToHit} onClose={() => setSearchOpen(false)} />}
      {menu && (
        <SelectionMenu
          key={menu.kind === 'selection' ? menu.sel.range : menu.h.id}
          state={menu}
          onHighlight={createHighlight}
          ctx={{ bookId: book.id, title: book.title, chapter: loc.chapter }}
          onExpand={askAi}
          onSaveToNote={(text) => {
            onNote((note ? note.trimEnd() + '\n' : '') + text)
            showToast('已存入读书笔记')
          }}
          onPrivate={async (text) => {
            if (menu?.kind !== 'selection') return
            const range = menu.sel.range
            setMenu(null)
            engine.current?.clearSelection()
            await addPrivatePassage(book.id, text, range)
            showToast('已设为隐私段落：不会出现在任何云端请求中')
          }}
          onGraph={async (text) => {
            if (menu?.kind !== 'selection') return
            const range = menu.sel.range
            setMenu(null)
            engine.current?.clearSelection()
            const n = await addManualNode(book.id, text, loc.chapter, range)
            showToast(`已加入图谱：${n.name}`)
          }}
          onRecolor={recolor}
          onSaveNote={saveNote}
          onDelete={removeHighlight}
          onClose={dismissSelection}
        />
      )}
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
      {graphOpen && (
        <GraphView
          bookId={book.id}
          title={book.title}
          highlights={highlights}
          extract={(sig) => engine.current!.extractChapters(sig)}
          onJump={(t) => {
            setGraphOpen(false)
            requestAnimationFrame(() => jumpFlash(t))
          }}
          onAsk={(n) => {
            setGraphOpen(false)
            setAiOpen(true)
            setAiAsk((a) => ({ id: (a?.id ?? 0) + 1, text: `「${n.name}」在本书中指什么？作者如何展开、与哪些观点相关？` }))
          }}
          onOpenBook={onOpenBook}
          onClose={() => setGraphOpen(false)}
        />
      )}
      {toast && (
        <div className="fixed bottom-8 left-1/2 z-50 -translate-x-1/2 glass px-4 py-2 text-sm">{toast}</div>
      )}
      {timer.showGoalModal && timer.targetMinutes && (
        <GoalReachedModal
          bookTitle={book.title}
          targetMinutes={timer.targetMinutes}
          onExtend={(extra) => timer.extendTarget(extra)}
          onFreeRead={() => {
            timer.setTarget(null)
            timer.setShowGoalModal(false)
          }}
          onRest={() => {
            timer.setShowGoalModal(false)
            void backToLibrary()
          }}
          onClose={() => timer.setShowGoalModal(false)}
        />
      )}
      {statsOpen && (
        <ReadingStatsDialog
          onClose={() => setStatsOpen(false)}
          onOpenBook={onOpenBook}
        />
      )}
    </div>
  )
}
