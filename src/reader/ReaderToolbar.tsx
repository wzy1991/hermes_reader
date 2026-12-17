/**
 * 阅读器工具条（浅色）：三段结构。
 * - 左：书架、目录、搜索
 * - 中：书名与章节（点击展开目录）
 * - 右：阅读计时器、排版、书签、AI 伴读（单一入口），更多（阅读记录、知识图谱、隐私、沉浸、命令面板、快捷键）
 * 非沉浸模式常驻顶部；沉浸模式下浮在正文上方，点正文中央召唤与收起。
 */
import { useRef, useState, type ReactNode } from 'react'
import type { LayoutPrefs } from './layoutPrefs'
import LayoutPanel from './panels/LayoutPanel'
import ReadingTimerPopover from './panels/ReadingTimerPopover'
import { useDismissable } from '@/lib/useDismissable'

interface Props {
  title: string
  chapter: string
  prefs: LayoutPrefs
  floating: boolean
  sidebarOpen: boolean
  bookmarked: boolean
  layoutOpen: boolean
  setLayoutOpen: (v: boolean) => void
  onPrefs: (fn: (p: LayoutPrefs) => LayoutPrefs) => void
  onResetPrefs: () => void
  onBack: () => void
  onSidebar: () => void
  onSearch: () => void
  onBookmark: () => void
  onImmersive: () => void
  aiOpen: boolean
  onAi: () => void
  onGraph: () => void
  privateMode: boolean
  onPrivacy: () => void
  onPalette: () => void
  onHelp: () => void
  onHide: () => void
  timerProps?: {
    elapsedMs: number
    targetMinutes: number | null
    isRunning: boolean
    completed: boolean
    onSetTarget: (m: number | null) => void
    onToggleRunning: () => void
    onRestartSession: () => void
    onOpenStats: () => void
  }
  onOpenStats?: () => void
}

/** 工具按钮：图标 + 文字标签；窄窗口时隐藏文字，保留图标 */
function Tool({
  label,
  kbd,
  active,
  onClick,
  children,
}: {
  label: string
  kbd?: string
  active?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      title={kbd ? `${label}（${kbd}）` : label}
      aria-label={label}
      aria-pressed={active}
      className={`flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap transition ${
        active ? 'bg-accent/10 font-medium text-accent' : 'text-ink-2 hover:bg-muted hover:text-ink'
      }`}
    >
      {children}
      <span className="max-[1000px]:hidden">{label}</span>
    </button>
  )
}

const Icon = ({ children }: { children: ReactNode }) => (
  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    {children}
  </svg>
)

/** 更多：低频功能收进一个菜单 */
function MoreMenu(p: Pick<Props, 'floating' | 'privateMode' | 'onGraph' | 'onPrivacy' | 'onImmersive' | 'onPalette' | 'onHelp' | 'onOpenStats'>) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  useDismissable({
    open,
    onClose: () => setOpen(false),
    ref: wrap,
  })

  const item = (label: string, hint: string, run?: () => void) => (
    <button
      role="menuitem"
      onClick={() => {
        setOpen(false)
        run?.()
      }}
      className="flex w-full items-center justify-between gap-4 px-3 py-2 text-left text-xs text-ink transition hover:bg-muted"
    >
      <span>{label}</span>
      {hint && <span className="font-mono text-[10px] text-ink-3">{hint}</span>}
    </button>
  )

  return (
    <div ref={wrap} className="relative">
      <Tool label="更多" active={open} onClick={() => setOpen((v) => !v)}>
        <Icon>
          <circle cx="5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="19" cy="12" r="1.6" />
        </Icon>
      </Tool>
      {open && (
        <div role="menu" className="glass absolute top-10 right-0 z-50 w-60 overflow-hidden py-1">
          {p.onOpenStats && item('阅读时长与记录', '', p.onOpenStats)}
          {item('知识图谱', 'Ctrl G', p.onGraph)}
          {item(p.privateMode ? '隐私模式：已开启' : '隐私模式：未开启', p.privateMode ? '不调用云端' : '点击开启', p.onPrivacy)}
          {item(p.floating ? '退出沉浸阅读' : '沉浸阅读', 'F11', p.onImmersive)}
          <div className="my-1 border-t border-line" />
          {item('命令面板', 'Ctrl ⇧ P', p.onPalette)}
          {item('快捷键列表', '?', p.onHelp)}
        </div>
      )}
    </div>
  )
}

export default function ReaderToolbar(p: Props) {
  const wrap = useRef<HTMLDivElement>(null)

  // 点击外部、失焦或按 Esc 关闭排版面板
  useDismissable({
    open: p.layoutOpen,
    onClose: () => p.setLayoutOpen(false),
    ref: wrap,
  })

  return (
    <header
      className={`z-40 flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface/90 px-2.5 backdrop-blur-xl ${
        p.floating ? 'absolute inset-x-0 top-0 shadow-lg shadow-ink/10' : 'relative'
      }`}
    >
      {/* 左：导航 */}
      <Tool label="书架" onClick={p.onBack}>
        <Icon>
          <path d="m15 18-6-6 6-6" />
        </Icon>
      </Tool>
      <Tool label="目录" kbd="Ctrl+B" active={p.sidebarOpen} onClick={p.onSidebar}>
        <Icon>
          <line x1="3" y1="6" x2="21" y2="6" />
          <line x1="3" y1="12" x2="15" y2="12" />
          <line x1="3" y1="18" x2="18" y2="18" />
        </Icon>
      </Tool>
      <Tool label="搜索" kbd="Ctrl+K" onClick={p.onSearch}>
        <Icon>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.35-4.35" />
        </Icon>
      </Tool>

      {/* 中：书名与章节，点击展开目录 */}
      <button
        onClick={p.onSidebar}
        title="打开目录"
        className="mx-2 flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-2 py-1 text-left text-xs transition hover:bg-muted"
      >
        <span className="truncate font-medium text-ink">{p.title}</span>
        {p.chapter && (
          <>
            <span className="text-ink-3">/</span>
            <span className="truncate text-ink-2">{p.chapter}</span>
          </>
        )}
      </button>

      {/* 右：阅读计时器、阅读设置、书签、AI、更多 */}
      {p.timerProps && (
        <ReadingTimerPopover
          elapsedMs={p.timerProps.elapsedMs}
          targetMinutes={p.timerProps.targetMinutes}
          isRunning={p.timerProps.isRunning}
          completed={p.timerProps.completed}
          onSetTarget={p.timerProps.onSetTarget}
          onToggleRunning={p.timerProps.onToggleRunning}
          onRestartSession={p.timerProps.onRestartSession}
          onOpenStats={p.timerProps.onOpenStats}
        />
      )}

      <div ref={wrap} className="relative">
        <Tool label="排版" kbd="Ctrl +/-" active={p.layoutOpen} onClick={() => p.setLayoutOpen(!p.layoutOpen)}>
          <span className="font-serif text-base font-semibold">Aa</span>
        </Tool>
        {p.layoutOpen && (
          <div className="absolute top-11 right-0 z-50 max-[560px]:fixed max-[560px]:top-14 max-[560px]:right-3">
            <LayoutPanel prefs={p.prefs} onChange={p.onPrefs} onReset={p.onResetPrefs} />
          </div>
        )}
      </div>
      <Tool label={p.bookmarked ? '移除书签' : '添加书签'} kbd="Ctrl+D" active={p.bookmarked} onClick={p.onBookmark}>
        <Icon>
          <path d="m19 21-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" fill={p.bookmarked ? 'currentColor' : 'none'} />
        </Icon>
      </Tool>
      <Tool label="AI 伴读" kbd="Alt+A" active={p.aiOpen} onClick={p.onAi}>
        <Icon>
          <path d="M12 3v3M5.6 5.6l2.1 2.1M18.4 5.6l-2.1 2.1" />
          <rect x="4" y="9" width="16" height="11" rx="3" />
          <circle cx="9" cy="14" r="1.2" fill="currentColor" stroke="none" />
          <circle cx="15" cy="14" r="1.2" fill="currentColor" stroke="none" />
        </Icon>
      </Tool>
      <MoreMenu
        floating={p.floating}
        privateMode={p.privateMode}
        onGraph={p.onGraph}
        onPrivacy={p.onPrivacy}
        onImmersive={p.onImmersive}
        onPalette={p.onPalette}
        onHelp={p.onHelp}
        onOpenStats={p.onOpenStats}
      />
      <Tool label="隐藏菜单栏" onClick={p.onHide}>
        <Icon><path d="m6 15 6-6 6 6" /></Icon>
      </Tool>
    </header>
  )
}
