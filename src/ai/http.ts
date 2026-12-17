/**
 * HTTP 选择器：Tauri 下用 plugin-http（Rust 端发请求，无 CORS 限制）；浏览器预览用原生 fetch。
 */
import { isTauri } from '@/lib/env'

export async function httpFetch(url: string, init: RequestInit): Promise<Response> {
  if (isTauri()) {
    const { fetch } = await import('@tauri-apps/plugin-http')
    return fetch(url, init)
  }
  return fetch(url, init)
}
