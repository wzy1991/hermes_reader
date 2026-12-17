/**
 * 单书概念图谱视图（一级全屏页）。
 * - Cytoscape 力导向布局；节点颜色 = 类型，大小 = 权重；语义边（因果/对立/引用）着色带箭头，共现边细灰
 * - 左栏筛选：类型 / 关系 / 主题 / 搜索；右栏节点详情：原文出现位置（可跳回）、相关高亮、"问 AI"
 * - 导出 PNG / JSON / Mermaid；"重新生成本书图谱"全量重建
 * - 跨书层：打开后以半透明虚线节点显示其他书中的对齐概念，橙色虚线边连接（x: 前缀 id）
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import cytoscape, { type Core } from 'cytoscape'
import { useDismissable } from '@/lib/useDismissable'
import type { HighlightRow } from '@/db/annotations'
import type { SourceChapter } from '@/ai/rag/chunker'
import { friendly } from '@/ai/errors'
import { buildBookGraph, type BuildProgress } from './extract'
import { getGraphMeta, loadGraph, type GraphMeta } from './store'
import { saveExport, toJson, toMermaid } from './export'
import { peersForBook, type CrossPeer } from '@/cross/queries'
import { getCrossMeta, rebuildCrossLinks, type CrossMeta } from '@/cross/align'
import { EDGE_KINDS, NODE_TYPES, type BookGraph, type EdgeKind, type GraphNode, type NodeType } from './types'

interface Props {
  bookId: string
  title: string
  highlights: HighlightRow[]
  extract: (signal: AbortSignal) => Promise<SourceChapter[]>
  onJump: (target: string) => void
  onAsk: (node: GraphNode) => void
  onOpenBook: (bookId: string, target?: string) => void
  onClose: () => void
}

const ALL_TYPES = Object.keys(NODE_TYPES) as NodeType[]
const ALL_KINDS = Object.keys(EDGE_KINDS) as EdgeKind[]
const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)

export default function GraphView({ bookId, title, highlights, extract, onJump, onAsk, onOpenBook, onClose }: Props) {
  const [graph, setGraph] = useState<BookGraph | null>(null)
  const [meta, setMeta] = useState<GraphMeta | null>(null)
  const [progress, setProgress] = useState<BuildProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [types, setTypes] = useState<Set<NodeType>>(new Set(ALL_TYPES))
  const [kinds, setKinds] = useState<Set<EdgeKind>>(new Set(ALL_KINDS))
  const [topics, setTopics] = useState<Set<string>>(new Set()) // 空 = 全部
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const exportWrap = useRef<HTMLDivElement>(null)
  useDismissable({
    open: exportOpen,
    onClose: () => setExportOpen(false),
    ref: exportWrap,
  })
  const [cross, setCross] = useState(true)
  const [peers, setPeers] = useState<CrossPeer[]>([])
  const [crossMeta, setCrossMeta] = useState<CrossMeta | null>(null)
  const [crossBusy, setCrossBusy] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const cy = useRef<Core | null>(null)
  const abort = useRef<AbortController>(undefined)

  const flashToast = (t: string) => (setToast(t), setTimeout(() => setToast(null), 2600))

  const reload = async () => {
    const [g, m, p, cm] = await Promise.all([loadGraph(bookId), getGraphMeta(bookId), peersForBook(bookId), getCrossMeta()])
    setGraph(g)
    setMeta(m)
    setPeers(p)
    setCrossMeta(cm ?? null)
  }
  useEffect(() => {
    void reload()
    return () => abort.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId])

  // 跨书外部节点：同一外部概念只建一个节点，可能连到本书多个概念
  const ghosts = useMemo(() => {
    if (!cross || !graph) return []
    const own = new Set(graph.nodes.map((n) => n.id))
    const seen = new Set<string>()
    return peers
      .filter((p) => own.has(p.node))
      .map((p) => {
        const id = `x:${p.peer}`
        const first = !seen.has(id)
        seen.add(id)
        return { ...p, id, first }
      })
  }, [cross, graph, peers])

  const rebuildCross = async () => {
    abort.current = new AbortController()
    setCrossBusy('准备…')
    try {
      const m = await rebuildCrossLinks((msg) => setCrossBusy(msg), abort.current.signal)
      flashToast(`跨书关联已重建：${m.links} 条`)
      await reload()
    } catch (e) {
      flashToast(`跨书关联失败：${friendly(e)}`)
    } finally {
      setCrossBusy(null)
    }
  }

  // Esc 关闭（详情 → 导出菜单 → 页面）
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as HTMLElement)?.tagName === 'INPUT') return
      e.stopImmediatePropagation()
      if (exportOpen) setExportOpen(false)
      else if (selected) setSelected(null)
      else if (!progress) onClose()
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [exportOpen, selected, progress, onClose])

  const fitGraph = () => {
    if (!cy.current) return
    cy.current.resize()
    cy.current.fit(undefined, 40)
  }

  const relayoutGraph = () => {
    if (!cy.current) return
    cy.current.resize()
    cy.current.layout({
      name: 'cose',
      animate: true,
      animationDuration: 600,
      randomize: false,
      nodeRepulsion: () => 9000,
      idealEdgeLength: () => 90,
      gravity: 0.25,
      numIter: 1000,
      padding: 40,
      stop: () => {
        cy.current?.resize()
        cy.current?.fit(undefined, 40)
      },
    } as cytoscape.LayoutOptions).run()
  }

  // 监听画布容器尺寸变化（侧栏展开/收起、窗口缩放、详情面板显隐）
  useEffect(() => {
    if (!box.current) return
    let hadSize = false
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          if (cy.current) {
            cy.current.resize()
            if (!hadSize) {
              hadSize = true
              cy.current.fit(undefined, 40)
            }
          }
        }
      }
    })
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])

  const generate = async () => {
    const ac = (abort.current = new AbortController())
    setError(null)
    setSelected(null)
    try {
      const r = await buildBookGraph(bookId, title, extract, setProgress, ac.signal)
      setProgress(null)
      await reload()
      flashToast(`已生成 ${r.nodes} 个节点、${r.edges} 条边${r.failed ? `（${r.failed} 段抽取失败已跳过）` : ''}`)
      requestAnimationFrame(() => {
        fitGraph()
      })
    } catch (e) {
      if (!ac.signal.aborted) setError(friendly(e))
    } finally {
      setProgress(null)
    }
  }

  const allTopics = useMemo(() => {
    const c = new Map<string, number>()
    for (const n of graph?.nodes ?? []) if (n.topic) c.set(n.topic, (c.get(n.topic) ?? 0) + 1)
    return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18)
  }, [graph, ghosts])

  // ---- 创建 Cytoscape（图数据变化时重建） ----
  useEffect(() => {
    if (!box.current || !graph?.nodes.length) return
    const ws = graph.nodes.map((n) => n.weight).filter(Number.isFinite)
    const lo = ws.length ? Math.min(...ws) : 1
    const hi = ws.length ? Math.max(lo + 0.01, ...ws) : 10

    const ownNodeIds = new Set(graph.nodes.map((n) => n.id))
    const ghostNodes = ghosts.filter((p) => p.first).map((p) => ({
      data: {
        id: p.id,
        label: `${p.peerName.slice(0, 12)} · 《${p.peerTitle.slice(0, 8)}》`,
        type: 'ghost',
        weight: lo,
        color: '#9a6410',
      },
    }))
    const ghostIds = new Set(ghosts.map((g) => g.id))
    const allNodeIds = new Set([...ownNodeIds, ...ghostIds])

    // 过滤掉端点不存在的边，避免 Cytoscape 抛错崩溃
    const validEdges = graph.edges
      .filter((e) => ownNodeIds.has(e.source) && ownNodeIds.has(e.target))
      .map((e, i) => ({
        data: {
          id: `e${i}`,
          source: e.source,
          target: e.target,
          kind: e.kind,
          weight: e.weight,
          color: EDGE_KINDS[e.kind]?.color ?? '#8593a6',
        },
      }))

    const validCrossEdges = ghosts
      .filter((p) => ownNodeIds.has(p.node) && allNodeIds.has(p.id))
      .map((p, i) => ({
        data: {
          id: `x${i}`,
          source: p.node,
          target: p.id,
          kind: 'cross',
          weight: 2,
          color: '#9a6410',
        },
      }))

    const elements = [
      ...graph.nodes.map((n) => ({
        data: {
          id: n.id,
          label: n.name.length > 18 ? `${n.name.slice(0, 18)}…` : n.name,
          type: n.type,
          weight: n.weight,
          color: NODE_TYPES[n.type]?.color ?? '#2b6585',
        },
      })),
      ...ghostNodes,
      ...validEdges,
      ...validCrossEdges,
    ]

    const c = cytoscape({
      container: box.current,
      elements,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': 'data(color)',
            'background-opacity': 0.9,
            width: `mapData(weight, ${lo}, ${hi}, 14, 56)`,
            height: `mapData(weight, ${lo}, ${hi}, 14, 56)`,
            label: 'data(label)',
            color: '#16202c',
            'font-size': `mapData(weight, ${lo}, ${hi}, 10, 16)`,
            'font-family': 'Noto Sans SC, sans-serif',
            'text-valign': 'bottom',
            'text-margin-y': 6,
            'text-outline-color': '#ffffff',
            'text-outline-width': 3,
            'border-width': 2,
            'border-color': '#ffffff',
            'overlay-opacity': 0,
            'transition-property': 'opacity, border-color, border-width',
            'transition-duration': 0.2,
          },
        },
        { selector: 'node[type = "claim"]', style: { shape: 'round-diamond' } },
        { selector: 'node[type = "quote"]', style: { shape: 'round-tag', 'font-style': 'italic' } },
        { selector: 'node[type = "person"]', style: { shape: 'ellipse', 'border-color': '#7a4fb8', 'border-opacity': 0.5 } },
        {
          selector: 'edge',
          style: {
            width: `mapData(weight, 1, 8, 1, 4)`,
            'line-color': 'data(color)',
            'curve-style': 'bezier',
            opacity: 0.85,
            'target-arrow-shape': 'triangle',
            'target-arrow-color': 'data(color)',
            'arrow-scale': 0.8,
          },
        },
        { selector: 'edge[kind = "cooccur"]', style: { 'target-arrow-shape': 'none', opacity: 0.55, width: `mapData(weight, 2, 12, 0.6, 2.2)` } },
        { selector: 'edge[kind = "oppose"]', style: { 'line-style': 'dashed' } },
        { selector: 'node[type = "ghost"]', style: { 'background-opacity': 0.12, 'border-color': '#9a6410', 'border-style': 'dashed', 'border-width': 1.5, color: '#9a6410', 'font-size': 10, width: 18, height: 18 } },
        { selector: 'edge[kind = "cross"]', style: { 'line-style': 'dashed', 'line-dash-pattern': [5, 4], 'target-arrow-shape': 'none', opacity: 0.75, width: 1.4 } },
        { selector: '.faded', style: { opacity: 0.08 } },
        { selector: 'node.focus', style: { 'border-color': '#16202c', 'border-width': 3 } },
        { selector: 'node.match', style: { 'border-color': '#16202c', 'border-width': 3 } },
        { selector: '.hidden', style: { display: 'none' } },
      ],
      layout: {
        name: 'cose',
        animate: false,
        randomize: true,
        nodeRepulsion: () => 9000,
        idealEdgeLength: () => 90,
        gravity: 0.25,
        numIter: 1000,
        padding: 40,
      } as cytoscape.LayoutOptions,
      wheelSensitivity: 0.25,
      minZoom: 0.05,
      maxZoom: 3,
    })
    c.on('tap', 'node', (e) => setSelected(e.target.id()))
    c.on('tap', (e) => e.target === c && setSelected(null))
    cy.current = c

    c.resize()
    c.fit(undefined, 40)

    const timer = setTimeout(() => {
      if (cy.current === c) {
        c.resize()
        c.fit(undefined, 40)
      }
    }, 120)

    const raf = requestAnimationFrame(() => {
      if (cy.current === c) {
        c.resize()
        c.fit(undefined, 40)
      }
    })

    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(raf)
      c.destroy()
      cy.current = null
    }
  }, [graph, ghosts])

  // ---- 筛选 ----
  useEffect(() => {
    const c = cy.current
    if (!c || !graph) return
    const byId = new Map(graph.nodes.map((n) => [n.id, n]))
    const needle = q.trim().toLowerCase()
    c.batch(() => {
      c.nodes().forEach((el) => {
        const n = byId.get(el.id())
        if (!n) return // 跨书外部节点不参与类型筛选
        const ok = types.has(n.type) && (!topics.size || topics.has(n.topic))
        el.toggleClass('hidden', !ok)
        el.toggleClass('match', !!needle && ok && [n.name, ...n.aliases].some((s) => s.toLowerCase().includes(needle)))
      })
      c.edges().forEach((el) => void el.toggleClass('hidden', (el.data('kind') !== 'cross' && !kinds.has(el.data('kind'))) || el.source().hasClass('hidden') || el.target().hasClass('hidden')))
    })
  }, [graph, types, kinds, topics, q])

  // ---- 选中：突出邻域 ----
  useEffect(() => {
    const c = cy.current
    if (!c) return
    c.batch(() => {
      c.elements().removeClass('faded focus')
      if (!selected) return
      const n = c.getElementById(selected)
      if (n.empty()) return
      const hood = n.closedNeighborhood()
      c.elements().not(hood).addClass('faded')
      n.addClass('focus')
    })
    if (selected) c.animate({ center: { eles: c.getElementById(selected) }, duration: 260 })
  }, [selected])

  const focusSearch = () => {
    const c = cy.current
    const m = c?.nodes('.match')
    if (c && m?.nonempty()) c.animate({ fit: { eles: m, padding: 120 }, duration: 300 })
  }

  const node = graph?.nodes.find((n) => n.id === selected) ?? null
  const ghost = selected?.startsWith('x:') ? ghosts.filter((g) => g.id === selected) : []
  const crossOf = useMemo(() => (node ? peers.filter((p) => p.node === node.id) : []), [node, peers])
  const nodeMentions = useMemo(() => (node ? graph!.mentions.filter((m) => m.nodeId === node.id) : []), [node, graph])
  const neighbors = useMemo(() => {
    if (!node || !graph) return []
    return graph.edges
      .filter((e) => e.source === node.id || e.target === node.id)
      .map((e) => ({ e, other: graph.nodes.find((n) => n.id === (e.source === node.id ? e.target : e.source))!, out: e.source === node.id }))
      .filter((x) => x.other)
      .sort((a, b) => Number(a.e.kind === 'cooccur') - Number(b.e.kind === 'cooccur') || b.e.weight - a.e.weight)
      .slice(0, 16)
  }, [node, graph])
  const relatedHl = useMemo(() => {
    if (!node) return []
    const keys = [node.name, ...node.aliases].map((s) => s.replace(/…$/, '')).filter((s) => s.length >= 2)
    return highlights.filter((h) => keys.some((k) => h.text.includes(k) || (h.note ?? '').includes(k)))
  }, [node, highlights])

  const counts = useMemo(() => {
    const c = {} as Record<NodeType, number>
    for (const t of ALL_TYPES) c[t] = 0
    for (const n of graph?.nodes ?? []) c[n.type]++
    return c
  }, [graph])

  const visibleGraph = (): BookGraph => {
    const g = graph!
    const keep = new Set(g.nodes.filter((n) => types.has(n.type) && (!topics.size || topics.has(n.topic))).map((n) => n.id))
    return {
      nodes: g.nodes.filter((n) => keep.has(n.id)),
      edges: g.edges.filter((e) => kinds.has(e.kind) && keep.has(e.source) && keep.has(e.target)),
      mentions: g.mentions.filter((m) => keep.has(m.nodeId)),
    }
  }
  const doExport = async (kind: 'png' | 'json' | 'mermaid' | 'mermaid-copy') => {
    setExportOpen(false)
    const base = `${fileSafe(title)}-图谱`
    try {
      if (kind === 'png') {
        const blob = cy.current!.png({ full: true, scale: 2, bg: '#f5f6f8', output: 'blob' }) as unknown as Blob
        flashToast(await saveExport(`${base}.png`, blob, 'image/png'))
      } else if (kind === 'json') {
        flashToast(await saveExport(`${base}.json`, toJson(visibleGraph(), { book: title, exportedAt: new Date().toISOString() }), 'application/json'))
      } else {
        const md = '```mermaid\n' + toMermaid(visibleGraph(), title) + '\n```\n'
        if (kind === 'mermaid-copy') {
          await navigator.clipboard.writeText(md)
          flashToast('Mermaid 已复制，可直接粘贴进 Obsidian / Notion')
        } else flashToast(await saveExport(`${base}.md`, `# ${title} · 概念图谱\n\n${md}`))
      }
    } catch (e) {
      flashToast(`导出失败：${friendly(e)}`)
    }
  }

  const toggle = <T,>(set: Set<T>, v: T, setter: (s: Set<T>) => void) => {
    const n = new Set(set)
    if (n.has(v)) n.delete(v)
    else n.add(v)
    setter(n)
  }

  const hasGraph = !!graph?.nodes.length
  const pct = progress?.total ? Math.round(((progress.done ?? 0) / progress.total) * 100) : null

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas text-ink" role="dialog" aria-label="概念图谱">
      {/* 顶栏 */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface/80 px-4 backdrop-blur-xl">
        <button onClick={onClose} disabled={!!progress} className="rounded-lg px-2.5 py-1.5 text-sm text-ink-2 transition hover:bg-muted hover:text-ink disabled:opacity-40">← 返回阅读</button>
        <div className="h-5 w-px bg-line" />
        <div className="min-w-0">
          <div className="font-mono text-[10px] tracking-[0.2em] text-accent">CONCEPT GRAPH</div>
          <div className="truncate text-sm font-semibold">《{title}》</div>
        </div>
        {meta && (
          <div className="ml-2 hidden items-center gap-2 font-mono text-[11px] text-ink-3 md:flex">
            <span className="rounded-full bg-muted px-2.5 py-0.5"><b className="text-ink">{meta.node_count}</b> 个概念</span>
            <span className="rounded-full bg-muted px-2.5 py-0.5"><b className="text-ink">{meta.edge_count}</b> 条关系</span>
            <span className="rounded-full bg-muted px-2.5 py-0.5">{meta.provider}</span>
            <span className="px-1">{new Date(meta.built_at).toLocaleString()}</span>
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {hasGraph && (
            <>
              <div className="flex rounded-lg border border-line bg-muted p-0.5 text-xs">
                <button onClick={fitGraph} className="rounded-md px-3 py-1 text-ink-2 transition hover:bg-surface hover:text-ink">适应窗口</button>
                <button onClick={relayoutGraph} className="rounded-md px-3 py-1 text-ink-2 transition hover:bg-surface hover:text-ink">重新布局</button>
              </div>
              <div ref={exportWrap} className="relative">
                <button onClick={() => setExportOpen((v) => !v)} className="rounded-lg border border-line px-3 py-1.5 text-xs text-ink-2 hover:text-ink">导出 ▾</button>
                {exportOpen && (
                  <div className="glass absolute top-full right-0 z-10 mt-2 w-56 overflow-hidden py-1 text-sm">
                    {[
                      ['mermaid-copy', '复制 Mermaid', '粘贴进 Obsidian / Notion'],
                      ['mermaid', 'Mermaid (.md)', '含 ```mermaid 代码块'],
                      ['png', 'PNG 图片', '2x 高清，全图'],
                      ['json', 'JSON', '节点 / 边 / 出现位置'],
                    ].map(([k, l, d]) => (
                      <button key={k} onClick={() => void doExport(k as never)} className="block w-full px-4 py-2 text-left hover:bg-muted">
                        <div>{l}</div>
                        <div className="text-[11px] text-ink-3">{d}</div>
                      </button>
                    ))}
                    <div className="border-t border-line px-4 py-1.5 text-[10.5px] text-ink-3">导出当前筛选结果</div>
                  </div>
                )}
              </div>
            </>
          )}
          <button onClick={generate} disabled={!!progress} className="btn-primary rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50">
            {hasGraph ? '重新生成本书图谱' : '生成图谱'}
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {/* 左栏：筛选 */}
        {hasGraph && (
          <aside className="w-60 shrink-0 overflow-y-auto border-r border-line bg-surface/60 p-4">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && focusSearch()}
              placeholder="查找节点（Enter 定位）"
              className="mb-5 w-full rounded-lg border border-line bg-canvas/70 px-3 py-2 text-xs outline-none placeholder:text-ink-3 focus:border-accent/50"
            />
            <div className="mb-2 font-mono text-[10px] tracking-[0.16em] text-ink-3">类型</div>
            <div className="mb-5 space-y-1">
              {ALL_TYPES.map((t) => (
                <button key={t} onClick={() => toggle(types, t, setTypes)} className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] transition hover:bg-muted ${types.has(t) ? '' : 'opacity-35'}`}>
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: NODE_TYPES[t].color, boxShadow: `0 0 10px ${NODE_TYPES[t].color}` }} />
                  {NODE_TYPES[t].label}
                  <span className="ml-auto font-mono text-[11px] text-ink-3">{counts[t]}</span>
                </button>
              ))}
            </div>
            <div className="mb-2 font-mono text-[10px] tracking-[0.16em] text-ink-3">跨书</div>
            <div className="mb-5 space-y-2">
              <button onClick={() => setCross((v) => !v)} className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] transition hover:bg-muted ${cross ? '' : 'opacity-35'}`}>
                <span className="h-0 w-5 border-t-2 border-dashed border-amber" />
                其他书中的同类概念
                <span className="ml-auto font-mono text-[11px] text-ink-3">{new Set(peers.map((p) => p.peer)).size}</span>
              </button>
              <button onClick={rebuildCross} disabled={!!crossBusy || !!progress} className="w-full rounded-md border border-amber/30 px-2 py-1.5 text-[12px] text-amber transition hover:border-amber/70 disabled:opacity-60">
                {crossBusy ?? '重建全库跨书关联'}
              </button>
              <div className="px-1 text-[10.5px] leading-relaxed text-ink-3">
                {crossMeta ? `上次：${crossMeta.books} 本 · ${crossMeta.links} 条 · ${new Date(crossMeta.built_at).toLocaleDateString()}` : '需至少两本书已生成图谱'}
              </div>
            </div>
            <div className="mb-2 font-mono text-[10px] tracking-[0.16em] text-ink-3">关系</div>
            <div className="mb-5 space-y-1">
              {ALL_KINDS.map((k) => (
                <button key={k} onClick={() => toggle(kinds, k, setKinds)} className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] transition hover:bg-muted ${kinds.has(k) ? '' : 'opacity-35'}`}>
                  <span className={`h-0 w-5 border-t-2 ${k === 'oppose' ? 'border-dashed' : ''}`} style={{ borderColor: k === 'cooccur' ? '#8593a6' : EDGE_KINDS[k].color }} />
                  {EDGE_KINDS[k].label}
                </button>
              ))}
            </div>
            {allTopics.length > 0 && (
              <>
                <div className="mb-2 flex items-center font-mono text-[10px] tracking-[0.16em] text-ink-3">
                  主题
                  {topics.size > 0 && <button onClick={() => setTopics(new Set())} className="ml-auto text-accent normal-case tracking-normal">清除</button>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {allTopics.map(([t, n]) => (
                    <button key={t} onClick={() => toggle(topics, t, setTopics)} className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition ${topics.has(t) ? 'border-accent/60 bg-accent/10 text-accent' : 'border-line text-ink-2 hover:text-ink'}`}>
                      {t} <span className="font-mono text-[10px] opacity-60">{n}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </aside>
        )}

        {/* 画布 */}
        <main className="relative h-full min-w-0 flex-1 overflow-hidden bg-canvas">
          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgb(22_32_44/0.045)_1px,transparent_1px),linear-gradient(90deg,rgb(22_32_44/0.045)_1px,transparent_1px)] bg-[size:48px_48px]" />
          <div
            ref={box}
            className="absolute inset-0 h-full w-full"
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', height: '100%' }}
          />

          {(!hasGraph || progress || error) && (
            <div className="absolute inset-0 grid place-items-center p-8">
              <div className="glass w-[460px] max-w-full p-7 text-center">
                {progress ? (
                  <>
                    <div className="font-mono text-[10px] tracking-[0.2em] text-accent">BUILDING</div>
                    <div className="mt-2 text-lg font-semibold">{progress.stage}{progress.total ? ` ${progress.done}/${progress.total}` : '…'}</div>
                    <div className="mt-5 h-1 overflow-hidden rounded-full bg-muted">
                      <div className={`h-full bg-gradient-to-r from-accent to-accent transition-[width] ${pct === null ? 'w-1/3 animate-pulse' : ''}`} style={pct === null ? undefined : { width: `${pct}%` }} />
                    </div>
                    <button onClick={() => abort.current?.abort()} className="mt-5 text-xs text-ink-3 hover:text-ink">取消</button>
                  </>
                ) : error ? (
                  <>
                    <div className="text-sm text-danger">{error}</div>
                    <button onClick={generate} className="btn-primary mt-5 rounded-lg px-4 py-2 text-sm font-semibold">重试</button>
                    {hasGraph && <button onClick={() => setError(null)} className="mt-5 ml-3 text-sm text-ink-2">查看旧图谱</button>}
                  </>
                ) : (
                  <>
                    <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-accent/20 to-accent/20 text-2xl ring-1 ring-accent/30">◎</div>
                    <div className="text-lg font-semibold">为这本书生成概念图谱</div>
                    <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
                      全文切块后由当前 AI 供应商抽取概念、人物、论点与引文，再按共现 / 因果 / 对立 / 引用连边。一本书约需几十次调用，几分钟完成。
                    </p>
                    <button onClick={generate} className="btn-primary mt-6 rounded-lg px-5 py-2.5 text-sm font-semibold">生成图谱</button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* 图例 */}
          {/* 图例：节点颜色表示类型，线的样式表示关系；常驻显示，不必猜 */}
          {hasGraph && !progress && (
            <div className="pointer-events-none absolute bottom-4 left-4 max-w-[70%] rounded-xl border border-line bg-surface/90 px-3.5 py-2.5 text-[11px] text-ink-2 shadow-sm backdrop-blur">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {ALL_TYPES.map((t) => (
                  <span key={t} className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ background: NODE_TYPES[t].color }} />
                    {NODE_TYPES[t].label}
                  </span>
                ))}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {ALL_KINDS.map((k) => (
                  <span key={k} className="flex items-center gap-1.5">
                    <span
                      className={`h-0 w-4 border-t-2 ${k === 'oppose' ? 'border-dashed' : ''}`}
                      style={{ borderColor: k === 'cooccur' ? '#8593a6' : EDGE_KINDS[k].color }}
                    />
                    {EDGE_KINDS[k].label}
                  </span>
                ))}
              </div>
              <div className="mt-1.5 font-mono text-[10px] text-ink-3">滚轮缩放 · 拖动平移 · 点击节点查看</div>
            </div>
          )}
        </main>

        {/* 右栏：跨书外部节点 */}
        {ghost.length > 0 && (
          <aside className="w-[360px] shrink-0 overflow-y-auto border-l border-line bg-surface/85 p-5 backdrop-blur-xl">
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-amber/15 px-2 py-0.5 font-mono text-[10px] text-amber">跨书 · {ghost[0].method === 'name' ? '同名' : `相似度 ${ghost[0].score.toFixed(2)}`}</span>
              <button onClick={() => setSelected(null)} aria-label="关闭详情" className="ml-auto text-ink-3 hover:text-ink">✕</button>
            </div>
            <h2 className="mt-3 text-xl font-semibold">{ghost[0].peerName}</h2>
            <div className="mt-1 text-[12px] text-ink-3">出自《{ghost[0].peerTitle}》</div>
            {ghost[0].peerSummary && <p className="mt-3 text-[13px] leading-relaxed text-ink/85">{ghost[0].peerSummary}</p>}
            <div className="mt-4 text-[12px] text-ink-2">对应本书：{ghost.map((g) => g.nodeName).join('、')}</div>
            <button onClick={() => onOpenBook(ghost[0].peerBook)} className="mt-5 w-full rounded-lg border border-amber/40 py-2 text-sm font-semibold text-amber hover:bg-amber/10">打开《{ghost[0].peerTitle}》 →</button>
          </aside>
        )}

        {/* 右栏：节点详情 */}
        {node && (
          <aside className="w-[360px] shrink-0 overflow-y-auto border-l border-line bg-surface/85 backdrop-blur-xl">
            <div className="border-b border-line p-5">
              <div className="flex items-center gap-2">
                <span className="rounded-full px-2 py-0.5 font-mono text-[10px]" style={{ background: `${NODE_TYPES[node.type].color}22`, color: NODE_TYPES[node.type].color }}>{NODE_TYPES[node.type].label}</span>
                {node.topic && <span className="text-[11px] text-ink-3">#{node.topic}</span>}
                <button onClick={() => setSelected(null)} aria-label="关闭详情" className="ml-auto text-ink-3 hover:text-ink">✕</button>
              </div>
              <h2 className={`mt-3 font-semibold leading-snug ${node.type === 'quote' ? 'text-[15px] italic' : 'text-xl'}`}>{node.type === 'quote' && node.summary ? `「${node.summary}」` : node.name}</h2>
              {node.aliases.length > 0 && <div className="mt-1.5 text-[12px] text-ink-3">又称：{node.aliases.slice(0, 6).join('、')}</div>}
              {node.summary && node.type !== 'quote' && <p className="mt-3 text-[13px] leading-relaxed text-ink/85">{node.summary}</p>}
              <button onClick={() => onAsk(node)} className="btn-primary mt-4 w-full rounded-lg py-2 text-sm font-semibold">问 AI 关于「{node.name.length > 10 ? `${node.name.slice(0, 10)}…` : node.name}」</button>
            </div>

            {crossOf.length > 0 && (
              <section className="border-b border-line p-5">
                <div className="mb-3 font-mono text-[10px] tracking-[0.16em] text-amber">其他书中 · {crossOf.length}</div>
                <ul className="space-y-1.5">
                  {crossOf.map((p) => (
                    <li key={p.peer}>
                      <button onClick={() => onOpenBook(p.peerBook)} className="w-full rounded-md border border-amber/20 p-2.5 text-left text-[12.5px] transition hover:border-amber/60">
                        <b className="text-ink">{p.peerName}</b> <span className="text-ink-3">· 《{p.peerTitle}》</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="border-b border-line p-5">
              <div className="mb-3 font-mono text-[10px] tracking-[0.16em] text-ink-3">原文出现 · {nodeMentions.length}</div>
              {nodeMentions.length === 0 && <div className="text-[12px] text-ink-3">未在原文中定位到字面出现。</div>}
              <ul className="space-y-1.5">
                {nodeMentions.map((m, i) => (
                  <li key={i}>
                    <button onClick={() => onJump(m.target)} className="w-full rounded-md border border-line p-2.5 text-left transition hover:border-accent/50">
                      <div className="truncate font-mono text-[10px] text-accent">{m.chapter}{m.manual ? ' · 手动' : ''}</div>
                      <div className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-ink-2">{m.snippet}</div>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            {relatedHl.length > 0 && (
              <section className="border-b border-line p-5">
                <div className="mb-3 font-mono text-[10px] tracking-[0.16em] text-ink-3">相关高亮 · {relatedHl.length}</div>
                <ul className="space-y-1.5">
                  {relatedHl.map((h) => (
                    <li key={h.id}>
                      <button onClick={() => onJump(h.cfi)} className="w-full rounded-md border-l-2 bg-canvas/40 p-2.5 text-left text-[12px] leading-relaxed text-ink-2 hover:text-ink" style={{ borderColor: '#e8b94a' }}>
                        <div className="line-clamp-2">{h.text}</div>
                        {h.note && <div className="mt-1 text-[11px] text-ink-3">✎ {h.note}</div>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {neighbors.length > 0 && (
              <section className="p-5">
                <div className="mb-3 font-mono text-[10px] tracking-[0.16em] text-ink-3">关联节点</div>
                <ul className="space-y-1">
                  {neighbors.map(({ e, other, out }, i) => (
                    <li key={i}>
                      <button onClick={() => setSelected(other.id)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-muted" title={e.evidence || undefined}>
                        <span className="w-10 shrink-0 font-mono text-[10px]" style={{ color: e.kind === 'cooccur' ? '#8593a6' : EDGE_KINDS[e.kind].color }}>{e.kind === 'cooccur' ? '共现' : `${out ? '→' : '←'}${EDGE_KINDS[e.kind].label}`}</span>
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: NODE_TYPES[other.type].color }} />
                        <span className="truncate">{other.name}</span>
                        <span className="ml-auto font-mono text-[10px] text-ink-3">{e.weight}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        )}
      </div>

      {toast && <div className="glass fixed bottom-8 left-1/2 z-50 -translate-x-1/2 px-4 py-2 text-sm">{toast}</div>}
    </div>
  )
}
