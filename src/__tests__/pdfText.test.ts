import { describe, expect, it } from 'vitest'
import { alignPage, itemRuns, offsetAt } from '@/reader/pdf/textAlign'
import { joinPages, pageOffsets } from '@/reader/flow/pdfDoc'
import { assembleDoc } from '@/reader/flow/flowDoc'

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
