// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PdfReader from '@/reader/pdf/PdfReader'
import { DEFAULT_PREFS } from '@/reader/layoutPrefs'
import { assembleDoc, type FlowDoc } from '@/reader/flow/flowDoc'
import type { EngineProps, ReaderHandle } from '@/reader/types'

const state = vi.hoisted(() => ({
  doc: null as FlowDoc | null,
  page: null as EngineProps | null, flow: null as EngineProps | null,
  pagePosition: null as string | null, flowPosition: null as string | null,
  pageGo: vi.fn(), flowGo: vi.fn(), load: vi.fn(),
}))
vi.mock('@/reader/flow/loadFlowDoc', () => ({
  cachedPdfDoc: async () => ({ state: 'ready', doc: state.doc }),
  loadFlowDoc: state.load,
  ScannedPdfError: class extends Error {},
}))
vi.mock('@/reader/pdf/PdfPageReader', async () => {
  const React = await import('react')
  return { default: React.forwardRef<ReaderHandle, EngineProps>((props, ref) => {
    state.page = props
    React.useImperativeHandle(ref, () => ({
      getPosition: () => state.pagePosition ?? props.initialPos,
      goTo: state.pageGo, next: vi.fn(), prev: vi.fn(), scrollLines: vi.fn(), clearSelection: vi.fn(),
      search: async () => [], extractChapters: async () => [], currentChapter: async () => null,
    }))
    React.useEffect(() => {
      const pos = props.initialPos ?? 'pdf:1'
      props.onRelocate({ pos, progress: (Number(pos.slice(4)) - 1) / 224, chapter: '' })
    }, [])
    return React.createElement('div', { 'data-engine': 'page' }, props.initialPos)
  }) }
})
vi.mock('@/reader/flow/FlowReader', async () => {
  const React = await import('react')
  return { default: React.forwardRef<ReaderHandle, EngineProps>((props, ref) => {
    state.flow = props
    React.useImperativeHandle(ref, () => ({
      getPosition: () => state.flowPosition ?? props.initialPos,
      goTo: state.flowGo, next: vi.fn(), prev: vi.fn(), scrollLines: vi.fn(), clearSelection: vi.fn(),
      search: async () => [], extractChapters: async () => [], currentChapter: async () => null,
    }))
    React.useEffect(() => { props.onRelocate({ pos: 'flow:0', progress: 0, chapter: '' }) }, [])
    return React.createElement('div', { 'data-engine': 'flow' }, props.initialPos)
  }) }
})

let root: Root
let container: HTMLDivElement
const relocate = vi.fn()
const ref = createRef<ReaderHandle>()
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  state.doc = { ...assembleDoc([{ text: '末页可读内容。' }], []), pages: Array(225).fill(0) }
  state.pagePosition = state.flowPosition = null
  state.pageGo.mockReset()
  state.flowGo.mockReset()
  state.load.mockReset().mockResolvedValue(state.doc)
  relocate.mockClear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
async function mount(initialPos = 'pdf:22') {
  await act(async () => root.render(createElement(PdfReader, {
    ref, bookId: 'pdf', filePath: 'pdf', initialPos, initialProgress: 21 / 224,
    prefs: DEFAULT_PREFS, highlights: [], flash: null, onToc: vi.fn(), onRelocate: relocate,
    onSelect: vi.fn(), onHighlightClick: vi.fn(), onCenterTap: vi.fn(), onKey: vi.fn(),
  })))
}
async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!
  expect(button).toBeDefined()
  await act(async () => button.click())
}

it('第 22 页切重排再切原版仍为第 22 页，进度不被 flow:0 清零', async () => {
  await mount()
  await click('重排模式')
  expect(state.flow?.initialPos).toBe('flow:0@pdf:22')
  expect(relocate.mock.lastCall?.[0]).toMatchObject({ pos: 'flow:0@pdf:22', progress: 21 / 224 })
  await click('原版页面')
  expect(state.page?.initialPos).toBe('pdf:22')
  expect(relocate.mock.calls.every(([r]) => r.progress > 0)).toBe(true)
})

it('读取尚未节流上报的位置，返回按钮始终保留切换前原版页', async () => {
  await mount()
  state.pagePosition = 'pdf:23'
  await click('重排模式')
  expect(state.flow?.initialPos).toBe('flow:0@pdf:23')
  state.flowPosition = 'flow:2'
  await click('原版页面')
  expect(state.page?.initialPos).toBe('pdf:225')
  await click('返回切换前第 23 页')
  expect(state.pageGo).toHaveBeenLastCalledWith('pdf:23')
})

it('旧引擎迟到的位置回报不能覆盖当前重排位置', async () => {
  await mount()
  const oldReport = state.page!.onRelocate
  await click('重排模式')
  relocate.mockClear()
  await act(async () => oldReport({ pos: 'pdf:225', progress: 1, chapter: '' }))
  expect(relocate).not.toHaveBeenCalled()
  await click('原版页面')
  expect(state.page?.initialPos).toBe('pdf:22')
})

it('重新打开带原版页码的重排位置仍能准确回到第 22 页', async () => {
  await mount('flow:0@pdf:22')
  await click('原版页面')
  expect(state.page?.initialPos).toBe('pdf:22')
})

it('重排中跳到同一文本偏移的另一原版页，仍保留新目标页码', async () => {
  await mount()
  await click('重排模式')
  await act(async () => ref.current!.goTo('pdf:23'))
  expect(state.flowGo).toHaveBeenLastCalledWith('flow:0@pdf:23')
  await act(async () => state.flow!.onRelocate({ pos: 'flow:0', progress: 0, chapter: '' }))
  expect(relocate.mock.lastCall?.[0]).toMatchObject({ pos: 'flow:0@pdf:23', progress: 22 / 224 })
  await click('原版页面')
  expect(state.page?.initialPos).toBe('pdf:23')
})
