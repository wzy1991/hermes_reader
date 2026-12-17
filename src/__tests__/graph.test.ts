import { describe, expect, it } from 'vitest'
import { cooccurEdges, findMentions, mergeExtractions, normalizeName, pruneGraph, windowChunks } from '@/graph/build'
import { toMermaid } from '@/graph/export'
import type { Chunk } from '@/ai/rag/chunker'
import { actionForKey } from '@/reader/shortcuts'

const chunk = (idx: number, text: string, chapter = '第一章'): Chunk => ({ idx, chapter, target: `flow:${idx * 100}-${idx * 100 + 50}`, text })

describe('normalizeName', () => {
  it('ignores case, spaces, brackets and punctuation', () => {
    expect(normalizeName('《理想国》')).toBe(normalizeName('理想 国'))
    expect(normalizeName('Free-Will')).toBe('freewill')
  })
})

describe('windowChunks', () => {
  it('packs chunks under the limit and labels chapters once', () => {
    const w = windowChunks([chunk(0, 'a'.repeat(500)), chunk(1, 'b'.repeat(500)), chunk(2, 'c'.repeat(500), '第二章')], 1100)
    expect(w.map((x) => x.chunks.length)).toEqual([2, 1])
    expect(w[0]!.text.match(/【第一章】/g)).toHaveLength(1)
    expect(w[1]!.text.startsWith('【第二章】')).toBe(true)
  })
})

describe('mergeExtractions', () => {
  it('merges by normalized name and aliases, votes type, resolves relations', () => {
    const { nodes, edges } = mergeExtractions('b', [
      { entities: [{ name: '苏格拉底', type: 'person', summary: '哲学家' }, { name: '正义', type: 'concept', aliases: ['正义观'] }] },
      { entities: [{ name: '苏格拉底', type: 'concept', summary: '雅典哲学家，柏拉图之师' }, { name: '正义观', type: 'concept' }], relations: [{ source: '苏格拉底', target: '正义观', kind: '反对' }, { source: 'X', target: '正义', kind: 'cause' }] },
      { entities: [{ name: '苏格拉底', type: 'person' }], quotes: [{ text: '未经审视的人生不值得过', about: '苏格拉底' }] },
    ])
    const s = nodes.find((n) => n.name === '苏格拉底')!
    expect(s.type).toBe('person')
    expect(s.weight).toBe(3)
    expect(s.summary).toBe('雅典哲学家，柏拉图之师')
    expect(nodes.filter((n) => n.name === '正义')).toHaveLength(1)
    expect(nodes.find((n) => n.type === 'quote')!.summary).toBe('未经审视的人生不值得过')
    expect(edges.map((e) => e.kind).sort()).toEqual(['cite', 'oppose']) // X 无法解析 → 丢弃
  })
})

describe('mentions / cooccur / prune', () => {
  const nodes = mergeExtractions('b', [{ entities: [{ name: '国家' }, { name: '灵魂' }, { name: '洞穴', type: 'concept' }] }]).nodes
  const chunks = [chunk(0, '国家与灵魂相似。'), chunk(1, '灵魂分三部分，国家亦然。'), chunk(2, '洞穴的比喻。')]
  it('finds every literal occurrence with snippet and target', () => {
    const m = findMentions(nodes, chunks)
    expect(m.filter((x) => x.nodeId === 'b:国家').map((x) => x.target)).toEqual(['flow:0-50', 'flow:100-150'])
    expect(m.find((x) => x.nodeId === 'b:洞穴')!.snippet).toContain('洞穴')
  })
  it('builds co-occurrence edges above threshold', () => {
    const e = cooccurEdges(findMentions(nodes, chunks), 2)
    expect(e).toEqual([{ source: 'b:国家', target: 'b:灵魂', kind: 'cooccur', weight: 2, evidence: '' }])
  })
  it('prunes to top nodes but always keeps manual ones', () => {
    const g = { nodes: [...nodes, { id: 'b:m', name: 'm', type: 'concept' as const, aliases: [], summary: '', topic: '', weight: 0, manual: true }], edges: cooccurEdges(findMentions(nodes, chunks), 1), mentions: findMentions(nodes, chunks) }
    const p = pruneGraph(g, 1)
    expect(p.nodes.map((n) => n.id).sort()).toEqual(['b:m', 'b:国家'].sort())
    expect(p.edges).toHaveLength(0)
  })
})

describe('mermaid', () => {
  it('escapes labels and emits shapes and edges', () => {
    const md = toMermaid({
      nodes: [
        { id: 'a', name: '自由[意志]', type: 'concept', aliases: [], summary: '', topic: '', weight: 1, manual: false },
        { id: 'b', name: '决定论', type: 'claim', aliases: [], summary: '', topic: '', weight: 1, manual: false },
      ],
      edges: [{ source: 'a', target: 'b', kind: 'oppose', weight: 1, evidence: '' }],
      mentions: [],
    })
    expect(md.split('\n')[0]).toBe('graph LR')
    expect(md).toContain('n0["自由 意志"]:::concept')
    expect(md).toContain('n1{{"决定论"}}:::claim')
    expect(md).toContain('n0 -. 对立 .-> n1')
  })
  it('maps Ctrl+G to graph', () => {
    expect(actionForKey({ key: 'g', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false }, false)).toBe('graph')
  })
})
