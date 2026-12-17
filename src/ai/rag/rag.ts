/**
 * RAG 流程：建索引（分块 → embedding → 入库）与检索（问题 embedding → top-k）。
 */
import { embed, embeddingId, guardPrivacy } from '../gateway'
import { chunkBook, type SourceChapter } from './chunker'
import { getIndexInfo, invalidateChunks, loadChunks, saveIndex, type StoredChunk } from './store'
import { topK } from './vector'
import { loadPrivacy, overlapsPassage, passagesOf, stripPrivateParas } from '@/privacy/privacy'

export type IndexState = 'none' | 'stale' | 'ready'

/** none：未建；stale：换了 embedding 模型需重建；ready：可用 */
export async function indexState(bookId: string): Promise<IndexState> {
  const info = await getIndexInfo(bookId)
  if (!info) return 'none'
  return info.embed_model === embeddingId() ? 'ready' : 'stale'
}

export async function buildIndex(
  bookId: string,
  extract: (signal: AbortSignal) => Promise<SourceChapter[]>,
  onProgress: (msg: string) => void,
  signal: AbortSignal,
): Promise<number> {
  await loadPrivacy()
  guardPrivacy(bookId)
  onProgress('提取正文…')
  const chunks = chunkBook(stripPrivateParas(await extract(signal), passagesOf(bookId).map((p) => p.text)))
  if (!chunks.length) throw new Error('没有可索引的正文')
  const vecs = await embed(
    chunks.map((c) => `${c.chapter}\n${c.text}`),
    { signal, bookId, onProgress: (d) => onProgress(`向量化 ${d}/${chunks.length}`) },
  )
  onProgress('写入本地向量库…')
  await saveIndex(bookId, embeddingId(), chunks, vecs)
  invalidateChunks(bookId)
  return chunks.length
}

export async function retrieve(bookId: string, question: string, k = 8, signal?: AbortSignal): Promise<StoredChunk[]> {
  const [all, [q]] = await Promise.all([loadChunks(bookId), embed([question], { signal, bookId }), loadPrivacy()])
  // 索引建好后才标记的隐私段落，在检索阶段剔除
  const priv = passagesOf(bookId).map((p) => p.text)
  const chunks = priv.length ? all.filter((c) => !overlapsPassage(c.text, priv)) : all
  // 命中块按书中顺序排列，便于模型理解上下文先后
  return topK(q!, chunks.map((c) => c.vec), k)
    .map((h) => chunks[h.index]!)
    .sort((a, b) => a.idx - b.idx)
}
