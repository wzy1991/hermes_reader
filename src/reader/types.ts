/**
 * 阅读引擎（EPUB / 流式）与阅读器外壳之间的统一契约。
 * 外壳只负责侧栏、搜索、菜单、标注数据；引擎负责渲染与定位。
 */
import type { HighlightColor, HighlightRow } from '@/db/annotations'
import type { LayoutPrefs } from './layoutPrefs'
import type { SourceChapter } from '@/ai/rag/chunker'

export interface TocItem {
  label: string
  /** 跳转目标：EPUB 为 href；流式文档为 "flow:<offset>" */
  target: string
  depth: number
}

export interface SearchHit {
  /** 跳转目标：EPUB 为 CFI 范围；流式为 "flow:<start>-<end>" */
  target: string
  chapter: string
  excerpt: string
}

export interface SelectionInfo {
  /** 可直接存入 highlights.cfi 的范围 */
  range: string
  text: string
  /** 视口坐标（菜单定位用） */
  x: number
  y: number
  /** 来源：选区结束 or 右键 */
  via: 'select' | 'contextmenu'
}

export interface Relocation {
  /** 可存入 books.last_read_cfi 的位置 */
  pos: string
  progress: number
  chapter: string
  /** 当前目录条目的 target，避免重名标题造成误选 */
  chapterTarget?: string
}

export interface ReaderHandle {
  /** Synchronous snapshot before mode changes; includes input not yet reported by a throttled scroll handler. */
  getPosition?(): string | null
  goTo(target: string): void
  next(): void
  prev(): void
  search(q: string, signal: AbortSignal): Promise<SearchHit[]>
  clearSelection(): void
  /** 全书正文（按章 → 段，带跳转目标），供 RAG 建索引 */
  extractChapters(signal: AbortSignal): Promise<SourceChapter[]>
  /** 当前所在章节的标题与纯文本，供"要点 + 遗留疑问"卡片 */
  currentChapter(): Promise<{ title: string; text: string } | null>
  /** ↑/↓：滚动模式下滚动几行，翻页模式下翻一页 */
  scrollLines(dir: 1 | -1): void
}

export interface EngineProps {
  bookId: string
  filePath: string
  initialPos: string | null
  /** 位置索引生成前保留上次进度 */
  initialProgress?: number
  prefs: LayoutPrefs
  highlights: HighlightRow[]
  /** 正在闪烁提示的范围（搜索命中跳转后） */
  flash: string | null
  /** iframe 内用户操作转发给阅读计时器 */
  onActivity?(): void
  onToc(items: TocItem[]): void
  onRelocate(r: Relocation): void
  onSelect(s: SelectionInfo | null): void
  onHighlightClick(h: HighlightRow, x: number, y: number): void
  onCenterTap(): void
  onKey(e: KeyboardEvent): void
  /** 滚动方向（可选）：比 onRelocate 及时，供工具条自动收起使用；按位置刻度更新的引擎可以不实现 */
  onScrollDir?(dir: 'down' | 'up'): void
}

export const HIGHLIGHT_COLORS: Record<HighlightColor, { label: string; fill: string }> = {
  yellow: { label: '琥珀', fill: '#e8b94a' },
  green: { label: '苔绿', fill: '#8fb573' },
  blue: { label: '靛青', fill: '#6f9fc9' },
  pink: { label: '藕荷', fill: '#d48aa6' },
  seal: { label: '朱砂', fill: '#d0634a' },
}
