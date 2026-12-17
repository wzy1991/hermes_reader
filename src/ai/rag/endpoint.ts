/**
 * 向量化服务的地址判断（纯函数，便于单测）。
 * 本机服务（localhost / 127.0.0.1 / ::1）的内容不离开这台电脑，无需征得同意；其余都视为云端。
 */

/** 地址是否指向本机 */
export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')
  } catch {
    return false
  }
}

/** 记录"已同意向该主机发送书籍正文"的本地键（按主机区分） */
export const consentKey = (host: string) => `hermes_index_consent:${host}`
