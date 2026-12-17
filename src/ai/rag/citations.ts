/**
 * 引用解析：回答里的 [1] / [2,3] / 【1】 → 文本片段与引用片段交替的序列，供渲染为可点击引用。
 */
export type AnswerPart = { kind: 'text'; text: string } | { kind: 'cite'; n: number }

export function parseCitations(answer: string, max: number): AnswerPart[] {
  const parts: AnswerPart[] = []
  const re = /[[【]\s*(\d+(?:\s*[,，、]\s*\d+)*)\s*[\]】]/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(answer))) {
    const nums = m[1]!.split(/[,，、]/).map((s) => Number(s.trim())).filter((n) => n >= 1 && n <= max)
    if (!nums.length) continue // 不是合法引用，按原文保留
    if (m.index > last) parts.push({ kind: 'text', text: answer.slice(last, m.index) })
    for (const n of nums) parts.push({ kind: 'cite', n })
    last = m.index + m[0].length
  }
  if (last < answer.length) parts.push({ kind: 'text', text: answer.slice(last) })
  return parts
}

/** 回答中实际用到的引用编号（去重，按出现顺序） */
export function usedCitations(answer: string, max: number): number[] {
  const seen: number[] = []
  for (const p of parseCitations(answer, max)) if (p.kind === 'cite' && !seen.includes(p.n)) seen.push(p.n)
  return seen
}
