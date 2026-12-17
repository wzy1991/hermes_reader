// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReadingTimer } from '@/reader/useReadingTimer'
import ReadingTimerPopover from '@/reader/panels/ReadingTimerPopover'

// 数据库、声音和系统通知是外部副作用；计时和 React 生命周期使用真实实现。
vi.mock('@/db/readingSessions', () => ({ saveReadingSession: vi.fn(async () => {}), deleteReadingSession: vi.fn(async () => {}) }))
vi.mock('@/db/driver', () => ({ flushDb: vi.fn(async () => {}) }))
vi.mock('@/lib/sound', () => ({ playChime: vi.fn() }))
vi.mock('@/lib/notification', () => ({ sendReadingNotification: vi.fn(), requestNotificationPermission: vi.fn(async () => false) }))

let container: HTMLDivElement
let root: Root
let timer: ReturnType<typeof useReadingTimer>
let focused: boolean
let visible: DocumentVisibilityState
function Harness() {
  timer = useReadingTimer({ bookId: 'timer-test', bookTitle: '测试书籍' })
  return createElement('div', null,
    createElement('output', null, timer.elapsedMs + ':' + timer.isRunning),
    createElement(ReadingTimerPopover, {
      ...timer, onSetTarget: timer.setTarget, onToggleRunning: timer.toggleRunning,
      onRestartSession: () => void timer.restartSession(), onOpenStats: () => {},
    }),
  )
}
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms) }) }
async function focus(value: boolean) {
  focused = value
  await act(async () => { window.dispatchEvent(new Event(value ? 'focus' : 'blur')) })
}
async function activity(type = 'scroll') {
  await act(async () => { container.dispatchEvent(new Event(type, { bubbles: false })) })
}
beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  focused = true
  visible = 'visible'
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
  localStorage.clear()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(Harness)) })
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('阅读计时自动暂停', () => {
  it('可见但窗口失去焦点后立即暂停，回来继续且不补算后台时间', async () => {
    await advance(5000)
    await focus(false)
    expect(timer.isRunning).toBe(false)
    await advance(10000)
    expect(timer.elapsedMs).toBe(5000)
    await focus(true)
    expect(timer.isRunning).toBe(true)
    await advance(1000)
    expect(timer.elapsedMs).toBe(6000)
  })
  it('页面隐藏暂停，隐藏期间的操作不能恢复计时', async () => {
    await advance(5000)
    visible = 'hidden'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await activity('keydown')
    await advance(10000)
    expect(timer.elapsedMs).toBe(5000)
    expect(timer.isRunning).toBe(false)
    visible = 'visible'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(1000)
    expect(timer.elapsedMs).toBe(6000)
  })
  it('两分钟没有操作后暂停，之后的等待不计入', async () => {
    await advance(119000)
    expect(timer.isRunning).toBe(true)
    await advance(1000)
    expect(timer.elapsedMs).toBe(120000)
    expect(timer.isRunning).toBe(false)
    await advance(60000)
    expect(timer.elapsedMs).toBe(120000)
  })
  it.each(['scroll', 'wheel', 'pointerdown', 'touchstart', 'keydown'])('%s 在空闲暂停后继续计时，不补算空闲时间', async (type) => {
    await advance(180000)
    await activity(type)
    expect(timer.isRunning).toBe(true)
    await advance(1000)
    expect(timer.elapsedMs).toBe(121000)
  })
  it('每次操作重新计算两分钟的空闲窗口', async () => {
    await advance(90000)
    await activity()
    await advance(90000)
    expect(timer.elapsedMs).toBe(180000)
    expect(timer.isRunning).toBe(true)
    await advance(30000)
    expect(timer.isRunning).toBe(false)
    expect(timer.elapsedMs).toBe(210000)
  })
  it('自动暂停和恢复不能覆盖手动暂停', async () => {
    await advance(5000)
    await act(async () => { timer.toggleRunning() })
    await activity()
    await focus(false)
    await focus(true)
    await advance(10000)
    expect(timer.elapsedMs).toBe(5000)
    expect(timer.isRunning).toBe(false)
    await act(async () => { timer.toggleRunning() })
    await advance(1000)
    expect(timer.elapsedMs).toBe(6000)
  })
  it('切到 EPUB iframe 的内部焦点仍然算前台', async () => {
    await advance(5000)
    await act(async () => { window.dispatchEvent(new Event('blur')) })
    await advance(1000)
    expect(timer.isRunning).toBe(true)
    expect(timer.elapsedMs).toBe(6000)
  })
  it('后台挂载时不开始计时', async () => {
    await act(async () => root.unmount())
    focused = false
    root = createRoot(container)
    await act(async () => { root.render(createElement(Harness)) })
    await advance(5000)
    expect(timer.elapsedMs).toBe(0)
    expect(timer.isRunning).toBe(false)
  })
  it.each(['pointerdown', 'keydown'])('自动暂停后通过继续按钮恢复，不被 %s 提前反转状态', async (type) => {
    const opener = container.querySelector<HTMLButtonElement>('button[aria-label="阅读时长"]')!
    await act(async () => opener.click())
    await advance(180000)
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === '继续')!
    await act(async () => { button.querySelector('span')!.dispatchEvent(new Event(type, { bubbles: true })) })
    await act(async () => button.click())
    expect(timer.isRunning).toBe(true)
    await advance(1000)
    expect(timer.elapsedMs).toBe(121000)
  })
  it('小数秒操作后的空闲截止点不会多计一个心跳', async () => {
    await advance(250)
    await activity()
    await advance(120750)
    expect(timer.elapsedMs).toBe(120250)
    expect(timer.isRunning).toBe(false)
  })
  it('恢复目标提醒只使用有效阅读时长', async () => {
    await act(async () => timer.setTarget(3))
    await advance(240000)
    expect(timer.completed).toBe(false)
    await activity()
    await advance(60000)
    expect(timer.elapsedMs).toBe(180000)
    expect(timer.completed).toBe(true)
  })
  it('空闲暂停后重新开始会清零并重新开放两分钟窗口', async () => {
    await advance(180000)
    await act(async () => { await timer.restartSession() })
    expect(timer.elapsedMs).toBe(0)
    expect(timer.isRunning).toBe(true)
    await advance(1000)
    expect(timer.elapsedMs).toBe(1000)
  })

})
