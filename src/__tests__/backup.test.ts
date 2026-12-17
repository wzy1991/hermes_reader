import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import initSqlJs from 'sql.js'
import JSZip from 'jszip'
import type { Db, SqlValue } from '@/db/driver'
import { createBackup, isSafeLibraryPath, readBackup, restoreBackup, type BackupDeps } from '@/backup/backup'
import { buildNotesMarkdown } from '@/notes/exportNotes'
import type { HighlightRow } from '@/db/annotations'

const MIG_DIR = path.resolve(__dirname, '../../src-tauri/migrations')
const MIGRATIONS = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(path.join(MIG_DIR, f), 'utf8'))

/** 内存 SQLite + 内存文件存储，模拟一台设备 */
async function device(): Promise<BackupDeps & { files: Map<string, Uint8Array> }> {
  const SQL = await initSqlJs()
  const raw = new SQL.Database()
  raw.run('PRAGMA foreign_keys = ON')
  for (const m of MIGRATIONS) raw.exec(m)
  const db: Db = {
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
  const files = new Map<string, Uint8Array>()
  return {
    db,
    files,
    schema: MIGRATIONS.length,
    listFiles: async () => [...files.keys()],
    readFile: async (rel) => files.get(rel)!,
    writeFile: async (name, bytes) => (files.set(`library/${name}`, bytes), `library/${name}`),
    removeFile: async (rel) => void files.delete(rel),
  }
}

async function seed(d: BackupDeps & { files: Map<string, Uint8Array> }, id: string, title: string) {
  await d.db.execute(
    "INSERT INTO books (id,title,author,format,file_path,file_hash,file_size,added_at,progress) VALUES (?,?,'作者','pdf',?,?,3,1,0.5)",
    [id, title, `library/${id}.pdf`, `hash-${id}`],
  )
  await d.db.execute("INSERT INTO highlights (id,book_id,cfi,text,color,note,created_at,chapter) VALUES (?,?,'flow:1-3','原文','blue','想法',2,'第一章')", [`h-${id}`, id])
  await d.db.execute("INSERT INTO rag_chunks (book_id,idx,chapter,target,text,embedding) VALUES (?,0,'第一章','flow:0-9','块','AAAA')", [id])
  d.files.set(`library/${id}.pdf`, new Uint8Array([1, 2, 3]))
}

describe('备份 / 恢复', () => {
  it('往返：数据与文件完整还原，目标设备原有内容被覆盖，设置保留', async () => {
    const a = await device()
    await seed(a, 'b1', '甲书')
    await a.db.execute("INSERT INTO settings (key,value) VALUES ('ai','\"key-a\"')")
    const blob = await createBackup(a)

    const b = await device()
    await seed(b, 'old', '旧书')
    await b.db.execute("INSERT INTO settings (key,value) VALUES ('ai','\"key-b\"')")
    const m = await restoreBackup(new Uint8Array(await blob.arrayBuffer()), b)

    expect(m.counts.books).toBe(1)
    expect((await b.db.select<{ title: string }>('SELECT title FROM books')).map((r) => r.title)).toEqual(['甲书'])
    expect(await b.db.select('SELECT chapter, note FROM highlights')).toEqual([{ chapter: '第一章', note: '想法' }])
    expect((await b.db.select('SELECT * FROM rag_chunks')).length).toBe(1)
    expect([...b.files.keys()]).toEqual(['library/b1.pdf'])
    expect([...b.files.get('library/b1.pdf')!]).toEqual([1, 2, 3])
    // 设置（含 API Key）既不进备份，也不被恢复覆盖
    expect(await b.db.select('SELECT value FROM settings')).toEqual([{ value: '"key-b"' }])
  })

  it('大批量行分批插入', async () => {
    const a = await device()
    await seed(a, 'b1', '甲书')
    for (let i = 1; i < 500; i++) await a.db.execute("INSERT INTO rag_chunks (book_id,idx,chapter,target,text,embedding) VALUES ('b1',?,'c','t','x','e')", [i])
    const b = await device()
    await restoreBackup(new Uint8Array(await (await createBackup(a)).arrayBuffer()), b)
    expect((await b.db.select('SELECT id FROM rag_chunks')).length).toBe(500)
  })

  it('拒绝非知阅备份、更新版本的备份、含非法路径的备份，且不改动现有数据', async () => {
    const b = await device()
    await seed(b, 'keep', '保留')
    await expect(restoreBackup(new Uint8Array([1, 2, 3]), b)).rejects.toThrow('无法解压')

    const foreign = new JSZip().file('manifest.json', '{"app":"other"}')
    await expect(restoreBackup(await foreign.generateAsync({ type: 'uint8array' }), b)).rejects.toThrow('不是知阅')

    const newer = new JSZip().file('manifest.json', JSON.stringify({ app: 'zhiyue', format: 1, schema: 999, counts: {} }))
    await expect(readBackup(await newer.generateAsync({ type: 'uint8array' }), b.schema)).rejects.toThrow('升级')

    const evil = new JSZip().file('manifest.json', JSON.stringify({ app: 'zhiyue', format: 1, schema: 1, counts: {} })).file('library/../../x.dll', 'x')
    await expect(restoreBackup(await evil.generateAsync({ type: 'uint8array' }), b)).rejects.toThrow('非法路径')
    expect((await b.db.select('SELECT id FROM books')).length).toBe(1)
  })

  it('isSafeLibraryPath', () => {
    expect(isSafeLibraryPath('library/a.epub')).toBe(true)
    expect(isSafeLibraryPath('library/sub/a.epub')).toBe(false)
    expect(isSafeLibraryPath('library/..')).toBe(false)
    expect(isSafeLibraryPath('library\a')).toBe(false)
  })
})

describe('读书笔记 Markdown', () => {
  const h = (id: string, chapter: string, text: string, note: string | null = null): HighlightRow => ({ id, book_id: 'b', cfi: 'flow:0-1', text, color: 'yellow', note, created_at: 0, chapter })
  const md = buildNotesMarkdown({
    book: { title: '论语', author: '孔子' },
    highlights: [h('1', '学而', '学而时习之'), h('2', '学而', '有朋自远方来\n不亦乐乎', '第二行也要引用'), h('3', '', '旧高亮')],
    note: '总体感想',
    cards: [{ chapter: '为政', points: ['为政以德'], questions: ['何谓德？'] }],
    exportedAt: new Date(2026, 9, 9),
  })
  it('标题、元信息、书级笔记', () => {
    expect(md).toContain('# 《论语》读书笔记')
    expect(md).toContain('> 孔子 · 导出于 2026-10-09 · 3 条标注')
    expect(md).toContain('## 我的笔记\n\n总体感想')
  })
  it('按章分组；多行高亮逐行引用；批注加粗；未分章节排最后', () => {
    expect(md).toContain('> 有朋自远方来\n> 不亦乐乎')
    expect(md).toContain('**批注**：第二行也要引用')
    const order = ['## 学而', '## 为政', '## 未分章节'].map((s) => md.indexOf(s))
    expect(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1]!))).toBe(true)
  })
  it('只有 AI 要点的章节也导出', () => {
    expect(md).toContain('### AI 章节要点\n\n- 为政以德\n\n**遗留疑问**\n\n- 何谓德？')
  })
})
