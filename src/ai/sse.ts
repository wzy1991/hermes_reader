/**
 * 流式响应（SSE）解析：支持 OpenAI 格式与 Anthropic (Claude) 格式。
 */
export class SseParser {
  private buf = ''

  /** 喂入一段文本，返回解析出的完整 data 负载（已去掉 "data: " 前缀） */
  push(chunk: string): string[] {
    this.buf += chunk
    const out: string[] = []
    let i: number
    while ((i = this.buf.search(/\r?\n\r?\n/)) !== -1) {
      const block = this.buf.slice(0, i)
      this.buf = this.buf.slice(i + (this.buf[i] === '\r' ? 4 : 2))
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n')
      if (data) out.push(data)
    }
    return out
  }
}

/** 从一条 SSE 数据块中取增量文本（兼容 OpenAI 与 Anthropic Messages SSE） */
export function deltaOf(data: string): string {
  if (data === '[DONE]') return ''
  try {
    const j = JSON.parse(data)
    // Anthropic / Claude SSE format: event: content_block_delta
    if (j?.type === 'content_block_delta' && typeof j?.delta?.text === 'string') {
      return j.delta.text
    }
    // OpenAI SSE format
    return j?.choices?.[0]?.delta?.content ?? ''
  } catch {
    return ''
  }
}
