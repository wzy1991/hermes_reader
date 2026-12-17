/**
 * 高亮（含批注）与书签仓储。
 * cfi 字段：EPUB 存 epub.js CFI（范围）；TXT/PDF 存流式范围 "flow:<start>-<end>"。
 */
import { uuid } from '@/lib/env'
import { getDb } from './driver'

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'seal'

export interface HighlightRow {
  id: string
  book_id: string
  cfi: string
  text: string
  color: HighlightColor
  note: string | null
  created_at: number
  /** 创建时所在章节（005 迁移前的旧高亮为空串） */
  chapter: string
}

export interface BookmarkRow {
  id: string
  book_id: string
  cfi: string
  label: string | null
  created_at: number
}

export async function listHighlights(bookId: string): Promise<HighlightRow[]> {
  const db = await getDb()
  return db.select<HighlightRow>('SELECT * FROM highlights WHERE book_id = ? ORDER BY created_at', [bookId])
}

export async function addHighlight(bookId: string, cfi: string, text: string, color: HighlightColor, note: string | null = null, chapter = ''): Promise<HighlightRow> {
  const row: HighlightRow = { id: uuid(), book_id: bookId, cfi, text, color, note, created_at: Date.now(), chapter }
  const db = await getDb()
  await db.execute('INSERT INTO highlights (id,book_id,cfi,text,color,note,created_at,chapter) VALUES (?,?,?,?,?,?,?,?)', [
    row.id, row.book_id, row.cfi, row.text, row.color, row.note, row.created_at, row.chapter,
  ])
  return row
}

export async function updateHighlight(id: string, patch: { color?: HighlightColor; note?: string | null }): Promise<void> {
  const db = await getDb()
  if (patch.color !== undefined) await db.execute('UPDATE highlights SET color = ? WHERE id = ?', [patch.color, id])
  if (patch.note !== undefined) await db.execute('UPDATE highlights SET note = ? WHERE id = ?', [patch.note, id])
}

export async function deleteHighlight(id: string): Promise<void> {
  const db = await getDb()
  await db.execute('DELETE FROM highlights WHERE id = ?', [id])
}

export async function listBookmarks(bookId: string): Promise<BookmarkRow[]> {
  const db = await getDb()
  return db.select<BookmarkRow>('SELECT * FROM bookmarks WHERE book_id = ? ORDER BY created_at DESC', [bookId])
}

export async function addBookmark(bookId: string, cfi: string, label: string): Promise<BookmarkRow> {
  const row: BookmarkRow = { id: uuid(), book_id: bookId, cfi, label, created_at: Date.now() }
  const db = await getDb()
  await db.execute('INSERT INTO bookmarks (id,book_id,cfi,label,created_at) VALUES (?,?,?,?,?)', [row.id, bookId, cfi, label, row.created_at])
  return row
}

export async function deleteBookmark(id: string): Promise<void> {
  const db = await getDb()
  await db.execute('DELETE FROM bookmarks WHERE id = ?', [id])
}

// ---- 书级读书笔记（notes 表，每本书一条 Markdown） ----

export async function getBookNote(bookId: string): Promise<string> {
  const db = await getDb()
  const rows = await db.select<{ content_md: string }>('SELECT content_md FROM notes WHERE book_id = ? ORDER BY created_at LIMIT 1', [bookId])
  return rows[0]?.content_md ?? ''
}

export async function saveBookNote(bookId: string, md: string): Promise<void> {
  const db = await getDb()
  const now = Date.now()
  const rows = await db.select<{ id: string }>('SELECT id FROM notes WHERE book_id = ? ORDER BY created_at LIMIT 1', [bookId])
  if (rows[0]) await db.execute('UPDATE notes SET content_md = ?, updated_at = ? WHERE id = ?', [md, now, rows[0].id])
  else await db.execute('INSERT INTO notes (id,book_id,content_md,created_at,updated_at) VALUES (?,?,?,?,?)', [uuid(), bookId, md, now, now])
}
