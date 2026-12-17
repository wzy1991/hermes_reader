import { describe, expect, it } from 'vitest'
import { actionForKey } from '@/reader/shortcuts'

const key = (key: string, mods: Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>> = {}) => ({
  key,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
})

describe('命令面板快捷键', () => {
  it('Ctrl+Shift+P 打开命令面板（大小写都识别）', () => {
    expect(actionForKey(key('P', { ctrlKey: true, shiftKey: true }), false)).toBe('palette')
    expect(actionForKey(key('p', { ctrlKey: true, shiftKey: true }), false)).toBe('palette')
  })

  it('输入框内同样可以打开命令面板', () => {
    expect(actionForKey(key('P', { ctrlKey: true, shiftKey: true }), true)).toBe('palette')
  })

  it('不带 Shift 的 Ctrl+P 不触发命令面板，普通字母键也不触发', () => {
    expect(actionForKey(key('p', { ctrlKey: true }), false)).toBeNull()
    expect(actionForKey(key('p'), false)).toBeNull()
  })
})
