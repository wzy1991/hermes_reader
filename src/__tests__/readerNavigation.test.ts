// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { chapterForHref, chapterItemForHref } from '@/reader/epub/epubToc'
import { actionForKey, isTypingTarget } from '@/reader/shortcuts'
import { adjacentChapter } from '@/reader/navigation'

const key = (key: string, mods = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

describe('章节定位', () => {
  const toc = [
    { label: '前言', target: 'Text/book.xhtml', depth: 0 },
    { label: '同名小节', target: 'Text/book.xhtml#one', depth: 1 },
    { label: '同名小节', target: 'Text/book.xhtml#two', depth: 1 },
  ]
  it('读取到第二个锚点后选中对应小节，而不是文件的第一项', () => {
    document.body.innerHTML = '<h1>前言</h1><h2 id="one">一</h2><p>段落一</p><h2 id="two">二</h2><p id="body">段落二</p>'
    const range = document.createRange()
    range.setStart(document.getElementById('body')!.firstChild!, 1)
    range.collapse(true)
    expect(chapterForHref(toc, 'OEBPS/Text/book.xhtml', range)).toBe('同名小节')
    expect(chapterItemForHref(toc, 'OEBPS/Text/book.xhtml', range)?.target).toBe('Text/book.xhtml#two')
  })
  it('直接锚点跳转可以识别同文件目录条目', () => {
    expect(chapterForHref(toc, 'Text/book.xhtml#two')).toBe('同名小节')
  })
  it('同名文件保留目录路径，不能误认其他文件夹的章节', () => {
    const items = [
      { label: '上卷', target: 'part1/chapter.xhtml', depth: 0 },
      { label: '下卷', target: 'part2/chapter.xhtml', depth: 0 },
    ]
    expect(chapterForHref(items, 'OEBPS/part2/chapter.xhtml')).toBe('下卷')
    expect(chapterForHref(items, 'chapter.xhtml')).toBe('')
  })
  it('编码路径与相对路径匹配同一章节', () => {
    expect(chapterForHref([{ label: '中文章', target: './Text/第一章.xhtml#节一', depth: 0 }], 'Text/%E7%AC%AC%E4%B8%80%E7%AB%A0.xhtml')).toBe('中文章')
  })
  it('PDF 多个目录条目共用一页时跳到下一个不同目的地', () => {
    const items = [
      { label: '上篇', target: 'pdf:1', depth: 0 },
      { label: '第一章', target: 'pdf:1', depth: 1 },
      { label: '第二章', target: 'pdf:10', depth: 1 },
    ]
    expect(adjacentChapter(items, 'pdf:1', 1)?.target).toBe('pdf:10')
    expect(adjacentChapter(items, 'pdf:10', -1)?.target).toBe('pdf:1')
    expect(adjacentChapter(items, 'pdf:1', -1)).toBeNull()
  })
  it('重复标题仍按当前 target 找到相邻章节，并遵守首尾边界', () => {
    expect(adjacentChapter(toc, 'Text/book.xhtml#two', -1)?.target).toBe('Text/book.xhtml#one')
    expect(adjacentChapter(toc, 'Text/book.xhtml', -1)).toBeNull()
    expect(adjacentChapter(toc, 'Text/book.xhtml#two', 1)).toBeNull()
  })
})

describe('阅读键盘操作', () => {
  it('Shift+空格上一页，Alt+方向键按章节跳转', () => {
    expect(actionForKey(key(' ', { shiftKey: true }), false)).toBe('prev')
    expect(actionForKey(key('ArrowUp', { altKey: true }), false)).toBe('prevChapter')
    expect(actionForKey(key('ArrowDown', { altKey: true }), false)).toBe('nextChapter')
    expect(actionForKey(key('ArrowDown', { altKey: true }), true)).toBeNull()
  })
  it('iframe 或其他文档的输入控件也必须保留编辑按键', () => {
    const iframe = document.createElement('iframe')
    document.body.append(iframe)
    expect(isTypingTarget(iframe.contentDocument!.createElement('textarea'))).toBe(true)
    expect(isTypingTarget(document.createElement('select'))).toBe(true)
    iframe.remove()
  })
})
