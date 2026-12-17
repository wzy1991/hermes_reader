import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProgressSaver, createSnapshotSaver } from '@/reader/progressSaver'
import { createNavigationQueue } from '@/reader/navigation'
import { pdfToc } from '@/reader/pdf/pdfToc'

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}
afterEach(() => vi.useRealTimers())

describe('阅读位置保存', () => {
  it('排版连续变动后立即返回书架，只写入最后一次设置', async () => {
    vi.useFakeTimers()
    const write = vi.fn(async (_prefs: { lineWidth: number }) => {})
    const saver = createSnapshotSaver(write, 250)
    saver.update({ lineWidth: 36 })
    saver.update({ lineWidth: 35 })
    await saver.flush()
    await vi.runAllTimersAsync()
    expect(write).toHaveBeenCalledExactlyOnceWith({ lineWidth: 35 })
  })
  it('立即退出时 flush 保存最新位置，不必等防抖结束', async () => {
    vi.useFakeTimers()
    const positions: string[] = []
    const saver = createProgressSaver(async (r) => { positions.push(r.pos) })
    saver.update({ pos: 'flow:20', progress: 0.2, chapter: '一' })
    saver.update({ pos: 'flow:40', progress: 0.4, chapter: '一' })
    await saver.flush()
    await vi.runAllTimersAsync()
    expect(positions).toEqual(['flow:40'])
  })
  it('慢写入按顺序完成，旧位置不能在新位置之后覆盖数据库', async () => {
    const first = deferred()
    const positions: string[] = []
    const saver = createProgressSaver(async (r) => {
      if (r.pos === 'flow:20') await first.promise
      positions.push(r.pos)
    })
    saver.update({ pos: 'flow:20', progress: 0.2, chapter: '' })
    const a = saver.flush()
    saver.update({ pos: 'flow:40', progress: 0.4, chapter: '' })
    const b = saver.flush()
    expect(positions).toEqual([])
    first.resolve()
    await Promise.all([a, b])
    expect(positions).toEqual(['flow:20', 'flow:40'])
  })
  it('旧写入失败也不能在更新位置已保存后重试旧位置', async () => {
    const first = deferred()
    const saved: string[] = []
    const saver = createProgressSaver(async (r) => {
      if (r.pos === 'flow:20') { await first.promise; throw Error('old write failed') }
      saved.push(r.pos)
    })
    saver.update({ pos: 'flow:20', progress: 0.2, chapter: '' })
    const a = saver.flush()
    saver.update({ pos: 'flow:40', progress: 0.4, chapter: '' })
    const b = saver.flush()
    first.resolve()
    await expect(a).rejects.toThrow('old write failed')
    await b
    await saver.flush()
    expect(saved).toEqual(['flow:40'])
  })
  it('保存失败后 flush 可以重试未落库位置', async () => {
    let fail = true
    const saved: string[] = []
    const saver = createProgressSaver(async (r) => {
      if (fail) throw Error('storage unavailable')
      saved.push(r.pos)
    })
    saver.update({ pos: 'flow:20', progress: 0.2, chapter: '' })
    await expect(saver.flush()).rejects.toThrow('storage unavailable')
    fail = false
    await saver.flush()
    expect(saved).toEqual(['flow:20'])
  })
})

describe('连续章节跳转', () => {
  it('正在加载时新的跳转覆盖等待队列中的旧请求', async () => {
    const first = deferred()
    const queue = createNavigationQueue()
    const shown: string[] = []
    const a = queue.run(async () => { await first.promise; shown.push('一') })
    await Promise.resolve()
    const b = queue.run(async () => { shown.push('二') })
    const c = queue.run(async () => { shown.push('三') })
    first.resolve()
    await Promise.all([a, b, c])
    expect(shown).toEqual(['一', '三'])
  })
  it('快速连续翻页保留每一次按键，而新的章节跳转可取消它们', async () => {
    const first = deferred()
    const queue = createNavigationQueue()
    const pages: number[] = []
    const a = queue.run(async () => { await first.promise; pages.push(1) }, false)
    await Promise.resolve()
    const b = queue.run(async () => { pages.push(2) }, false)
    const c = queue.run(async () => { pages.push(3) }, false)
    first.resolve()
    await Promise.all([a, b, c])
    expect(pages).toEqual([1, 2, 3])
  })
  it('取消与失败都不能让等待中的旧跳转重新生效', async () => {
    const queue = createNavigationQueue()
    const first = deferred()
    const shown: string[] = []
    const a = queue.run(async () => { await first.promise; throw Error('missing chapter') })
    await Promise.resolve()
    const b = queue.run(async () => { shown.push('旧请求') })
    queue.cancel()
    const c = queue.run(async () => { shown.push('新请求') })
    first.resolve()
    await expect(a).rejects.toThrow('missing chapter')
    await Promise.all([b, c])
    expect(shown).toEqual(['新请求'])
  })
})

describe('PDF 目录', () => {
  it('保留唯一大纲和指向第一页的零基目的地', async () => {
    const doc = { getOutline: async () => [{ title: '第一章', dest: [0], items: [] }], getDestination: async () => null, getPageIndex: async () => 99 }
    expect(await pdfToc(doc, 8)).toEqual([{ label: '第一章', target: 'pdf:1', depth: 0 }])
  })
  it('解析命名目的地、引用目的地和嵌套条目', async () => {
    const doc = {
      getOutline: async () => [{ title: '上篇', dest: 'part', items: [{ title: '小节', dest: [{ num: 8, gen: 0 }], items: [] }] }],
      getDestination: async () => [2],
      getPageIndex: async () => 4,
    }
    expect(await pdfToc(doc, 10)).toEqual([{ label: '上篇', target: 'pdf:3', depth: 0 }, { label: '小节', target: 'pdf:5', depth: 1 }])
  })
})
