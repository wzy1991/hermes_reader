/**
 * 阅读目标达成提示弹窗。
 * 在达到设定的阅读时长时弹出，提醒读者休息或延长阅读时间，并已自动记录。
 */
import { useEffect } from 'react'

interface Props {
  bookTitle: string
  targetMinutes: number
  onExtend: (minutes: number) => void
  onFreeRead: () => void
  onRest: () => void
  onClose: () => void
}

export default function GoalReachedModal({
  bookTitle,
  targetMinutes,
  onExtend,
  onFreeRead,
  onRest,
  onClose,
}: Props) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="goal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs animate-in fade-in"
      onClick={onClose}
    >
      <div
        className="glass relative w-full max-w-sm rounded-2xl p-6 shadow-2xl ring-1 ring-line text-center animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部荣誉徽标 */}
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
          <svg className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
            <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
            <path d="M4 22h16" />
            <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
            <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
            <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
          </svg>
        </div>

        <h3 id="goal-title" className="mt-4 text-lg font-semibold text-ink">
          阅读目标已达成！
        </h3>
        <p className="mt-1.5 text-xs leading-relaxed text-ink-2">
          您已在《<span className="font-medium text-ink">{bookTitle}</span>》中专注阅读了{' '}
          <span className="font-semibold text-accent">{targetMinutes} 分钟</span>。
          <br />
          系统已为您自动记录本次阅读成果。
        </p>

        {/* 快捷选项 */}
        <div className="mt-6 flex flex-col gap-2">
          <button
            onClick={() => onExtend(15)}
            className="flex h-9 w-full items-center justify-center rounded-lg bg-accent text-xs font-medium text-white shadow-sm transition hover:opacity-90"
          >
            继续阅读（+15 分钟）
          </button>
          <div className="flex gap-2">
            <button
              onClick={onFreeRead}
              className="flex h-8 flex-1 items-center justify-center rounded-lg border border-line bg-surface text-xs text-ink-2 transition hover:bg-muted hover:text-ink"
            >
              自由阅读（不设时限）
            </button>
            <button
              onClick={onRest}
              className="flex h-8 flex-1 items-center justify-center rounded-lg border border-line bg-surface text-xs text-ink-2 transition hover:bg-muted hover:text-ink"
            >
              休息（返回书架）
            </button>
          </div>
        </div>

        {/* 关闭小叉叉 */}
        <button
          onClick={onClose}
          aria-label="关闭"
          className="absolute top-3.5 right-3.5 rounded-md p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </div>
  )
}
