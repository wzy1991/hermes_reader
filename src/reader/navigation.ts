import type { TocItem } from './types'

/** 目录标题可能重复，始终按唯一的跳转目标寻找相邻条目。 */
export function adjacentChapter(toc: TocItem[], target: string | undefined, dir: 1 | -1): TocItem | null {
  const index = toc.findIndex((t) => t.target === target)
  if (index < 0) return dir > 0 ? toc[0] ?? null : null
  let next = index + dir
  while (toc[next]?.target === target) next += dir
  return toc[next] ?? null
}

/** 引擎异步操作串行执行，尚未开始的过期跳转直接丢弃。 */
export function createNavigationQueue() {
  let generation = 0
  let chain = Promise.resolve()
  return {
    run(action: (isCurrent: () => boolean) => Promise<void>, replace = true) {
      const id = replace ? ++generation : generation
      const isCurrent = () => id === generation
      const result = chain.then(async () => {
        if (isCurrent()) await action(isCurrent)
      })
      chain = result.catch(() => {})
      return result
    },
    cancel() { generation++ },
  }
}
