/**
 * 书籍/封面文件存储。
 * - Tauri：写入 %APPDATA%/com.zhiyue.reader/library/<name>，返回相对路径存进数据库。
 * - 浏览器：写入 IndexedDB，键与相对路径相同。
 * 导入时总是复制一份，原文件被移动/删除也不影响阅读。
 */
import { isTauri } from '@/lib/env'

const DIR = 'library'

export async function writeFile(name: string, bytes: Uint8Array): Promise<string> {
  const rel = `${DIR}/${name}`
  if (isTauri()) {
    const fs = await import('@tauri-apps/plugin-fs')
    const base = fs.BaseDirectory.AppData
    if (!(await fs.exists(DIR, { baseDir: base }))) await fs.mkdir(DIR, { baseDir: base, recursive: true })
    await fs.writeFile(rel, bytes, { baseDir: base })
  } else {
    const idb = await import('idb-keyval')
    await idb.set(`file:${rel}`, bytes)
  }
  return rel
}

export async function readFile(rel: string): Promise<Uint8Array> {
  if (isTauri()) {
    const fs = await import('@tauri-apps/plugin-fs')
    return fs.readFile(rel, { baseDir: fs.BaseDirectory.AppData })
  }
  const idb = await import('idb-keyval')
  const data = await idb.get<Uint8Array>(`file:${rel}`)
  if (!data) throw new Error(`文件不存在：${rel}`)
  return data
}

export async function removeFile(rel: string): Promise<void> {
  try {
    if (isTauri()) {
      const fs = await import('@tauri-apps/plugin-fs')
      await fs.remove(rel, { baseDir: fs.BaseDirectory.AppData })
    } else {
      const idb = await import('idb-keyval')
      await idb.del(`file:${rel}`)
    }
  } catch {
    /* 文件已不存在时忽略 */
  }
}

/** 列出文件存储中的全部文件（相对路径，如 library/xxx.epub），供备份使用 */
export async function listFiles(): Promise<string[]> {
  if (isTauri()) {
    const fs = await import('@tauri-apps/plugin-fs')
    const base = fs.BaseDirectory.AppData
    if (!(await fs.exists(DIR, { baseDir: base }))) return []
    const entries = await fs.readDir(DIR, { baseDir: base })
    return entries.filter((e) => e.isFile).map((e) => `${DIR}/${e.name}`)
  }
  const idb = await import('idb-keyval')
  const prefix = `file:${DIR}/`
  return (await idb.keys()).filter((k): k is string => typeof k === 'string' && k.startsWith(prefix)).map((k) => k.slice('file:'.length))
}

/** 封面对象 URL 缓存，避免书架每次重渲染都重新读盘 */
const coverCache = new Map<string, Promise<string>>()
export function coverUrl(rel: string): Promise<string> {
  let p = coverCache.get(rel)
  if (!p) {
    p = readFile(rel).then((b) => URL.createObjectURL(new Blob([b as BlobPart])))
    coverCache.set(rel, p)
  }
  return p
}
