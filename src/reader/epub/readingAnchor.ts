import { EpubCFI, type Contents, type Rendition } from 'epubjs'

/** Search results are ranges; layout restoration needs their exact start point. */
export function pointCfi(target: string | null | undefined): string | undefined {
  if (!target?.startsWith('epubcfi(')) return undefined
  try {
    const cfi = new EpubCFI(target)
    if (cfi.range) cfi.collapse(true)
    return cfi.toString()
  } catch { return undefined }
}

/** Capture visible text before destroying a rendition, including unreported scrolls. */
export function visibleCfi(rendition: Rendition, host: HTMLElement): string | undefined {
  try {
    const bounds = host.getBoundingClientRect()
    // epub.js returns an array, despite the published declaration saying Contents.
    const contents = rendition.getContents() as unknown as Contents[]
    for (const content of contents) {
      const frame = content.window.frameElement?.getBoundingClientRect()
      if (!frame || frame.bottom <= bounds.top || frame.top >= bounds.bottom) continue
      const doc = content.document
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        if (!node.textContent?.trim()) continue
        const range = doc.createRange()
        range.selectNodeContents(node)
        for (const rect of Array.from(range.getClientRects())) {
          const top = Math.max(rect.top, bounds.top - frame.top)
          const left = Math.max(rect.left, bounds.left - frame.left)
          const bottom = Math.min(rect.bottom, bounds.bottom - frame.top)
          const right = Math.min(rect.right, bounds.right - frame.left)
          if (bottom - top < 2 || right - left < 2) continue
          const caret = doc.caretRangeFromPoint?.(left + 1, top + Math.min(4, (bottom - top) / 2))
          if (caret && doc.body.contains(caret.startContainer)) return content.cfiFromRange(caret)
          range.collapse(true)
          return content.cfiFromRange(range)
        }
      }
    }
  } catch { /* Fall back to the last confirmed location when a frame is unloading. */ }
  return undefined
}
