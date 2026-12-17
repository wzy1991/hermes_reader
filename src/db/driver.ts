/**
 * 数据库驱动抽象层。
 * 上层仓储（books.ts 等）只依赖 Db 接口，不关心底层是 Tauri SQLite 还是 sql.js。
 * 参数统一使用 `?` 占位符；Tauri 插件需要 `$1` 风格，这里自动转换。
 */
import { isTauri } from '@/lib/env'
import initSql from '../../src-tauri/migrations/001_init.sql?raw'
import aiSql from '../../src-tauri/migrations/002_ai.sql?raw'
import graphSql from '../../src-tauri/migrations/003_graph.sql?raw'
import crossSql from '../../src-tauri/migrations/004_cross_privacy.sql?raw'
import notesSql from '../../src-tauri/migrations/005_notes.sql?raw'
import sourceFormatSql from '../../src-tauri/migrations/006_source_format.sql?raw'
import readingSessionsSql from '../../src-tauri/migrations/007_reading_sessions.sql?raw'

export type SqlValue = string | number | null
export interface Db {
  execute(sql: string, params?: SqlValue[]): Promise<void>
  select<T>(sql: string, params?: SqlValue[]): Promise<T[]>
}

/** 浏览器端按顺序执行的迁移（与 Rust 端 migrations() 保持一致） */
const MIGRATIONS = [initSql, aiSql, graphSql, crossSql, notesSql, sourceFormatSql, readingSessionsSql]
/** 当前表结构版本（= 迁移数），写进备份文件，恢复时校验 */
export const SCHEMA_VERSION = MIGRATIONS.length

/** 把 `?` 占位符转换为 `$1, $2 …`（跳过字符串字面量中的问号） */
export function toDollarParams(sql: string): string {
  let n = 0
  let inStr = false
  let out = ''
  for (const ch of sql) {
    if (ch === "'") inStr = !inStr
    out += ch === '?' && !inStr ? `$${++n}` : ch
  }
  return out
}

async function openTauriDb(): Promise<Db> {
  const { default: Database } = await import('@tauri-apps/plugin-sql')
  // 迁移已由 Rust 端在加载时执行
  const db = await Database.load('sqlite:zhiyue.db')
  await db.execute('PRAGMA foreign_keys = ON')
  return {
    async execute(sql, params = []) {
      await db.execute(toDollarParams(sql), params)
    },
    select: (sql, params = []) => db.select(toDollarParams(sql), params),
  }
}

const IDB_KEY = 'zhiyue.sqlite'

async function openWebDb(): Promise<Db> {
  const [{ default: initSqlJs }, wasm, idb] = await Promise.all([
    import('sql.js'),
    import('sql.js/dist/sql-wasm.wasm?url'),
    import('idb-keyval'),
  ])
  const SQL = await initSqlJs({ locateFile: () => wasm.default })
  const saved = await idb.get<Uint8Array>(IDB_KEY)
  const db = new SQL.Database(saved)
  db.run('PRAGMA foreign_keys = ON')

  // 用 user_version 记录已执行的迁移数
  const ver = Number(db.exec('PRAGMA user_version')[0]?.values[0]?.[0] ?? 0)
  for (let i = ver; i < MIGRATIONS.length; i++) db.exec(MIGRATIONS[i]!)
  db.run(`PRAGMA user_version = ${MIGRATIONS.length}`)

  // 写操作后防抖持久化到 IndexedDB
  let timer: ReturnType<typeof setTimeout> | undefined
  const persist = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void idb.set(IDB_KEY, db.export()), 150)
  }
  persist()
  flushWeb = async () => {
    clearTimeout(timer)
    await idb.set(IDB_KEY, db.export())
  }

  return {
    async execute(sql, params = []) {
      db.run(sql, params)
      persist()
    },
    async select<T>(sql: string, params: SqlValue[] = []) {
      const stmt = db.prepare(sql)
      stmt.bind(params)
      const rows: T[] = []
      while (stmt.step()) rows.push(stmt.getAsObject() as T)
      stmt.free()
      return rows
    },
  }
}

let flushWeb: (() => Promise<void>) | null = null
/** 立即落盘（浏览器端的防抖持久化）；需要在刷新页面前调用，例如恢复备份后 */
export async function flushDb(): Promise<void> {
  await flushWeb?.()
}

let dbPromise: Promise<Db> | null = null
/** 获取全局单例数据库连接 */
export function getDb(): Promise<Db> {
  dbPromise ??= isTauri() ? openTauriDb() : openWebDb()
  return dbPromise
}
