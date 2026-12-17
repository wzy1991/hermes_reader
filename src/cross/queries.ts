/**
 * 跨书关联查询：读书时的提示、图谱里的外部节点、书架的相关书推荐。
 */
import { getDb } from '@/db/driver'
import type { NodeType } from '@/graph/types'

export interface CrossPeer {
  /** 本书节点 */
  node: string
  nodeName: string
  /** 对方 */
  peer: string
  peerName: string
  peerType: NodeType
  peerSummary: string
  peerBook: string
  peerTitle: string
  score: number
  method: 'name' | 'embedding'
}

/** 本书全部跨书关联（双向） */
export async function peersForBook(bookId: string): Promise<CrossPeer[]> {
  const db = await getDb()
  return db.select<CrossPeer>(
    `SELECT l.node, ln.name AS nodeName, l.peer, pn.name AS peerName, pn.type AS peerType, pn.summary AS peerSummary,
            l.peerBook, b.title AS peerTitle, l.score, l.method
       FROM (SELECT a_node AS node, b_node AS peer, b_book AS peerBook, score, method FROM cross_links WHERE a_book = ?
             UNION ALL
             SELECT b_node, a_node, a_book, score, method FROM cross_links WHERE b_book = ?) l
       JOIN graph_nodes ln ON ln.id = l.node
       JOIN graph_nodes pn ON pn.id = l.peer
       JOIN books b ON b.id = l.peerBook
      ORDER BY l.score DESC`,
    [bookId, bookId],
  )
}

export interface CrossHint extends CrossPeer {
  /** 本章内该概念出现次数 */
  hereCount: number
  /** 对方书中论述最集中的章节 */
  peerChapter: string
  peerCount: number
  peerTarget: string
  /** 对方论述是否比这里更完整（出现次数更多） */
  fuller: boolean
}

/**
 * 当前章节的跨书提示：本章出现过的概念 → 对方书中提到它最多的那一章。
 */
export async function hintsForChapter(bookId: string, chapter: string): Promise<CrossHint[]> {
  if (!chapter) return []
  const db = await getDb()
  const here = await db.select<{ node_id: string; n: number }>('SELECT node_id, COUNT(*) AS n FROM graph_mentions WHERE book_id = ? AND chapter = ? GROUP BY node_id', [bookId, chapter])
  if (!here.length) return []
  const hereMap = new Map(here.map((h) => [h.node_id, h.n]))
  const peers = (await peersForBook(bookId)).filter((p) => hereMap.has(p.node))
  const out: CrossHint[] = []
  for (const p of peers) {
    const best = (
      await db.select<{ chapter: string; n: number; target: string }>(
        'SELECT chapter, COUNT(*) AS n, MIN(target) AS target FROM graph_mentions WHERE node_id = ? GROUP BY chapter ORDER BY n DESC LIMIT 1',
        [p.peer],
      )
    )[0]
    if (!best) continue
    // MIN(target) 只是占位；取该章第一处出现
    const first = (await db.select<{ target: string }>('SELECT target FROM graph_mentions WHERE node_id = ? AND chapter = ? ORDER BY id LIMIT 1', [p.peer, best.chapter]))[0]
    const hereCount = hereMap.get(p.node) ?? 0
    out.push({ ...p, hereCount, peerChapter: best.chapter, peerCount: best.n, peerTarget: first?.target ?? best.target, fuller: best.n > hereCount })
  }
  // 更完整的论述优先，其次相似度
  return out.sort((a, b) => Number(b.fuller) - Number(a.fuller) || b.peerCount - a.peerCount || b.score - a.score).slice(0, 12)
}

export interface RelatedBook {
  bookId: string
  title: string
  score: number
  shared: string[]
}

/** 纯函数：由关联边计算相关书（重合度 = 对齐概念数加权，按两书概念规模归一化） */
export function rankRelated(bookId: string, links: { a_book: string; b_book: string; score: number; name: string }[], sizes: Map<string, number>, titles: Map<string, string>, limit = 5): RelatedBook[] {
  const agg = new Map<string, { s: number; shared: string[] }>()
  for (const l of links) {
    const other = l.a_book === bookId ? l.b_book : l.b_book === bookId ? l.a_book : null
    if (!other) continue
    const r = agg.get(other) ?? { s: 0, shared: [] }
    r.s += l.score
    if (!r.shared.includes(l.name)) r.shared.push(l.name)
    agg.set(other, r)
  }
  const me = sizes.get(bookId) ?? 1
  return [...agg.entries()]
    .map(([id, r]) => ({ bookId: id, title: titles.get(id) ?? '', score: Math.round((r.s / Math.sqrt(me * (sizes.get(id) ?? 1))) * 1000) / 1000, shared: r.shared.slice(0, 4) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

export async function relatedBooks(bookId: string): Promise<RelatedBook[]> {
  const db = await getDb()
  const [links, sizes, titles] = await Promise.all([
    db.select<{ a_book: string; b_book: string; score: number; name: string }>(
      `SELECT l.a_book, l.b_book, l.score, n.name FROM cross_links l
         JOIN graph_nodes n ON n.id = CASE WHEN l.a_book = ? THEN l.a_node ELSE l.b_node END
        WHERE l.a_book = ? OR l.b_book = ?`,
      [bookId, bookId, bookId],
    ),
    db.select<{ book_id: string; n: number }>("SELECT book_id, COUNT(*) AS n FROM graph_nodes WHERE type IN ('concept','person') GROUP BY book_id"),
    db.select<{ id: string; title: string }>('SELECT id, title FROM books'),
  ])
  return rankRelated(bookId, links, new Map(sizes.map((s) => [s.book_id, Math.min(s.n, 100)])), new Map(titles.map((t) => [t.id, t.title])))
}
