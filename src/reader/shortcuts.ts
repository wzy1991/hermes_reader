/**
 * 阅读器快捷键映射（纯函数，便于单测）。
 * 正文 iframe 内的按键也会转发到这里，保证焦点在正文时快捷键同样有效。
 */
export type ReaderAction =
  | 'search' | 'fontUp' | 'fontDown' | 'bookmark' | 'sidebar' | 'immersive' | 'escape' | 'prev' | 'next' | 'lineUp' | 'lineDown' | 'ai' | 'graph' | 'help' | 'palette' | 'prevChapter' | 'nextChapter'

export function actionForKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, typing: boolean): ReaderAction | null {
  const mod = e.ctrlKey || e.metaKey
  if (e.key === 'Escape') return 'escape'
  if (mod && e.shiftKey && (e.key === 'p' || e.key === 'P')) return 'palette'
  if (mod && (e.key === 'k' || e.key === 'K')) return 'search'
  if (mod && (e.key === '=' || e.key === '+')) return 'fontUp'
  if (mod && e.key === '-') return 'fontDown'
  if (e.key === 'F11') return 'immersive'
  if (e.key === 'F1') return 'help'
  if (e.altKey && !mod && (e.key === 'a' || e.key === 'A' || e.key === 'å')) return 'ai'
  if (typing) return null // 输入框内不拦截下面这些键
  if (e.key === '?' && !mod) return 'help'
  if (mod && (e.key === 'd' || e.key === 'D')) return 'bookmark'
  if (mod && (e.key === 'b' || e.key === 'B')) return 'sidebar'
  if (mod && (e.key === 'g' || e.key === 'G')) return 'graph'
  if (e.altKey && !mod && e.key === 'ArrowUp') return 'prevChapter'
  if (e.altKey && !mod && e.key === 'ArrowDown') return 'nextChapter'
  if (!mod && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey))) return 'prev'
  if (!mod && !e.altKey && (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey))) return 'next'
  if (!mod && !e.altKey && e.key === 'ArrowUp') return 'lineUp'
  if (!mod && !e.altKey && e.key === 'ArrowDown') return 'lineDown'
  return null
}

export const isTypingTarget = (t: EventTarget | null) =>
  !!t && 'nodeType' in t && t.nodeType === 1 &&
  (['INPUT', 'TEXTAREA', 'SELECT'].includes((t as HTMLElement).tagName) || (t as HTMLElement).isContentEditable || !!(t as HTMLElement).closest('[contenteditable="true"]'))
