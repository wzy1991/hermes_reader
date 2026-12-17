/**
 * 建图的纯函数部分（无 IO，全部可单测）：
 *   windowChunks   小块 → 抽取窗口（控制调用次数）
 *   mergeExtractions 多个窗口的 JSON → 去重合并的节点 + 关系边
 *   findMentions   节点名/别名在各块中的出现位置
 *   cooccurEdges   同块共现 → 带权共现边
 *   pruneGraph     按权重保留前 N 个节点，去掉悬空边
 */
import type { Chunk } from '@/ai/rag/chunker'
import type { BookGraph, EdgeKind, Extraction, GraphEdge, GraphNode, Mention, NodeType } from './types'

/** 名称规范化：用于判断"是不是同一个实体" */
export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[《》「」『』“”"'‘’()（）\[\]【】\s·・.,，。:：;；!！?？、-]/g, '')
    .trim()
}

export const nodeId = (bookId: string, name: string) => `${bookId}:${normalizeName(name)}`

/** 连续的块拼成不超过 maxChars 的窗口（可跨章，章名写进窗口文本） */
export function windowChunks(chunks: Chunk[], maxChars = 8000): { text: string; chunks: Chunk[] }[] {
  const out: { text: string; chunks: Chunk[] }[] = []
  let cur: Chunk[] = []
  let len = 0
  const flush = () => {
    if (!cur.length) return
    let last = ''
    const text = cur.map((c) => (c.chapter !== last ? ((last = c.chapter), `【${c.chapter}】\n${c.text}`) : c.text)).join('\n')
    out.push({ text, chunks: cur })
    cur = []
    len = 0
  }
  for (const c of chunks) {
    if (len && len + c.text.length > maxChars) flush()
    cur.push(c)
    len += c.text.length
  }
  flush()
  return out
}

const TYPES: NodeType[] = ['concept', 'person', 'claim', 'quote']
const KINDS: EdgeKind[] = ['cause', 'oppose', 'cite']
const asType = (t?: string): NodeType => {
  const s = (t ?? '').toLowerCase()
  if (TYPES.includes(s as NodeType)) return s as NodeType
  if (/人物|person|people|character/.test(s)) return 'person'
  if (/论点|claim|argument|观点/.test(s)) return 'claim'
  return 'concept'
}
const asKind = (k?: string): EdgeKind | null => {
  const s = (k ?? '').toLowerCase()
  if (KINDS.includes(s as EdgeKind)) return s as EdgeKind
  if (/因果|导致|cause/.test(s)) return 'cause'
  if (/对立|反对|矛盾|oppos|contra/.test(s)) return 'oppose'
  if (/引用|cite|quote/.test(s)) return 'cite'
  return null
}
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/**
 * 合并全部窗口的抽取结果。同名（规范化后相同，或命中别名）合并为一个节点；
 * 类型按出现次数投票；summary 取最长的一条；weight = 被抽到的次数。
 */
export function mergeExtractions(bookId: string, results: Extraction[]): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes = new Map<string, GraphNode & { votes: Record<string, number> }>()
  const alias = new Map<string, string>() // 规范化别名 → 节点 id
  const resolve = (name: string) => alias.get(normalizeName(name))

  const upsert = (name: string, type: NodeType, extra: { aliases?: string[]; summary?: string; topic?: string }) => {
    const key = normalizeName(name)
    if (key.length < 1) return null
    const id = resolve(name) ?? (extra.aliases ?? []).map(resolve).find(Boolean) ?? nodeId(bookId, name)
    let n = nodes.get(id)
    if (!n) {
      n = { id, name: name.trim(), type, aliases: [], summary: '', topic: '', weight: 0, manual: false, votes: {} }
      nodes.set(id, n)
    }
    n.weight += 1
    n.votes[type] = (n.votes[type] ?? 0) + 1
    for (const a of [name, ...(extra.aliases ?? [])]) {
      const t = a?.trim()
      if (!t) continue
      alias.set(normalizeName(t), id)
      if (t !== n.name && !n.aliases.includes(t)) n.aliases.push(t)
    }
    if (extra.summary && extra.summary.length > n.summary.length) n.summary = extra.summary.trim()
    if (extra.topic && !n.topic) n.topic = extra.topic.trim()
    return id
  }

  const rels: { s: string; t: string; kind: EdgeKind; evidence: string }[] = []
  for (const r of results) {
    for (const e of r.entities ?? []) if (e?.name) upsert(e.name, asType(e.type), e)
    for (const q of r.quotes ?? []) {
      if (!q?.text?.trim()) continue
      const qid = upsert(clip(q.text.trim(), 60), 'quote', { summary: q.text.trim() })
      if (qid && q.about) rels.push({ s: qid, t: q.about, kind: 'cite', evidence: '' })
    }
    for (const rel of r.relations ?? []) {
      const kind = asKind(rel?.kind)
      if (kind && rel.source && rel.target) rels.push({ s: rel.source, t: rel.target, kind, evidence: rel.evidence ?? '' })
    }
  }

  // 关系两端解析为节点 id（解析不到的端点丢弃，不凭空造节点）
  const edges = new Map<string, GraphEdge>()
  for (const r of rels) {
    const s = nodes.has(r.s) ? r.s : resolve(r.s)
    const t = nodes.has(r.t) ? r.t : resolve(r.t)
    if (!s || !t || s === t) continue
    const key = `${r.kind}|${s}|${t}`
    const e = edges.get(key)
    if (e) {
      e.weight += 1
      if (!e.evidence && r.evidence) e.evidence = r.evidence
    } else edges.set(key, { source: s, target: t, kind: r.kind, weight: 1, evidence: r.evidence })
  }

  const out = [...nodes.values()].map(({ votes, ...n }) => {
    // 引文节点类型固定；其余按投票
    if (n.type !== 'quote') n.type = (Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0] as NodeType) ?? n.type
    return n
  })
  return { nodes: out, edges: [...edges.values()] }
}

/**
 * 在各块中查找节点出现位置。名称/别名做子串匹配（≥2 字）；引文用前 12 字匹配。
 * 每个节点最多记录 maxPer 处。
 */
export function findMentions(nodes: GraphNode[], chunks: Chunk[], maxPer = 40): Mention[] {
  const out: Mention[] = []
  for (const n of nodes) {
    const needles = n.type === 'quote'
      ? [n.summary.replace(/\s+/g, ' ').slice(0, 12)]
      : [n.name, ...n.aliases].map((s) => s.trim()).filter((s) => s.length >= 2)
    if (!needles.length || !needles[0]) continue
    let count = 0
    for (const c of chunks) {
      let at = -1
      for (const nd of needles) {
        at = c.text.indexOf(nd)
        if (at !== -1) break
      }
      if (at === -1) continue
      const a = Math.max(0, at - 30)
      out.push({ nodeId: n.id, chapter: c.chapter, target: c.target, snippet: `${a > 0 ? '…' : ''}${c.text.slice(a, at + 60)}…`, manual: false })
      if (++count >= maxPer) break
    }
  }
  return out
}

/** 同一块中同时出现的两个节点之间连共现边，权重 = 共现块数；低于 minWeight 的丢弃 */
export function cooccurEdges(mentions: Mention[], minWeight = 2): GraphEdge[] {
  const byChunk = new Map<string, Set<string>>()
  for (const m of mentions) {
    let s = byChunk.get(m.target)
    if (!s) byChunk.set(m.target, (s = new Set()))
    s.add(m.nodeId)
  }
  const w = new Map<string, number>()
  for (const set of byChunk.values()) {
    const ids = [...set].sort()
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const k = `${ids[i]}|${ids[j]}`
        w.set(k, (w.get(k) ?? 0) + 1)
      }
  }
  const out: GraphEdge[] = []
  for (const [k, weight] of w) {
    if (weight < minWeight) continue
    const [source, target] = k.split('|') as [string, string]
    out.push({ source, target, kind: 'cooccur', weight, evidence: '' })
  }
  return out
}

/**
 * 综合权重 = 抽取次数 + 出现次数/4 + 关系度数；保留前 maxNodes 个自动节点（手动节点另外全部保留），
 * 共现边每个节点最多保留 maxCooccurPerNode 条最强的，避免"毛线团"。
 */
export function pruneGraph(g: BookGraph, maxNodes = 160, maxCooccurPerNode = 6): BookGraph {
  const mentionCount = new Map<string, number>()
  for (const m of g.mentions) mentionCount.set(m.nodeId, (mentionCount.get(m.nodeId) ?? 0) + 1)
  const degree = new Map<string, number>()
  for (const e of g.edges) if (e.kind !== 'cooccur') for (const id of [e.source, e.target]) degree.set(id, (degree.get(id) ?? 0) + e.weight)

  const scored = g.nodes.map((n) => ({ ...n, weight: Math.round((n.weight + (mentionCount.get(n.id) ?? 0) / 4 + (degree.get(n.id) ?? 0)) * 100) / 100 }))
  const keep = new Set([
    ...scored.filter((n) => n.manual).map((n) => n.id),
    ...scored.filter((n) => !n.manual).sort((a, b) => b.weight - a.weight).slice(0, maxNodes).map((n) => n.id),
  ])
  const nodes = scored.filter((n) => keep.has(n.id))

  const semantic = g.edges.filter((e) => e.kind !== 'cooccur' && keep.has(e.source) && keep.has(e.target))
  const per = new Map<string, number>()
  const cooccur = g.edges
    .filter((e) => e.kind === 'cooccur' && keep.has(e.source) && keep.has(e.target))
    .sort((a, b) => b.weight - a.weight)
    .filter((e) => {
      const a = per.get(e.source) ?? 0
      const b = per.get(e.target) ?? 0
      if (a >= maxCooccurPerNode && b >= maxCooccurPerNode) return false
      per.set(e.source, a + 1)
      per.set(e.target, b + 1)
      return true
    })
  return { nodes, edges: [...semantic, ...cooccur], mentions: g.mentions.filter((m) => keep.has(m.nodeId)) }
}
