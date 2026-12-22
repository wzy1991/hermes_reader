// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import UpdateDialog from '@/components/UpdateDialog'
const { check, open } = vi.hoisted(() => ({ check: vi.fn(), open: vi.fn() }))
vi.mock('@/updates/releases', () => ({ APP_VERSION: '0.1.1', checkForUpdates: check, openRelease: open }))
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  check.mockReset(); open.mockReset().mockResolvedValue(undefined)
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const mount = async () => act(async () => root.render(createElement(UpdateDialog, { onClose: vi.fn() })))
const click = async (text: string) => act(async () => Array.from(container.querySelectorAll('button')).find((el) => el.textContent === text)!.click())

it('网络返回前持续显示检查中，失败后重试成功显示最新状态', async () => {
  let reject!: (e: Error) => void
  check.mockImplementationOnce(() => new Promise((_resolve, r) => { reject = r }))
  await mount()
  expect(container.textContent).toContain('正在检查新版本')
  expect(container.textContent).not.toContain('已是最新')
  await act(async () => reject(new Error('网络不可用')))
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('网络不可用')
  check.mockResolvedValueOnce({ currentVersion: '0.1.1', latest: { version: '0.1.1' }, updateAvailable: false })
  await click('重试')
  expect(container.textContent).toContain('当前已是最新版本')
})

it('展示新版说明，只有点击下载后才打开发布页面', async () => {
  check.mockResolvedValue({ currentVersion: '0.1.1', latest: { version: '0.1.2', notes: '修复窗口溢出', installerReady: true }, updateAvailable: true })
  await mount()
  expect(container.textContent).toContain('发现新版本 v0.1.2')
  expect(container.textContent).toContain('修复窗口溢出')
  expect(open).not.toHaveBeenCalled()
  await click('前往下载新版')
  expect(open).toHaveBeenCalledWith('0.1.2')
})

it('关闭对话框取消正在进行的检查', async () => {
  check.mockImplementation(() => new Promise(() => {}))
  await mount()
  const signal = check.mock.lastCall?.[0] as AbortSignal
  await act(async () => root.render(null))
  expect(signal.aborted).toBe(true)
})
