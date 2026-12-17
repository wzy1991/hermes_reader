// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FlowReader from '@/reader/flow/FlowReader'
import { DEFAULT_PREFS } from '@/reader/layoutPrefs'
import type { ReaderHandle, TocItem } from '@/reader/types'

// 仅替代磁盘读取；使用真实 TXT 解析、React 组件与引擎命令。
vi.mock('@/reader/flow/loadFlowDoc', async () => {
  const { buildTxtDoc } = await import('@/reader/flow/txtDoc')
  return { loadFlowDoc: async () => buildTxtDoc('第1章\n第一章正文\n第2章\n第二章正文\n第3章\n第三章正文\n第4章\n第四章正文\n第5章\n第五章正文') }
})

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // happy-dom 没有排版引擎，给出固定视口和八页的布局测量。
  vi.stubGlobal('ResizeObserver', class {
    constructor(private cb: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
    observe() { this.cb([{ contentRect: { width: 800, height: 600 } }]) }
    disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(6848)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(readMode: 'scroll' | 'paged', lineWidth = 38, lineHeight = 1.8) {
  const ref = createRef<ReaderHandle>()
  let toc: TocItem[] = []
  await act(async () => {
    root.render(createElement(FlowReader, {
      ref, bookId: 'qa', filePath: 'qa.txt', format: 'txt', initialPos: null,
      prefs: { ...DEFAULT_PREFS, readMode, lineWidth, lineHeight }, highlights: [], flash: null,
      onToc: (items) => { toc = items }, onRelocate: () => {}, onSelect: () => {},
      onHighlightClick: () => {}, onCenterTap: () => {}, onKey: () => {},
    }))
  })
  return { ref, toc }
}

describe('重排阅读交互', () => {
  it('滚动时限制行宽，普通段落继承用户行距', async () => {
    await mount('scroll', 32, 2.1)
    const article = container.querySelector('article')!
    expect(article.style.maxWidth).toBe('32em')
    expect(article.style.lineHeight).toBe('2.1')
    expect(article.querySelector('p')!.className).not.toContain('leading-')
  })
  it('同一轮连续跳到第五章再第一章，正文与最后目标一致', async () => {
    const { ref, toc } = await mount('scroll')
    await act(async () => {
      ref.current!.goTo(toc[4]!.target)
      ref.current!.goTo(toc[0]!.target)
    })
    expect(container.querySelector('article h2')?.textContent).toBe('第1章')
    expect(container.textContent).not.toContain('第五章正文')
  })
  it('同一轮连按三次下一页前进三页，反向连按两次回到第二页', async () => {
    const { ref } = await mount('paged')
    expect(container.querySelector('article')!.style.maxWidth).toBe('')
    expect(container.textContent).toContain('1 / 8')
    await act(async () => { ref.current!.next(); ref.current!.next(); ref.current!.next() })
    expect(container.textContent).toContain('4 / 8')
    await act(async () => { ref.current!.prev(); ref.current!.prev() })
    expect(container.textContent).toContain('2 / 8')
  })
})
