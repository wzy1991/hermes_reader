// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SearchPanel from '@/reader/panels/SearchPanel'
import type { SearchHit } from '@/reader/types'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
async function type(value: string) {
  await act(async () => {
    const input = container.querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function mount(search: (q: string, signal: AbortSignal) => Promise<SearchHit[]>, onJump = vi.fn()) {
  await act(async () => root.render(createElement(SearchPanel, { search, onJump, onClose: vi.fn() })))
}

it('防抖等待和慢检索期间一直显示搜索中，完成后才显示空结果', async () => {
  let resolve!: (hits: SearchHit[]) => void
  const search = vi.fn(() => new Promise<SearchHit[]>((r) => { resolve = r }))
  await mount(search)
  await type('段落')
  expect(container.textContent).toContain('搜索中')
  expect(container.textContent).not.toContain('未找到')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(search).toHaveBeenCalledOnce()
  expect(container.textContent).not.toContain('未找到')
  await act(async () => resolve([]))
  expect(container.textContent).toContain('全书未找到「段落」')
})

it('新关键词隐藏旧结果，过期请求和清空输入都不会显示假结果', async () => {
  const pending = new Map<string, (hits: SearchHit[]) => void>()
  const search = vi.fn((q: string) => new Promise<SearchHit[]>((r) => pending.set(q, r)))
  await mount(search)
  await type('旧')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  await type('新')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  await act(async () => pending.get('旧')!([{ target: 'old', chapter: '', excerpt: '旧结果' }]))
  expect(container.textContent).not.toContain('旧结果')
  expect(container.textContent).toContain('搜索中')
  await act(async () => pending.get('新')!([{ target: 'new', chapter: '', excerpt: '新结果' }]))
  expect(container.textContent).toContain('新结果')
  await type('')
  expect(container.textContent).not.toContain('新结果')
  expect(container.textContent).not.toContain('搜索中')
  expect(container.textContent).not.toContain('未找到')
})

it('失败显示重试，重试成功后显示结果而不是空结果', async () => {
  const search = vi.fn().mockRejectedValueOnce(Error('读取失败')).mockResolvedValueOnce([{ target: 'cfi', chapter: '章节', excerpt: '找到正文' }])
  await mount(search)
  await type('正文')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(container.textContent).toContain('搜索失败：读取失败')
  expect(container.textContent).not.toContain('未找到')
  await act(async () => container.querySelector('button')!.click())
  expect(container.textContent).toContain('搜索中')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(container.textContent).toContain('找到正文')
})
