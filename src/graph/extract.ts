/**
 * 图谱生成流水线（全量重建）：
 *   正文 → 小块（与 RAG 同一分块器）→ 抽取窗口 → 模型结构化抽取（JSON，并发 3）
 *   → 合并去重 → 原文出现位置 → 共现边 → 剪枝 → 入库（保留手动节点）
 */
import { call, guardPrivacy } from '@/ai/gateway'
import { loadPrivacy, passagesOf, stripPrivateParas } from '@/privacy/privacy'
import { extractJson } from '@/ai/json'
import { chunkBook, type SourceChapter } from '@/ai/rag/chunker'
import { cooccurEdges, findMentions, mergeExtractions, pruneGraph, windowChunks } from './build'
import { loadGraph, saveGraph } from './store'
import type { Extraction } from './types'

function extractPrompt(title: string, text: string) {
  return [
    {
      role: 'system' as const,
      content: '你是知识图谱抽取器。只输出一个 JSON 对象，不要任何解释。名称使用原文中的写法，简短（概念/人物 ≤12 字，论点 ≤30 字）。',
    },
    {
      role: 'user' as const,
      content: `从《${title}》的下列片段中抽取：
{
  "entities": [{"name": "", "type": "concept|person|claim", "aliases": ["原文中的其他称呼"], "summary": "一句话说明它在本书中的含义", "topic": "所属主题（2-6 字）"}],
  "relations": [{"source": "实体名", "target": "实体名", "kind": "cause|oppose|cite", "evidence": "≤30 字依据"}],
  "quotes": [{"text": "值得摘录的原文句子（逐字照抄）", "about": "它所支撑的实体名"}]
}
要求：只收本书真正重要的条目（每段最多 12 个实体、8 条关系、2 条引文）；cause=因果/导致，oppose=对立/否定，cite=引用/援引。

"""
${text}
"""`,
    },
  ]
}

/** 简单并发池 */
async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        if (signal.aborted) throw new DOMException('aborted', 'AbortError')
        const i = next++
        out[i] = await fn(items[i]!, i)
      }
    }),
  )
  return out
}

export interface BuildProgress {
  stage: string
  done?: number
  total?: number
}

export async function buildBookGraph(
  bookId: string,
  title: string,
  extract: (signal: AbortSignal) => Promise<SourceChapter[]>,
  onProgress: (p: BuildProgress) => void,
  signal: AbortSignal,
): Promise<{ nodes: number; edges: number; provider: string; failed: number }> {
  await loadPrivacy()
  guardPrivacy(bookId)
  onProgress({ stage: '提取正文' })
  const chunks = chunkBook(stripPrivateParas(await extract(signal), passagesOf(bookId).map((p) => p.text)))
  if (!chunks.length) throw new Error('没有可抽取的正文')
  const windows = windowChunks(chunks)
  let done = 0
  let failed = 0
  let provider = ''
  onProgress({ stage: '模型抽取', done: 0, total: windows.length })
  const results = await pool(
    windows,
    3,
    async (w) => {
      try {
        const r = await call(undefined, extractPrompt(title, w.text), { bookId, signal, json: true, temperature: 0.1 })
        provider = r.label
        return extractJson<Extraction>(r.text) ?? ((failed++, {}) as Extraction)
      } catch (e) {
        if (signal.aborted) throw e
        // 单个窗口失败不影响整体；全部失败才报错
        if (++failed === windows.length) throw e
        return {}
      } finally {
        onProgress({ stage: '模型抽取', done: ++done, total: windows.length })
      }
    },
    signal,
  )

  onProgress({ stage: '建图' })
  const merged = mergeExtractions(bookId, results)
  const old = await loadGraph(bookId)
  const oldManual = new Set(old.nodes.filter((n) => n.manual).map((n) => n.id))
  for (const n of merged.nodes) if (oldManual.has(n.id)) n.manual = true
  const manual = old.nodes.filter((n) => n.manual && !merged.nodes.some((m) => m.id === n.id))
  const nodes = [...merged.nodes, ...manual]
  const mentions = [...findMentions(nodes, chunks), ...old.mentions.filter((m) => m.manual)]
  const graph = pruneGraph({ nodes, edges: [...merged.edges, ...cooccurEdges(mentions)], mentions })
  await saveGraph(bookId, graph, provider)
  return { nodes: graph.nodes.length, edges: graph.edges.length, provider, failed }
}
