/**
 * 拖拽导入主流程：识别格式 → 去重 → （MOBI / AZW3 转换为 EPUB）→ 读元数据 → 复制文件与封面 → 入库。
 * 单个文件失败不影响其余文件，结果逐条返回给 UI。
 */
import { findBookByHash, insertBook, type BookFormat, type BookRow } from '@/db/books'
import { sha256Hex, uuid } from '@/lib/env'
import { writeFile } from '@/storage/fileStore'
import { DEFAULT_PREFS, serializePrefs } from '@/reader/layoutPrefs'
import { detectFormat, FORMAT_HEAD_BYTES, titleFromFileName } from './detectFormat'
import { readEpubMeta, type ParsedMeta } from './epubMeta'
import { readPdfMeta } from './pdfMeta'
import { readTxtMeta } from './txtMeta'

export type ImportResult =
  | { status: 'added'; name: string; book: BookRow }
  | { status: 'duplicate'; name: string; book: BookRow }
  | { status: 'error'; name: string; message: string }

/** MOBI / AZW3 解析器较大，只在导入这类文件时才加载 */
async function convertMobi(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const { mobiToEpub } = await import('./mobiToEpub')
  return mobiToEpub(bytes, titleFromFileName(name))
}

export async function importFile(file: File): Promise<ImportResult> {
  const name = file.name
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const format = detectFormat(name, bytes.subarray(0, FORMAT_HEAD_BYTES))
    if (!format) return { status: 'error', name, message: '不支持的格式（仅 EPUB / PDF / TXT / MOBI / AZW3）' }

    // 去重按原始文件的哈希，重复导入同一个 MOBI 也能识别
    const hash = await sha256Hex(bytes)
    const existing = await findBookByHash(hash)
    if (existing) return { status: 'duplicate', name, book: existing }

    // MOBI / AZW3 转换为 EPUB 后存储，之后的阅读、目录、高亮、AI 索引都走 EPUB 流程
    const sourceFormat = format === 'mobi' || format === 'azw3' ? format : null
    const storedFormat: BookFormat = format === 'mobi' || format === 'azw3' ? 'epub' : format
    const stored = sourceFormat ? await convertMobi(bytes, name) : bytes

    // 元数据读取失败时降级为文件名，不阻断导入
    let meta: ParsedMeta = { title: '', author: '' }
    try {
      meta =
        storedFormat === 'epub'
          ? await readEpubMeta(stored)
          : storedFormat === 'pdf'
            ? await readPdfMeta(stored)
            : await readTxtMeta(stored)
    } catch (e) {
      if (storedFormat === 'epub') throw e
    }

    const id = uuid()
    const filePath = await writeFile(`${id}.${storedFormat}`, stored)
    const coverPath = meta.cover ? await writeFile(`${id}.cover.${meta.cover.ext}`, meta.cover.bytes) : null

    const book: BookRow = {
      id,
      title: meta.title || titleFromFileName(name),
      author: meta.author,
      cover_path: coverPath,
      format: storedFormat,
      source_format: sourceFormat,
      file_path: filePath,
      file_hash: hash,
      file_size: stored.byteLength,
      added_at: Date.now(),
      last_read_at: null,
      last_read_cfi: null,
      progress: 0,
      layout_prefs_json: serializePrefs(DEFAULT_PREFS),
    }
    await insertBook(book)
    return { status: 'added', name, book }
  } catch (e) {
    return { status: 'error', name, message: e instanceof Error ? e.message : String(e) }
  }
}

/** 顺序导入（避免同时解析多个大 PDF 占满内存） */
export async function importFiles(files: File[], onEach?: (r: ImportResult) => void): Promise<ImportResult[]> {
  const out: ImportResult[] = []
  for (const f of files) {
    const r = await importFile(f)
    out.push(r)
    onEach?.(r)
  }
  return out
}
