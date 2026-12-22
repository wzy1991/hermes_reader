/**
 * 加载流式文档：TXT 每次直接解析（很快）；PDF 重排结果缓存到文件存储，二次打开秒开。
 * 缓存带版本号，重排算法升级时自动失效（v3：新增 pages —— 每页文字在全文中的精确起点）。
 * 扫描版 PDF 也写一份空缓存，下次直接判定，不再整本重排。
 * 最近一本 PDF 的结果常驻内存：原版模式的搜索/抽取与重排模式共用，避免重复解析。
 */
import { decodeText } from '@/import/txtMeta'
import { readFile, removeFile, writeFile } from '@/storage/fileStore'
import type { FlowDoc } from './flowDoc'
import { buildTxtDoc } from './txtDoc'
import { buildPdfDoc } from './pdfDoc'

const CACHE_VERSION = 5

type Progress = (done: number, total: number) => void

export class ScannedPdfError extends Error {
  constructor() {
    super('这是扫描版 PDF，没有可提取的文字层，只能以原版页面阅读')
    this.name = 'ScannedPdfError'
  }
}

const cacheFile = (bookId: string, v = CACHE_VERSION) => `${bookId}.flow.v${v}.json`
const cachePath = (bookId: string, v = CACHE_VERSION) => `library/${cacheFile(bookId, v)}`
const isEmpty = (d: FlowDoc) => !d.text?.trim()

let memo: { bookId: string; doc: Promise<FlowDoc>; listeners: Set<Progress> } | null = null

async function readCache(bookId: string): Promise<FlowDoc | null> {
  // Keep v4 text offsets intact: rebuilding would move existing highlights and citations.
  for (const version of [CACHE_VERSION, 4]) {
    try {
      const cached = JSON.parse(new TextDecoder().decode(await readFile(cachePath(bookId, version)))) as FlowDoc
      if (typeof cached.text === 'string' && Array.isArray(cached.paras) && Array.isArray(cached.chapters)) {
        // v4 could join text across an empty page, leaving that page's start after its successor.
        // Repair only the page map; text, annotation offsets and citations remain unchanged.
        if (cached.pages?.length) {
          let next = cached.text.length
          for (let i = cached.pages.length - 1; i >= 0; i--) {
            const offset = cached.pages[i]!
            next = Number.isFinite(offset) ? Math.max(0, Math.min(next, offset)) : next
            cached.pages[i] = next
          }
        }
        return cached
      }
    } catch { /* Try the compatible cache before rebuilding. */ }
  }
  return null
}

async function loadPdfDoc(bookId: string, filePath: string, onProgress: Progress): Promise<FlowDoc> {
  const cached = await readCache(bookId)
  if (cached) {
    if (isEmpty(cached)) throw new ScannedPdfError()
    return cached
  }
  const doc = await buildPdfDoc(await readFile(filePath), onProgress)
  void writeFile(cacheFile(bookId), new TextEncoder().encode(JSON.stringify(doc))).then(async () => {
    for (let v = 1; v < CACHE_VERSION; v++) await removeFile(cachePath(bookId, v))
  }).catch((e) => console.warn('保存 PDF 重排缓存失败', e))
  if (isEmpty(doc)) throw new ScannedPdfError()
  return doc
}

export async function loadFlowDoc(bookId: string, format: 'txt' | 'pdf', filePath: string, onProgress?: Progress): Promise<FlowDoc> {
  if (format === 'txt') return buildTxtDoc(decodeText(await readFile(filePath)))

  if (memo?.bookId !== bookId) {
    const listeners = new Set<Progress>()
    const m = { bookId, listeners, doc: loadPdfDoc(bookId, filePath, (d, t) => listeners.forEach((l) => l(d, t))) }
    memo = m
    m.doc.catch(() => {
      if (memo === m) memo = null
    })
  }
  const m = memo
  if (onProgress) m.listeners.add(onProgress)
  try {
    return await m.doc
  } finally {
    if (onProgress) m.listeners.delete(onProgress)
  }
}

export type CachedPdf = { state: 'ready'; doc: FlowDoc } | { state: 'scanned' } | { state: 'none' }

/** 只取已有的重排结果（内存或磁盘缓存），不触发整本重排 */
export async function cachedPdfDoc(bookId: string): Promise<CachedPdf> {
  if (memo?.bookId === bookId) {
    try {
      return { state: 'ready', doc: await memo.doc }
    } catch (e) {
      return { state: e instanceof ScannedPdfError ? 'scanned' : 'none' }
    }
  }
  const d = await readCache(bookId)
  if (!d) return { state: 'none' }
  if (isEmpty(d)) return { state: 'scanned' }
  memo = { bookId, listeners: new Set(), doc: Promise.resolve(d) }
  return { state: 'ready', doc: d }
}

/** 删除一本书的全部重排缓存（含旧版本） */
export async function removeFlowCache(bookId: string): Promise<void> {
  if (memo?.bookId === bookId) memo = null
  for (let v = 1; v <= CACHE_VERSION; v++) await removeFile(cachePath(bookId, v))
}
