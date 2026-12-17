/**
 * 流式阅读器的 DOM ⇄ 字符偏移换算。
 * 每个段落元素带 data-s=<段落起始偏移>，段内只含文本与高亮 span，因此 Range.toString() 长度即段内偏移。
 */

/** DOM 位置 → 全文偏移 */
export function offsetFromDom(node: Node, nodeOffset: number): number | null {
  const el = (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest<HTMLElement>('[data-s]')
  if (!el) return null
  const r = document.createRange()
  r.setStart(el, 0)
  r.setEnd(node, nodeOffset)
  return Number(el.dataset.s) + r.toString().length
}

/** 全文偏移 → 覆盖该字符的 Range（找不到返回 null） */
export function rangeAtOffset(root: HTMLElement, offset: number): Range | null {
  const els = root.querySelectorAll<HTMLElement>('[data-s]')
  let target: HTMLElement | null = null
  for (const el of els) {
    if (Number(el.dataset.s) <= offset) target = el
    else break
  }
  if (!target) return null
  let remain = offset - Number(target.dataset.s)
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
  let last: Text | null = null
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    last = n
    if (remain < n.length) {
      const r = document.createRange()
      r.setStart(n, remain)
      r.setEnd(n, remain + 1)
      return r
    }
    remain -= n.length
  }
  if (!last) return null
  const r = document.createRange()
  r.selectNodeContents(last)
  return r
}

/** 兼容 WebView2(Chromium) 的 caretRangeFromPoint 与标准 caretPositionFromPoint */
export function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y)
    return p ? { node: p.offsetNode, offset: p.offset } : null
  }
  const r = d.caretRangeFromPoint?.(x, y)
  return r ? { node: r.startContainer, offset: r.startOffset } : null
}
