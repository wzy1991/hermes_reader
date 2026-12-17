/**
 * 单书概念图谱的数据模型。
 */
export type NodeType = 'concept' | 'person' | 'claim' | 'quote'
export type EdgeKind = 'cooccur' | 'cause' | 'oppose' | 'cite'

export interface GraphNode {
  id: string
  name: string
  type: NodeType
  aliases: string[]
  summary: string
  topic: string
  weight: number
  manual: boolean
}

export interface GraphEdge {
  source: string
  target: string
  kind: EdgeKind
  weight: number
  evidence: string
}

export interface Mention {
  nodeId: string
  chapter: string
  target: string
  snippet: string
  manual: boolean
}

export interface BookGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  mentions: Mention[]
}

export const NODE_TYPES: Record<NodeType, { label: string; color: string }> = {
  concept: { label: '概念', color: '#2b6585' },
  person: { label: '人物', color: '#7a4fb8' },
  claim: { label: '论点', color: '#b7791f' },
  quote: { label: '引文', color: '#b84a7a' },
}

export const EDGE_KINDS: Record<EdgeKind, { label: string; color: string }> = {
  cooccur: { label: '共现', color: '#8593a6' },
  cause: { label: '因果', color: '#2b6585' },
  oppose: { label: '对立', color: '#b03f2b' },
  cite: { label: '引用', color: '#b84a7a' },
}

/** 模型对一个窗口的抽取结果（JSON） */
export interface Extraction {
  entities?: { name?: string; type?: string; aliases?: string[]; summary?: string; topic?: string }[]
  relations?: { source?: string; target?: string; kind?: string; evidence?: string }[]
  quotes?: { text?: string; about?: string }[]
}
