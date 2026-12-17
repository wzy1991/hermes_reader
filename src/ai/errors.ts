/**
 * 网关统一错误。所有供应商的 HTTP/网络/超时错误都转换为 GatewayError，界面据 kind 给出可操作提示。
 */
export type GatewayErrorKind = 'config' | 'auth' | 'rate' | 'timeout' | 'network' | 'server' | 'bad_request' | 'abort' | 'privacy'

export class GatewayError extends Error {
  constructor(
    public kind: GatewayErrorKind,
    message: string,
    public status?: number,
  ) {
    super(message)
    this.name = 'GatewayError'
  }
  /** 是否值得自动重试 */
  get retryable() {
    return this.kind === 'rate' || this.kind === 'server' || this.kind === 'network'
  }
}

/** HTTP 状态码 + 响应体 → GatewayError */
export function fromHttp(status: number, body: string, who: string): GatewayError {
  let detail = body.slice(0, 300)
  try {
    const j = JSON.parse(body)
    detail = j?.error?.message ?? j?.message ?? j?.msg ?? detail
  } catch {
    /* 非 JSON */
  }
  if (status === 401 || status === 403) return new GatewayError('auth', `${who}：API Key 无效或无权限（${detail}）`, status)
  if (status === 429) return new GatewayError('rate', `${who}：请求过于频繁或额度不足（${detail}）`, status)
  if (status >= 500) return new GatewayError('server', `${who}：服务端错误 ${status}`, status)
  return new GatewayError('bad_request', `${who}：请求被拒绝 ${status}（${detail}）`, status)
}

export const friendly = (e: unknown): string => (e instanceof Error ? e.message : String(e))
