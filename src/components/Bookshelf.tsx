/**
 * 书架页（浅色）：三层结构。
 * - 顶栏：品牌、搜索（Ctrl+K）、导入；低频功能收进"更多"
 * - 第二层："继续阅读" 横幅 + "跨书关联" 卡片
 * - 第三层：书库工具条（状态筛选带数量、格式、排序、视图切换）与书籍网格 / 列表
 * 导入结果与后台索引进度在右下角托盘里汇总；重命名、移除确认使用应用内对话框。
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react"
import appIcon from "../../app-icon.svg"
import { useDismissable } from "@/lib/useDismissable"
import { displayFormat, updateBookMeta, type BookRow } from "@/db/books"
import { filterBooks, sortBooks, type SortKey } from "@/library/query"
import type { ImportResult } from "@/import/importBook"
import BookCover from "./BookCover"
import { ConfirmDialog, PromptDialog } from "./Dialog"
import ImportTray from "./ImportTray"
import CommandPalette, { type Command } from "./CommandPalette"
import { setBookPrivacy, usePrivacy } from "@/privacy/privacy"
import { getCrossMeta, rebuildCrossLinks, type CrossMeta } from "@/cross/align"
import { friendly } from "@/ai/errors"
import {
  dismissIndexFailures,
  resolveConsent,
  useIndexQueue,
} from "@/ai/rag/indexQueue"

const SettingsDialog = lazy(() => import("@/ai/ui/SettingsDialog"))
const BackupDialog = lazy(() => import("@/backup/BackupDialog"))
const ReadingStatsDialog = lazy(() => import("./ReadingStatsDialog"))
const DriveDialog = lazy(() => import("./DriveDialog"))
const GithubImportDialog = lazy(() => import("./GithubImportDialog"))
const UpdateDialog = lazy(() => import("./UpdateDialog"))

interface Props {
  books: BookRow[]
  importing: boolean
  /** 本次选择的文件数 */
  importTotal: number
  results: ImportResult[]
  onOpen: (
    b: BookRow,
    opts?: { jumpTo?: string; initialAiTab?: "summary" | "translate" },
  ) => void
  onOpenById: (id: string) => void
  onChanged: () => void
  onDelete: (b: BookRow) => void
  onPickFiles: (f: File[]) => void
  onRetry: (name: string) => void
  onDismissResults: () => void
}

type FormatFilter = "all" | "epub" | "pdf" | "txt" | "mobi" | "azw3" | "github"
type StatusFilter = "all" | "reading" | "unread" | "completed"
type ViewMode = "grid" | "list"

const SORTS: { key: SortKey; label: string }[] = [
  { key: "recent", label: "最近阅读" },
  { key: "added", label: "最近导入" },
  { key: "title", label: "书名" },
]

const FORMATS: { key: FormatFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "epub", label: "EPUB" },
  { key: "pdf", label: "PDF" },
  { key: "txt", label: "TXT" },
  { key: "mobi", label: "MOBI" },
  { key: "azw3", label: "AZW3" },
  { key: "github", label: "GitHub" },
]

const STATUS_LABELS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "reading", label: "在读" },
  { key: "unread", label: "未读" },
  { key: "completed", label: "已读完" },
]

const ago = (t: number | null) => {
  if (!t) return "未开始"
  const m = Math.round((Date.now() - t) / 60000)
  if (m < 1) return "刚刚阅读"
  if (m < 60) return `${m} 分钟前`
  if (m < 1440) return `${Math.round(m / 60)} 小时前`
  if (m < 43200) return `${Math.round(m / 1440)} 天前`
  return `${Math.round(m / 43200)} 个月前`
}

const isReading = (b: BookRow) => b.progress > 0 && b.progress < 0.99
const isUnread = (b: BookRow) => !b.last_read_at || b.progress === 0
const isCompleted = (b: BookRow) => b.progress >= 0.99

type DialogState = { kind: "rename" | "remove"; book: BookRow } | null

/** 顶栏"更多"菜单：备份、AI 设置、阅读时长记录、命令面板 */
function ShelfMenu({
  onDrive,
  onBackup,
  onAi,
  onStats,
  onPalette,
  onUpdate,
}: {
  onDrive: () => void
  onBackup: () => void
  onAi: () => void
  onStats: () => void
  onPalette: () => void
  onUpdate: () => void
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  useDismissable({
    open,
    onClose: () => setOpen(false),
    ref: wrap,
  })

  const item = (label: string, hint: string, run: () => void) => (
    <button
      role="menuitem"
      onClick={() => (setOpen(false), run())}
      className="flex w-full items-center justify-between gap-4 px-3 py-2 text-left text-xs text-ink transition hover:bg-muted"
    >
      <span>{label}</span>
      {hint && <span className="font-mono text-xs text-ink-3">{hint}</span>}
    </button>
  )

  return (
    <div ref={wrap} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs text-ink-2 transition hover:text-ink"
      >
        更多
        <span className="text-ink-3">▾</span>
      </button>
      {open && (
        <div
          role="menu"
          className="glass absolute top-10 right-0 z-50 w-56 overflow-hidden py-1"
        >
          {item("Google 云盘图书", "", onDrive)}
          {item("阅读时长与记录", "", onStats)}
          {item("备份与恢复", "", onBackup)}
          {item("AI 伴读设置", "", onAi)}
          {item("检查更新", "", onUpdate)}
          <div className="my-1 border-t border-line" />
          {item("命令面板", "Ctrl ⇧ P", onPalette)}
        </div>
      )}
    </div>
  )
}

export default function Bookshelf({
  books,
  importing,
  importTotal,
  results,
  onOpen,
  onChanged,
  onDelete,
  onPickFiles,
  onRetry,
  onDismissResults,
}: Props) {
  const [q, setQ] = useState("")
  const [sort, setSort] = useState<SortKey>("recent")
  const [formatFilter, setFormatFilter] = useState<FormatFilter>("all")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    return localStorage.getItem("hermes_view_mode") as ViewMode || "grid"
  })

  const [aiSettings, setAiSettings] = useState<false | "ai" | "privacy">(false)
  const [ctx, setCtx] = useState<{ book: BookRow; x: number; y: number } | null>(
    null,
  )
  const [backupOpen, setBackupOpen] = useState(false)
  const [driveOpen, setDriveOpen] = useState(false)
  const [githubOpen, setGithubOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [crossMeta, setCrossMeta] = useState<CrossMeta | null>(null)
  const [crossBusy, setCrossBusy] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [notice, setNotice] = useState<{
    text: string
    tone: "ok" | "error"
  } | null>(null)
  const queue = useIndexQueue()
  const privacy = usePrivacy()
  const input = useRef<HTMLInputElement>(null)
  const search = useRef<HTMLInputElement>(null)

  const handleSetViewMode = (mode: ViewMode) => {
    setViewMode(mode)
    localStorage.setItem("hermes_view_mode", mode)
  }

  /** 底部提示：几秒后自动消失 */
  const flash = (text: string, tone: "ok" | "error" = "ok") => {
    setNotice({ text, tone })
    setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 4000)
  }

  // 过滤与排序
  const shown = useMemo(() => {
    let list = filterBooks(books, q)
    if (formatFilter !== "all") {
      list = list.filter((b) => displayFormat(b) === formatFilter)
    }
    if (statusFilter === "reading") list = list.filter(isReading)
    else if (statusFilter === "unread") list = list.filter(isUnread)
    else if (statusFilter === "completed") list = list.filter(isCompleted)
    return sortBooks(list, sort)
  }, [books, q, formatFilter, statusFilter, sort])

  const counts: Record<StatusFilter, number> = {
    all: books.length,
    reading: books.filter(isReading).length,
    unread: books.filter(isUnread).length,
    completed: books.filter(isCompleted).length,
  }
  const current = sortBooks(books, "recent").find((b) => b.last_read_at)

  useEffect(() => void getCrossMeta().then((m) => setCrossMeta(m ?? null)), [])

  const rebuildCross = async () => {
    setCrossBusy("计算关联…")
    try {
      setCrossMeta(
        await rebuildCrossLinks(setCrossBusy, new AbortController().signal),
      )
      setCrossBusy(null)
    } catch (e) {
      setCrossBusy(null)
      flash(`跨书关联失败：${friendly(e)}`, "error")
    }
  }

  const ctxRef = useRef<HTMLDivElement>(null)

  // 右键菜单关闭逻辑：点击外部、失焦或按 Esc 关闭
  useDismissable({
    open: !!ctx,
    onClose: () => setCtx(null),
    ref: ctxRef,
  })

  // Ctrl+K 聚焦搜索；Ctrl+Shift+P 打开命令面板
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      if (e.key.toLowerCase() === "k" && !e.shiftKey) {
        e.preventDefault()
        search.current?.focus()
      } else if (e.key.toLowerCase() === "p" && e.shiftKey) {
        e.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener("keydown", h)
    return () => window.removeEventListener("keydown", h)
  }, [])

  const commands: Command[] = [
    { id: "updates", group: "设置", label: "检查更新", run: () => setUpdateOpen(true) },
    {
      id: "import",
      group: "书库",
      label: "导入书籍",
      run: () => input.current?.click(),
    },
    { id: "drive", group: "书库", label: "Google 云盘图书", run: () => setDriveOpen(true) },
    {
      id: "github-import",
      group: "书库",
      label: "从 GitHub 导入文档/电子书",
      run: () => setGithubOpen(true),
    },
    {
      id: "search",
      group: "书库",
      label: "搜索书名或作者",
      shortcut: "Ctrl K",
      run: () => search.current?.focus(),
    },
    {
      id: "grid",
      group: "视图",
      label: "切换为网格视图",
      run: () => handleSetViewMode("grid"),
    },
    {
      id: "list",
      group: "视图",
      label: "切换为列表视图",
      run: () => handleSetViewMode("list"),
    },
    {
      id: "sort-recent",
      group: "排序",
      label: "按最近阅读排序",
      run: () => setSort("recent"),
    },
    {
      id: "sort-added",
      group: "排序",
      label: "按最近导入排序",
      run: () => setSort("added"),
    },
    {
      id: "sort-title",
      group: "排序",
      label: "按书名排序",
      run: () => setSort("title"),
    },
    {
      id: "cross",
      group: "关联",
      label: crossMeta ? "重新计算跨书关联" : "计算跨书关联",
      run: () => void rebuildCross(),
    },
    {
      id: "stats",
      group: "统计",
      label: "查看阅读时长与记录统计",
      run: () => setStatsOpen(true),
    },
    {
      id: "backup",
      group: "设置",
      label: "备份与恢复",
      run: () => setBackupOpen(true),
    },
    {
      id: "ai",
      group: "设置",
      label: "AI 伴读设置",
      run: () => setAiSettings("ai"),
    },
  ]

  return (
    <div className={`mx-auto flex min-h-full min-w-0 max-w-[1520px] flex-col px-4 pt-5 sm:px-6 ${books.length ? 'pb-24' : 'pb-6'}`}>
      {/* 第一层：顶栏 */}
      <header className="flex flex-wrap items-center gap-3 border-b border-line pb-4 [&_button]:shrink-0 [&_button]:whitespace-nowrap">
        <div className="flex shrink-0 items-center gap-2">
          <img src={appIcon} alt="" width="32" height="32" />
          <span className="text-sm font-semibold tracking-tight text-ink">
            知阅
          </span>
        </div>

        <label className="relative block min-w-0 flex-1 basis-48 max-w-md">
          <span className="sr-only">搜索</span>
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3">
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.35-4.35" />
            </svg>
          </span>
          <input
            ref={search}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索书名或作者"
            className="w-full rounded-lg border border-line bg-surface py-2 pr-14 pl-9 text-xs text-ink placeholder-ink-3 outline-none transition focus:border-accent/60 focus:shadow-[0_0_0_2px_rgba(43,101,133,0.15)]"
          />
          {q ? (
            <button
              onClick={() => setQ("")}
              aria-label="清空搜索"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-ink-3 hover:text-ink"
            >
              ✕
            </button>
          ) : (
            <span className="kbd absolute top-1/2 right-2 -translate-y-1/2 text-[0.5625rem]">
              Ctrl K
            </span>
          )}
        </label>

        <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
          <button
            onClick={() => setStatsOpen(true)}
            title="查看阅读时长记录与统计"
            className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs text-ink-2 transition hover:bg-muted hover:text-ink"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M18 20V10" />
              <path d="M12 20V4" />
              <path d="M6 20v-6" />
            </svg>
            <span>阅读时长</span>
          </button>
          <ShelfMenu
            onDrive={() => setDriveOpen(true)}
            onBackup={() => setBackupOpen(true)}
            onAi={() => setAiSettings("ai")}
            onStats={() => setStatsOpen(true)}
            onPalette={() => setPaletteOpen(true)}
            onUpdate={() => setUpdateOpen(true)}
          />
          <button
            onClick={() => setGithubOpen(true)}
            title="从 GitHub 导入开源电子书与在线文档"
            className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs text-ink-2 transition hover:border-accent/60 hover:text-ink"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
              />
            </svg>
            <span>GitHub 导入</span>
          </button>
          <button
            onClick={() => input.current?.click()}
            className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold shadow-sm transition hover:scale-[1.02]"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            <span>{importing ? "导入中…" : "导入书籍"}</span>
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept=".epub,.pdf,.txt,.mobi,.azw3"
            className="hidden"
            onChange={(e) => {
              onPickFiles([...(e.target.files ?? [])])
              e.target.value = ""
            }}
          />
        </div>
      </header>

      {updateOpen && <Suspense fallback={null}><UpdateDialog onClose={() => setUpdateOpen(false)} /></Suspense>}
      {backupOpen && (
        <Suspense fallback={null}>
          <BackupDialog onClose={() => setBackupOpen(false)} />
        </Suspense>
      )}
      {driveOpen && (
        <Suspense fallback={null}>
          <DriveDialog onClose={() => setDriveOpen(false)} onRead={(book) => {
            setDriveOpen(false)
            onChanged()
            onOpen(book)
          }} />
        </Suspense>
      )}
      {githubOpen && (
        <Suspense fallback={null}>
          <GithubImportDialog
            onClose={() => setGithubOpen(false)}
            onSuccess={() => onChanged()}
            onOpenBook={(b) => {
              setGithubOpen(false)
              onOpen(b)
            }}
          />
        </Suspense>
      )}
      {aiSettings && (
        <Suspense fallback={null}>
          <SettingsDialog
            initialTab={aiSettings === "privacy" ? "privacy" : undefined}
            onClose={() => setAiSettings(false)}
          />
        </Suspense>
      )}
      {statsOpen && (
        <Suspense fallback={null}>
          <ReadingStatsDialog
            onClose={() => setStatsOpen(false)}
            onOpenBook={(id) => {
              const target = books.find((x) => x.id === id)
              if (target) onOpen(target)
            }}
          />
        </Suspense>
      )}

      {/* 第二层：继续阅读 + 跨书关联 */}
      {!q && books.length > 0 && <div
        className={`mt-5 grid gap-4 ${
          current && !q && books.length >= 2 ? "lg:grid-cols-[minmax(0,1fr)_280px]" : ""
        }`}
      >
        {current && !q && (
          <section className="flex flex-wrap items-center gap-4 rounded-xl border border-line bg-surface p-4">
            <button
              onClick={() => onOpen(current)}
              aria-label={`打开《${current.title}》`}
              className="aspect-[2/3] w-14 shrink-0 overflow-hidden rounded-md border border-line bg-canvas"
            >
              <BookCover book={current} />
            </button>
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-mono text-xs tracking-wider text-accent">
                {current.progress >= 0.99 ? "最近读完" : "继续阅读"}
              </p>
              <p className="mt-1 truncate font-serif text-base font-semibold text-ink">
                {current.title}
              </p>
              <p className="mt-0.5 truncate text-xs text-ink-3">
                {current.author || "佚名"} · {ago(current.last_read_at)}
              </p>
              <div className="mt-2.5 flex max-w-md items-center gap-3">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: `${Math.round(current.progress * 100)}%` }}
                  />
                </div>
                <span className="shrink-0 font-mono text-xs tabular-nums text-ink-2">
                  {Math.round(current.progress * 100)}%
                </span>
              </div>
            </div>
            <button
              onClick={() => onOpen(current)}
              className="btn-primary shrink-0 rounded-lg px-4 py-2 text-xs font-semibold shadow-sm transition hover:scale-[1.02]"
            >
              {current.progress >= 0.99 ? "再读一遍" : "继续阅读"}
            </button>
          </section>
        )}

        {!q && books.length >= 2 && (
          <section className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-surface p-4 text-xs">
            <div>
              <p className="font-mono text-xs tracking-wider text-amber">
                跨书关联
              </p>
              {crossMeta ? (
                <p className="mt-1.5 text-sm text-ink">
                  <span className="font-mono font-semibold">
                    {crossMeta.concepts}
                  </span>{" "}
                  个跨书概念
                  <span className="text-ink-3"> · </span>
                  <span className="font-mono font-semibold">
                    {crossMeta.links}
                  </span>{" "}
                  条语义链接
                </p>
              ) : (
                <p className="mt-1.5 leading-relaxed text-ink-2">
                  为两本以上的书计算关联后，这里会显示跨书概念数量。
                </p>
              )}
            </div>
            <button
              onClick={rebuildCross}
              disabled={!!crossBusy}
              className="self-start rounded-lg border border-line px-3 py-1.5 text-ink-2 transition hover:border-accent/50 hover:text-ink disabled:opacity-50"
            >
              {crossBusy ?? (crossMeta ? "重新计算关联" : "计算关联")}
            </button>
          </section>
        )}
      </div>}

      {/* 第三层：书库工具条 */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap rounded-lg border border-line bg-muted p-0.5">
            {STATUS_LABELS.map((s) => (
              <button
                key={s.key}
                onClick={() => setStatusFilter(s.key)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 transition ${
                  statusFilter === s.key
                    ? "bg-surface font-medium text-ink shadow-sm ring-1 ring-line"
                    : "text-ink-3 hover:text-ink"
                }`}
              >
                {s.label}
                <span className="font-mono text-xs text-ink-3">
                  {counts[s.key]}
                </span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap rounded-lg border border-line bg-muted p-0.5">
            {FORMATS.map((f) => (
              <button
                key={f.key}
                onClick={() => setFormatFilter(f.key)}
                className={`rounded-md px-2.5 py-1 font-mono transition ${
                  formatFilter === f.key
                    ? "bg-surface font-semibold text-ink shadow-sm ring-1 ring-line"
                    : "text-ink-3 hover:text-ink"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-line bg-muted p-0.5">
            {SORTS.map((s) => (
              <button
                key={s.key}
                onClick={() => setSort(s.key)}
                className={`rounded-md px-2.5 py-1 transition ${
                  sort === s.key
                    ? "bg-surface font-medium text-ink shadow-sm ring-1 ring-line"
                    : "text-ink-3 hover:text-ink"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="flex rounded-lg border border-line bg-muted p-0.5">
            <button
              onClick={() => handleSetViewMode("grid")}
              title="网格视图"
              aria-label="网格视图"
              className={`rounded-md p-1.5 transition ${
                viewMode === "grid"
                  ? "bg-surface text-ink shadow-sm ring-1 ring-line"
                  : "text-ink-3 hover:text-ink"
              }`}
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="14" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
              </svg>
            </button>
            <button
              onClick={() => handleSetViewMode("list")}
              title="列表视图"
              aria-label="列表视图"
              className={`rounded-md p-1.5 transition ${
                viewMode === "list"
                  ? "bg-surface text-ink shadow-sm ring-1 ring-line"
                  : "text-ink-3 hover:text-ink"
              }`}
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <line x1="8" y1="6" x2="21" y2="6" />
                <line x1="8" y1="12" x2="21" y2="12" />
                <line x1="8" y1="18" x2="21" y2="18" />
                <line x1="3" y1="6" x2="3.01" y2="6" />
                <line x1="3" y1="12" x2="3.01" y2="12" />
                <line x1="3" y1="18" x2="3.01" y2="18" />
              </svg>
            </button>
          </div>
          <span className="ml-1 font-mono text-xs text-ink-3">
            共 {shown.length} 本
          </span>
        </div>
      </div>

      {/* 书架陈列区 */}
      {books.length === 0 ? (
        <div
          onClick={() => input.current?.click()}
          className="mt-6 flex min-h-40 flex-1 cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-line bg-surface/60 px-4 py-6 text-center transition hover:border-accent/50 hover:bg-surface"
        >
          <div className="grid h-12 w-12 place-items-center rounded-xl border border-line bg-muted text-ink-2">
            <svg
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M12 5v14" />
              <path d="m19 12-7 7-7-7" />
            </svg>
          </div>
          <p className="text-sm font-medium text-ink">
            把 EPUB / PDF / TXT / MOBI / AZW3 拖入窗口，或点击此处选择
          </p>
          <p className="font-mono text-xs text-ink-3">
            自动解析元数据与章节，导入后在后台建立全书问答索引
          </p>
        </div>
      ) : shown.length === 0 ? (
        <div className="py-28 text-center">
          <p className="text-sm text-ink-2">没有匹配「{q}」的书籍</p>
          <button
            onClick={() => {
              setQ("")
              setFormatFilter("all")
              setStatusFilter("all")
            }}
            className="mt-2 text-xs text-accent hover:underline"
          >
            清空所有筛选
          </button>
        </div>
      ) : viewMode === "grid" ? (
        /* 网格视图 */
        <div className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
          {shown.map((b) => {
            const pct = Math.round(b.progress * 100)
            return (
              <div
                key={b.id}
                className="group relative flex flex-col justify-between rounded-xl border border-line bg-surface p-3 transition duration-200 hover:-translate-y-1 hover:border-accent/40 hover:shadow-[0_12px_28px_-12px_rgba(22,32,44,0.35)]"
                onContextMenu={(e) => {
                  e.preventDefault()
                  setCtx({
                    book: b,
                    x: Math.min(e.clientX, innerWidth - 220),
                    y: Math.min(e.clientY, innerHeight - 200),
                  })
                }}
              >
                {/* 封面封套 */}
                <button
                  onClick={() => onOpen(b)}
                  aria-label={`打开《${b.title}》`}
                  className="relative aspect-[2/3] w-full overflow-hidden rounded-lg bg-canvas text-left"
                >
                  <BookCover book={b} />

                  {/* 格式标签 */}
                  <span className="absolute top-2 left-2 rounded bg-ink/70 px-1.5 py-0.5 font-mono text-[0.5625rem] font-semibold text-white uppercase backdrop-blur">
                    {displayFormat(b)}
                  </span>

                  {/* 隐私锁 */}
                  {privacy.books.has(b.id) && (
                    <span className="absolute top-2 right-2 rounded bg-ink/70 px-1.5 py-0.5 text-xs text-amber-soft backdrop-blur">
                      🔒
                    </span>
                  )}
                </button>

                {/* 卡片信息区 */}
                <div className="mt-3">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span
                      className={
                        pct > 0
                          ? "font-mono text-accent"
                          : "font-mono text-ink-3"
                      }
                    >
                      {pct > 0 ? `已读 ${pct}%` : "未读"}
                    </span>
                    <span className="max-w-[80px] truncate font-mono text-xs text-ink-3">
                      {b.author || "佚名"}
                    </span>
                  </div>

                  {/* 细线进度条 */}
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-accent transition-all duration-300"
                      style={{ width: `${Math.max(pct > 0 ? 3 : 0, pct)}%` }}
                    />
                  </div>

                  {/* 上次阅读时间 */}
                  <p className="mt-1.5 font-mono text-[0.65625rem] text-ink-3">
                    {b.last_read_at ? ago(b.last_read_at) : "未开始"}
                  </p>

                  {/* 书名 */}
                  <button
                    onClick={() => onOpen(b)}
                    className="mt-1 line-clamp-2 text-left text-xs leading-snug font-medium text-ink transition hover:text-accent"
                  >
                    {b.title}
                  </button>
                </div>

                {/* 卡片右上角操作按钮：常驻可见，便于触屏与键盘使用 */}
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    const rect = e.currentTarget.getBoundingClientRect()
                    setCtx({
                      book: b,
                      x: Math.min(rect.left, innerWidth - 220),
                      y: Math.min(rect.bottom + 4, innerHeight - 200),
                    })
                  }}
                  className="absolute top-4 right-4 z-10 grid h-7 w-7 place-items-center rounded-md border border-line bg-surface/95 text-ink-2 shadow-sm transition hover:border-accent/50 hover:text-ink"
                  title="更多操作"
                  aria-label={`《${b.title}》更多操作`}
                >
                  ⋯
                </button>
              </div>
            )
          })}
        </div>
      ) : (
        /* 列表视图 */
        <div className="mt-4 overflow-hidden rounded-xl border border-line bg-surface">
          <div className="grid grid-cols-[auto_minmax(0,1fr)_4.5rem_6rem_6rem] items-center gap-2 border-b border-line px-4 py-2.5 font-mono text-xs tracking-wider text-ink-3 min-[1100px]:grid-cols-[auto_minmax(0,1fr)_4.5rem_8rem_7rem_6rem] min-[1100px]:gap-4">
            <span className="w-9">封面</span>
            <span>书名 / 作者</span>
            <span>格式</span>
            <span>阅读进度</span>
            <span className="hidden min-[1100px]:block">最后阅读</span>
            <span className="text-right">操作</span>
          </div>

          <ul className="divide-y divide-line">
            {shown.map((b) => (
              <li
                key={b.id}
                className="group grid grid-cols-[auto_minmax(0,1fr)_4.5rem_6rem_6rem] items-center gap-2 px-4 py-2.5 transition hover:bg-ink/[0.03] min-[1100px]:grid-cols-[auto_minmax(0,1fr)_4.5rem_8rem_7rem_6rem] min-[1100px]:gap-4"
                onContextMenu={(e) => {
                  e.preventDefault()
                  setCtx({
                    book: b,
                    x: Math.min(e.clientX, innerWidth - 220),
                    y: Math.min(e.clientY, innerHeight - 200),
                  })
                }}
              >
                <button
                  onClick={() => onOpen(b)}
                  aria-label={`打开《${b.title}》`}
                  className="aspect-[2/3] w-9 shrink-0 overflow-hidden rounded border border-line bg-canvas"
                >
                  <BookCover book={b} />
                </button>

                <div className="min-w-0 pr-2">
                  <button
                    onClick={() => onOpen(b)}
                    className="w-full truncate text-left text-xs font-medium text-ink transition hover:text-accent"
                  >
                    {b.title}
                  </button>
                  <p className="truncate text-xs text-ink-3">
                    {b.author || "佚名"}
                  </p>
                </div>

                <div>
                  <span className="rounded bg-ink/[0.05] px-2 py-0.5 font-mono text-xs uppercase text-ink-2">
                    {displayFormat(b)}
                  </span>
                </div>

                <div className="flex items-center gap-2.5 pr-4">
                  <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${Math.round(b.progress * 100)}%` }}
                    />
                  </div>
                  <span className="font-mono text-xs tabular-nums text-ink-2">
                    {Math.round(b.progress * 100)}%
                  </span>
                </div>

                <span className="hidden font-mono text-xs text-ink-3 min-[1100px]:block">
                  {ago(b.last_read_at)}
                </span>

                <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                  <button
                    onClick={() => onOpen(b)}
                    className="rounded border border-line px-2.5 py-1 text-xs text-ink-2 transition hover:border-accent hover:text-ink"
                  >
                    阅读
                  </button>
                  <button
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect()
                      setCtx({
                        book: b,
                        x: Math.min(rect.left, innerWidth - 220),
                        y: Math.min(rect.bottom + 4, innerHeight - 200),
                      })
                    }}
                    aria-label={`《${b.title}》更多操作`}
                    className="grid h-7 w-7 place-items-center rounded text-ink-3 transition hover:bg-ink/[0.05] hover:text-ink"
                  >
                    ⋯
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 右键 / 更多操作菜单 */}
      {ctx && (
        <div
          ref={ctxRef}
          className="glass fixed z-50 w-52 overflow-hidden py-1 text-xs"
          style={{ left: ctx.x, top: ctx.y }}
          onMouseDown={(e) => e.stopPropagation()}
          role="menu"
        >
          <div className="truncate border-b border-line px-3.5 py-2 font-mono text-xs text-ink-3">
            {ctx.book.title}
          </div>
          <button
            role="menuitem"
            onClick={() => (setCtx(null), onOpen(ctx.book))}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-ink transition hover:bg-muted"
          >
            <span>📖</span>
            <span>打开阅读</span>
          </button>
          <button
            role="menuitem"
            onClick={() => (
              setCtx(null), onOpen(ctx.book, { initialAiTab: "summary" })
            )}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-ink transition hover:bg-muted"
          >
            <span>📑</span>
            <span>全书精读总结</span>
          </button>
          <button
            role="menuitem"
            onClick={() => (
              setCtx(null), onOpen(ctx.book, { initialAiTab: "translate" })
            )}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-ink transition hover:bg-muted"
          >
            <span>🌐</span>
            <span>英文书籍翻译</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              const b = ctx.book
              setCtx(null)
              setDialog({ kind: "rename", book: b })
            }}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-ink transition hover:bg-muted"
          >
            <span>✏️</span>
            <span>重命名</span>
          </button>
          <button
            role="menuitem"
            onClick={async () => {
              const b = ctx.book
              setCtx(null)
              try {
                const { exportNotes } = await import("@/notes/exportNotes")
                flash(await exportNotes(b.id))
              } catch (e) {
                flash(`导出失败：${friendly(e)}`, "error")
              }
            }}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-ink transition hover:bg-muted"
          >
            <span>📝</span>
            <span>导出笔记 (Markdown)</span>
          </button>
          <button
            role="menuitem"
            onClick={async () => {
              const b = ctx.book
              setCtx(null)
              await setBookPrivacy(b.id, !privacy.books.has(b.id))
              onChanged()
            }}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-ink transition hover:bg-muted"
          >
            <span>🔒</span>
            <span>
              {privacy.books.has(ctx.book.id) ? "关闭隐私模式" : "开启隐私模式"}
            </span>
          </button>
          <div className="my-1 border-t border-line" />
          <button
            role="menuitem"
            onClick={() => {
              const b = ctx.book
              setCtx(null)
              setDialog({ kind: "remove", book: b })
            }}
            className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-danger transition hover:bg-danger/10"
          >
            <span>🗑️</span>
            <span>移除书籍</span>
          </button>
        </div>
      )}

      {/* 应用内对话框 */}
      {dialog?.kind === "rename" && (
        <PromptDialog
          title="修改书名"
          initial={dialog.book.title}
          confirmLabel="保存"
          onCancel={() => setDialog(null)}
          onSubmit={async (title) => {
            const id = dialog.book.id
            const changed = title !== dialog.book.title
            setDialog(null)
            if (changed) {
              await updateBookMeta(id, title)
              onChanged()
            }
          }}
        />
      )}
      {dialog?.kind === "remove" && (
        <ConfirmDialog
          title={`移除《${dialog.book.title}》？`}
          description="关联的高亮、批注与笔记将一并删除，此操作无法撤销。"
          confirmLabel="移除"
          danger
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            const b = dialog.book
            setDialog(null)
            onDelete(b)
          }}
        />
      )}
      {queue.consent && (
        <ConfirmDialog
          title="用云端服务建立全书问答索引？"
          description={`书籍正文会发送到 ${queue.consent.host} 生成向量，用于全书问答。同一服务只需确认一次。`}
          confirmLabel="开始建立"
          onCancel={() => resolveConsent(false)}
          onConfirm={() => resolveConsent(true)}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          commands={commands}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {/* 导入与索引托盘 */}
      <ImportTray
        importing={importing}
        total={importTotal}
        results={results}
        index={queue}
        onRetry={onRetry}
        onDismiss={() => {
          onDismissResults()
          dismissIndexFailures()
        }}
      />

      {/* 底部提示：导出结果、错误信息 */}
      {notice && (
        <div
          role="status"
          className={`glass fixed bottom-6 left-1/2 z-[80] max-w-[90vw] -translate-x-1/2 px-4 py-2 text-xs ${
            notice.tone === "error" ? "text-danger" : "text-ink"
          }`}
        >
          {notice.text}
        </div>
      )}
    </div>
  )
}
