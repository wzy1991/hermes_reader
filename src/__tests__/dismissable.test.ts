// @vitest-environment happy-dom
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDismissable } from '@/lib/useDismissable'
import ReadingTimerPopover from '@/reader/panels/ReadingTimerPopover'

describe('useDismissable & Popover 交互关闭测试', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('点击外部区域触发 onClose', async () => {
    const onClose = vi.fn()
    function TestComponent({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useDismissable({ open, onClose, ref })
      return createElement(
        'div',
        null,
        createElement('div', { ref, id: 'inside' }, 'Inside Content'),
        createElement('div', { id: 'outside' }, 'Outside Content'),
      )
    }

    await act(async () => {
      root.render(createElement(TestComponent, { open: true }))
    })

    const outside = container.querySelector('#outside')!
    await act(async () => {
      outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('点击容器内部不触发 onClose', async () => {
    const onClose = vi.fn()
    function TestComponent({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useDismissable({ open, onClose, ref })
      return createElement(
        'div',
        null,
        createElement('div', { ref, id: 'inside' }, createElement('button', { id: 'btn' }, 'Click me')),
      )
    }

    await act(async () => {
      root.render(createElement(TestComponent, { open: true }))
    })

    const btn = container.querySelector('#btn')!
    await act(async () => {
      btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })

    expect(onClose).not.toHaveBeenCalled()
  })

  it('窗口失焦 (window blur) 时触发 onClose', async () => {
    const onClose = vi.fn()
    function TestComponent({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useDismissable({ open, onClose, ref })
      return createElement('div', { ref }, 'Popup')
    }

    await act(async () => {
      root.render(createElement(TestComponent, { open: true }))
    })

    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('按下 Escape 键触发 onClose', async () => {
    const onClose = vi.fn()
    function TestComponent({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useDismissable({ open, onClose, ref })
      return createElement('div', { ref }, 'Popup')
    }

    await act(async () => {
      root.render(createElement(TestComponent, { open: true }))
    })

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('焦点移出容器到外部元素触发 onClose', async () => {
    const onClose = vi.fn()
    function TestComponent({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useDismissable({ open, onClose, ref })
      return createElement(
        'div',
        null,
        createElement('div', { ref, id: 'inside' }, createElement('input', { id: 'in-input' })),
        createElement('input', { id: 'out-input' }),
      )
    }

    await act(async () => {
      root.render(createElement(TestComponent, { open: true }))
    })

    const inside = container.querySelector('#inside')!
    const outInput = container.querySelector('#out-input')!

    await act(async () => {
      inside.dispatchEvent(new FocusEvent('focusout', { relatedTarget: outInput, bubbles: true }))
    })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ReadingTimerPopover 点开后，点击外部或窗口失焦能自动关闭', async () => {
    function PopoverHarness() {
      return createElement(
        'div',
        null,
        createElement(ReadingTimerPopover, {
          elapsedMs: 60000,
          targetMinutes: 25,
          isRunning: true,
          completed: false,
          onSetTarget: () => {},
          onToggleRunning: () => {},
          onRestartSession: () => {},
          onOpenStats: () => {},
        }),
        createElement('div', { id: 'reader-surface' }, 'Book Content'),
      )
    }

    await act(async () => {
      root.render(createElement(PopoverHarness))
    })

    // 初始状态下弹窗未展开
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // 点击打开倒计时弹窗
    const triggerBtn = container.querySelector('button[aria-label="阅读时长"]') as HTMLButtonElement
    await act(async () => {
      triggerBtn.click()
    })

    // 此时弹窗已打开
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    // 模拟点击正文阅读区域（弹窗外）
    const readerSurface = container.querySelector('#reader-surface')!
    await act(async () => {
      readerSurface.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })

    // 弹窗自动关闭，而不需要再去点击倒计时区域
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // 再次打开并测试 window blur（如切到 EPUB iframe 内部获得焦点）
    await act(async () => {
      triggerBtn.click()
    })
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new Event('blur'))
    })

    // 失去焦点后弹窗关闭
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})
