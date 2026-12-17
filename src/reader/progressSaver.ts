import type { Relocation } from './types'

/** 防抖合并位置并按顺序写入；离开阅读器时 flush 不等待防抖。 */
export function createProgressSaver(write: (r: Relocation) => Promise<void>) {
  const saver = createSnapshotSaver(write, 400)
  return {
    update(r: Relocation) {
      if (!r.pos || !Number.isFinite(r.progress)) return
      saver.update({ ...r, progress: Math.max(0, Math.min(1, r.progress)) })
    },
    flush: saver.flush,
  }
}

/** 进度与排版独立防抖，退出前可同时等待两个写入队列。 */
export function createSnapshotSaver<T extends object>(write: (snapshot: T) => Promise<void>, delay: number) {
  let revision = 0
  let pending: T | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain = Promise.resolve()
  let latest: Promise<void> = chain
  const flush = () => {
    clearTimeout(timer)
    const version = revision
    const next = pending
    if (!next) return latest
    pending = null
    latest = chain.then(() => write(next)).catch((e) => {
      // 保存期间收到的新位置优先；没有新位置时保留失败的快照供重试。
      if (!pending && version === revision) pending = next
      throw e
    })
    chain = latest.catch(() => {})
    return latest
  }
  return {
    update(snapshot: T) {
      revision++
      pending = snapshot
      clearTimeout(timer)
      timer = setTimeout(() => void flush().catch((e) => console.warn('[Reader] 保存阅读数据失败', e)), delay)
    },
    flush,
  }
}
