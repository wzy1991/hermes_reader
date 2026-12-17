/**
 * 应用内对话框：替代 confirm / prompt，与界面风格保持一致。
 * - Esc 取消；点击遮罩取消；确认按钮在危险操作时使用朱砂色
 * - PromptDialog 打开即选中输入内容，Enter 确认
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

interface ShellProps {
  title: string
  description?: string
  confirmLabel: string
  danger?: boolean
  confirmDisabled?: boolean
  onConfirm: () => void
  onCancel: () => void
  children?: ReactNode
}

function Shell({ title, description, confirmLabel, danger, confirmDisabled, onConfirm, onCancel, children }: ShellProps) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onCancel])

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-ink/25 px-4 backdrop-blur-sm" onMouseDown={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        className="glass w-full max-w-sm p-5"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id="app-dialog-title" className="text-sm font-semibold text-ink">
          {title}
        </h2>
        {description && <p className="mt-1.5 text-xs leading-relaxed text-ink-2">{description}</p>}
        {children}
        <div className="mt-5 flex justify-end gap-2 text-xs">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-line px-3 py-1.5 text-ink-2 transition hover:text-ink"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirmDisabled}
            className={`rounded-lg px-3 py-1.5 font-semibold transition disabled:opacity-40 ${
              danger ? 'bg-danger text-white hover:bg-danger/90' : 'btn-primary'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ConfirmDialog({
  title,
  description,
  confirmLabel = '确定',
  danger,
  onConfirm,
  onCancel,
}: {
  title: string
  description?: string
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <Shell
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      danger={danger}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  )
}

export function PromptDialog({
  title,
  initial,
  confirmLabel = '保存',
  onSubmit,
  onCancel,
}: {
  title: string
  initial: string
  confirmLabel?: string
  onSubmit: (value: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.select(), [])

  const next = value.trim()
  const submit = () => (next ? onSubmit(next) : onCancel())

  return (
    <Shell
      title={title}
      confirmLabel={confirmLabel}
      confirmDisabled={!next}
      onConfirm={submit}
      onCancel={onCancel}
    >
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          }
        }}
        className="mt-3 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none transition focus:border-accent/60 focus:shadow-[0_0_0_2px_rgba(43,101,133,0.15)]"
        aria-label={title}
      />
    </Shell>
  )
}
