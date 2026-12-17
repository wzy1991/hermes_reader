/**
 * 数据备份 / 恢复：一个 zip 包含
 *   manifest.json         应用标识、表结构版本、各表行数
 *   db/<表名>.json        各表全部行
 *   library/<文件>        书籍文件、封面、PDF 重排缓存
 * 不备份 settings 表（含 API Key，避免明文 Key 随备份文件流出）；恢复时保留本机现有设置。
 * 恢复为「整库覆盖」：先校验整个备份包，再清空并写入。
 * 数据库与文件操作通过参数注入，便于单测；界面使用 defaultDeps()。
 */
import JSZip from 'jszip'
import type { Db, SqlValue } from '@/db/driver'

export const BACKUP_APP = 'zhiyue'
export const BACKUP_FORMAT = 1

/** 备份的表，父表在前（恢复时按此顺序插入，按逆序清空） */
export const BACKUP_TABLES = [
  'books',
  'highlights',
  'notes',
  'bookmarks',
  'toc',
  'ai_cache',
  'rag_index',
  'rag_chunks',
  'graph_meta',
  'graph_nodes',
  'graph_edges',
  'graph_mentions',
  'private_passages',
  'concept_vectors',
  'cross_links',
  'reading_sessions',
] as const

export interface Manifest {
  app: string
  format: number
  schema: number
  createdAt: number
  counts: Record<string, number>
  files: number
}

export interface BackupDeps {
  db: Db
  schema: number
  listFiles(): Promise<string[]>
  readFile(rel: string): Promise<Uint8Array>
  writeFile(name: string, bytes: Uint8Array): Promise<string>
  removeFile(rel: string): Promise<void>
}

type Progress = (msg: string) => void

/** 只接受 library/ 下的单层文件名，防止恶意备份包写到别处（zip slip） */
export function isSafeLibraryPath(p: string): boolean {
  return /^library\/[^/\\]+$/.test(p) && !p.includes('..')
}

/** 已压缩的格式直接存储，省时间 */
const isCompressed = (p: string) => /\.(epub|pdf|jpe?g|png|webp|gif)$/i.test(p)

export async function createBackup(deps: BackupDeps, onProgress: Progress = () => {}): Promise<Blob> {
  const zip = new JSZip()
  const counts: Record<string, number> = {}
  for (const t of BACKUP_TABLES) {
    onProgress(`导出数据：${t}`)
    const rows = await deps.db.select<Record<string, SqlValue>>(`SELECT * FROM ${t}`)
    counts[t] = rows.length
    zip.file(`db/${t}.json`, JSON.stringify(rows))
  }
  const files = await deps.listFiles()
  for (let i = 0; i < files.length; i++) {
    const f = files[i]!
    if (!isSafeLibraryPath(f)) continue
    onProgress(`打包文件 ${i + 1}/${files.length}`)
    zip.file(f, await deps.readFile(f), { compression: isCompressed(f) ? 'STORE' : 'DEFLATE' })
  }
  const manifest: Manifest = { app: BACKUP_APP, format: BACKUP_FORMAT, schema: deps.schema, createdAt: Date.now(), counts, files: files.length }
  zip.file('manifest.json', JSON.stringify(manifest, null, 2))
  onProgress('压缩中…')
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}

/** 读取并校验备份包，不修改任何数据 */
export async function readBackup(data: Blob | Uint8Array, schema: number): Promise<{ manifest: Manifest; zip: JSZip }> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(data)
  } catch {
    throw new Error('不是有效的备份文件（无法解压）')
  }
  const raw = await zip.file('manifest.json')?.async('string')
  let manifest: Manifest | null = null
  try {
    manifest = raw ? (JSON.parse(raw) as Manifest) : null
  } catch {
    /* 下面统一报错 */
  }
  if (!manifest || manifest.app !== BACKUP_APP) throw new Error('不是知阅的备份文件')
  if (manifest.format > BACKUP_FORMAT || manifest.schema > schema) throw new Error('备份来自更新版本的知阅，请先升级应用再恢复')
  for (const t of BACKUP_TABLES) {
    if (manifest.counts[t] != null && !zip.file(`db/${t}.json`)) throw new Error(`备份文件不完整：缺少 ${t}`)
  }
  return { manifest, zip }
}

/** 批量插入；每条语句参数不超过 900 个（SQLite 旧版本上限 999） */
async function insertRows(db: Db, table: string, cols: string[], rows: Record<string, SqlValue>[]) {
  if (!rows.length || !cols.length) return
  const per = Math.max(1, Math.floor(900 / cols.length))
  const one = `(${cols.map(() => '?').join(',')})`
  for (let i = 0; i < rows.length; i += per) {
    const batch = rows.slice(i, i + per)
    const params = batch.flatMap((r) => cols.map((c) => r[c] ?? null))
    await db.execute(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${batch.map(() => one).join(',')}`, params)
  }
}

export async function restoreBackup(data: Blob | Uint8Array, deps: BackupDeps, onProgress: Progress = () => {}): Promise<Manifest> {
  onProgress('校验备份…')
  const { manifest, zip } = await readBackup(data, deps.schema)

  // 先把全部内容读进内存并校验，再动现有数据
  const tables = new Map<string, Record<string, SqlValue>[]>()
  for (const t of BACKUP_TABLES) {
    const raw = await zip.file(`db/${t}.json`)?.async('string')
    const rows = raw ? (JSON.parse(raw) as Record<string, SqlValue>[]) : []
    if (!Array.isArray(rows)) throw new Error(`备份文件损坏：${t}`)
    tables.set(t, rows)
  }
  // 用原始文件名校验（JSZip 会把 ../ 规范化掉），结构之外的条目一律拒绝
  const entries = Object.values(zip.files).filter((f) => !f.dir)
  const unsafe = entries.find((f) => {
    const n = f.unsafeOriginalName ?? f.name
    return n !== 'manifest.json' && !/^db\/[a-z_]+\.json$/.test(n) && !isSafeLibraryPath(n)
  })
  if (unsafe) throw new Error(`备份包含非法路径：${unsafe.unsafeOriginalName ?? unsafe.name}`)
  const files = entries.filter((f) => f.name.startsWith('library/'))

  onProgress('清空现有数据…')
  for (const t of [...BACKUP_TABLES].reverse()) await deps.db.execute(`DELETE FROM ${t}`)

  for (const t of BACKUP_TABLES) {
    onProgress(`写入数据：${t}`)
    // 只写当前表结构里存在的列：旧版本备份缺的列走默认值
    const info = await deps.db.select<{ name: string }>(`PRAGMA table_info(${t})`)
    const known = new Set(info.map((c) => c.name))
    const rows = tables.get(t)!
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => known.has(c))
    await insertRows(deps.db, t, cols, rows)
  }

  onProgress('清理旧文件…')
  for (const f of await deps.listFiles()) await deps.removeFile(f)
  for (let i = 0; i < files.length; i++) {
    onProgress(`还原文件 ${i + 1}/${files.length}`)
    const f = files[i]!
    await deps.writeFile(f.name.slice('library/'.length), await f.async('uint8array'))
  }
  return manifest
}

/** 应用内使用的真实依赖 */
export async function defaultDeps(): Promise<BackupDeps> {
  const [{ getDb, SCHEMA_VERSION }, fsMod] = await Promise.all([import('@/db/driver'), import('@/storage/fileStore')])
  return { db: await getDb(), schema: SCHEMA_VERSION, listFiles: fsMod.listFiles, readFile: fsMod.readFile, writeFile: fsMod.writeFile, removeFile: fsMod.removeFile }
}
