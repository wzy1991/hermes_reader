/**
 * 快捷键速查（F1 或 ? 打开）。
 */
const KEYS: [string, string][] = [
  ['← / → / PgUp / PgDn / 空格', '翻页（滚动模式：滚动一屏）'],
  ['Shift + 空格', '上一页（滚动模式：向上滚动一屏）'],
  ['Alt + ↑ / ↓', '上一章 / 下一章'],
  ['↑ / ↓', '滚动几行（翻页模式：翻页）'],
  ['Ctrl + K', '全书搜索'],
  ['Ctrl + = / Ctrl + -', '字号'],
  ['Ctrl + B', '目录 / 标注 / 关联侧栏'],
  ['Ctrl + D', '书签'],
  ['Ctrl + G', '概念图谱'],
  ['Ctrl + Shift + P', '命令面板（列出全部操作）'],
  ['Alt + A', 'AI 伴读面板'],
  ['F11', '沉浸模式'],
  ['Esc', '逐层收起 / 退出沉浸模式'],
  ['选中文字', '浮层里选择翻译 / 解释 / 大白话 / 讨论，结果就地展开'],
]

import { useEffect } from 'react'
import { createPortal } from 'react-dom'

export default function ShortcutHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])
  const modal = (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-ink/50 backdrop-blur-sm" onMouseDown={onClose}>
      <div className="glass w-[440px] max-w-[calc(100vw-32px)] p-6" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="快捷键">
        <div className="font-mono text-[10px] tracking-[0.2em] text-accent">KEYBOARD</div>
        <h2 className="mt-0.5 mb-4 text-lg font-semibold">快捷键</h2>
        <dl className="divide-y divide-line">
          {KEYS.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between py-2 text-sm">
              <dt className="text-ink-2">{v}</dt>
              <dd className="kbd">{k}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}
