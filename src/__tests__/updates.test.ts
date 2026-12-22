import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { APP_VERSION, checkForUpdates, isNewerVersion, releaseUrl } from '@/updates/releases'
const { request, desktop, getVersion } = vi.hoisted(() => ({ request: vi.fn(), desktop: vi.fn(), getVersion: vi.fn() }))
vi.mock('@/ai/http', () => ({ httpFetch: request }))
vi.mock('@/lib/env', () => ({ isTauri: desktop }))
vi.mock('@tauri-apps/api/app', () => ({ getVersion }))
const release = (tag = 'v0.2.0') => ({
  tag_name: tag, draft: false, prerelease: false, body: '修复阅读布局',
  assets: [{ name: `Zhiyue-${tag}-windows-x64-setup.exe`, state: 'uploaded', size: 123 }],
})
beforeEach(() => { request.mockReset(); desktop.mockReturnValue(false); getVersion.mockResolvedValue('0.1.0') })
afterEach(() => vi.useRealTimers())

it.each([
  ['0.1.10', '0.1.9', true], ['1.0.0', '0.99.99', true], ['0.1.1', '0.1.1', false],
  ['0.1.0', '0.1.1', false], ['v0.2.0', '0.2.0-beta.1', true], ['0.2.0', '0.2.0+build.1', false],
])('按数字比较版本 %s 和 %s', (latest, current, expected) => {
  expect(isNewerVersion(latest, current)).toBe(expected)
})

it('读取已发布版本和安装包，不发送凭据或书库信息', async () => {
  request.mockResolvedValue(Response.json(release()))
  expect(await checkForUpdates()).toEqual({ currentVersion: APP_VERSION, latest: { version: '0.2.0', notes: '修复阅读布局', installerReady: true }, updateAvailable: true })
  expect(request.mock.lastCall?.[0]).toBe('https://api.github.com/repos/wzy1991/hermes_reader/releases/latest')
  expect(request.mock.lastCall?.[1].headers).toEqual({ Accept: 'application/vnd.github+json' })
})

it('桌面端使用正在运行的应用版本，不能把旧版本误报为最新', async () => {
  desktop.mockReturnValue(true)
  request.mockResolvedValue(Response.json(release('v0.1.1')))
  expect(await checkForUpdates()).toMatchObject({ currentVersion: '0.1.0', updateAvailable: true })
})

it('尚无发布版本和服务失败不是“已是最新版本”', async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
  expect((await checkForUpdates()).latest).toBeNull()
  request.mockResolvedValueOnce(new Response(null, { status: 429 }))
  await expect(checkForUpdates()).rejects.toThrow('限制访问')
  request.mockResolvedValueOnce(new Response(null, { status: 500 }))
  await expect(checkForUpdates()).rejects.toThrow('暂时不可用')
})

it('排除预发布版本并识别未就绪安装包', async () => {
  request.mockResolvedValueOnce(Response.json({ ...release(), prerelease: true }))
  await expect(checkForUpdates()).rejects.toThrow('有效的正式版本')
  request.mockResolvedValueOnce(Response.json({ ...release(), assets: [] }))
  expect((await checkForUpdates()).latest?.installerReady).toBe(false)
})

it('请求超时后终止请求并允许重试', async () => {
  vi.useFakeTimers()
  request.mockImplementation((_url, { signal }: RequestInit) => new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }))
  const pending = expect(checkForUpdates()).rejects.toThrow('超时')
  await vi.advanceTimersByTimeAsync(12000)
  await pending
  expect(request.mock.lastCall?.[1].signal.aborted).toBe(true)
  request.mockResolvedValueOnce(Response.json(release()))
  expect((await checkForUpdates()).updateAvailable).toBe(true)
})

it('关闭检查时取消请求，发布页面只指向官方仓库', async () => {
  const controller = new AbortController()
  request.mockImplementation((_url, { signal }: RequestInit) => new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }))
  const pending = expect(checkForUpdates(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  controller.abort()
  await pending
  expect(releaseUrl('0.1.2')).toBe('https://github.com/wzy1991/hermes_reader/releases/tag/v0.1.2')
  expect(() => releaseUrl('0.1.2/../../other')).toThrow()
})
