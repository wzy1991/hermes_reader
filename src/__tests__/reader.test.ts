import { describe, expect, it } from 'vitest'
import { actionForKey } from '@/reader/shortcuts'
import { chapterForHref, flattenToc } from '@/reader/epub/epubToc'

const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods,
})

describe('快捷键', () => {
  it('Windows 约定', () => {
    expect(actionForKey(k('k', { ctrlKey: true }), false)).toBe('search')
    expect(actionForKey(k('=', { ctrlKey: true }), false)).toBe('fontUp')
    expect(actionForKey(k('-', { ctrlKey: true }), false)).toBe('fontDown')
    expect(actionForKey(k('Escape'), false)).toBe('escape')
    expect(actionForKey(k('ArrowRight'), false)).toBe('next')
    expect(actionForKey(k('F11'), false)).toBe('immersive')
    expect(actionForKey(k('ArrowDown'), false)).toBe('lineDown')
    expect(actionForKey(k('ArrowUp'), true)).toBeNull()
  })
  it('输入框内不拦截方向键与书签，但 Ctrl+K / Esc 仍有效', () => {
    expect(actionForKey(k('ArrowLeft'), true)).toBeNull()
    expect(actionForKey(k('d', { ctrlKey: true }), true)).toBeNull()
    expect(actionForKey(k('k', { ctrlKey: true }), true)).toBe('search')
    expect(actionForKey(k('Escape'), true)).toBe('escape')
  })
})

describe('EPUB 目录', () => {
  const toc = flattenToc([
    { label: ' 序 ', href: 'Text/preface.xhtml' },
    { label: '上篇', href: 'Text/part1.xhtml', subitems: [{ label: '第一章', href: 'Text/ch1.xhtml#s1' }] },
  ])
  it('拍平并记录层级', () => {
    expect(toc.map((t) => [t.label, t.depth])).toEqual([['序', 0], ['上篇', 0], ['第一章', 1]])
  })
  it('按 spine href 查章节', () => {
    expect(chapterForHref(toc, 'OEBPS/Text/ch1.xhtml')).toBe('第一章')
    expect(chapterForHref(toc, 'x/unknown.xhtml')).toBe('')
  })
})
