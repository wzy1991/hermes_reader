// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from '@/App'

const { listBooks } = vi.hoisted(() => ({ listBooks: vi.fn() }))
vi.mock('@/db/books', () => ({ listBooks, deleteBook: vi.fn(), getBook: vi.fn(), touchBook: vi.fn() }))
vi.mock('@/import/importBook', () => ({ importFiles: vi.fn() }))
vi.mock('@/ai/rag/indexQueue', () => ({ enqueueIndex: vi.fn() }))
vi.mock('@/reader/migrations', () => ({ migrateNightThemeToDay: async () => {} }))
vi.mock('@/components/DropZone', () => ({ default: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/Bookshelf', () => ({ default: ({ books }: { books: unknown[] }) => books.length ? `书架：${books.length} 本` : '空书架' }))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  listBooks.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('数据库响应前显示书架骨架，不提前显示空书架', async () => {
  let resolve!: (books: unknown[]) => void
  listBooks.mockImplementation(() => new Promise((r) => { resolve = r }))
  await act(async () => root.render(createElement(App)))
  expect(container.textContent).toContain('正在加载书架')
  expect(container.textContent).not.toContain('空书架')
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
  await act(async () => resolve([{ id: 'book' }]))
  expect(container.textContent).toContain('书架：1 本')
  expect(container.textContent).not.toContain('正在加载')
})

it('初始化失败显示重试，只有重试成功返回空列表后才显示空书架', async () => {
  listBooks.mockRejectedValueOnce(Error('本地存储未就绪')).mockResolvedValueOnce([])
  await act(async () => root.render(createElement(App)))
  expect(container.textContent).toContain('书架加载失败')
  expect(container.textContent).not.toContain('空书架')
  await act(async () => container.querySelector('button')!.click())
  expect(listBooks).toHaveBeenCalledTimes(2)
  expect(container.textContent).toBe('空书架')
})
