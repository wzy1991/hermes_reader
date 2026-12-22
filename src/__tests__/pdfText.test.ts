import { describe, expect, it } from 'vitest'
import { alignPage, itemRuns, offsetAt } from '@/reader/pdf/textAlign'
import { filterPageMargins, joinPages, pageOffsets } from '@/reader/flow/pdfDoc'
import { assembleDoc, decodeFlow, encodePdfOffset, pdfPageAt } from '@/reader/flow/flowDoc'

describe('joinPages / pageOffsets：每页文字的精确起点', () => {
  // 第 1 页末段无句末标点 → 第 2 页首段续接；第 3 页无文字
  const { parts, pageStart, pageFirstPara } = joinPages([['甲段。', '乙段前半'], ['后半。', '丙段。'], [], ['丁段。']])
  const doc = assembleDoc(parts, [])
  const pages = pageOffsets(doc, pageStart)
  it('续段合并，第 2 页起点落在合并段的中间', () => {
    expect(parts.map((p) => p.text)).toEqual(['甲段。', '乙段前半后半。', '丙段。', '丁段。'])
    expect(doc.text.slice(pages[1]!, pages[1]! + 3)).toBe('后半。')
  })
  it('第 1 页从 0 开始；空页指向下一处文字', () => {
    expect(pages[0]).toBe(0)
    expect(pages[2]).toBe(pages[3])
    expect(doc.text.slice(pages[3]!)).toBe('丁段。')
  })
  it('pageFirstPara 仍指向每页第一个新起段落（书签 → 章节）', () => {
    expect(pageFirstPara).toEqual([0, 2, 3, 3])
  })
  it('西文行尾连字符续接：起点为去掉连字符后的位置', () => {
    const r = joinPages([['the inter-'], ['national order.']])
    const d = assembleDoc(r.parts, [])
    expect(d.text).toBe('the international order.')
    expect(d.text.slice(pageOffsets(d, r.pageStart)[1]!)).toBe('national order.')
  })
  it('不会跨空页合并续段，页偏移保持单调', () => {
    const r = joinPages([['未完成的上段'], [], ['下一页内容。'], ['结尾。']])
    const d = assembleDoc(r.parts, [])
    const offsets = pageOffsets(d, r.pageStart)
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
    expect(offsets[1]).toBe(offsets[2])
    expect(r.parts.map((p) => p.text)).toEqual(['未完成的上段', '下一页内容。', '结尾。'])
  })
  it('多个页共用偏移时保留原版第 22 页，不误跳到第 225 页', () => {
    const d = { ...assembleDoc([{ text: '末页文字' }], []), pages: Array(225).fill(0) }
    const saved = decodeFlow(encodePdfOffset(0, 22))!
    expect(saved.page).toBe(22)
    expect(pdfPageAt(d, saved.start, saved.page)).toBe(22)
    expect(pdfPageAt(d, 1, 22)).toBe(225)
  })
})

describe('PDF 页眉页脚过滤', () => {
  it('只过滤重复的边缘行，保留正文内相同文本和单次版权内容', () => {
    const line = (text: string, y: number) => ({ text, y, x: 40, width: 400, height: 12 })
    const pages = Array.from({ length: 4 }, (_, i) => ({ height: 800, lines: [
      line(`Book title ${i + 1}`, 30), line('Copyright Example Press', 775),
      line('Book title 1', 200), line(i === 0 ? 'Unique copyright and dedication' : 'Body text', 730),
    ] }))
    const result = filterPageMargins(pages)
    expect(result.removed).toBe(8)
    expect(result.lines[0]!.map((l) => l.text)).toEqual(['Book title 1', 'Unique copyright and dedication'])
  })
})

describe('alignPage：文字层逐字对齐到全文', () => {
  // 全文：页码行被过滤、行尾连字符被去掉、行间空白重组
  const text = 'xxx\nHello worldwide peace\nyyy'
  const from = 4
  const to = 4 + 'Hello worldwide peace'.length
  const items = ['Hello wor', 'ld-', 'wide ', 'peace', '12']
  const a = alignPage(items, text, from, to)

  it('普通字符逐字对上', () => {
    expect(a.offs[0]).toBe(from) // H
    expect(text[a.offs[a.starts[3]!]!]).toBe('p')
  })
  it('连字符与页码没有全文位置', () => {
    expect(a.offs[a.starts[1]! + 2]).toBe(-1) // '-'
    expect(a.offs[a.starts[4]!]).toBe(-1) // '1'
  })
  it('跨文本项选区换算回全文范围', () => {
    const s = offsetAt(a, 0, 6, 'start')! // "wor" 的 w
    const e = offsetAt(a, 2, 4, 'end')! // "wide" 末尾
    expect(text.slice(s, e)).toBe('worldwide')
  })
  it('选区端点落在空白/页码上时收缩到最近的文字', () => {
    expect(text.slice(offsetAt(a, 2, 4, 'start')!, offsetAt(a, 4, 2, 'end')!)).toBe('peace')
  })
  it('itemRuns：高亮范围拆到各文本项，空白不打断', () => {
    const s = text.indexOf('world')
    const runs = itemRuns(a, s, s + 'worldwide peace'.length)
    expect(runs.map((r) => items[r.item]!.slice(r.from, r.to))).toEqual(['wor', 'ld', 'wide ', 'peace'])
  })
  it('itemRuns：与本页无交集时为空', () => {
    expect(itemRuns(a, 0, 3)).toEqual([])
  })
  it('全文多出字符时也能重新同步', () => {
    const b = alignPage(['abcXYZdef'], 'abcdef', 0, 6)
    expect([...b.offs]).toEqual([0, 1, 2, -1, -1, -1, 3, 4, 5])
    const c = alignPage(['abcdef'], 'abc##def', 0, 8)
    expect([...c.offs]).toEqual([0, 1, 2, 5, 6, 7])
  })
})
