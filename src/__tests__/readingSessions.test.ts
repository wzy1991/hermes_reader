// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import initSqlJs from 'sql.js'
import type { Db, SqlValue } from '@/db/driver'
import * as driver from '@/db/driver'
import {
  saveReadingSession,
  deleteReadingSession,
  listRecentReadingSessions,
  listSessionsByBook,
  getBookTotalReadingMs,
  getReadingStats,
  type ReadingSessionRow,
} from '@/db/readingSessions'
import { formatDuration } from '@/reader/panels/ReadingTimerPopover'
import { formatDurationHuman } from '@/components/ReadingStatsDialog'
import {
  getSavedTargetMinutes,
  saveTargetMinutes,
  isSoundEnabled,
  setSoundEnabled,
} from '@/reader/useReadingTimer'

const MIG_DIR = path.resolve(__dirname, '../../src-tauri/migrations')
const MIGRATIONS = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(path.join(MIG_DIR, f), 'utf8'))

async function setupTestDb(): Promise<Db> {
  const SQL = await initSqlJs()
  const raw = new SQL.Database()
  raw.run('PRAGMA foreign_keys = ON')
  for (const m of MIGRATIONS) raw.exec(m)

  const mockDb: Db = {
    async execute(sql, params = []) {
      raw.run(sql, params)
    },
    async select<T>(sql: string, params: SqlValue[] = []) {
      const stmt = raw.prepare(sql)
      stmt.bind(params)
      const rows: T[] = []
      while (stmt.step()) rows.push(stmt.getAsObject() as T)
      stmt.free()
      return rows
    },
  }

  vi.spyOn(driver, 'getDb').mockResolvedValue(mockDb)
  return mockDb
}

describe('阅读时长与统计仓储 (readingSessions)', () => {
  beforeEach(async () => {
    await setupTestDb()
  })

  it('插入会话、防抖更新、按书籍查询与删除', async () => {
    const db = await driver.getDb()
    // 准备一本书
    await db.execute(
      "INSERT INTO books (id,title,author,format,file_path,file_hash,added_at) VALUES ('b1','百年孤独','马尔克斯','epub','b1.epub','hash1',1000)",
    )

    const session: ReadingSessionRow = {
      id: 's1',
      book_id: 'b1',
      start_time: 1700000000000,
      end_time: 1700000600000,
      duration_ms: 600000, // 10分钟
      target_ms: 1500000,  // 25分钟
      completed: 0,
      note: null,
    }

    await saveReadingSession(session)

    let rows = await listSessionsByBook('b1')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.duration_ms).toBe(600000)
    expect(rows[0]!.completed).toBe(0)

    // 更新此会话（模拟阅读持续并达成目标）
    const updated: ReadingSessionRow = {
      ...session,
      end_time: 1700001500000,
      duration_ms: 1500000,
      completed: 1,
    }
    await saveReadingSession(updated)

    rows = await listSessionsByBook('b1')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.duration_ms).toBe(1500000)
    expect(rows[0]!.completed).toBe(1)

    // 累计时长
    const totalMs = await getBookTotalReadingMs('b1')
    expect(totalMs).toBe(1500000)

    // 列表联表查询带书名
    const recent = await listRecentReadingSessions()
    expect(recent).toHaveLength(1)
    expect(recent[0]!.book_title).toBe('百年孤独')

    // 删除记录
    await deleteReadingSession('s1')
    expect(await listSessionsByBook('b1')).toHaveLength(0)
  })

  it('重新开始/回滚机制：清除已写入的会话记录', async () => {
    const db = await driver.getDb()
    await db.execute(
      "INSERT INTO books (id,title,author,format,file_path,file_hash,added_at) VALUES ('b3','误点测试书','','epub','b3.epub','h3',1000)",
    )
    // 模拟误点打开后自动落库的记录
    await saveReadingSession({
      id: 'accidental-session',
      book_id: 'b3',
      start_time: Date.now() - 30000,
      end_time: Date.now(),
      duration_ms: 30000,
      target_ms: null,
      completed: 0,
      note: null,
    })

    expect(await listSessionsByBook('b3')).toHaveLength(1)

    // 用户点击重新开始，回滚删除该会话
    await deleteReadingSession('accidental-session')
    const remaining = await listSessionsByBook('b3')
    expect(remaining).toHaveLength(0)

    const stats = await getReadingStats()
    const bookStat = stats.book_stats.find((b) => b.book_id === 'b3')
    expect(bookStat).toBeUndefined()
  })

  it('getReadingStats 统计聚合计算', async () => {
    const db = await driver.getDb()
    await db.execute(
      "INSERT INTO books (id,title,author,format,file_path,file_hash,added_at) VALUES ('b1','书A','','epub','b1.epub','h1',1000)",
    )
    await db.execute(
      "INSERT INTO books (id,title,author,format,file_path,file_hash,added_at) VALUES ('b2','书B','','epub','b2.epub','h2',1000)",
    )

    const now = Date.now()
    // 今天的两笔记录
    await saveReadingSession({
      id: 's1',
      book_id: 'b1',
      start_time: now - 3600000,
      end_time: now - 2400000,
      duration_ms: 1200000, // 20m
      target_ms: 1200000,
      completed: 1,
      note: null,
    })
    await saveReadingSession({
      id: 's2',
      book_id: 'b2',
      start_time: now - 1800000,
      end_time: now,
      duration_ms: 1800000, // 30m
      target_ms: null,
      completed: 0,
      note: null,
    })

    const stats = await getReadingStats()
    expect(stats.total_duration_ms).toBe(3000000)
    expect(stats.today_duration_ms).toBe(3000000)
    expect(stats.total_sessions).toBe(2)
    expect(stats.completed_goals).toBe(1)
    expect(stats.active_days).toBe(1)
    expect(stats.book_stats).toHaveLength(2)
    // 书B时长多排第一
    expect(stats.book_stats[0]!.book_id).toBe('b2')
    expect(stats.book_stats[0]!.duration_ms).toBe(1800000)
  })
})

describe('时长格式化与用户偏好函数', () => {
  it('formatDuration 格式化 mm:ss 与 hh:mm:ss', () => {
    expect(formatDuration(0)).toBe('00:00')
    expect(formatDuration(65000)).toBe('01:05')
    expect(formatDuration(3665000)).toBe('1:01:05')
  })

  it('formatDurationHuman 格式化文字', () => {
    expect(formatDurationHuman(45000)).toBe('45 秒')
    expect(formatDurationHuman(120000)).toBe('2 分钟')
    expect(formatDurationHuman(3600000)).toBe('1 小时')
    expect(formatDurationHuman(5400000)).toBe('1 小时 30 分钟')
  })

  it('偏好存储读写', () => {
    saveTargetMinutes(25)
    expect(getSavedTargetMinutes()).toBe(25)

    saveTargetMinutes(null)
    expect(getSavedTargetMinutes()).toBeNull()

    setSoundEnabled(false)
    expect(isSoundEnabled()).toBe(false)
    setSoundEnabled(true)
    expect(isSoundEnabled()).toBe(true)
  })
})
