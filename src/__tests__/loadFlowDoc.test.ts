import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assembleDoc, type FlowDoc } from '@/reader/flow/flowDoc'

// 文件存储与 pdf.js 重排都替换成内存实现
const files = new Map<string, Uint8Array>()
vi.mock('@/storage/fileStore', () => ({
  readFile: async (rel: string) => {
    const b = files.get(rel)
    if (!b) throw new Error(`文件不存在：${rel}`)
    return b
  },
  writeFile: async (name: string, bytes: Uint8Array) => {
    files.set(`library/${name}`, bytes)
    return `library/${name}`
  },
  removeFile: async (rel: string) => void files.delete(rel),
}))
const build = vi.fn<() => Promise<FlowDoc>>()
vi.mock('@/reader/flow/pdfDoc', () => ({ buildPdfDoc: () => build() }))

const { loadFlowDoc, cachedPdfDoc, removeFlowCache, ScannedPdfError } = await import('@/reader/flow/loadFlowDoc')

const textDoc = () => ({ ...assembleDoc([{ text: '正文' }], []), pages: [0] })
const emptyDoc = () => assembleDoc([], [])
const flush = () => new Promise((r) => setTimeout(r, 0))

let n = 0
let id = ''
beforeEach(() => {
  files.clear()
  build.mockReset()
  id = `book${++n}` // 每个用例换书，避开模块内的内存缓存
  files.set('library/x.pdf', new Uint8Array([1]))
})

describe('loadFlowDoc（PDF）', () => {
  it('首次重排后写缓存，再次加载不重复重排', async () => {
    build.mockResolvedValue(textDoc())
    await loadFlowDoc(id, 'pdf', 'library/x.pdf')
    await flush()
    expect(files.has(`library/${id}.flow.v5.json`)).toBe(true)
    expect((await cachedPdfDoc(id)).state).toBe('ready')
    await loadFlowDoc(id, 'pdf', 'library/x.pdf')
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('扫描版抛 ScannedPdfError，并记住结果不再整本重排', async () => {
    build.mockResolvedValue(emptyDoc())
    await expect(loadFlowDoc(id, 'pdf', 'library/x.pdf')).rejects.toBeInstanceOf(ScannedPdfError)
    await flush()
    expect((await cachedPdfDoc(id)).state).toBe('scanned')
    await expect(loadFlowDoc(id, 'pdf', 'library/x.pdf')).rejects.toBeInstanceOf(ScannedPdfError)
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('cachedPdfDoc 没有缓存时不触发重排', async () => {
    expect((await cachedPdfDoc(id)).state).toBe('none')
    expect(build).not.toHaveBeenCalled()
  })

  it('旧缓存保留正文和标注偏移，只修复空页造成的倒序页码映射', async () => {
    const legacy = { ...assembleDoc([{ text: '原有标注对应的全文。' }], []), pages: [0, 8, 3, 8] }
    files.set(`library/${id}.flow.v4.json`, new TextEncoder().encode(JSON.stringify(legacy)))
    const doc = await loadFlowDoc(id, 'pdf', 'library/x.pdf')
    expect(doc.text).toBe(legacy.text)
    expect(doc.paras).toEqual(legacy.paras)
    expect(doc.pages).toEqual([0, 3, 3, 8])
    expect(build).not.toHaveBeenCalled()
  })

  it('只有图片的缓存不再作为可重排文字，否则所有页面都会变成 flow:0', async () => {
    const scanned = { ...assembleDoc([{ text: '', image: { src: 'data:page' } }], []), pages: Array(225).fill(0) }
    files.set(`library/${id}.flow.v4.json`, new TextEncoder().encode(JSON.stringify(scanned)))
    expect((await cachedPdfDoc(id)).state).toBe('scanned')
    await expect(loadFlowDoc(id, 'pdf', 'library/x.pdf')).rejects.toBeInstanceOf(ScannedPdfError)
  })

  it('removeFlowCache 连旧版本缓存一起删', async () => {
    build.mockResolvedValue(textDoc())
    files.set(`library/${id}.flow.v1.json`, new Uint8Array([1]))
    await loadFlowDoc(id, 'pdf', 'library/x.pdf')
    await flush()
    await removeFlowCache(id)
    expect([...files.keys()].filter((k) => k.includes(id))).toEqual([])
    expect((await cachedPdfDoc(id)).state).toBe('none')
  })
})
