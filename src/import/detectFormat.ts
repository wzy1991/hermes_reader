/**
 * 根据扩展名 + 文件头魔数判断格式。魔数优先，防止扩展名被改错。
 */
import type { BookFormat, SourceFormat } from '@/db/books'

export type DetectedFormat = BookFormat | Exclude<SourceFormat, 'github'>

/** 识别 MOBI / AZW3 所需的最少文件头长度（PalmDB 头 + 类型标识在第 60 字节） */
export const FORMAT_HEAD_BYTES = 68

const ascii = (head: Uint8Array, start: number, len: number) =>
  String.fromCharCode(...head.subarray(start, start + len))

export function detectFormat(fileName: string, head: Uint8Array): DetectedFormat | null {
  // PDF: "%PDF"
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return 'pdf'
  // EPUB 是 ZIP: "PK\x03\x04"
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04
  const ext = fileName.toLowerCase().split('.').pop() ?? ''
  if (isZip) return ext === 'epub' ? 'epub' : null
  // MOBI / AZW3: PalmDB 头第 60 字节起为类型 + 创建者 "BOOKMOBI"
  if (ascii(head, 60, 8) === 'BOOKMOBI') return ext === 'mobi' || ext === 'azw3' ? ext : null
  if (ext === 'txt') return 'txt'
  return null
}

/** 从文件名推断书名：去扩展名、去常见下载站后缀/括号标签 */
export function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '')
  const cleaned = base.replace(/[\[【(（][^\]】)）]*[\]】)）]/g, '').replace(/[_]+/g, ' ').trim()
  return cleaned || base
}
