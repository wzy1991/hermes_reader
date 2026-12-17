import type { TocItem } from '../types'

interface OutlineItem {
  title: string
  dest: string | unknown[] | null
  items?: OutlineItem[]
}
interface PdfOutlineSource {
  getOutline(): Promise<OutlineItem[] | null>
  getDestination(name: string): Promise<unknown[] | null>
  getPageIndex(ref: unknown): Promise<number>
}

/** 保留有效大纲，包括单条大纲与零基整数页目的地。 */
export async function pdfToc(doc: PdfOutlineSource, total: number): Promise<TocItem[]> {
  const result: TocItem[] = []
  async function walk(items: OutlineItem[], depth = 0) {
    for (const item of items) {
      try {
        const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest
        const ref = dest?.[0]
        if (ref != null) {
          const index = typeof ref === 'number' ? ref : await doc.getPageIndex(ref)
          if (Number.isInteger(index) && index >= 0 && index < total) result.push({ label: item.title, target: 'pdf:' + (index + 1), depth })
        }
      } catch { /* 无效条目不影响子条目和其余目录 */ }
      if (item.items?.length) await walk(item.items, depth + 1)
    }
  }
  await walk(await doc.getOutline() ?? [])
  if (result.length) return result
  const step = total > 100 ? 20 : 10
  for (let p = 1; p <= total; p += step) {
    const end = Math.min(total, p + step - 1)
    result.push({ label: '第 ' + p + (end > p ? '–' + end : '') + ' 页', target: 'pdf:' + p, depth: 0 })
  }
  return result
}

export function pdfChapterTarget(toc: TocItem[], page: number): string | undefined {
  let current: TocItem | undefined
  let start = -1
  for (const item of toc) {
    const p = Number(item.target.slice(4))
    if (p <= page && p >= start) { current = item; start = p }
  }
  return current?.target
}
