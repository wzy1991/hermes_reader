// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PdfPageView from '@/reader/pdf/PdfPageView'

const layer = vi.hoisted(() => ({ fail: false }))
vi.mock('@/import/pdfMeta', () => ({ loadPdfjs: async () => ({ TextLayer: class {
  textDivs: HTMLElement[] = []
  textContentItemsStr: string[] = []
  async render() { if (layer.fail) throw Error('文字层失败') }
  cancel() {}
} }) }))
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  layer.fail = false
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function page(ops: number[] = [], render = () => ({ promise: Promise.resolve(), cancel: vi.fn() })) {
  return {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: vi.fn(render), getTextContent: async () => ({ items: [] }), getOperatorList: async () => ({ fnArray: ops }),
  }
}
async function mount(pdf: { getPage: (n: number) => Promise<ReturnType<typeof page>> }, num = 22) {
  await act(async () => root.render(createElement(PdfPageView, { pdf, num, maxW: 600, maxH: 800, flowDoc: null, marks: [], onMap: vi.fn() })))
}

it('渲染完成前显示加载中，完成后才能判定空白页', async () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  await mount({ getPage: async () => page([], () => ({ promise, cancel: vi.fn() })) })
  expect(container.textContent).toContain('正在加载第 22 页')
  expect(container.textContent).not.toContain('为空白页')
  await act(async () => resolve())
  expect(container.textContent).toContain('第 22 页为空白页（已加载完成）')
})

it('扫描图片没有文字层也不能被误判为空白页', async () => {
  await mount({ getPage: async () => page([85]) })
  expect(container.textContent).toContain('第 22 页已加载')
  expect(container.textContent).not.toContain('为空白页')
})

it('页面失败显示原因并可原地重试同一页', async () => {
  const getPage = vi.fn().mockRejectedValueOnce(Error('读取页面失败')).mockResolvedValue(page([85]))
  await mount({ getPage })
  expect(container.textContent).toContain('第 22 页加载失败')
  expect(container.textContent).toContain('读取页面失败')
  await act(async () => container.querySelector('button')!.click())
  expect(getPage).toHaveBeenLastCalledWith(22)
  expect(container.textContent).toContain('第 22 页已加载')
})

it('文字层失败仍显示已经成功渲染的页面', async () => {
  layer.fail = true
  await mount({ getPage: async () => page([85]) })
  expect(container.textContent).toContain('文字层暂不可用')
  expect(container.textContent).not.toContain('第 22 页加载失败')
  expect(container.querySelector('canvas')!.style.visibility).toBe('visible')
})

it('旧页迟到的渲染不会覆盖新页状态', async () => {
  let resolve!: (value: ReturnType<typeof page>) => void
  const pdf = { getPage: (num: number) => num === 22 ? new Promise<ReturnType<typeof page>>((r) => { resolve = r }) : Promise.resolve(page([85])) }
  await mount(pdf)
  await mount(pdf, 23)
  await act(async () => resolve(page()))
  expect(container.textContent).toContain('第 23 页已加载')
  expect(container.textContent).not.toContain('为空白页')
})
