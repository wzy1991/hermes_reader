/**
 * 分块：按章节 → 段落聚合成约 CHUNK_CHARS 字的块，不跨章。
 * 每个块记录"首段的跳转目标"（EPUB 为 CFI 范围，流式为 flow:a-b），引用即可回跳原文。
 */
export interface SourcePara {
  text: string
  /** 该段落的跳转目标 */
  target: string
}
export interface SourceChapter {
  title: string
  paras: SourcePara[]
}
export interface Chunk {
  idx: number
  chapter: string
  target: string
  text: string
}

export const CHUNK_CHARS = 700

export function chunkBook(chapters: SourceChapter[], max = CHUNK_CHARS): Chunk[] {
  const out: Chunk[] = []
  for (const ch of chapters) {
    let buf: string[] = []
    let len = 0
    let target = ''
    const flush = () => {
      const text = buf.join('\n').trim()
      if (text.length >= 20) out.push({ idx: out.length, chapter: ch.title, target, text })
      buf = []
      len = 0
      target = ''
    }
    for (const p of ch.paras) {
      const t = p.text.replace(/\s+/g, ' ').trim()
      if (!t) continue
      // 超长段落按句切开，仍指向同一段
      const pieces = t.length > max * 1.5 ? splitLong(t, max) : [t]
      for (const piece of pieces) {
        if (len && len + piece.length > max) flush()
        if (!target) target = p.target
        buf.push(piece)
        len += piece.length
      }
    }
    if (len) flush()
  }
  return out
}

/** 按句号等断句，把超长段落切成不超过 max 的若干片 */
export function splitLong(t: string, max: number): string[] {
  const sentences = t.match(/[^。！？!?；;.]+[。！？!?；;.]*/g) ?? [t]
  const out: string[] = []
  let cur = ''
  for (const s of sentences) {
    if (cur && cur.length + s.length > max) {
      out.push(cur)
      cur = ''
    }
    cur += s
    while (cur.length > max * 1.5) {
      out.push(cur.slice(0, max))
      cur = cur.slice(max)
    }
  }
  if (cur) out.push(cur)
  return out
}
