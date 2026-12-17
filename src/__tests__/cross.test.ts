import { describe, expect, it } from 'vitest'
import { overlapsPassage, redactText, stripPrivateParas } from '@/privacy/privacy'
import { alignConcepts, type AlignItem } from '@/cross/align'
import { rankRelated } from '@/cross/queries'
import type { SourceChapter } from '@/ai/rag/chunker'

const P = '这是一段非常私密的读书笔记原文，不能发给任何云端模型。'

describe('隐私段落', () => {
  it('overlapsPassage：包含、被包含、忽略空白、无关文本', () => {
    expect(overlapsPassage(`前文${P}后文`, [P])).toBe(true)
    expect(overlapsPassage(P.slice(3, 20), [P])).toBe(true)
    expect(overlapsPassage(P.replace('，', ' ，\n'), [P])).toBe(true)
    expect(overlapsPassage('完全无关的另一段话。', [P])).toBe(false)
    expect(overlapsPassage('', [P])).toBe(false)
    expect(overlapsPassage(P, [])).toBe(false)
  })
  it('stripPrivateParas 去掉命中的段落，并丢弃空章节', () => {
    const ch = [
      { title: 'A', paras: [{ text: P }, { text: '普通段落一' }] },
      { title: 'B', paras: [{ text: P }] },
    ] as unknown as SourceChapter[]
    const out = stripPrivateParas(ch, [P])
    expect(out).toHaveLength(1)
    expect(out[0]!.paras.map((p) => p.text)).toEqual(['普通段落一'])
    expect(stripPrivateParas(ch, [])).toBe(ch)
  })
  it('redactText 精确替换与按行兜底', () => {
    expect(redactText(`开头\n${P}\n结尾`, [P])).toBe('开头\n（隐私段落已省略）\n结尾')
    const spaced = P.replace('，', '， ')
    expect(redactText(`开头\n${spaced}\n结尾`, [P])).toBe('开头\n（隐私段落已省略）\n结尾')
    expect(redactText('无关', [P])).toBe('无关')
  })
})

const v = (...xs: number[]) => {
  const n = Math.hypot(...xs)
  return Float32Array.from(xs.map((x) => x / n))
}

describe('跨书对齐 alignConcepts', () => {
  it('同名直接合并；相似度过阈值合并；同书不比较；低于阈值不连', async () => {
    const items: AlignItem[] = [
      { id: 'a1', book: 'A', key: '囚徒困境', vec: v(1, 0, 0) },
      { id: 'a2', book: 'A', key: '边际效用', vec: v(0, 1, 0) },
      { id: 'a3', book: 'A', key: '机会成本', vec: v(0, 1, 0.01) },
      { id: 'b1', book: 'B', key: '囚徒困境', vec: v(0, 0, 1) },
      { id: 'b2', book: 'B', key: '边际效益', vec: v(0.05, 1, 0) },
      { id: 'b3', book: 'B', key: '熵', vec: v(1, 1, 1) },
    ]
    const links = await alignConcepts(items, 0.9, 1)
    const pairs = links.map((l) => `${l.a}-${l.b}:${l.method}`).sort()
    expect(pairs).toContain('a1-b1:name')
    // b2 与 a2/a3 都相似，但 maxLinks=1 且需双向 top-k，只保留一条
    expect(pairs.filter((p) => p.includes('b2'))).toHaveLength(1)
    expect(pairs.some((p) => p.startsWith('a2-a3') || p.includes('b3'))).toBe(false)
  })
  it('只有一本书时没有关联，并按书调用 yieldFn', async () => {
    const calls: number[] = []
    const links = await alignConcepts([{ id: 'x', book: 'A', key: 'k', vec: v(1) }, { id: 'y', book: 'A', key: 'k', vec: v(1) }], 0.5, 3, async (d) => void calls.push(d))
    expect(links).toEqual([])
    expect(calls).toEqual([1])
  })
})

describe('相关书 rankRelated', () => {
  it('按概念重合度（规模归一化）排序，忽略无关边', () => {
    const links = [
      { a_book: 'A', b_book: 'B', score: 1, name: '博弈' },
      { a_book: 'A', b_book: 'B', score: 0.9, name: '均衡' },
      { a_book: 'C', b_book: 'A', score: 1, name: '博弈' },
      { a_book: 'B', b_book: 'C', score: 1, name: '无关' },
    ]
    const sizes = new Map([['A', 100], ['B', 100], ['C', 400]])
    const titles = new Map([['B', '乙'], ['C', '丙']])
    const r = rankRelated('A', links, sizes, titles)
    expect(r.map((x) => x.bookId)).toEqual(['B', 'C'])
    expect(r[0]).toMatchObject({ title: '乙', shared: ['博弈', '均衡'] })
    expect(r[0]!.score).toBeCloseTo(0.019)
    expect(rankRelated('Z', links, sizes, titles)).toEqual([])
  })
})
