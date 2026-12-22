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

async function mount(readMode: 'scroll' | 'paged', lineWidth = 38, lineHeight = 1.8, initialPos: string | null = null) {
  const ref = createRef<ReaderHandle>()
  const onRelocate = vi.fn()
  let toc: TocItem[] = []
  await act(async () => {
    root.render(createElement(FlowReader, {
      ref, bookId: 'qa', filePath: 'qa.txt', format: 'txt', initialPos,
      prefs: { ...DEFAULT_PREFS, readMode, lineWidth, lineHeight }, highlights: [], flash: null,
      onToc: (items) => { toc = items }, onRelocate, onSelect: () => {},
      onHighlightClick: () => {}, onCenterTap: () => {}, onKey: () => {},
    }))
  })
  return { ref, toc, onRelocate }
}

describe('重排阅读交互', () => {
  it.each(['恢复阅读', '目录跳转'])('%s 后忽略排版产生的滚动，用户滚动才更新位置', async (entry) => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => { frames.push(cb); return frames.length }))
    // 首个可见段落起点为 4，精确阅读位置在该段内的第 5 个字符；两者不能混淆。
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const start = this.dataset.s
      const top = start === undefined ? 0 : Number(start) < 4 ? -40 : 20 + Number(start)
      return new DOMRect(0, top, 800, start === undefined ? 600 : 20)
    })
    const { ref, onRelocate } = await mount('scroll', 38, 1.8, entry === '恢复阅读' ? 'flow:5' : null)
    if (entry === '目录跳转') await act(async () => ref.current!.goTo('flow:5'))
    const frame = container.querySelector('article')!.parentElement!
    onRelocate.mockClear()
    await act(async () => frame.dispatchEvent(new Event('scroll')))
    expect(frames).toHaveLength(0)
    expect(ref.current!.getPosition!()).toBe('flow:5')
    expect(onRelocate).not.toHaveBeenCalled()

    await act(async () => {
      frame.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }))
      frame.dispatchEvent(new Event('scroll'))
      for (const callback of frames.splice(0)) callback(0)
    })
    expect(ref.current!.getPosition!()).toBe('flow:4')
    expect(onRelocate).toHaveBeenCalledWith(expect.objectContaining({ pos: 'flow:4' }))
  })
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
