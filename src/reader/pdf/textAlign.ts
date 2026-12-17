/**
 * 原版页文字层 ⇄ 重排全文的逐字对齐（纯函数，便于单测）。
 *
 * 重排全文由同一份 pdf.js 文本项按顺序生成，差异只有：空白被重组、行尾连字符被去掉、页码行被过滤。
 * 所以忽略空白后两边几乎逐字相同，用"贪心匹配 + 小窗口重新同步"即可对齐，复杂度 O(n)。
 */

export interface PageAlign {
  /** 本页文字在全文中的范围 [from, to) */
  from: number
  to: number
  /** 文本项首字符在 chars 中的下标（下标 = 文本项序号 = 文字层 span 序号） */
  starts: number[]
  /** 所有文本项拼接后的字符串 */
  chars: string
  /** chars 每个字符对应的全文偏移；-1 = 全文中没有（页码、行尾连字符）。空白沿用前一个字符的偏移 */
  offs: Int32Array
}

const WS = /\s/
/** 失配时向前探测的最大字符数 */
const LOOKAHEAD = 8

export function alignPage(items: string[], text: string, from: number, to: number): PageAlign {
  const starts: number[] = []
  let chars = ''
  for (const s of items) {
    starts.push(chars.length)
    chars += s
  }
  const offs = new Int32Array(chars.length).fill(-1)

  const P: number[] = [] // 页面非空白字符下标
  for (let i = 0; i < chars.length; i++) if (!WS.test(chars[i]!)) P.push(i)
  const D: number[] = [] // 全文窗口内非空白字符偏移
  for (let o = from; o < to; o++) if (!WS.test(text[o]!)) D.push(o)

  const pc = (i: number) => chars[P[i]!]
  const dc = (j: number) => text[D[j]!]
  /** P[i..] 与 D[j..] 是否连续 2 个字符相同（到末尾也算） */
  const sync = (i: number, j: number) => pc(i) === dc(j) && (i + 1 >= P.length || j + 1 >= D.length || pc(i + 1) === dc(j + 1))

  let i = 0
  let j = 0
  while (i < P.length && j < D.length) {
    if (pc(i) === dc(j)) {
      offs[P[i]!] = D[j]!
      i++
      j++
      continue
    }
    let moved = false
    for (let s = 1; s <= LOOKAHEAD && !moved; s++) {
      if (i + s < P.length && sync(i + s, j)) {
        i += s // 页面多出的字符（页码、连字符）
        moved = true
      } else if (j + s < D.length && sync(i, j + s)) {
        j += s // 全文多出的字符
        moved = true
      }
    }
    if (!moved) i++
  }

  // 空白沿用前一个已对齐字符的偏移，使高亮在词间连续
  let prev = -1
  for (let k = 0; k < chars.length; k++) {
    if (offs[k]! >= 0) prev = offs[k]!
    else if (WS.test(chars[k]!) && prev >= 0) offs[k] = prev
  }
  return { from, to, starts, chars, offs }
}

/** 页面上 (文本项, 字符) 位置 → 全文偏移。start：向后找第一个已对齐的非空白字符；end：向前找最后一个，返回其后一位 */
export function offsetAt(a: PageAlign, item: number, k: number, edge: 'start' | 'end'): number | null {
  const base = a.starts[item]
  if (base == null) return null
  const idx = base + k
  if (edge === 'start') {
    for (let x = idx; x < a.chars.length; x++) if (a.offs[x]! >= 0 && !WS.test(a.chars[x]!)) return a.offs[x]!
  } else {
    for (let x = idx - 1; x >= 0; x--) if (a.offs[x]! >= 0 && !WS.test(a.chars[x]!)) return a.offs[x]! + 1
  }
  return null
}

/** 全文范围 [start, end) 在本页各文本项中覆盖的字符区间，供绘制高亮 */
export function itemRuns(a: PageAlign, start: number, end: number): { item: number; from: number; to: number }[] {
  const out: { item: number; from: number; to: number }[] = []
  if (end <= a.from || start >= a.to) return out
  for (let item = 0; item < a.starts.length; item++) {
    const s = a.starts[item]!
    const e = item + 1 < a.starts.length ? a.starts[item + 1]! : a.chars.length
    let runFrom = -1
    for (let x = s; x <= e; x++) {
      const o = x < e ? a.offs[x]! : -1
      const inside = o >= start && o < end
      if (inside && runFrom < 0) runFrom = x
      if (!inside && runFrom >= 0) {
        out.push({ item, from: runFrom - s, to: x - s })
        runFrom = -1
      }
    }
  }
  return out
}
