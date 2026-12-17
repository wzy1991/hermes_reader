/**
 * 从模型输出中稳健提取 JSON：兼容 ```json 代码块、前后多余说明文字。
 */
export function extractJson<T = unknown>(text: string): T | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = [fenced?.[1], text]
  for (const c of candidates) {
    if (!c) continue
    const s = c.trim()
    try {
      return JSON.parse(s) as T
    } catch {
      /* 继续尝试截取 */
    }
    const a = s.search(/[[{]/)
    const b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'))
    if (a !== -1 && b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1)) as T
      } catch {
        /* 放弃这个候选 */
      }
    }
  }
  return null
}
