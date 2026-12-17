/**
 * 跨书概念对齐（全量重建）：
 *   1. 取各书图谱中的概念/人物节点（隐私书除外），每书按权重取前 PER_BOOK 个
 *   2. "名称：释义" 向量化（concept_vectors 缓存，换模型自动重算）
 *   3. 不同书之间：规范化名称相同 → 直接对齐；否则余弦 ≥ 阈值 → 对齐；每个节点最多保留 MAX_LINKS 条
 *   4. 写入 cross_links
 */
import { getDb } from '@/db/driver'
import { setSetting, getSetting } from '@/db/kv'
import { embed, embeddingId } from '@/ai/gateway'
import { decodeVec, encodeVec, normalize } from '@/ai/rag/vector'
import { normalizeName } from '@/graph/build'
import { loadPrivacy, isPrivateBook } from '@/privacy/privacy'

export const PER_BOOK = 100
export const MAX_LINKS = 3
export const DEFAULT_THRESHOLD = 0.86

export interface AlignItem {
  id: string
  book: string
  key: string
  vec: Float32Array // 已归一化
}

export interface AlignLink {
  a: string
  aBook: string
  b: string
  bBook: string
  score: number
  method: 'name' | 'embedding'
}

/**
 * 纯函数：给定归一化向量，找出跨书对齐对。按书分组后只比较不同书，
 * 每处理一本书 await 一次 yieldFn，保证百本级全量计算时界面不卡死。
 */
export async function alignConcepts(items: AlignItem[], threshold: number, maxLinks = MAX_LINKS, yieldFn: (done: number, total: number) => Promise<void> = async () => {}): Promise<AlignLink[]> {
  const best = new Map<string, AlignLink[]>() // 每个节点的候选
  const push = (id: string, l: AlignLink) => {
    const arr = best.get(id) ?? []
    arr.push(l)
    best.set(id, arr)
  }
  const books = [...new Set(items.map((i) => i.book))]
  const byBook = books.map((b) => items.filter((i) => i.book === b))
  for (let bi = 0; bi < byBook.length; bi++) {
    for (const x of byBook[bi]!) {
      for (let bj = bi + 1; bj < byBook.length; bj++) {
        for (const y of byBook[bj]!) {
          let score: number
          let method: AlignLink['method']
          if (x.key && x.key === y.key) {
            score = 1
            method = 'name'
          } else {
            let dot = 0
            const a = x.vec
            const b = y.vec
            for (let k = 0; k < a.length; k++) dot += a[k]! * b[k]!
            if (dot < threshold) continue
            score = dot
            method = 'embedding'
          }
          const l: AlignLink = { a: x.id, aBook: x.book, b: y.id, bBook: y.book, score: Math.round(score * 1000) / 1000, method }
          push(x.id, l)
          push(y.id, l)
        }
      }
    }
    await yieldFn(bi + 1, byBook.length)
  }
  // 每个节点只保留最强的 maxLinks 条（双方都同意才保留）
  const top = new Map<string, Set<AlignLink>>()
  for (const [id, arr] of best) top.set(id, new Set(arr.sort((p, q) => q.score - p.score).slice(0, maxLinks)))
  const out = new Set<AlignLink>()
  for (const [id, set] of top) for (const l of set) if (top.get(l.a === id ? l.b : l.a)?.has(l)) out.add(l)
  return [...out]
}

export interface CrossMeta {
  built_at: number
  links: number
  threshold: number
  books: number
  concepts: number
}

export const getCrossMeta = () => getSetting<CrossMeta>('cross.meta')

export async function rebuildCrossLinks(onProgress: (msg: string) => void, signal: AbortSignal, threshold = DEFAULT_THRESHOLD): Promise<CrossMeta> {
  await loadPrivacy()
  const db = await getDb()
  const rows = await db.select<{ id: string; book_id: string; name: string; summary: string; weight: number }>(
    "SELECT id, book_id, name, summary, weight FROM graph_nodes WHERE type IN ('concept','person') ORDER BY book_id, weight DESC",
  )
  // 每书前 PER_BOOK 个；隐私书不外发
  const perBook = new Map<string, typeof rows>()
  for (const r of rows) {
    if (isPrivateBook(r.book_id)) continue
    const arr = perBook.get(r.book_id) ?? []
    if (arr.length < PER_BOOK) arr.push(r)
    perBook.set(r.book_id, arr)
  }
  const nodes = [...perBook.values()].flat()
  if (perBook.size < 2) throw new Error('至少需要两本已生成图谱（且未开启隐私模式）的书')

  // 向量缓存
  const model = embeddingId()
  const cached = new Map(
    (await db.select<{ node_id: string; model: string; text: string; vec: string }>('SELECT node_id, model, text, vec FROM concept_vectors')).map((c) => [c.node_id, c]),
  )
  const textOf = (n: (typeof rows)[number]) => `${n.name}：${n.summary}`.slice(0, 200)
  const missing = nodes.filter((n) => {
    const c = cached.get(n.id)
    return !c || c.model !== model || c.text !== textOf(n)
  })
  if (missing.length) {
    const vecs = await embed(missing.map(textOf), { signal, onProgress: (d) => onProgress(`概念向量化 ${d}/${missing.length}`) })
    for (let i = 0; i < missing.length; i++) {
      const n = missing[i]!
      const vec = encodeVec(vecs[i]!)
      await db.execute(
        'INSERT INTO concept_vectors (node_id, book_id, model, text, vec) VALUES (?,?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET model=excluded.model, text=excluded.text, vec=excluded.vec, book_id=excluded.book_id',
        [n.id, n.book_id, model, textOf(n), vec],
      )
      cached.set(n.id, { node_id: n.id, model, text: textOf(n), vec })
    }
  }

  const items: AlignItem[] = nodes.map((n) => ({ id: n.id, book: n.book_id, key: normalizeName(n.name), vec: normalize(decodeVec(cached.get(n.id)!.vec)) }))
  const links = await alignConcepts(items, threshold, MAX_LINKS, async (d, t) => {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError')
    onProgress(`对齐中 ${d}/${t} 本`)
    await new Promise((r) => setTimeout(r, 0))
  })

  onProgress('写入…')
  await db.execute('DELETE FROM cross_links')
  for (const l of links)
    await db.execute('INSERT INTO cross_links (a_node, a_book, b_node, b_book, score, method) VALUES (?,?,?,?,?,?)', [l.a, l.aBook, l.b, l.bBook, l.score, l.method])
  const meta: CrossMeta = { built_at: Date.now(), links: links.length, threshold, books: perBook.size, concepts: nodes.length }
  await setSetting('cross.meta', meta)
  return meta
}
