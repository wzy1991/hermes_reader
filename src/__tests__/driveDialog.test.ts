// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import DriveDialog from '@/components/DriveDialog'
import { clearSession, currentSession, desktopLogin } from '@/import/googleDrive'

const { invoke, fetchDrive, importFile } = vi.hoisted(() => ({
  invoke: vi.fn(), fetchDrive: vi.fn(), importFile: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: fetchDrive }))
vi.mock('@/import/importBook', () => ({ importFile }))

it('翻页扫描期间可直接阅读，下载可取消，失败时能重试并打开已有图书', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(label))!
  const onRead = vi.fn()
  const files = Array.from({ length: 62 }, (_, i) => ({
    id: String(i), name: '书籍-' + i + (i === 61 ? '.pdf' : '.txt'), mimeType: 'application/octet-stream',
    size: '4', capabilities: { canDownload: i !== 60 },
  }))
  invoke.mockResolvedValueOnce({ token: 'test', expires_in: 3600 })
  const pending = (_: string, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason))
  })
  fetchDrive.mockResolvedValueOnce(Response.json({ files, nextPageToken: 'pending' }))
    .mockImplementationOnce(pending)
    .mockImplementationOnce(pending)
    .mockResolvedValueOnce(Response.json({ error: { message: '无法下载文件' } }, { status: 403 }))
    .mockResolvedValueOnce(new Response('%PDF'))
  importFile.mockResolvedValueOnce({ status: 'duplicate', book: { id: 'existing' } })
  try {
    await desktopLogin(new AbortController().signal)
    await act(async () => root.render(createElement(DriveDialog, { onRead, onClose: vi.fn() })))
    expect(container.querySelectorAll('li')).toHaveLength(60)
    await act(async () => button('下一页').click())
    expect(button('书籍-60').disabled).toBe(true)
    await act(async () => button('PDF').click())
    expect(container.querySelectorAll('li')).toHaveLength(1)
    expect(container.textContent).toContain('继续扫描中')
    expect(button('书籍-61').disabled).toBe(false)
    await act(async () => button('书籍-61').click())
    expect(container.textContent).toContain('正在下载')
    await act(async () => button('取消下载').click())
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain('继续扫描中')
    await act(async () => button('书籍-61').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('无法下载文件')
    await act(async () => button('重试阅读').click())
    expect(onRead).toHaveBeenCalledWith({ id: 'existing' })
  } finally {
    act(() => root.unmount())
    container.remove()
    clearSession()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  }
})

it('桌面端从首次配置、授权到选书阅读和清除本机授权', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(label))!
  const onRead = vi.fn()
  const book = { id: 'sample', name: '示例.txt', mimeType: 'text/plain' }
  invoke.mockImplementation(async (command: string) => {
    if (command === 'drive_configured') return false
    if (command === 'login_to_drive') return { token: 'access', expires_in: 3600 }
    if (command !== 'forget_drive_login') throw new Error(command)
  })
  fetchDrive.mockResolvedValueOnce(Response.json({ files: [book] })).mockResolvedValueOnce(new Response('content'))
  importFile.mockResolvedValueOnce({ status: 'added', book: { id: 'local' } })
  try {
    await act(async () => root.render(createElement(DriveDialog, { onRead, onClose: vi.fn() })))
    expect(button('授权登录').disabled).toBe(true)
    const input = container.querySelector<HTMLInputElement>('input[accept*="json"]')!
    const file = new File(['{}'], 'client.json')
    Object.defineProperty(input, 'files', { value: [file] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => button('授权登录').click())
    expect(invoke).toHaveBeenCalledWith('login_to_drive', expect.objectContaining({ clientJson: '{}', interactive: true }))
    await act(async () => button('示例').click())
    expect(importFile.mock.calls[0][0].name).toBe(book.name)
    expect(onRead).toHaveBeenCalledWith({ id: 'local' })
    await act(async () => button('断开').click())
    expect(invoke).toHaveBeenCalledWith('forget_drive_login')
    expect(currentSession()).toBeUndefined()
    expect(button('授权登录').disabled).toBe(true)
  } finally {
    act(() => root.unmount())
    container.remove()
    clearSession()
    vi.unstubAllGlobals()
  }
})
