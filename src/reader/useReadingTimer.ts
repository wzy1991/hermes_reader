/**
 * 阅读时长计时与会话管理 Hook。
 * 负责：
 * - 阅读会话生命周期（自动创建、定时防抖持久化、离开结算）
 * - 倒计时/正计时、暂停与恢复、切后台智能挂起
 * - 目标达成检测、音效播放、系统通知与提醒弹窗触发
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { uuid } from '@/lib/env'
import { playChime } from '@/lib/sound'
import { sendReadingNotification } from '@/lib/notification'
import { deleteReadingSession, saveReadingSession, type ReadingSessionRow } from '@/db/readingSessions'
import { flushDb } from '@/db/driver'

const IDLE_TIMEOUT_MS = 2 * 60 * 1000
const isForeground = () => document.visibilityState === 'visible' && document.hasFocus()

const PREF_TARGET_KEY = 'hermes_reader_timer_target_minutes'
const PREF_SOUND_KEY = 'hermes_reader_timer_sound_enabled'

export function getSavedTargetMinutes(): number | null {
  try {
    const raw = localStorage.getItem(PREF_TARGET_KEY)
    if (!raw || raw === 'none') return null
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

export function saveTargetMinutes(minutes: number | null): void {
  try {
    if (minutes === null) localStorage.setItem(PREF_TARGET_KEY, 'none')
    else localStorage.setItem(PREF_TARGET_KEY, String(minutes))
  } catch {
    /* 忽略存储错误 */
  }
}

export function isSoundEnabled(): boolean {
  try {
    return localStorage.getItem(PREF_SOUND_KEY) !== 'false'
  } catch {
    return true
  }
}

export function setSoundEnabled(v: boolean): void {
  try {
    localStorage.setItem(PREF_SOUND_KEY, v ? 'true' : 'false')
  } catch {
    /* 忽略存储错误 */
  }
}

interface UseReadingTimerOptions {
  bookId: string
  bookTitle: string
}

export function useReadingTimer({ bookId, bookTitle }: UseReadingTimerOptions) {
  const sessionId = useRef(uuid())
  const startTime = useRef(Date.now())

  const [targetMinutes, setTargetMinutesState] = useState<number | null>(getSavedTargetMinutes)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [isRunning, setIsRunning] = useState(isForeground)
  const [completed, setCompleted] = useState(false)
  const [showGoalModal, setShowGoalModal] = useState(false)

  const elapsedMsRef = useRef(0)

  const isRunningRef = useRef(isRunning)
  const manuallyPaused = useRef(false)
  const foreground = useRef(isRunning)
  const lastActivity = useRef(Date.now())

  const completedRef = useRef(false)
  completedRef.current = completed

  const targetMinutesRef = useRef<number | null>(targetMinutes)
  targetMinutesRef.current = targetMinutes

  // 记录实际在活跃阅读的毫秒数
  const lastActiveTick = useRef(Date.now())

  const setTarget = useCallback((m: number | null) => {
    setTargetMinutesState(m)
    saveTargetMinutes(m)
    // 如果修改的新目标大于当前已读，重置 completed 状态以允许再次提醒
    if (m !== null && elapsedMsRef.current < m * 60 * 1000) {
      setCompleted(false)
      completedRef.current = false
    }
  }, [])

  // 达成目标提醒处理
  const triggerGoalReached = useCallback((actualMs: number, targetM: number) => {
    setCompleted(true)
    completedRef.current = true
    setShowGoalModal(true)

    if (isSoundEnabled()) {
      playChime()
    }
    sendReadingNotification(
      '阅读目标达成！',
      `您已在《${bookTitle}》中阅读了 ${targetM} 分钟，休息一下或者继续加油！`,
    )
  }, [bookTitle])

  // 每次状态切换先结算旧状态，到空闲截止点为止；恢复时不补算暂停时间。
  const tick = useCallback((now: number, publishElapsed = true) => {
    const activeEnd = Math.min(now, lastActivity.current + IDLE_TIMEOUT_MS)
    const delta = Math.max(0, Math.min(activeEnd - lastActiveTick.current, 2000))
    lastActiveTick.current = now
    if (isRunningRef.current && delta > 0) {
      const nextMs = elapsedMsRef.current + delta
      elapsedMsRef.current = nextMs
      if (publishElapsed) setElapsedMs(nextMs)
      const target = targetMinutesRef.current
      if (target !== null && !completedRef.current && nextMs >= target * 60 * 1000) {
        triggerGoalReached(nextMs, target)
      }
    }
    const running = !manuallyPaused.current && foreground.current && now < lastActivity.current + IDLE_TIMEOUT_MS
    if (isRunningRef.current !== running) {
      isRunningRef.current = running
      setIsRunning(running)
    }
  }, [triggerGoalReached])

  const recordActivity = useCallback((event?: Event) => {
    // 暂停/继续按钮由自身 click 处理，不能在 pointerdown/keydown 时提前反转状态。
    if (event?.target instanceof Element && event.target.closest('[data-reading-timer-control]')) return
    if (!isForeground()) return
    const now = Date.now()
    // 高频滚动只更新累计值，显示仍由一秒心跳刷新。
    tick(now, false)
    foreground.current = true
    lastActivity.current = now
    tick(now, false)
  }, [tick])

  useEffect(() => {
    const syncForeground = () => {
      const now = Date.now()
      tick(now)
      const active = isForeground()
      if (active && !foreground.current) lastActivity.current = now
      foreground.current = active
      tick(now)
    }
    syncForeground()
    const timer = setInterval(() => tick(Date.now()), 1000)
    document.addEventListener('visibilitychange', syncForeground)
    window.addEventListener('focus', syncForeground)
    window.addEventListener('blur', syncForeground)
    // 捕获滚动等不冒泡事件；鼠标仅悬停不算操作。
    const events = ['scroll', 'wheel', 'pointerdown', 'touchstart', 'keydown'] as const
    for (const event of events) document.addEventListener(event, recordActivity, { capture: true, passive: true })
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', syncForeground)
      window.removeEventListener('focus', syncForeground)
      window.removeEventListener('blur', syncForeground)
      for (const event of events) document.removeEventListener(event, recordActivity, true)
    }
  }, [tick, recordActivity])

  // 持久化当前会话到数据库
  const persistSession = useCallback(async () => {
    const curMs = elapsedMsRef.current
    // 至少阅读 5 秒才入库，避免误触
    if (curMs < 5000) return
    const row: ReadingSessionRow = {
      id: sessionId.current,
      book_id: bookId,
      start_time: startTime.current,
      end_time: Date.now(),
      duration_ms: curMs,
      target_ms: targetMinutesRef.current ? targetMinutesRef.current * 60 * 1000 : null,
      completed: completedRef.current ? 1 : 0,
      note: null,
    }
    try {
      await saveReadingSession(row)
      await flushDb()
    } catch (e) {
      console.warn('保存阅读会话失败:', e)
    }
  }, [bookId])

  // 定时每 25 秒防抖同步到数据库
  useEffect(() => {
    const interval = setInterval(() => {
      if (elapsedMsRef.current >= 5000) {
        void persistSession()
      }
    }, 25000)
    return () => clearInterval(interval)
  }, [persistSession])

  // 离开页面结算
  useEffect(() => {
    return () => {
      if (elapsedMsRef.current >= 5000) {
        void persistSession()
      } else {
        // 如果不足 5 秒且之前写入过，清理它
        void deleteReadingSession(sessionId.current).catch(() => {})
      }
    }
  }, [persistSession])

  // 重新开始本次阅读会话（回退清零操作，清除可能已落库的误读记录）
  const restartSession = useCallback(async () => {
    // 1. 如果已有记录落库，从数据库清理当前误读会话，避免脏数据污染统计
    try {
      await deleteReadingSession(sessionId.current)
      await flushDb()
    } catch (e) {
      console.warn('清理旧会话失败:', e)
    }

    // 2. 生成全新会话 ID 和时间戳
    sessionId.current = uuid()
    startTime.current = Date.now()
    lastActiveTick.current = Date.now()

    // 3. 重置计时状态
    elapsedMsRef.current = 0
    setElapsedMs(0)
    completedRef.current = false
    setCompleted(false)
    setShowGoalModal(false)
    manuallyPaused.current = false
    foreground.current = isForeground()
    lastActivity.current = Date.now()
    isRunningRef.current = foreground.current
    setIsRunning(foreground.current)
  }, [])

  // 延长目标（例如 +10 分钟）
  const extendTarget = useCallback((extraMinutes: number) => {
    const currentM = targetMinutesRef.current ?? Math.ceil(elapsedMsRef.current / 60000)
    const newTarget = currentM + extraMinutes
    setTarget(newTarget)
    setShowGoalModal(false)
  }, [setTarget])

  const toggleRunning = useCallback(() => {
    const now = Date.now()
    const shouldRun = !isRunningRef.current
    tick(now)
    manuallyPaused.current = !shouldRun
    foreground.current = isForeground()
    if (shouldRun) lastActivity.current = now
    tick(now)
  }, [tick])

  return {
    elapsedMs,
    targetMinutes,
    isRunning,
    completed,
    showGoalModal,
    setShowGoalModal,
    setTarget,
    toggleRunning,
    extendTarget,
    restartSession,
    persistSession,
    recordActivity,
  }
}
