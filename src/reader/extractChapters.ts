/**
 * 不打开阅读器也能取出全书章节，供后台建立向量索引使用。
 * 取到的正文与阅读器内的 extractChapters 一致：TXT / PDF 走流式文档，EPUB 逐个 spine 项读取。
 */
import ePub from 'epubjs'
import type { SourceChapter } from '@/ai/rag/chunker'
import type { BookRow } from '@/db/books'
import { decodeText } from '@/import/txtMeta'
import { readFile } from '@/storage/fileStore'
import { chapterForHref, flattenToc } from './epub/epubToc'
import { flowChapters } from './flow/flowDoc'
import { loadFlowDoc } from './flow/loadFlowDoc'
import { buildTxtDoc } from './flow/txtDoc'

const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, dd, dt'

interface SpineItem {
  href: string
  document: Document
  load(request: unknown): Promise<unknown>
  unload(): void
  cfiFromRange(range: Range): string
}

export async function extractBookChapters(book: BookRow, signal: AbortSignal): Promise<SourceChapter[]> {
  if (book.format === 'txt') return flowChapters(buildTxtDoc(decodeText(await readFile(book.file_path))))
  if (book.format === 'pdf') return flowChapters(await loadFlowDoc(book.id, 'pdf', book.file_path))
  return extractEpub(book.file_path, signal)
}

async function extractEpub(filePath: string, signal: AbortSignal): Promise<SourceChapter[]> {
  const bytes = await readFile(filePath)
  const b = ePub(bytes.slice().buffer as ArrayBuffer)
  try {
    const nav = await b.loaded.navigation
    const toc = flattenToc(nav.toc as never)
    const items = (b.spine as unknown as { spineItems: SpineItem[] }).spineItems
    const out: SourceChapter[] = []
    for (const [i, item] of items.entries()) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError')
      await item.load(b.load.bind(b))
      const doc = item.document
      const paras: SourceChapter['paras'] = []
      // 只取最内层的块级元素，避免同一段落重复出现
      for (const el of Array.from(doc.querySelectorAll(BLOCKS)).filter((el) => !el.querySelector(BLOCKS))) {
        const text = el.textContent?.trim()
        if (!text) continue
        try {
          const range = doc.createRange()
          range.selectNodeContents(el)
          paras.push({ text, target: item.cfiFromRange(range) })
        } catch {
          /* 个别节点无法生成 CFI，跳过 */
        }
      }
      item.unload()
      if (paras.length) out.push({ title: chapterForHref(toc, item.href) || `第 ${i + 1} 部分`, paras })
    }
    return out
  } finally {
    b.destroy()
  }
}
