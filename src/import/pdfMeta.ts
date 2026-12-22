/**
 * PDF 元数据读取：Info 字典中的 Title/Author，封面 = 首页渲染成 JPEG。
 */
import type { ParsedMeta } from './epubMeta'

export function pdfDocumentOptions() {
  const base = `${import.meta.env.BASE_URL}pdfjs/`
  return { cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/` }
}

export async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist')
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  return pdfjs
}

function cleanPdfString(s: string | undefined): string {
  if (!s) return ''
  const trimmed = s.trim()
  if (/\ufffd/.test(trimmed)) return ''
  if (/^crack\s*by/i.test(trimmed)) return ''
  if (/^untitled/i.test(trimmed)) return ''
  if (/^microsoft\s*word/i.test(trimmed)) return ''
  if (/^(https?:\/\/|www\.)/i.test(trimmed)) return ''
  return trimmed
}

export async function readPdfMeta(bytes: Uint8Array): Promise<ParsedMeta> {
  const pdfjs = await loadPdfjs()
  // pdf.js 会转移 buffer 所有权，传副本
  const task = pdfjs.getDocument({ ...pdfDocumentOptions(), data: bytes.slice() })
  const doc = await task.promise
  const { info } = (await doc.getMetadata()) as { info: Record<string, string> }

  const page = await doc.getPage(1)
  const vp1 = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: 360 / vp1.width })
  const canvas = document.createElement('canvas')
  canvas.width = viewport.width
  canvas.height = viewport.height
  await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85))
  await task.destroy()

  return {
    title: cleanPdfString(info?.Title),
    author: cleanPdfString(info?.Author),
    cover: blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), ext: 'jpg' } : undefined,
  }
}
