/**
 * 通用浮层/弹窗防呆关闭 Hook。
 * 解决常见弹窗交互问题：
 * 1. 点击浮层外部区域（正文、工具栏其他按钮、背景等）立刻关闭；
 * 2. 失去焦点时（Window blur，如切到 EPUB iframe、切换标签页/应用等）立刻关闭；
 * 3. 焦点移出浮层容器（focusout 到外部元素）时关闭；
 * 4. 按下 Escape 键时关闭；
 * 5. 使用 capture 阶段监听，防止内部子元素 stopPropagation 阻止外部点击关闭。
 */
import { useEffect, type RefObject } from 'react'

export interface UseDismissableOptions {
  /** 浮层是否处于打开状态 */
  open: boolean
  /** 关闭回调 */
  onClose: () => void
  /** 浮层容器（或包含触发按钮的包装容器）的 Ref */
  ref: RefObject<HTMLElement | null>
  /** 额外的排除 Ref 列表（如浮层被 Portal 渲染在外部，或单独的触发按钮） */
  ignoreRefs?: RefObject<HTMLElement | null>[]
  /** 是否监听 Escape 键，默认 true */
  escape?: boolean
  /** 是否监听窗口失焦 (window blur) 事件，默认 true */
  blur?: boolean
  /** 是否在捕获阶段监听（保证在子元素 stopPropagation 时仍能捕获到点击），默认 true */
  capture?: boolean
}

export function useDismissable({
  open,
  onClose,
  ref,
  ignoreRefs,
  escape = true,
  blur = true,
  capture = true,
}: UseDismissableOptions) {
  useEffect(() => {
    if (!open) return

    const isInside = (target: EventTarget | null): boolean => {
      if (!target || !(target instanceof Node)) return false
      if (ref.current?.contains(target)) return true
      if (ignoreRefs) {
        for (const ir of ignoreRefs) {
          if (ir.current?.contains(target)) return true
        }
      }
      return false
    }

    // 捕获阶段处理 pointerdown / mousedown：点击外部立刻关闭
    const handlePointerDown = (e: Event) => {
      if (!isInside(e.target)) {
        onClose()
      }
    }

    // Escape 键关闭
    const handleKeyDown = (e: KeyboardEvent) => {
      if (escape && e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }

    // 窗口失去焦点（如点击到跨域/跨 frame 的 iframe、切换窗口等）时关闭
    const handleBlur = () => {
      if (blur) {
        onClose()
      }
    }

    // 浮层内部元素失去焦点，焦点移到外部时关闭
    const handleFocusOut = (e: FocusEvent) => {
      const nextTarget = e.relatedTarget
      if (nextTarget && !isInside(nextTarget)) {
        onClose()
      }
    }

    window.addEventListener('pointerdown', handlePointerDown, capture)
    window.addEventListener('mousedown', handlePointerDown, capture)
    if (escape) window.addEventListener('keydown', handleKeyDown)
    if (blur) window.addEventListener('blur', handleBlur)
    const el = ref.current
    if (el) el.addEventListener('focusout', handleFocusOut)

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, capture)
      window.removeEventListener('mousedown', handlePointerDown, capture)
      if (escape) window.removeEventListener('keydown', handleKeyDown)
      if (blur) window.removeEventListener('blur', handleBlur)
      if (el) el.removeEventListener('focusout', handleFocusOut)
    }
  }, [open, onClose, ref, ignoreRefs, escape, blur, capture])
}
