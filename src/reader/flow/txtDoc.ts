/**
 * TXT → FlowDoc：识别"第X章 / Chapter N / 序章 / 后记"等章节标题；
 * 找不到章节时按字数自动分节。
 */
import { assembleDoc, chunkChapters, type FlowDoc } from './flowDoc'

const HEADING_RE =
  /^(?:第[0-9０-９零〇一二三四五六七八九十百千万两]+[章节回卷集部篇](?:\s|：|:|$).{0,30}|第[0-9０-９零〇一二三四五六七八九十百千万两]+[章节回卷集部篇]$|chapter\s+[0-9ivxlc]+.{0,40}|(?:序章|序言|序|楔子|引子|尾声|后记|番外)(?:\s.{0,20})?)$/i

/** 判断一行是否是章节标题（行长度有限制，避免误判正文） */
export function isHeading(line: string): boolean {
  const l = line.trim()
  return l.length > 0 && l.length <= 40 && HEADING_RE.test(l)
}

export function buildTxtDoc(text: string): FlowDoc {
  const parts = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s　]+|[\s　]+$/g, ''))
    .filter(Boolean)
    .map((t) => ({ text: t, heading: isHeading(t) }))

  const starts = parts.flatMap((p, i) => (p.heading ? [{ title: p.text, para: i }] : []))
  // 标题过少（<2）视为无章节结构，按字数分节
  return assembleDoc(parts, starts.length >= 2 ? starts : chunkChapters(parts))
}
