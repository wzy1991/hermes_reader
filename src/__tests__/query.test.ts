import { describe, expect, it } from 'vitest'
import type { BookRow } from '@/db/books'
import { filterBooks, sortBooks } from '@/library/query'

const mk = (id: string, title: string, author: string, added: number, read: number | null): BookRow => ({
  id, title, author, added_at: added, last_read_at: read,
  cover_path: null, format: 'epub', file_path: '', file_hash: id, file_size: 0, last_read_cfi: null, progress: 0, layout_prefs_json: null,
})
const books = [mk('a', '人类简史', '赫拉利', 1, 50), mk('b', '思考，快与慢', 'Kahneman', 3, null), mk('c', '枪炮、病菌与钢铁', '戴蒙德', 2, 90)]

describe('library query', () => {
  it('按书名/作者多词搜索，大小写不敏感', () => {
    expect(filterBooks(books, 'kahneman').map((b) => b.id)).toEqual(['b'])
    expect(filterBooks(books, '简史 赫拉利').map((b) => b.id)).toEqual(['a'])
    expect(filterBooks(books, '  ')).toHaveLength(3)
  })
  it('最近阅读：读过的按时间降序在前，未读的在后', () => {
    expect(sortBooks(books, 'recent').map((b) => b.id)).toEqual(['c', 'a', 'b'])
  })
  it('最近导入排序', () => {
    expect(sortBooks(books, 'added').map((b) => b.id)).toEqual(['b', 'c', 'a'])
  })
})
