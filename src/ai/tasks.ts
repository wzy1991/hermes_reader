/**
 * 面向阅读场景的 AI 任务：选区解释/大白话/讨论、章节卡片（缓存）、全书问答（RAG + 引用）。
 */
import { getCache, setCache } from '@/db/kv'
import { call, type CallResult, type ChatMessage } from './gateway'
import { extractJson } from './json'
import {
  askPrompt,
  bookSummaryPrompt,
  chapterCardPrompt,
  chapterTranslationPrompt,
  selectionPrompt,
  type SelectionMode,
} from './prompts'
import { retrieve } from './rag/rag'
import type { StoredChunk } from './rag/store'
import type { SourceChapter } from './rag/chunker'
import { GatewayError } from './errors'
import { loadPrivacy, overlapsPassage, passagesOf, redactText } from '@/privacy/privacy'

export interface BookCtx {
  bookId: string
  title: string
  chapter: string
}

export async function runSelection(mode: SelectionMode, text: string, ctx: BookCtx, onDelta: (full: string) => void, signal: AbortSignal): Promise<CallResult> {
  await loadPrivacy()
  if (overlapsPassage(text, passagesOf(ctx.bookId).map((p) => p.text))) throw new GatewayError('privacy', '所选文字属于隐私段落，不会发送到云端')
  return call(undefined, selectionPrompt(mode, text, ctx), { bookId: ctx.bookId, onDelta: (_, f) => onDelta(f), signal, temperature: mode === 'discuss' ? 0.7 : 0.3 })
}

export interface ChapterCard {
  points: string[]
  questions: string[]
  label: string
  createdAt: number
}

/** 章节正文过长时只取头尾（保留开篇设问与结尾结论） */
export function clipChapter(text: string, max = 24000): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.7)
  return `${text.slice(0, head)}\n……（中间省略）……\n${text.slice(text.length - (max - head))}`
}

const cardKey = (bookId: string, chapter: string) => `card:v1:${bookId}:${chapter}`

export async function cachedCard(bookId: string, chapter: string): Promise<ChapterCard | null> {
  const row = await getCache(cardKey(bookId, chapter))
  if (!row) return null
  const v = extractJson<{ points: string[]; questions: string[] }>(row.value)
  return v ? { points: v.points ?? [], questions: v.questions ?? [], label: row.provider, createdAt: row.created_at } : null
}

export async function generateCard(ctx: BookCtx, chapter: { title: string; text: string }, signal: AbortSignal): Promise<ChapterCard> {
  await loadPrivacy()
  const text = redactText(chapter.text, passagesOf(ctx.bookId).map((p) => p.text))
  const r = await call(undefined, chapterCardPrompt(ctx.title, chapter.title, clipChapter(text)), { bookId: ctx.bookId, signal, temperature: 0.3, json: true })
  const v = extractJson<{ points?: unknown; questions?: unknown }>(r.text)
  const arr = (x: unknown) => (Array.isArray(x) ? x.map(String).filter(Boolean) : [])
  if (!v) throw new Error(`${r.label} 返回的不是有效 JSON，请重试`)
  const card = { points: arr(v.points), questions: arr(v.questions) }
  await setCache(cardKey(ctx.bookId, chapter.title), ctx.bookId, JSON.stringify(card), r.label)
  return { ...card, label: r.label, createdAt: Date.now() }
}

// ---------- 英文书籍章节全文翻译 ----------
export interface TranslationResult {
  text: string
  label: string
  createdAt: number
}

export const transKey = (bookId: string, chapter: string) => `trans:v1:${bookId}:${chapter}`

export async function cachedTranslation(bookId: string, chapter: string): Promise<TranslationResult | null> {
  const row = await getCache(transKey(bookId, chapter))
  if (!row) return null
  return { text: row.value, label: row.provider, createdAt: row.created_at }
}

export async function generateChapterTranslation(
  ctx: BookCtx,
  chapter: { title: string; text: string },
  onDelta: (full: string) => void,
  signal: AbortSignal,
): Promise<TranslationResult> {
  await loadPrivacy()
  const text = redactText(chapter.text, passagesOf(ctx.bookId).map((p) => p.text))
  const clipped = clipChapter(text, 18000)
  const r = await call(undefined, chapterTranslationPrompt(ctx.title, chapter.title, clipped), {
    bookId: ctx.bookId,
    signal,
    temperature: 0.3,
    onDelta: (_, f) => onDelta(f),
  })
  await setCache(transKey(ctx.bookId, chapter.title), ctx.bookId, r.text, r.label)
  return { text: r.text, label: r.label, createdAt: Date.now() }
}

// ---------- 全文深度精读总结 ----------
export interface SummaryResult {
  text: string
  label: string
  createdAt: number
}

export const summaryKey = (bookId: string) => `summary:v1:${bookId}`

export async function cachedBookSummary(bookId: string): Promise<SummaryResult | null> {
  const row = await getCache(summaryKey(bookId))
  if (!row) return null
  return { text: row.value, label: row.provider, createdAt: row.created_at }
}

/** 智能梳理全书各章节脉络，提炼代表性大纲用于生成全书总结 */
export function summarizeBookOutline(chapters: SourceChapter[], maxTotalChars = 24000): string {
  if (chapters.length === 0) return ''
  const totalLength = chapters.reduce((sum, ch) => sum + ch.paras.reduce((s, p) => s + p.text.length, 0), 0)
  if (totalLength <= maxTotalChars) {
    return chapters
      .map((ch) => `【${ch.title || '章节'}】\n${ch.paras.map((p) => p.text.trim()).filter(Boolean).join('\n')}`)
      .join('\n\n')
  }

  const budgetPerChapter = Math.max(300, Math.floor(maxTotalChars / Math.min(chapters.length, 30)))
  const parts: string[] = []

  chapters.forEach((ch, idx) => {
    const isFirstOrLast = idx === 0 || idx === chapters.length - 1
    const allowed = isFirstOrLast ? budgetPerChapter * 2 : budgetPerChapter
    const fullChText = ch.paras.map((p) => p.text.trim()).filter(Boolean).join('\n')
    if (!fullChText) return

    let excerpt = fullChText
    if (fullChText.length > allowed) {
      const head = Math.floor(allowed * 0.7)
      const tail = allowed - head
      excerpt = `${fullChText.slice(0, head)}\n……（本章中间略）……\n${fullChText.slice(fullChText.length - tail)}`
    }
    parts.push(`【${ch.title || `第 ${idx + 1} 章`}】\n${excerpt}`)
  })

  return parts.join('\n\n')
}

export async function generateBookSummary(
  ctx: BookCtx,
  author: string,
  toc: string[],
  chapters: SourceChapter[],
  onDelta: (full: string) => void,
  signal: AbortSignal,
): Promise<SummaryResult> {
  await loadPrivacy()
  const outline = summarizeBookOutline(chapters)
  const privacyTexts = passagesOf(ctx.bookId).map((p) => p.text)
  const redacted = redactText(outline, privacyTexts)

  const r = await call(undefined, bookSummaryPrompt(ctx.title, author, toc, redacted), {
    bookId: ctx.bookId,
    signal,
    temperature: 0.3,
    onDelta: (_, f) => onDelta(f),
  })

  await setCache(summaryKey(ctx.bookId), ctx.bookId, r.text, r.label)
  return { text: r.text, label: r.label, createdAt: Date.now() }
}

export interface Answer {
  question: string
  text: string
  sources: StoredChunk[]
  label: string
}

export async function askBook(ctx: BookCtx, question: string, history: ChatMessage[], onDelta: (full: string, sources: StoredChunk[]) => void, signal: AbortSignal): Promise<Answer> {
  const sources = await retrieve(ctx.bookId, question, 8, signal)
  onDelta('', sources)
  const r = await call(undefined, askPrompt(ctx.title, question, sources, history), { bookId: ctx.bookId, signal, temperature: 0.2, onDelta: (_, f) => onDelta(f, sources) })
  return { question, text: r.text, sources, label: r.label }
}
