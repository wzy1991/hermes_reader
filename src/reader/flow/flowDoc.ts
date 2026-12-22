/**
 * 流式文档模型：TXT 与 PDF（重排）都转换为它再渲染。
 * 所有位置都用"全文字符偏移"表示，与字号/栏数/窗口大小无关 —— 调排版不丢位置。
 */
import type { SourceChapter } from '@/ai/rag/chunker'

export interface FlowImage {
  src: string
  width?: number
  height?: number
  alt?: string
}

export interface FlowPara {
  start: number // 在 text 中的起始偏移
  end: number // 不含
  heading?: boolean
  image?: FlowImage
}
export interface FlowChapter {
  title: string
  start: number
  end: number
  /** 章节内段落在 paras 中的下标范围 [p0, p1) */
  p0: number
  p1: number
}
export interface FlowDoc {
  text: string
  paras: FlowPara[]
  chapters: FlowChapter[]
  /** 仅 PDF：每页首字符在 text 中的偏移（下标 = 页码 - 1），用于原版页 ⇄ 重排位置互转 */
  pages?: number[]
  /** Extraction is approximate; keep this alongside the cached text without changing its offsets. */
  reflow?: { removedMarginalLines: number }
}

// ---------- 位置编码 ----------

export const encodeOffset = (o: number) => `flow:${Math.max(0, Math.floor(o))}`
export const encodeRange = (a: number, b: number) => `flow:${Math.floor(a)}-${Math.floor(b)}`
/** PDF page identity disambiguates empty/image pages sharing the same text offset. */
export const encodePdfOffset = (offset: number, page: number) => `${encodeOffset(offset)}@pdf:${Math.max(1, Math.floor(page))}`

/** 解析 "flow:12" / "flow:12-40"，兼容模块1的 "txt:12" */
export function decodeFlow(s: string | null | undefined): { start: number; end: number; page?: number } | null {
  const m = s?.match(/^(?:flow|txt):(\d+)(?:-(\d+))?(?:@pdf:([1-9]\d*))?$/)
  if (!m) return null
  const start = Number(m[1])
  return { start, end: m[2] ? Number(m[2]) : start, ...(m[3] ? { page: Number(m[3]) } : {}) }
}

// ---------- 构建 ----------

/** 由"段落文本数组 + 章节起点（段落下标）"组装文档；段落之间用 \n 连接 */
export function assembleDoc(parts: { text: string; heading?: boolean; image?: FlowImage }[], chapterStarts: { title: string; para: number }[]): FlowDoc {
  const paras: FlowPara[] = []
  let text = ''
  for (const p of parts) {
    if (text) text += '\n'
    paras.push({ start: text.length, end: text.length + p.text.length, heading: p.heading, image: p.image })
    text += p.text
  }
  const starts = chapterStarts.filter((c) => c.para < paras.length).sort((a, b) => a.para - b.para)
  if (!starts.length || starts[0]!.para > 0) starts.unshift({ title: '开篇', para: 0 })
  const chapters: FlowChapter[] = starts.map((c, i) => {
    const p1 = i + 1 < starts.length ? starts[i + 1]!.para : paras.length
    return { title: c.title, p0: c.para, p1, start: paras[c.para]?.start ?? 0, end: paras[p1 - 1]?.end ?? 0 }
  }).filter((c) => c.p1 > c.p0)
  if (!chapters.length) chapters.push({ title: '正文', p0: 0, p1: 0, start: 0, end: 0 })
  return { text, paras, chapters }
}

/** 没有章节标记的长文本，按约 maxChars 切成若干"节"，避免单页渲染过多 DOM */
export function chunkChapters(paras: { text: string }[], maxChars = 24000, label = (i: number) => `第 ${i + 1} 节`) {
  const out: { title: string; para: number }[] = []
  let acc = Infinity
  paras.forEach((p, i) => {
    if (acc >= maxChars) {
      out.push({ title: label(out.length), para: i })
      acc = 0
    }
    acc += p.text.length
  })
  return out
}

// ---------- 查询 ----------

/** 二分：偏移所在的章节下标 */
export function chapterIndexFor(doc: FlowDoc, offset: number): number {
  let lo = 0
  let hi = doc.chapters.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (doc.chapters[mid]!.start <= offset) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

/** 偏移所在的 PDF 页码（从 1 开始）；没有页信息时返回 null */
export function pdfPageAt(doc: FlowDoc, offset: number, preferredPage?: number | null): number | null {
  const pages = doc.pages
  if (!pages?.length) return null
  if (preferredPage && Number.isInteger(preferredPage) && preferredPage <= pages.length) {
    const start = pages[preferredPage - 1]!
    const end = pages[preferredPage] ?? doc.text.length
    if (offset === start || (offset > start && offset < end)) return preferredPage
  }
  let lo = 0
  let hi = pages.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (pages[mid]! <= offset) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans + 1
}

/** PDF 页码（从 1 开始）的首字符偏移；没有页信息时返回 null */
export function pdfPageOffset(doc: FlowDoc, page: number): number | null {
  const pages = doc.pages
  if (!pages?.length) return null
  return pages[Math.min(pages.length, Math.max(1, page)) - 1]!
}

/** 全书正文按章 → 段（带跳转目标），供 RAG / 图谱抽取 */
export function flowChapters(doc: FlowDoc): SourceChapter[] {
  return doc.chapters.map((c) => ({
    title: c.title,
    paras: doc.paras.slice(c.p0, c.p1).map((p) => ({ text: doc.text.slice(p.start, p.end), target: encodeRange(p.start, p.end) })),
  }))
}

/** 全文搜索（大小写不敏感），返回命中范围与上下文片段 */
export function searchFlow(doc: FlowDoc, q: string, limit = 300) {
  const needle = q.trim().toLowerCase()
  if (!needle) return []
  const hay = doc.text.toLowerCase()
  const out: { start: number; end: number; chapter: number; excerpt: string }[] = []
  let i = hay.indexOf(needle)
  while (i !== -1 && out.length < limit) {
    const a = Math.max(0, i - 24)
    const b = Math.min(doc.text.length, i + needle.length + 36)
    out.push({
      start: i,
      end: i + needle.length,
      chapter: chapterIndexFor(doc, i),
      excerpt: (a > 0 ? '…' : '') + doc.text.slice(a, b).replace(/\s+/g, ' ') + (b < doc.text.length ? '…' : ''),
    })
    i = hay.indexOf(needle, i + needle.length)
  }
  return out
}

export interface Mark {
  start: number
  end: number
  id: string
  color: string
}
export interface Segment {
  from: number
  to: number
  marks: Mark[]
}

/**
 * 把段落 [pStart, pEnd) 按标记边界切成片段，每片段带上覆盖它的所有标记（高亮可重叠）。
 */
export function segmentParagraph(pStart: number, pEnd: number, marks: Mark[]): Segment[] {
  const inside = marks.filter((m) => m.end > pStart && m.start < pEnd)
  const cuts = new Set([pStart, pEnd])
  for (const m of inside) {
    cuts.add(Math.max(pStart, m.start))
    cuts.add(Math.min(pEnd, m.end))
  }
  const pts = [...cuts].sort((a, b) => a - b)
  const segs: Segment[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const from = pts[i]!
    const to = pts[i + 1]!
    if (to > from) segs.push({ from, to, marks: inside.filter((m) => m.start <= from && m.end >= to) })
  }
  return segs
}
