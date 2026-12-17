/**
 * GitHub 文档电子书入库服务：
 * 保存 EPUB 与封面到存储、写入 books 表并触发 AI 后台索引。
 */
import { findBookByHash, insertBook, type BookRow } from "@/db/books"
import { sha256Hex, uuid } from "@/lib/env"
import { writeFile } from "@/storage/fileStore"
import { DEFAULT_PREFS, serializePrefs } from "@/reader/layoutPrefs"
import { enqueueIndex } from "@/ai/rag/indexQueue"
import type { EpubBuildResult } from "./githubToEpub"

export interface GithubImportOutcome {
  status: "added" | "duplicate"
  book: BookRow
}

export async function saveGithubBook(
  built: EpubBuildResult,
): Promise<GithubImportOutcome> {
  const hash = await sha256Hex(built.epubBytes)
  const existing = await findBookByHash(hash)
  if (existing) {
    return { status: "duplicate", book: existing }
  }

  const id = uuid()
  const filePath = await writeFile(`${id}.epub`, built.epubBytes)

  let coverPath: string | null = null
  if (built.cover) {
    coverPath = await writeFile(
      `${id}.cover.${built.cover.ext}`,
      built.cover.bytes,
    )
  }

  const book: BookRow = {
    id,
    title: built.title,
    author: built.author,
    cover_path: coverPath,
    format: "epub",
    source_format: "github",
    file_path: filePath,
    file_hash: hash,
    file_size: built.epubBytes.byteLength,
    added_at: Date.now(),
    last_read_at: null,
    last_read_cfi: null,
    progress: 0,
    layout_prefs_json: serializePrefs(DEFAULT_PREFS),
  }

  await insertBook(book)

  // 触发后台向量索引以支持全书 AI 问答
  void enqueueIndex([{ bookId: book.id, title: book.title }])

  return { status: "added", book }
}
