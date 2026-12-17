/**
 * settings 键值表 与 ai_cache 缓存表 的读写。
 */
import { getDb } from './driver'

export async function getSetting<T>(key: string): Promise<T | null> {
  const db = await getDb()
  const rows = await db.select<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])
  try {
    return rows[0] ? (JSON.parse(rows[0].value) as T) : null
  } catch {
    return null
  }
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  const db = await getDb()
  await db.execute('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)])
}

export interface CacheRow {
  value: string
  provider: string
  created_at: number
}

export async function getCache(key: string): Promise<CacheRow | null> {
  const db = await getDb()
  const rows = await db.select<CacheRow>('SELECT value, provider, created_at FROM ai_cache WHERE key = ?', [key])
  return rows[0] ?? null
}

export async function setCache(key: string, bookId: string | null, value: string, provider: string): Promise<void> {
  const db = await getDb()
  await db.execute(
    `INSERT INTO ai_cache (key, book_id, value, provider, created_at) VALUES (?,?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, provider = excluded.provider, created_at = excluded.created_at`,
    [key, bookId, value, provider, Date.now()],
  )
}
