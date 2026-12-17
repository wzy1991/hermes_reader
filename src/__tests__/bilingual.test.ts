import { describe, expect, it } from 'vitest'
import { pairParas, splitParas } from '@/ai/bilingual'

describe('splitParas', () => {
  it('按空行与换行切分，去掉空白段', () => {
    expect(splitParas('第一段\n\n  第二段  \n\n\n第三段\n')).toEqual(['第一段', '第二段', '第三段'])
  })

  it('空文本得到空数组', () => {
    expect(splitParas('  \n\n ')).toEqual([])
  })
})

describe('pairParas', () => {
  it('段落数相同时逐段配对', () => {
    const r = pairParas(['A', 'B'], ['甲', '乙'])
    expect(r.aligned).toBe(true)
    expect(r.pairs).toEqual([
      { src: 'A', tr: '甲' },
      { src: 'B', tr: '乙' },
    ])
  })

  it('译文被合并或截断（段落数不同）时不强行配对', () => {
    const r = pairParas(['A', 'B', 'C'], ['甲', '乙'])
    expect(r.aligned).toBe(false)
    expect(r.pairs).toEqual([])
    expect(r.src).toEqual(['A', 'B', 'C'])
    expect(r.tr).toEqual(['甲', '乙'])
  })

  it('没有原文时不算对齐', () => {
    expect(pairParas([], []).aligned).toBe(false)
  })
})
