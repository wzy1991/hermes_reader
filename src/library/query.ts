/**
 * 书架查询：搜索过滤 + 排序（纯函数，便于单测）。
 */
import type { BookRow } from '@/db/books'

export type SortKey = 'recent' | 'added' | 'title'

/** 大小写不敏感，空格分词后要求每个词都命中书名或作者 */
export function filterBooks(books: BookRow[], q: string): BookRow[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return books
  return books.filter((b) => {
    const hay = `${b.title} ${b.author}`.toLowerCase()
    return terms.every((t) => hay.includes(t))
  })
}

/**
 * 排序。"最近阅读"：读过的按 last_read_at 降序在前，未读过的按导入时间降序在后。
 */
export function sortBooks(books: BookRow[], key: SortKey): BookRow[] {
  const arr = [...books]
  if (key === 'title') return arr.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'))
  if (key === 'added') return arr.sort((a, b) => b.added_at - a.added_at)
  return arr.sort((a, b) => {
    const ra = a.last_read_at ?? -1
    const rb = b.last_read_at ?? -1
    if (ra !== rb) return rb - ra
    return b.added_at - a.added_at
  })
}
