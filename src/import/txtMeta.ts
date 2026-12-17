/**
 * TXT 处理：编码识别（UTF-8 / UTF-16 BOM / GB18030 兜底），书名作者从首行或文件名推断。
 * 国内 TXT 大量是 GBK 编码，直接按 UTF-8 解会乱码，所以先严格解 UTF-8，失败再用 GB18030。
 */
import type { ParsedMeta } from './epubMeta'

export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '')
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

/** 识别首几行中的 "书名：xxx" / "作者：xxx" / "《xxx》" */
export function parseTxtHeader(text: string): { title: string; author: string } {
  const lines = text.slice(0, 2000).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 8)
  let title = ''
  let author = ''
  for (const l of lines) {
    const t = l.match(/^(?:书名|書名|标题)[:：]\s*(.+)$/)
    const a = l.match(/^(?:作者|著)[:：]\s*(.+)$/)
    const b = l.match(/^《(.+?)》/)
    if (t && !title) title = t[1]!.trim()
    else if (a && !author) author = a[1]!.trim()
    else if (b && !title) title = b[1]!.trim()
  }
  return { title, author }
}

export async function readTxtMeta(bytes: Uint8Array): Promise<ParsedMeta> {
  return parseTxtHeader(decodeText(bytes.subarray(0, 8192)))
}
