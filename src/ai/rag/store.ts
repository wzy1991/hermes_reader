/**
 * 本地向量库：rag_chunks（块文本 + 向量）与 rag_index（每书索引元信息）。
 */
import { getDb } from '@/db/driver'
import type { Chunk } from './chunker'
import { decodeVec, encodeVec } from './vector'

export interface IndexInfo {
  book_id: string
  embed_model: string
  dim: number
  chunk_count: number
  built_at: number
}

export interface StoredChunk extends Chunk {
  vec: Float32Array
}

export async function getIndexInfo(bookId: string): Promise<IndexInfo | null> {
  const db = await getDb()
  const rows = await db.select<IndexInfo>('SELECT * FROM rag_index WHERE book_id = ?', [bookId])
  return rows[0] ?? null
}

/** 全量替换一本书的索引 */
export async function saveIndex(bookId: string, model: string, chunks: Chunk[], vecs: number[][]): Promise<void> {
  const db = await getDb()
  await db.execute('DELETE FROM rag_chunks WHERE book_id = ?', [bookId])
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!
    await db.execute('INSERT INTO rag_chunks (book_id, idx, chapter, target, text, embedding) VALUES (?,?,?,?,?,?)', [
      bookId, c.idx, c.chapter, c.target, c.text, encodeVec(vecs[i]!),
    ])
  }
  await db.execute(
    `INSERT INTO rag_index (book_id, embed_model, dim, chunk_count, built_at) VALUES (?,?,?,?,?)
     ON CONFLICT(book_id) DO UPDATE SET embed_model=excluded.embed_model, dim=excluded.dim, chunk_count=excluded.chunk_count, built_at=excluded.built_at`,
    [bookId, model, vecs[0]?.length ?? 0, chunks.length, Date.now()],
  )
}

const memo = new Map<string, StoredChunk[]>()

export async function loadChunks(bookId: string): Promise<StoredChunk[]> {
  const hit = memo.get(bookId)
  if (hit) return hit
  const db = await getDb()
  const rows = await db.select<{ idx: number; chapter: string; target: string; text: string; embedding: string }>(
    'SELECT idx, chapter, target, text, embedding FROM rag_chunks WHERE book_id = ? ORDER BY idx', [bookId],
  )
  const out = rows.map((r) => ({ idx: r.idx, chapter: r.chapter, target: r.target, text: r.text, vec: decodeVec(r.embedding) }))
  memo.set(bookId, out)
  return out
}

export const invalidateChunks = (bookId: string) => memo.delete(bookId)
