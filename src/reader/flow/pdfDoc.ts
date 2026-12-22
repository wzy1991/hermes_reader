/**
 * PDF → FlowDoc（流式重排）。
 * 1. 用 pdf.js 取每页文本项，按 y 坐标聚成行；
 * 2. 用行距/行宽/句末标点启发式把行合并成段落（中文直接拼接，西文补空格、去连字符）；
 * 3. 过滤页码行；章节来自 PDF 书签(outline)，没有则每 10 页一节。
 */
import { loadPdfjs, pdfDocumentOptions } from '@/import/pdfMeta'
import { pdfToc } from '../pdf/pdfToc'
import { assembleDoc, type FlowDoc, type FlowImage } from './flowDoc'
import { isHeading } from './txtDoc'

export interface PdfLine {
  text: string
  x: number
  y: number // 基线，自上而下递增
  width: number
  height: number
}

export type FlowPagePart = { text: string; heading?: boolean; image?: FlowImage }
export type PageParaItem = string | FlowPagePart

export interface ExtractedImage {
  src: string
  y: number
  width: number
  height: number
}

const CJK = /[　-〿㐀-鿿＀-￯]/
const SENTENCE_END = /[。！？!?…”」』】）).:：;；]$/

/** 拼接两行：中文直接连，西文补空格，行尾连字符去掉 */
export function joinLine(a: string, b: string): string {
  if (!a) return b
  if (/[A-Za-z]-$/.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b
  if (CJK.test(a.slice(-1)) || CJK.test(b[0] ?? '')) return a + b
  return `${a} ${b}`
}

/** 单页行 → 段落文本（附带起始 Y 坐标，供插图混排） */
export function linesToParagraphsWithPos(lines: PdfLine[]): { text: string; y: number }[] {
  const ls = lines.filter((l) => l.text.trim() && !/^\s*[-—]?\s*\d{1,4}\s*[-—]?\s*$/.test(l.text))
  if (!ls.length) return []
  const gaps = ls.slice(1).map((l, i) => l.y - ls[i]!.y).filter((g) => g > 0).sort((a, b) => a - b)
  const medianGap = gaps[Math.floor(gaps.length / 2)] ?? ls[0]!.height * 1.4
  const maxRight = Math.max(...ls.map((l) => l.x + l.width))
  const minLeft = Math.min(...ls.map((l) => l.x))
  const lineH = ls.map((l) => l.height).sort((a, b) => a - b)[Math.floor((ls.length - 1) / 2)] || 10

  const out: { text: string; y: number }[] = []
  let cur = ''
  let startY = ls[0]!.y
  ls.forEach((l, i) => {
    const prev = ls[i - 1]
    let brk = false
    if (prev) {
      const gap = l.y - prev.y
      const prevShort = prev.x + prev.width < maxRight - lineH * 2
      const indented = l.x > minLeft + lineH * 0.8
      // 大字号短标题通常没有句末标点，不能与相邻的小字号正文连成一段。
      const titleBreak = (prev.height >= l.height * 1.3 && prev.text.trim().length <= 48) ||
        (l.height >= prev.height * 1.3 && l.text.trim().length <= 48)
      const exampleLabel = /^(?:example|exercise|case study|示例|例题)\s*[\d一二三四五六七八九]/i
      const blockBreak = Math.abs(l.x - prev.x) > lineH * 2.5 || exampleLabel.test(l.text.trim()) || exampleLabel.test(prev.text.trim())
      brk = titleBreak || blockBreak || gap > medianGap * 1.45 || gap < 0 || ((prevShort || indented) && SENTENCE_END.test(prev.text.trim()))
    }
    if (brk && cur) {
      out.push({ text: cur, y: startY })
      cur = ''
      startY = l.y
    }
    cur = joinLine(cur, l.text.trim())
  })
  if (cur) out.push({ text: cur, y: startY })
  return out
}

/** 单页行 → 段落文本（保持向后兼容） */
export function linesToParagraphs(lines: PdfLine[]): string[] {
  return linesToParagraphsWithPos(lines).map((p) => p.text)
}

interface TextItem {
  str: string
  transform: number[]
  width: number
  height: number
  hasEOL?: boolean
}

/** 把 pdf.js 的文本项聚成行（y 相近视为同一行） */
export function itemsToLines(items: TextItem[], pageHeight: number): PdfLine[] {
  const lines: PdfLine[] = []
  for (const it of items) {
    if (!it.str) continue
    const x = it.transform[4]!
    const y = pageHeight - it.transform[5]!
    const h = Math.abs(it.transform[3]!) || it.height
    const last = lines[lines.length - 1]
    const horizontalGap = last ? x - (last.x + last.width) : 0
    if (last && Math.abs(last.y - y) < h * 0.5 && horizontalGap >= -h * 0.5 && horizontalGap < h * 3) {
      const gap = x - (last.x + last.width)
      last.text += gap > h * 0.25 && !CJK.test(it.str[0]!) ? ` ${it.str}` : it.str
      last.width = Math.max(last.width, x + it.width - last.x)
    } else lines.push({ text: it.str, x, y, width: it.width, height: h })
  }
  return lines
}

/** Only repeated short lines at page edges are treated as running furniture. */
export function filterPageMargins(pages: { lines: PdfLine[]; height: number }[]): { lines: PdfLine[][]; removed: number } {
  const key = (line: PdfLine, height: number) => {
    const text = line.text.trim()
    const edge = line.y < height * 0.08 ? 'top' : line.y > height * 0.94 ? 'bottom' : null
    return edge && text.length <= 160 ? `${edge}:${text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ')}` : null
  }
  const counts = new Map<string, number>()
  for (const page of pages) {
    const seen = new Set(page.lines.map((line) => key(line, page.height)).filter((k): k is string => k !== null))
    for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  let removed = 0
  const threshold = Math.max(3, Math.ceil(pages.length * 0.3))
  const lines = pages.map((page) => page.lines.filter((line) => {
    const k = key(line, page.height)
    if (k && (counts.get(k) ?? 0) >= threshold) { removed++; return false }
    return true
  }))
  return { lines, removed }
}

function multiplyMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0]! * m2[0]! + m1[2]! * m2[1]!,
    m1[1]! * m2[0]! + m1[3]! * m2[1]!,
    m1[0]! * m2[2]! + m1[2]! * m2[3]!,
    m1[1]! * m2[2]! + m1[3]! * m2[3]!,
    m1[0]! * m2[4]! + m1[2]! * m2[5]! + m1[4]!,
    m1[1]! * m2[4]! + m1[3]! * m2[5]! + m1[5]!,
  ]
}

function imageToDataUrl(imgData: any): string | null {
  if (typeof document === 'undefined') return null
  try {
    if (imgData?.bitmap && typeof imgData.bitmap.width === 'number') {
      const canvas = document.createElement('canvas')
      canvas.width = imgData.bitmap.width
      canvas.height = imgData.bitmap.height
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(imgData.bitmap, 0, 0)
      return canvas.toDataURL('image/webp', 0.8)
    }
    if (imgData?.data && imgData.width && imgData.height) {
      const canvas = document.createElement('canvas')
      const w = imgData.width
      const h = imgData.height
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      let imageData: ImageData
      if (imgData.data.length === w * h * 4) {
        imageData = new ImageData(imgData.data, w, h)
      } else if (imgData.data.length === w * h * 3) {
        const rgba = new Uint8ClampedArray(w * h * 4)
        for (let s = 0, d = 0; s < imgData.data.length; s += 3, d += 4) {
          rgba[d] = imgData.data[s]!
          rgba[d + 1] = imgData.data[s + 1]!
          rgba[d + 2] = imgData.data[s + 2]!
          rgba[d + 3] = 255
        }
        imageData = new ImageData(rgba, w, h)
      } else {
        const rgba = new Uint8ClampedArray(w * h * 4)
        for (let s = 0, d = 0; s < imgData.data.length && d < rgba.length; s++, d += 4) {
          const v = imgData.data[s]!
          rgba[d] = v
          rgba[d + 1] = v
          rgba[d + 2] = v
          rgba[d + 3] = 255
        }
        imageData = new ImageData(rgba, w, h)
      }
      ctx.putImageData(imageData, 0, 0)
      return canvas.toDataURL('image/webp', 0.8)
    }
  } catch {
    /* 忽略不支持的图像数据类型 */
  }
  return null
}

export interface ImageBox {
  x: number // viewport x
  y: number // viewport y
  width: number
  height: number
  topY: number // unscaled page top-down Y (matches text line Y)
}

/** 提取 PDF 页面中的插图对象与 Y 坐标（通过 Canvas 真实渲染与选区精确裁剪，确保 100% 还原图片色彩与复合图元） */
export async function extractPageImages(page: any, vp: any, textItemCount = 0): Promise<ExtractedImage[]> {
  if (typeof document === 'undefined') return []
  try {
    const pdfjs = await loadPdfjs()
    const { OPS } = pdfjs
    const ops = await page.getOperatorList()
    const boxes: ImageBox[] = []

    let ctm = [1, 0, 0, 1, 0, 0]
    const stack: number[][] = []

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i]
      const args = ops.argsArray[i]

      if (fn === OPS.save) {
        stack.push([...ctm])
      } else if (fn === OPS.restore) {
        if (stack.length) ctm = stack.pop()!
      } else if (fn === OPS.transform) {
        if (Array.isArray(args) && args.length >= 6) {
          ctm = multiplyMatrix(ctm, args as number[])
        }
      } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        const pdfX = ctm[4]!
        const pdfY = ctm[5]!
        const pdfW = Math.abs(ctm[0]!) || Math.hypot(ctm[0]!, ctm[1]!)
        const pdfH = Math.abs(ctm[3]!) || Math.hypot(ctm[2]!, ctm[3]!)

        // 过滤极其细小的装饰性图片（如 1x1 占位、细线条）
        if (pdfW < 24 || pdfH < 24 || pdfW * pdfH < 1200) continue

        // 将 PDF 坐标映射到当前 Viewport 像素坐标
        const pt1 = vp.convertToViewportPoint ? vp.convertToViewportPoint(pdfX, pdfY + pdfH) : [pdfX, vp.height - (pdfY + pdfH)]
        const pt2 = vp.convertToViewportPoint ? vp.convertToViewportPoint(pdfX + pdfW, pdfY) : [pdfX + pdfW, vp.height - pdfY]
        const vx = Math.max(0, Math.min(pt1[0], pt2[0]))
        const vy = Math.max(0, Math.min(pt1[1], pt2[1]))
        const vw = Math.min(vp.width - vx, Math.abs(pt2[0] - pt1[0]))
        const vh = Math.min(vp.height - vy, Math.abs(pt2[1] - pt1[1]))
        const topY = Math.round(vp.height - (pdfY + pdfH))

        if (vw >= 24 && vh >= 24) {
          boxes.push({ x: vx, y: vy, width: vw, height: vh, topY })
        }
      }
    }

    // 合并相邻切片（扫描版/切片图片常见模式）
    boxes.sort((a, b) => a.y - b.y)
    const mergedBoxes: ImageBox[] = []
    for (const b of boxes) {
      const last = mergedBoxes[mergedBoxes.length - 1]
      if (
        last &&
        Math.abs(last.x - b.x) < 24 &&
        Math.abs(last.width - b.width) < 32 &&
        b.y <= last.y + last.height + 16
      ) {
        const newY = Math.min(last.y, b.y)
        const newH = Math.max(last.y + last.height, b.y + b.height) - newY
        const newW = Math.max(last.width, b.width)
        last.y = newY
        last.height = newH
        last.width = newW
        last.topY = Math.min(last.topY, b.topY)
      } else {
        mergedBoxes.push({ ...b })
      }
    }

    // 纯扫描页/全页插图：如果没有检测到独立图片块且没有文字项，但有绘图操作符
    if (mergedBoxes.length === 0 && textItemCount === 0 && ops.fnArray.length > 5) {
      mergedBoxes.push({
        x: 0,
        y: 0,
        width: Math.floor(vp.width),
        height: Math.floor(vp.height),
        topY: 0,
      })
    }

    if (mergedBoxes.length === 0) return []

    // 渲染页面画布并精确裁剪
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(vp.width)
    canvas.height = Math.floor(vp.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) return []

    const renderTask = page.render({ canvasContext: ctx, viewport: vp })
    await renderTask.promise

    const extracted: ExtractedImage[] = []
    for (const b of mergedBoxes) {
      try {
        const crop = document.createElement('canvas')
        const cw = Math.max(1, Math.floor(b.width))
        const ch = Math.max(1, Math.floor(b.height))
        crop.width = cw
        crop.height = ch
        const cropCtx = crop.getContext('2d')
        if (!cropCtx) continue
        cropCtx.drawImage(canvas, b.x, b.y, b.width, b.height, 0, 0, cw, ch)
        const src = crop.toDataURL('image/webp', 0.82)
        extracted.push({
          src,
          y: b.topY,
          width: Math.round(b.width),
          height: Math.round(b.height),
        })
      } catch {
        /* 忽略个别裁剪失败 */
      }
    }
    return extracted
  } catch (e) {
    console.warn('提取 PDF 页面插图失败:', e)
    return []
  }
}

/** 将单页文字段落与插图按 Y 坐标自然穿插 */
export function mergePageContent(textParas: { text: string; y: number }[], images: ExtractedImage[]): FlowPagePart[] {
  if (!images.length) {
    return textParas.map((p) => ({ text: p.text }))
  }
  const all: ({ type: 'text'; text: string; y: number } | { type: 'image'; image: FlowImage; y: number })[] = [
    ...textParas.map((p) => ({ type: 'text' as const, text: p.text, y: p.y })),
    ...images.map((img) => ({
      type: 'image' as const,
      image: { src: img.src, width: img.width, height: img.height },
      y: img.y,
    })),
  ]
  all.sort((a, b) => a.y - b.y)

  return all.map((item) => {
    if (item.type === 'text') return { text: item.text }
    return { text: '', image: item.image }
  })
}

/**
 * 逐页段落 → 全书段落。跨页续段：上一页最后一段没有句末标点 → 与本页首段合并。
 * 同时记录每页文字在全书中的精确起点（段下标 + 段内字符偏移），供原版页文字层逐字对齐。
 */
export function joinPages(pageParas: PageParaItem[][]) {
  const parts: FlowPagePart[] = []
  const pageFirstPara: number[] = [] // 每页第一个"新起"段落的下标（书签 → 章节用）
  const pageStart: { part: number; off: number }[] = []
  let previousPageHadContent = false
  for (const src of pageParas) {
    const paras = src.map((p) => (typeof p === 'string' ? { text: p } : { ...p }))
    pageFirstPara.push(parts.length)
    const last = parts[parts.length - 1]
    if (previousPageHadContent && paras.length && last && !last.image && !paras[0]!.image && last.text && !SENTENCE_END.test(last.text)) {
      const first = paras.shift()!
      const joined = joinLine(last.text, first.text)
      pageStart.push({ part: parts.length - 1, off: joined.length - first.text.length })
      last.text = joined
    } else pageStart.push({ part: parts.length, off: 0 })
    parts.push(...paras)
    previousPageHadContent = src.length > 0
  }
  return { parts, pageFirstPara, pageStart }
}

/** 段落组装成文档后，把每页起点换算成全文偏移；无文字的页指向下一处文字 */
export function pageOffsets(doc: FlowDoc, pageStart: { part: number; off: number }[]): number[] {
  return pageStart.map((s) => (s.part < doc.paras.length ? doc.paras[s.part]!.start + s.off : doc.text.length))
}

export async function buildPdfDoc(bytes: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<FlowDoc> {
  const pdfjs = await loadPdfjs()
  const task = pdfjs.getDocument({ ...pdfDocumentOptions(), data: bytes.slice() })
  try {
    const doc = await task.promise
    const pages: { lines: PdfLine[]; height: number; textItems: number }[] = []
    // Inspect text first; image-only books must not become hundreds of indistinguishable flow:0 pages.
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const vp = page.getViewport({ scale: 1 })
      const tc = await page.getTextContent()
      pages.push({ lines: itemsToLines(tc.items as TextItem[], vp.height), height: vp.height, textItems: tc.items.length })
      page.cleanup()
      onProgress?.(n, doc.numPages * 2)
    }
    const filtered = filterPageMargins(pages)
    if (!filtered.lines.some((lines) => linesToParagraphs(lines).some((text) => text.trim()))) {
      return { ...assembleDoc([], []), pages: pages.map(() => 0), reflow: { removedMarginalLines: filtered.removed } }
    }
    const pageParas: FlowPagePart[][] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const vp = page.getViewport({ scale: 1 })
      const images = await extractPageImages(page, vp, pages[n - 1]!.textItems)
      pageParas.push(mergePageContent(linesToParagraphsWithPos(filtered.lines[n - 1]!), images))
      page.cleanup()
      onProgress?.(doc.numPages + n, doc.numPages * 2)
    }
    const { parts, pageFirstPara, pageStart } = joinPages(pageParas)
    const starts: { title: string; para: number }[] = []
    try {
      for (const item of await pdfToc(doc, doc.numPages)) {
        const page = Number(item.target.slice(4))
        starts.push({ title: item.label, para: pageFirstPara[page - 1] ?? 0 })
      }
    } catch { /* Paragraph content remains readable even without an outline. */ }
    if (!starts.length) {
      for (let p = 0; p < doc.numPages; p += 10) starts.push({ title: `第 ${p + 1}–${Math.min(doc.numPages, p + 10)} 页`, para: pageFirstPara[p] ?? 0 })
    }
    const seen = new Set<number>()
    const validStarts = starts.filter((s) => !seen.has(s.para) && seen.add(s.para))
    // A chapter boundary alone does not turn a body paragraph into a heading.
    const titles = new Set(validStarts.map((s) => s.title.trim()))
    parts.forEach((p) => { if (titles.has(p.text.trim()) || isHeading(p.text)) p.heading = true })
    const out = assembleDoc(parts, validStarts)
    out.pages = pageOffsets(out, pageStart)
    out.reflow = { removedMarginalLines: filtered.removed }
    return out
  } finally {
    await task.destroy()
  }
}
