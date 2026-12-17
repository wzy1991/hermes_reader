/**
 * 阅读时长设置与控制气泡面板（置于阅读器工具栏中）。
 * 支持本次目标时长设置、暂停/继续、提示音开关与查看阅读记录。
 */
import { useRef, useState } from 'react'
import { isSoundEnabled, setSoundEnabled } from '../useReadingTimer'
import { requestNotificationPermission } from '@/lib/notification'
import { useDismissable } from '@/lib/useDismissable'

interface Props {
  elapsedMs: number
  targetMinutes: number | null
  isRunning: boolean
  completed: boolean
  onSetTarget: (m: number | null) => void
  onToggleRunning: () => void
  onRestartSession: () => void
  onOpenStats: () => void
}

/** 格式化毫秒为 mm:ss 或 hh:mm:ss */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

const PRESET_MINUTES = [
  { label: '自由阅读', val: null },
  { label: '15分钟', val: 15 },
  { label: '25分钟', val: 25 },
  { label: '30分钟', val: 30 },
  { label: '45分钟', val: 45 },
  { label: '60分钟', val: 60 },
]

export default function ReadingTimerPopover({
  elapsedMs,
  targetMinutes,
  isRunning,
  completed,
  onSetTarget,
  onToggleRunning,
  onRestartSession,
  onOpenStats,
}: Props) {
  const [open, setOpen] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [sound, setSound] = useState(isSoundEnabled)
  const [customInput, setCustomInput] = useState('')
  const [showCustom, setShowCustom] = useState(false)
  const [notifGranted, setNotifGranted] = useState(
    typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted',
  )
  const wrap = useRef<HTMLDivElement>(null)

  // 点击外部、失焦或按 Esc 关闭弹窗
  useDismissable({
    open,
    onClose: () => {
      setOpen(false)
      setShowCustom(false)
      setConfirmReset(false)
    },
    ref: wrap,
  })

  const handleToggleSound = () => {
    const next = !sound
    setSound(next)
    setSoundEnabled(next)
  }

  const handleRequestNotif = async () => {
    const granted = await requestNotificationPermission()
    setNotifGranted(granted)
  }

  const handleApplyCustom = () => {
    const num = parseInt(customInput, 10)
    if (!isNaN(num) && num > 0) {
      onSetTarget(num)
      setShowCustom(false)
      setCustomInput('')
    }
  }

  const handleRestart = () => {
    // 短时间误点直接重置；长时间需二次点击确认防误触
    if (elapsedMs < 30000 || confirmReset) {
      clearTimeout(resetTimer.current)
      setConfirmReset(false)
      onRestartSession()
    } else {
      setConfirmReset(true)
      clearTimeout(resetTimer.current)
      resetTimer.current = setTimeout(() => setConfirmReset(false), 3500)
    }
  }

  // 进度百分比
  const targetMs = targetMinutes ? targetMinutes * 60 * 1000 : null
  const progressPercent = targetMs ? Math.min(100, (elapsedMs / targetMs) * 100) : 0
  const remainingMs = targetMs ? Math.max(0, targetMs - elapsedMs) : 0

  return (
    <div ref={wrap} className="relative inline-flex items-center">
      {/* 工具栏触发按钮 */}
      <button
        onClick={() => setOpen((v) => !v)}
        title={targetMinutes ? `本次阅读目标：${targetMinutes} 分钟` : '本次阅读计时与设置'}
        aria-label="阅读时长"
        className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-mono tabular-nums transition ${
          open
            ? 'bg-accent/15 text-accent font-medium'
            : completed
              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium'
              : 'text-ink-2 hover:bg-muted hover:text-ink'
        }`}
      >
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>

        <span className="hidden sm:inline">
          {targetMinutes ? (
            completed ? (
              <span className="text-emerald-600 dark:text-emerald-400">已达标 {formatDuration(elapsedMs)}</span>
            ) : (
              <span>
                余 {formatDuration(remainingMs)}
              </span>
            )
          ) : (
            <span>{formatDuration(elapsedMs)}</span>
          )}
        </span>

        {/* 状态小光点 */}
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            completed
              ? 'bg-emerald-500'
              : !isRunning
                ? 'bg-amber-500'
                : targetMinutes
                  ? 'bg-accent animate-pulse'
                  : 'bg-ink-3'
          }`}
        />
      </button>

      {/* 下拉面板 */}
      {open && (
        <div
          role="dialog"
          aria-label="本次阅读时长设置"
          className="glass absolute top-10 right-0 z-50 w-72 rounded-xl p-3 shadow-xl ring-1 ring-line animate-in fade-in zoom-in-95"
        >
          {/* 顶部标题与当前时长 */}
          <div className="flex items-center justify-between border-b border-line pb-2.5">
            <div>
              <div className="text-[11px] font-medium text-ink-3">本次已阅读</div>
              <div className="font-mono text-xl font-bold tracking-tight text-ink tabular-nums">
                {formatDuration(elapsedMs)}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleRestart}
                title="重新开始本次计时（清除本次误读数据）"
                className={`flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition ${
                  confirmReset
                    ? 'bg-danger text-white'
                    : 'bg-muted text-ink-2 hover:bg-muted/80 hover:text-ink'
                }`}
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
                <span>{confirmReset ? '确认重置' : '重新开始'}</span>
              </button>
              <button
                data-reading-timer-control
                onClick={onToggleRunning}
                className={`flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition ${
                  isRunning
                    ? 'bg-muted text-ink-2 hover:bg-muted/80'
                    : 'bg-accent text-accent-contrast hover:opacity-90'
                }`}
              >
                {isRunning ? (
                  <>
                    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
                      <rect x="6" y="4" width="4" height="16" rx="1" />
                      <rect x="14" y="4" width="4" height="16" rx="1" />
                    </svg>
                    <span>暂停</span>
                  </>
                ) : (
                  <>
                    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                    <span>继续</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* 目标进度条（仅在设定了目标时展示） */}
          {targetMinutes !== null && (
            <div className="py-2.5">
              <div className="flex items-center justify-between text-[11px] text-ink-2">
                <span>目标：{targetMinutes} 分钟</span>
                <span className="font-mono tabular-nums">
                  {completed ? '🎉 已达成' : `${Math.floor(progressPercent)}%`}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-line">
                <div
                  className={`h-full transition-all duration-300 ${
                    completed ? 'bg-emerald-500' : 'bg-accent'
                  }`}
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {/* 快捷目标选项 */}
          <div className="pt-2">
            <div className="mb-1.5 text-[11px] font-medium text-ink-3">设定本次目标提醒</div>
            <div className="grid grid-cols-3 gap-1.5">
              {PRESET_MINUTES.map((p) => {
                const active = targetMinutes === p.val
                return (
                  <button
                    key={p.label}
                    onClick={() => {
                      onSetTarget(p.val)
                      setShowCustom(false)
                    }}
                    className={`rounded-md px-2 py-1.5 text-xs transition ${
                      active
                        ? 'bg-accent text-white font-medium shadow-xs'
                        : 'bg-muted/60 text-ink-2 hover:bg-muted hover:text-ink'
                    }`}
                  >
                    {p.label}
                  </button>
                )
              })}
            </div>

            {/* 自定义分钟按钮/输入框 */}
            {!showCustom ? (
              <button
                onClick={() => setShowCustom(true)}
                className="mt-1.5 w-full rounded-md py-1 text-center text-xs text-ink-3 hover:text-accent transition"
              >
                + 自定义分钟数…
              </button>
            ) : (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  type="number"
                  min="1"
                  max="999"
                  placeholder="如 35"
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleApplyCustom()}
                  autoFocus
                  className="flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-ink-3 focus:border-accent focus:outline-hidden"
                />
                <span className="text-xs text-ink-3">分</span>
                <button
                  onClick={handleApplyCustom}
                  className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
                >
                  确定
                </button>
                <button
                  onClick={() => setShowCustom(false)}
                  className="rounded-md px-1.5 py-1 text-xs text-ink-3 hover:text-ink"
                >
                  取消
                </button>
              </div>
            )}
          </div>

          {/* 提醒偏好设置 */}
          <div className="mt-3 border-t border-line pt-2.5 space-y-1.5">
            <label className="flex cursor-pointer items-center justify-between text-xs text-ink-2 hover:text-ink">
              <span>达成提示音</span>
              <input
                type="checkbox"
                checked={sound}
                onChange={handleToggleSound}
                className="rounded-sm accent-accent"
              />
            </label>

            {!notifGranted && (
              <button
                onClick={() => void handleRequestNotif()}
                className="flex w-full items-center justify-between text-left text-xs text-ink-3 hover:text-accent"
              >
                <span>开启系统通知提醒</span>
                <span className="text-[10px] text-accent underline">开启</span>
              </button>
            )}
          </div>

          {/* 底部查看记录入口 */}
          <div className="mt-3 border-t border-line pt-2">
            <button
              onClick={() => {
                setOpen(false)
                onOpenStats()
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs text-accent hover:bg-accent/10 transition font-medium"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18 20V10" />
                <path d="M12 20V4" />
                <path d="M6 20v-6" />
              </svg>
              <span>查看阅读时长记录与统计</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
