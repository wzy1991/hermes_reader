// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import EpubReader from '@/reader/epub/EpubReader'
import { DEFAULT_PREFS } from '@/reader/layoutPrefs'
import { pointCfi } from '@/reader/epub/readingAnchor'
import type { EngineProps, ReaderHandle } from '@/reader/types'

const state = vi.hoisted(() => ({
  renditions: [] as any[],
  display: vi.fn(async (_target?: string) => {}),
  read: vi.fn(async () => new Uint8Array()),
}))
vi.mock('@/storage/fileStore', () => ({ readFile: state.read }))
vi.mock('epubjs', async (original) => {
  const actual = await original<typeof import('epubjs')>()
  return { ...actual, default: () => {
    const events = new Map<string, (value: unknown) => void>()
    const loc = { start: { cfi: 'epubcfi(/6/2!/4/2/1:0)', href: 'chapter.xhtml' } }
    const r = {
      themes: { override: vi.fn(), removeOverride: vi.fn() },
      hooks: { content: { register: vi.fn() } },
      annotations: { highlight: vi.fn(), remove: vi.fn() },
      on: (name: string, fn: (value: unknown) => void) => events.set(name, fn),
      display: vi.fn(async (target?: string) => {
        // Managers can report chapter start while the precise target is still loading.
        events.get('relocated')?.(loc)
        await state.display(target)
      }),
      reportLocation: () => events.get('relocated')?.(loc),
      currentLocation: () => loc,
      getRange: () => undefined,
      getContents: () => [],
      resize: vi.fn(), spread: vi.fn(),
    }
    state.renditions.push(r)
    return {
      renderTo: () => r, destroy: vi.fn(),
      loaded: { navigation: Promise.resolve({ toc: [{ label: '章节', href: 'chapter.xhtml', subitems: [] }] }) },
      locations: { generate: async () => {}, length: () => 0 },
      spine: { get: () => undefined, spineItems: [] },
    }
  } }
})

let root: Root
let container: HTMLDivElement
const target = 'epubcfi(/6/2!/4/2/1:80)'
const ref = createRef<ReaderHandle>()
const relocate = vi.fn()
function props(mode: 'scroll' | 'paged', initialPos: string | null = target): EngineProps {
  return {
    bookId: 'test', filePath: 'book.epub', initialPos,
    prefs: { ...DEFAULT_PREFS, readMode: mode }, highlights: [], flash: null,
    onToc: vi.fn(), onRelocate: relocate, onSelect: vi.fn(), onHighlightClick: vi.fn(), onCenterTap: vi.fn(), onKey: vi.fn(),
  }
}
async function render(mode: 'scroll' | 'paged', initialPos: string | null = target) {
  await act(async () => root.render(createElement(EpubReader, { ...props(mode, initialPos), ref })))
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  state.renditions.length = 0
  state.display.mockReset().mockResolvedValue(undefined)
  state.read.mockReset().mockResolvedValue(new Uint8Array())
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

it('首次加载中的临时章首不会覆盖位置，双向切换继续定位原段落', async () => {
  let resolve!: () => void
  state.display.mockImplementationOnce(() => new Promise<void>((r) => { resolve = r }))
  await render('scroll')
  expect(container.textContent).toContain('正在准备正文')
  expect(relocate).not.toHaveBeenCalled()
  await act(async () => resolve())
  expect(relocate.mock.lastCall?.[0].pos).toBe(target)
  await render('paged')
  expect(state.renditions[1].display).toHaveBeenCalledWith(target)
  await render('scroll')
  expect(state.renditions[2].display).toHaveBeenCalledWith(target)
  expect(relocate.mock.calls.every(([r]) => r.pos === target)).toBe(true)
})

it('搜索范围跳转后立即切换排版，保留命中起点而不是章首', async () => {
  await render('scroll', null)
  const range = 'epubcfi(/6/2!/4/2,/1:80,/1:95)'
  await act(async () => ref.current!.goTo(range))
  await render('paged', null)
  expect(state.renditions[1].display).toHaveBeenCalledWith(pointCfi(range))
  expect(relocate.mock.lastCall?.[0].pos).toBe(pointCfi(range))
})

it('章节加载失败可重试同一目标，等待期间提供反馈', async () => {
  await render('paged')
  state.display.mockRejectedValueOnce(Error('章节读取失败'))
  await act(async () => ref.current!.goTo('chapter.xhtml#two'))
  expect(container.textContent).toContain('章节加载失败')
  expect(container.querySelector('button')?.textContent).toBe('重试')
  relocate.mockClear()
  await act(async () => state.renditions[0].reportLocation())
  expect(relocate).not.toHaveBeenCalled()
  await act(async () => container.querySelector('button')!.click())
  expect(state.display).toHaveBeenLastCalledWith('chapter.xhtml#two')
  expect(container.textContent).not.toContain('章节加载失败')
})

it('文件读取失败后可以重新打开，仍使用原始阅读位置', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  state.read.mockRejectedValueOnce(Error('暂时无法读取'))
  await render('scroll')
  expect(container.textContent).toContain('无法打开此 EPUB')
  await act(async () => container.querySelector('button')!.click())
  expect(state.renditions[0].display).toHaveBeenCalledWith(target)
  expect(container.textContent).not.toContain('无法打开')
  log.mockRestore()
})
