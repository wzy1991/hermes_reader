/**
 * 命令面板（Ctrl+Shift+P）：列出当前页面的全部操作与快捷键，输入即可过滤。
 * ↑ ↓ 选择，Enter 执行，Esc 关闭。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

export interface Command {
  id: string
  label: string
  /** 分组名，显示在条目左侧 */
  group: string
  shortcut?: string
  run: () => void
}

export default function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => input.current?.focus(), [])
  useEffect(() => setActive(0), [q])

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase()
    if (!k) return commands
    return commands.filter((c) => `${c.label} ${c.group} ${c.shortcut ?? ''}`.toLowerCase().includes(k))
  }, [commands, q])

  const run = (c: Command | undefined) => {
    if (!c) return
    onClose()
    c.run()
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // 面板内的按键不再交给阅读器的全局快捷键（例如空格翻页）
    e.stopPropagation()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(i + 1, shown.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(shown[active])
    } else if (e.key === 'Escape') {
      onClose()
    }
  }

  const current = shown[active]

  return (
    <div className="fixed inset-0 z-[95] flex items-start justify-center bg-ink/25 px-4 pt-[14vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="命令面板" className="glass w-full max-w-lg overflow-hidden" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
          placeholder="输入操作名称…"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-list"
          aria-activedescendant={current ? `cmd-${current.id}` : undefined}
          className="w-full border-b border-line bg-transparent px-4 py-3 text-sm text-ink outline-none placeholder:text-ink-3"
        />
        <ul id="command-list" role="listbox" className="max-h-80 overflow-y-auto py-1.5">
          {shown.length === 0 && <li className="px-4 py-6 text-center text-xs text-ink-3">没有匹配的操作</li>}
          {shown.map((c, i) => (
            <li
              key={c.id}
              id={`cmd-${c.id}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => run(c)}
              className={`flex cursor-pointer items-center gap-3 px-4 py-2 text-sm ${i === active ? 'bg-accent/10 text-ink' : 'text-ink-2'}`}
            >
              <span className="w-12 shrink-0 font-mono text-[10px] text-ink-3">{c.group}</span>
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              {c.shortcut && <span className="kbd">{c.shortcut}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
