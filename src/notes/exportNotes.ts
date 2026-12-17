/**
 * 读书笔记导出：书级笔记 + 按章节分组的高亮/批注 + AI 章节要点 → Markdown（可直接放进 Obsidian / Notion）。
 * buildNotesMarkdown 为纯函数；collectNotes 负责从库里取数并按原文顺序排序。
 */
import { getBook, type BookRow } from '@/db/books'
import { getBookNote, listHighlights, type HighlightRow } from '@/db/annotations'
import { getDb } from '@/db/driver'
import { getCache } from '@/db/kv'
import { decodeFlow } from '@/reader/flow/flowDoc'
import { extractJson } from '@/ai/json'
import { summaryKey } from '@/ai/tasks'
import { HIGHLIGHT_COLORS } from '@/reader/types'
import { saveExport } from '@/graph/export'

export interface NoteCard {
  chapter: string
  points: string[]
  questions: string[]
}

export interface NotesInput {
  book: Pick<BookRow, 'title' | 'author'>
  /** 已按原文顺序排好 */
  highlights: HighlightRow[]
  note: string
  cards: NoteCard[]
  /** AI 全书总结（如已生成） */
  summary?: string
  exportedAt: Date
}

const NO_CHAPTER = '未分章节'

/** 多行文字转成 Markdown 引用块 */
const quote = (s: string) =>
  s
    .trim()
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join('\n')

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function buildNotesMarkdown({ book, highlights, note, cards, summary, exportedAt }: NotesInput): string {
  const out: string[] = [`# 《${book.title}》读书笔记`, '']
  const meta = [book.author || '佚名', `导出于 ${ymd(exportedAt)}`, `${highlights.length} 条标注`]
  out.push(`> ${meta.join(' · ')}`, '')

  if (summary?.trim()) out.push('## 全书深度精读总结 (AI)', '', summary.trim(), '')
  if (note.trim()) out.push('## 我的笔记', '', note.trim(), '')

  // 章节顺序：先按高亮出现的顺序，再补上只有 AI 要点的章节
  const order: string[] = []
  const byChapter = new Map<string, HighlightRow[]>()
  for (const h of highlights) {
    const ch = h.chapter?.trim() || NO_CHAPTER
    if (!byChapter.has(ch)) (byChapter.set(ch, []), order.push(ch))
    byChapter.get(ch)!.push(h)
  }
  const cardOf = new Map(cards.map((c) => [c.chapter, c]))
  for (const c of cards) if (!byChapter.has(c.chapter)) order.push(c.chapter)
  // 「未分章节」放最后
  order.sort((a, b) => Number(a === NO_CHAPTER) - Number(b === NO_CHAPTER))

  for (const ch of order) {
    out.push(`## ${ch}`, '')
    for (const h of byChapter.get(ch) ?? []) {
      out.push(quote(h.text))
      out.push(`> — ${HIGHLIGHT_COLORS[h.color]?.label ?? h.color}`, '')
      if (h.note?.trim()) out.push(`**批注**：${h.note.trim()}`, '')
    }
    const card = cardOf.get(ch)
    if (card && (card.points.length || card.questions.length)) {
      out.push('### AI 章节要点', '')
      for (const p of card.points) out.push(`- ${p}`)
      if (card.questions.length) {
        out.push('', '**遗留疑问**', '')
        for (const q of card.questions) out.push(`- ${q}`)
      }
      out.push('')
    }
  }

  if (!highlights.length && !note.trim() && !cards.length) out.push('_这本书还没有标注或笔记。_', '')
  return `${out.join('\n').trimEnd()}\n`
}

/** 高亮按原文顺序：流式范围按偏移；EPUB 按 CFI 比较；无法比较时按创建时间 */
async function sortHighlights(hs: HighlightRow[], format: BookRow['format']): Promise<HighlightRow[]> {
  const arr = [...hs].sort((a, b) => a.created_at - b.created_at)
  if (format !== 'epub') {
    return arr.sort((a, b) => (decodeFlow(a.cfi)?.start ?? Infinity) - (decodeFlow(b.cfi)?.start ?? Infinity))
  }
  try {
    const { EpubCFI } = await import('epubjs')
    const cfi = new EpubCFI()
    return arr.sort((a, b) => cfi.compare(a.cfi, b.cfi))
  } catch {
    return arr
  }
}

/** 本书已生成的 AI 章节卡片（缓存键见 ai/tasks.ts 的 cardKey） */
async function listCards(bookId: string): Promise<NoteCard[]> {
  const db = await getDb()
  const prefix = `card:v1:${bookId}:`
  const rows = await db.select<{ key: string; value: string }>('SELECT key, value FROM ai_cache WHERE book_id = ? AND key LIKE ? ORDER BY created_at', [bookId, `${prefix}%`])
  return rows.flatMap((r) => {
    const v = extractJson<{ points?: string[]; questions?: string[] }>(r.value)
    return v ? [{ chapter: r.key.slice(prefix.length), points: v.points ?? [], questions: v.questions ?? [] }] : []
  })
}

export async function collectNotes(bookId: string): Promise<NotesInput | null> {
  const book = await getBook(bookId)
  if (!book) return null
  const [hs, note, cards, summaryRow] = await Promise.all([
    listHighlights(bookId),
    getBookNote(bookId),
    listCards(bookId),
    getCache(summaryKey(bookId)),
  ])
  return {
    book,
    highlights: await sortHighlights(hs, book.format),
    note,
    cards,
    summary: summaryRow?.value,
    exportedAt: new Date(),
  }
}

/** 文件名里不能出现的字符 */
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 80) || '未命名'

/** 导出一本书的笔记，返回给用户看的提示语 */
export async function exportNotes(bookId: string): Promise<string> {
  const input = await collectNotes(bookId)
  if (!input) throw new Error('书籍不存在')
  return saveExport(`${safeName(input.book.title)}-读书笔记.md`, buildNotesMarkdown(input), 'text/markdown')
}
