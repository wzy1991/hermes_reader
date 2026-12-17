/** EPUB 目录工具：嵌套目录拍平，按文件路径与当前锚点定位章节。 */
import type { TocItem } from '../types'

interface NavItem {
  label: string
  href: string
  subitems?: NavItem[]
}

export function flattenToc(items: NavItem[], depth = 0): TocItem[] {
  return items.flatMap((i) => [{ label: i.label.trim(), target: i.href, depth }, ...flattenToc(i.subitems ?? [], depth + 1)])
}

const decode = (s: string) => {
  try { return decodeURIComponent(s) } catch { return s }
}
const fileOf = (href: string) => {
  const path = href.split('#')[0]!.split('?')[0]!
  try { return decode(new URL(path, 'https://epub.invalid/').pathname).replace(/^\/+/, '') }
  catch { return decode(path).replace(/^\.\//, '') }
}
const fragmentOf = (href: string) => decode(href.split('#').slice(1).join('#'))

/** 优先完整路径，兼容包目录前缀；同名文件有歧义时不猜测。 */
export function chapterItemForHref(toc: TocItem[], href: string, range?: Range | null): TocItem | undefined {
  const file = fileOf(href)
  let items = toc.filter((t) => fileOf(t.target) === file)
  if (!items.length) {
    const candidates = toc.filter((t) => {
      const path = fileOf(t.target)
      return file.endsWith('/' + path) || path.endsWith('/' + file)
    })
    if (new Set(candidates.map((t) => fileOf(t.target))).size === 1) items = candidates
  }
  if (!items.length) return undefined
  const fragment = fragmentOf(href)
  if (fragment) {
    const exact = items.find((t) => fragmentOf(t.target) === fragment)
    if (exact) return exact
  }
  if (!range) return items[0]
  const doc = range.startContainer.ownerDocument
  let current = items.find((t) => !fragmentOf(t.target))
  for (const item of items) {
    const id = fragmentOf(item.target)
    const el = id ? doc?.getElementById(id) : null
    if (!el) continue
    try {
      // comparePoint <= 0：锚点已在视口起始字符之前（或正好位于起始字符）。
      if (range.comparePoint(el, 0) <= 0) current = item
    } catch { /* 异常或不在当前文档中的锚点不参与匹配 */ }
  }
  return current ?? items[0]
}

export function chapterForHref(toc: TocItem[], href: string, range?: Range | null): string {
  return chapterItemForHref(toc, href, range)?.label ?? ''
}
