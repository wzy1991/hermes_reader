/**
 * 隐私模式：
 * - 书级：开启后该书不发起任何云端调用（网关层统一拦截，见 gateway.ts）
 * - 段落级：标记的段落从所有外发内容中剔除（索引、图谱抽取、章节卡片、问答检索结果、选区）
 * 状态缓存在内存，供网关同步判断；UI 通过 usePrivacy 订阅。
 */
import { useSyncExternalStore } from 'react'
import { getDb } from '@/db/driver'
import { uuid } from '@/lib/env'
import type { SourceChapter } from '@/ai/rag/chunker'

export interface PrivatePassage {
  id: string
  book_id: string
  text: string
  target: string
  created_at: number
}

interface State {
  books: Set<string>
  passages: PrivatePassage[]
}

let state: State = { books: new Set(), passages: [] }
let loaded: Promise<void> | null = null
const listeners = new Set<() => void>()
const emit = (next: State) => {
  state = next
  listeners.forEach((l) => l())
}

export function loadPrivacy(): Promise<void> {
  loaded ??= (async () => {
    const db = await getDb()
    const [books, passages] = await Promise.all([
      db.select<{ id: string }>('SELECT id FROM books WHERE privacy = 1'),
      db.select<PrivatePassage>('SELECT * FROM private_passages ORDER BY created_at DESC'),
    ])
    emit({ books: new Set(books.map((b) => b.id)), passages })
  })()
  return loaded
}

export const isPrivateBook = (bookId?: string | null) => !!bookId && state.books.has(bookId)
export const passagesOf = (bookId: string) => state.passages.filter((p) => p.book_id === bookId)

export async function setBookPrivacy(bookId: string, on: boolean): Promise<void> {
  await loadPrivacy()
  const db = await getDb()
  await db.execute('UPDATE books SET privacy = ? WHERE id = ?', [on ? 1 : 0, bookId])
  const books = new Set(state.books)
  if (on) books.add(bookId)
  else books.delete(bookId)
  emit({ ...state, books })
}

export async function addPrivatePassage(bookId: string, text: string, target: string): Promise<void> {
  await loadPrivacy()
  const p: PrivatePassage = { id: uuid(), book_id: bookId, text: text.trim(), target, created_at: Date.now() }
  const db = await getDb()
  await db.execute('INSERT INTO private_passages (id, book_id, text, target, created_at) VALUES (?,?,?,?,?)', [p.id, p.book_id, p.text, p.target, p.created_at])
  emit({ ...state, passages: [p, ...state.passages] })
}

export async function removePrivatePassage(id: string): Promise<void> {
  const db = await getDb()
  await db.execute('DELETE FROM private_passages WHERE id = ?', [id])
  emit({ ...state, passages: state.passages.filter((p) => p.id !== id) })
}

export function usePrivacy(): State {
  void loadPrivacy()
  return useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => state)
}

// ---------- 纯函数（可单测） ----------

const norm = (s: string) => s.replace(/\s+/g, '')

/** 一段文字是否与任一隐私段落重叠（互相包含，或共享 ≥24 字的开头片段） */
export function overlapsPassage(text: string, passages: string[]): boolean {
  const t = norm(text)
  if (!t) return false
  return passages.some((raw) => {
    const p = norm(raw)
    if (!p) return false
    if (t.includes(p) || p.includes(t)) return true
    const probe = Math.min(24, p.length, t.length)
    return probe >= 12 && (t.includes(p.slice(0, probe)) || p.includes(t.slice(0, probe)) || t.includes(p.slice(-probe)))
  })
}

/** 从章节中剔除与隐私段落重叠的段落 */
export function stripPrivateParas(chapters: SourceChapter[], passages: string[]): SourceChapter[] {
  if (!passages.length) return chapters
  return chapters.map((c) => ({ ...c, paras: c.paras.filter((p) => !overlapsPassage(p.text, passages)) })).filter((c) => c.paras.length)
}

/** 从一段长文本里抹掉隐私段落 */
export function redactText(text: string, passages: string[]): string {
  let out = text
  for (const p of passages) {
    const t = p.trim()
    if (t && out.includes(t)) out = out.split(t).join('（隐私段落已省略）')
  }
  // 空白不一致时退化为按行剔除
  return out
    .split('\n')
    .map((line) => (line.trim() && overlapsPassage(line, passages) ? '（隐私段落已省略）' : line))
    .join('\n')
}
