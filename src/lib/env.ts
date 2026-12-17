/**
 * 运行环境探测。
 * - Tauri 桌面端：使用 tauri-plugin-sql（真实 SQLite 文件）+ tauri-plugin-fs（AppData 目录）。
 * - 浏览器预览：使用 sql.js（SQLite 编译为 wasm）持久化到 IndexedDB，便于在 Figma Make 预览中开发调试。
 */
export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** 生成 UUID（WebView2 / 现代浏览器均支持 crypto.randomUUID） */
export const uuid = (): string => crypto.randomUUID()

/** 计算字节的 SHA-256 十六进制串，用于书籍去重 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
