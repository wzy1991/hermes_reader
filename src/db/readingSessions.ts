/**
 * 阅读会话与时长统计仓储。
 * 记录每次阅读的开始时间、结束时间、有效时长、目标时长及达成情况。
 */
import { uuid } from '@/lib/env'
import { getDb } from './driver'

export interface ReadingSessionRow {
  id: string
  book_id: string
  start_time: number
  end_time: number
  duration_ms: number
  target_ms: number | null
  completed: number
  note: string | null
}

export interface ReadingSessionWithBook extends ReadingSessionRow {
  book_title: string
  book_cover_path: string | null
}

export interface DailyReadingItem {
  date: string       // YYYY-MM-DD
  label: string      // M/D 或 星期几
  duration_ms: number
}

export interface BookReadingStatItem {
  book_id: string
  title: string
  cover_path: string | null
  duration_ms: number
  session_count: number
  last_read_at: number
}

export interface ReadingStatsSummary {
  total_duration_ms: number
  today_duration_ms: number
  total_sessions: number
  completed_goals: number
  active_days: number
  last_7_days: DailyReadingItem[]
  book_stats: BookReadingStatItem[]
}

/** 插入或更新阅读会话（支持定时防抖与结束结算） */
export async function saveReadingSession(session: ReadingSessionRow): Promise<void> {
  const db = await getDb()
  await db.execute(
    `INSERT INTO reading_sessions (id, book_id, start_time, end_time, duration_ms, target_ms, completed, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       end_time = excluded.end_time,
       duration_ms = excluded.duration_ms,
       target_ms = excluded.target_ms,
       completed = excluded.completed,
       note = excluded.note`,
    [
      session.id,
      session.book_id,
      session.start_time,
      session.end_time,
      session.duration_ms,
      session.target_ms,
      session.completed,
      session.note,
    ],
  )
}

/** 删除指定的阅读会话记录 */
export async function deleteReadingSession(id: string): Promise<void> {
  const db = await getDb()
  await db.execute('DELETE FROM reading_sessions WHERE id = ?', [id])
}

/** 获取最近的阅读记录列表（带书名） */
export async function listRecentReadingSessions(limit = 100): Promise<ReadingSessionWithBook[]> {
  const db = await getDb()
  const rows = await db.select<ReadingSessionWithBook>(
    `SELECT s.*, coalesce(b.title, '未知书籍') AS book_title, b.cover_path AS book_cover_path
     FROM reading_sessions s
     LEFT JOIN books b ON s.book_id = b.id
     ORDER BY s.start_time DESC
     LIMIT ?`,
    [limit],
  )
  return rows
}

/** 获取单本书的所有阅读记录 */
export async function listSessionsByBook(bookId: string): Promise<ReadingSessionRow[]> {
  const db = await getDb()
  return db.select<ReadingSessionRow>(
    'SELECT * FROM reading_sessions WHERE book_id = ? ORDER BY start_time DESC',
    [bookId],
  )
}

/** 获取单本书的累计阅读时长（毫秒） */
export async function getBookTotalReadingMs(bookId: string): Promise<number> {
  const db = await getDb()
  const rows = await db.select<{ total: number | null }>(
    'SELECT sum(duration_ms) AS total FROM reading_sessions WHERE book_id = ?',
    [bookId],
  )
  return rows[0]?.total ?? 0
}

/** 格式化日期为 YYYY-MM-DD 本地日期字符串 */
function formatLocalDate(ts: number | Date): string {
  const d = typeof ts === 'number' ? new Date(ts) : ts
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 获取阅读统计概览（含今天、累计、达成数、近7天走势、书籍排行） */
export async function getReadingStats(): Promise<ReadingStatsSummary> {
  const db = await getDb()
  const sessions = await db.select<ReadingSessionRow>(
    'SELECT * FROM reading_sessions ORDER BY start_time ASC',
  )
  const books = await db.select<{ id: string; title: string; cover_path: string | null }>(
    'SELECT id, title, cover_path FROM books',
  )
  const bookMap = new Map(books.map((b) => [b.id, b]))

  // 今日 00:00:00 时间戳
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()

  let totalDurationMs = 0
  let todayDurationMs = 0
  let completedGoals = 0
  const activeDaySet = new Set<string>()

  // 书籍统计汇总
  const bookDurationMap = new Map<string, { duration_ms: number; session_count: number; last_read_at: number }>()

  // 日期统计汇总
  const dateDurationMap = new Map<string, number>()

  for (const s of sessions) {
    totalDurationMs += s.duration_ms
    if (s.completed === 1) completedGoals++

    const dateStr = formatLocalDate(s.start_time)
    activeDaySet.add(dateStr)

    // 统计今日
    if (s.start_time >= todayStart) {
      todayDurationMs += s.duration_ms
    }

    // 每日汇总
    const curDateTotal = dateDurationMap.get(dateStr) ?? 0
    dateDurationMap.set(dateStr, curDateTotal + s.duration_ms)

    // 每本书汇总
    const b = bookDurationMap.get(s.book_id) ?? { duration_ms: 0, session_count: 0, last_read_at: 0 }
    b.duration_ms += s.duration_ms
    b.session_count += 1
    b.last_read_at = Math.max(b.last_read_at, s.end_time)
    bookDurationMap.set(s.book_id, b)
  }

  // 生成近 7 天列表（包括今天）
  const last7Days: DailyReadingItem[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const key = formatLocalDate(d)
    const label = `${d.getMonth() + 1}/${d.getDate()}`
    last7Days.push({
      date: key,
      label,
      duration_ms: dateDurationMap.get(key) ?? 0,
    })
  }

  // 整理书籍统计并按时长倒序排
  const bookStats: BookReadingStatItem[] = []
  for (const [bookId, stat] of bookDurationMap.entries()) {
    const b = bookMap.get(bookId)
    bookStats.push({
      book_id: bookId,
      title: b?.title ?? '已移除书籍',
      cover_path: b?.cover_path ?? null,
      duration_ms: stat.duration_ms,
      session_count: stat.session_count,
      last_read_at: stat.last_read_at,
    })
  }
  bookStats.sort((a, b) => b.duration_ms - a.duration_ms)

  return {
    total_duration_ms: totalDurationMs,
    today_duration_ms: todayDurationMs,
    total_sessions: sessions.length,
    completed_goals: completedGoals,
    active_days: activeDaySet.size,
    last_7_days: last7Days,
    book_stats: bookStats,
  }
}
