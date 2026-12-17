/**
 * books 表仓储：书库增删查改、阅读进度、排版设置。
 */

import { getDb } from "./driver"

/** 存储与阅读引擎使用的格式；MOBI / AZW3 导入时已转换为 EPUB */

export type BookFormat = "epub" | "pdf" | "txt"

/** 用户导入时的原始格式（仅转换过的书有值） */

export type SourceFormat = "mobi" | "azw3" | "github"

export interface BookRow {
  id: string

  title: string

  author: string

  cover_path: string | null

  format: BookFormat

  /** 原始格式（mobi / azw3）；未转换的书为 null */

  source_format?: SourceFormat | null

  file_path: string

  file_hash: string

  file_size: number

  added_at: number

  last_read_at: number | null

  last_read_cfi: string | null

  progress: number

  layout_prefs_json: string | null

  /** 1 = 隐私模式（模块5），导入时由数据库默认 0 */

  privacy?: number
}

/** 书架上展示与筛选用的格式：转换过的书显示原始格式 */

export function displayFormat(
  b: Pick<BookRow, "format" | "source_format">,
): string {
  return b.source_format ?? b.format
}

export async function listBooks(): Promise<BookRow[]> {
  const db = await getDb()

  return db.select<BookRow>("SELECT * FROM books")
}

export async function getBook(id: string): Promise<BookRow | null> {
  const db = await getDb()

  const rows = await db.select<BookRow>("SELECT * FROM books WHERE id = ?", [
    id,
  ])

  return rows[0] ?? null
}

export async function findBookByHash(hash: string): Promise<BookRow | null> {
  const db = await getDb()

  const rows = await db.select<BookRow>(
    "SELECT * FROM books WHERE file_hash = ?",
    [hash],
  )

  return rows[0] ?? null
}

export async function insertBook(b: BookRow): Promise<void> {
  const db = await getDb()

  await db.execute(
    `INSERT INTO books (id,title,author,cover_path,format,source_format,file_path,file_hash,file_size,
       added_at,last_read_at,last_read_cfi,progress,layout_prefs_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,

    [
      b.id,
      b.title,
      b.author,
      b.cover_path,
      b.format,
      b.source_format ?? null,
      b.file_path,
      b.file_hash,
      b.file_size,

      b.added_at,
      b.last_read_at,
      b.last_read_cfi,
      b.progress,
      b.layout_prefs_json,
    ],
  )
}

/** 保存阅读位置（EPUB 为 CFI），同时刷新最近阅读时间 */

export async function saveProgress(
  id: string,
  cfi: string,
  progress: number,
): Promise<void> {
  const db = await getDb()

  await db.execute(
    "UPDATE books SET last_read_cfi = ?, progress = ?, last_read_at = ? WHERE id = ?",
    [cfi, progress, Date.now(), id],
  )
}

/** 打开书时调用：只刷新最近阅读时间 */

export async function touchBook(id: string): Promise<void> {
  const db = await getDb()

  await db.execute("UPDATE books SET last_read_at = ? WHERE id = ?", [
    Date.now(),
    id,
  ])
}

export async function saveLayoutPrefs(id: string, json: string): Promise<void> {
  const db = await getDb()

  await db.execute("UPDATE books SET layout_prefs_json = ? WHERE id = ?", [
    json,
    id,
  ])
}

export async function deleteBook(id: string): Promise<void> {
  const db = await getDb()

  await db.execute("DELETE FROM books WHERE id = ?", [id])
}

export async function updateBookMeta(
  id: string,
  title: string,
  author?: string,
): Promise<void> {
  const db = await getDb()

  if (author !== undefined) {
    await db.execute("UPDATE books SET title = ?, author = ? WHERE id = ?", [
      title,
      author,
      id,
    ])
  } else {
    await db.execute("UPDATE books SET title = ? WHERE id = ?", [title, id])
  }
}
