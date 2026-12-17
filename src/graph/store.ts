/**
 * 图谱持久化：graph_nodes / graph_edges / graph_mentions / graph_meta。
 */
import { getDb } from '@/db/driver'
import { nodeId } from './build'
import type { BookGraph, EdgeKind, GraphNode, NodeType } from './types'

export interface GraphMeta {
  built_at: number
  provider: string
  node_count: number
  edge_count: number
}

export async function getGraphMeta(bookId: string): Promise<GraphMeta | null> {
  const db = await getDb()
  return (await db.select<GraphMeta>('SELECT built_at, provider, node_count, edge_count FROM graph_meta WHERE book_id = ?', [bookId]))[0] ?? null
}

export async function loadGraph(bookId: string): Promise<BookGraph> {
  const db = await getDb()
  const [nodes, edges, mentions] = await Promise.all([
    db.select<{ id: string; name: string; type: NodeType; aliases: string; summary: string; topic: string; weight: number; manual: number }>('SELECT * FROM graph_nodes WHERE book_id = ?', [bookId]),
    db.select<{ source: string; target: string; kind: EdgeKind; weight: number; evidence: string }>('SELECT source, target, kind, weight, evidence FROM graph_edges WHERE book_id = ?', [bookId]),
    db.select<{ node_id: string; chapter: string; target: string; snippet: string; manual: number }>('SELECT node_id, chapter, target, snippet, manual FROM graph_mentions WHERE book_id = ? ORDER BY id', [bookId]),
  ])
  return {
    nodes: nodes.map((n) => ({ ...n, aliases: safeArr(n.aliases), manual: !!n.manual })),
    edges,
    mentions: mentions.map((m) => ({ nodeId: m.node_id, chapter: m.chapter, target: m.target, snippet: m.snippet, manual: !!m.manual })),
  }
}

const safeArr = (s: string): string[] => {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}

/** 全量替换一本书的图谱 */
export async function saveGraph(bookId: string, g: BookGraph, provider: string): Promise<void> {
  const db = await getDb()
  for (const t of ['graph_nodes', 'graph_edges', 'graph_mentions']) await db.execute(`DELETE FROM ${t} WHERE book_id = ?`, [bookId])
  for (const n of g.nodes)
    await db.execute('INSERT INTO graph_nodes (id, book_id, name, type, aliases, summary, topic, weight, manual) VALUES (?,?,?,?,?,?,?,?,?)', [
      n.id, bookId, n.name, n.type, JSON.stringify(n.aliases), n.summary, n.topic, n.weight, n.manual ? 1 : 0,
    ])
  for (const e of g.edges)
    await db.execute('INSERT INTO graph_edges (book_id, source, target, kind, weight, evidence) VALUES (?,?,?,?,?,?)', [bookId, e.source, e.target, e.kind, e.weight, e.evidence])
  for (const m of g.mentions)
    await db.execute('INSERT INTO graph_mentions (book_id, node_id, chapter, target, snippet, manual) VALUES (?,?,?,?,?,?)', [bookId, m.nodeId, m.chapter, m.target, m.snippet, m.manual ? 1 : 0])
  await db.execute(
    `INSERT INTO graph_meta (book_id, built_at, provider, node_count, edge_count) VALUES (?,?,?,?,?)
     ON CONFLICT(book_id) DO UPDATE SET built_at=excluded.built_at, provider=excluded.provider, node_count=excluded.node_count, edge_count=excluded.edge_count`,
    [bookId, Date.now(), provider, g.nodes.length, g.edges.length],
  )
}

/**
 * 选区"加入图谱"：新增（或复用）一个手动概念节点，并记录这处原文位置。重新生成图谱时保留。
 */
export async function addManualNode(bookId: string, text: string, chapter: string, target: string): Promise<GraphNode> {
  const db = await getDb()
  const clean = text.replace(/\s+/g, ' ').trim()
  const name = clean.length > 24 ? `${clean.slice(0, 24)}…` : clean
  const type: NodeType = clean.length > 24 ? 'quote' : 'concept'
  const id = nodeId(bookId, name)
  await db.execute(
    `INSERT INTO graph_nodes (id, book_id, name, type, aliases, summary, topic, weight, manual) VALUES (?,?,?,?,?,?,?,?,1)
     ON CONFLICT(id) DO UPDATE SET manual = 1, weight = weight + 1`,
    [id, bookId, name, type, '[]', type === 'quote' ? clean : '', '手动添加', 3],
  )
  await db.execute('INSERT INTO graph_mentions (book_id, node_id, chapter, target, snippet, manual) VALUES (?,?,?,?,?,1)', [bookId, id, chapter, target, clean.slice(0, 120)])
  return { id, name, type, aliases: [], summary: '', topic: '手动添加', weight: 3, manual: true }
}
