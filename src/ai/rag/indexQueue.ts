/**
 * 导入后台建立向量索引。
 * - 顺序处理，一次一本，不阻塞导入与阅读
 * - 隐私模式的书跳过；向量化服务在云端时，先询问一次（同意后记在本机，同一主机不再问）
 * - 本机服务（localhost）直接建立；未配置向量化服务时不排队，问答页仍可手动建立
 */
import { useSyncExternalStore } from 'react'
import { getBook } from '@/db/books'
import { extractBookChapters } from '@/reader/extractChapters'
import { isPrivateBook, loadPrivacy } from '@/privacy/privacy'
import { friendly } from '../errors'
import { getSettings, loadSettings } from '../settings'
import { consentKey, isLocalEndpoint } from './endpoint'
import { buildIndex, indexState } from './rag'

export interface IndexJob {
  bookId: string
  title: string
}

export interface IndexQueueState {
  /** 正在处理的书与进度文字 */
  running: (IndexJob & { msg: string }) | null
  waiting: IndexJob[]
  /** 需要先征得同意：云端主机与待处理的书 */
  consent: { host: string; jobs: IndexJob[] } | null
  /** 建立失败的书 → 原因 */
  failed: Record<string, string>
  /** 每处理完一本递增，问答页据此刷新索引状态 */
  version: number
}

let state: IndexQueueState = { running: null, waiting: [], consent: null, failed: {}, version: 0 }
const listeners = new Set<() => void>()

function set(patch: Partial<IndexQueueState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** 订阅队列状态（组件内使用） */
export const useIndexQueue = (): IndexQueueState => useSyncExternalStore(subscribe, () => state)

export const isQueued = (bookId: string) => state.running?.bookId === bookId || state.waiting.some((j) => j.bookId === bookId)

function hasConsent(host: string): boolean {
  try {
    return localStorage.getItem(consentKey(host)) === '1'
  } catch {
    return false
  }
}

/** 导入完成后调用：把新书排入后台索引 */
export async function enqueueIndex(jobs: IndexJob[]): Promise<void> {
  await Promise.all([loadSettings(), loadPrivacy()])
  const { embedding: e } = getSettings()
  // 云端服务必须已配置 Key；本机服务可以没有 Key
  if (!e.baseUrl || (!e.apiKey && !isLocalEndpoint(e.baseUrl))) return

  const todo = jobs.filter((j) => !isPrivateBook(j.bookId))
  if (!todo.length) return

  if (!isLocalEndpoint(e.baseUrl)) {
    const host = new URL(e.baseUrl).host
    if (!hasConsent(host)) {
      set({ consent: { host, jobs: [...(state.consent?.jobs ?? []), ...todo] } })
      return
    }
  }
  set({ waiting: [...state.waiting, ...todo] })
  void pump()
}

/** 用户对云端发送的回应：同意则记住并开始，拒绝则这次不建立（问答页仍可手动建立） */
export function resolveConsent(allow: boolean): void {
  const c = state.consent
  if (!c) return
  set({ consent: null })
  if (!allow) return
  try {
    localStorage.setItem(consentKey(c.host), '1')
  } catch {
    /* 无存储时仅本次有效 */
  }
  set({ waiting: [...state.waiting, ...c.jobs] })
  void pump()
}

/** 清除失败记录（读者已看过提示） */
export function dismissIndexFailures(): void {
  set({ failed: {} })
}

let pumping = false

async function pump(): Promise<void> {
  if (pumping) return
  pumping = true
  try {
    while (state.waiting.length) {
      const job = state.waiting[0]!
      set({ waiting: state.waiting.slice(1), running: { ...job, msg: '准备中…' } })
      try {
        const book = await getBook(job.bookId)
        if (!book) throw new Error('书籍已被移除')
        if ((await indexState(job.bookId)) !== 'ready') {
          await buildIndex(
            job.bookId,
            (signal) => extractBookChapters(book, signal),
            (msg) => set({ running: state.running && { ...state.running, msg } }),
            new AbortController().signal,
          )
        }
      } catch (e) {
        set({ failed: { ...state.failed, [job.bookId]: friendly(e) } })
      } finally {
        set({ running: null, version: state.version + 1 })
      }
    }
  } finally {
    pumping = false
  }
}
