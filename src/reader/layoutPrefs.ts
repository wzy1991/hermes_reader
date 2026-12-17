/**
 * 每本书独立的排版设置。序列化后存入 books.layout_prefs_json。
 * 解析时对未知/越界字段做校验与夹取，保证旧数据或手改数据不会让阅读器崩溃。
 */
export type ReaderTheme = 'day' | 'sepia' | 'night'
export type FontFamily = 'serif' | 'sans' | 'kai'
/** scroll：纵向连续滚动（滚轮跟随内容）；paged：整页翻页 */
export type ReadMode = 'scroll' | 'paged'

export interface LayoutPrefs {
  fontSize: number // px
  lineHeight: number // 倍数
  lineWidth: number // 滚动阅读时每行最多容纳的全角字数
  margin: number // 页边距 px
  fontFamily: FontFamily
  columns: 1 | 2 // 仅翻页模式生效
  theme: ReaderTheme
  readMode: ReadMode
}

export const DEFAULT_PREFS: LayoutPrefs = {
  fontSize: 18,
  lineHeight: 1.8,
  lineWidth: 38,
  margin: 48,
  fontFamily: 'serif',
  columns: 1,
  theme: 'day',
  readMode: 'scroll',
}

export const LIMITS = {
  fontSize: [12, 36],
  lineHeight: [1.2, 2.6],
  lineWidth: [24, 56],
  margin: [0, 160],
} as const

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v))
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/** 从数据库 JSON 解析排版设置；任何异常都回退默认值 */
export function parsePrefs(json: string | null | undefined): LayoutPrefs {
  let raw: Record<string, unknown> = {}
  try {
    const v = json ? JSON.parse(json) : {}
    if (v && typeof v === 'object') raw = v
  } catch {
    /* 损坏的 JSON → 默认值 */
  }
  const d = DEFAULT_PREFS
  return {
    fontSize: clamp(num(raw.fontSize, d.fontSize), LIMITS.fontSize),
    lineHeight: clamp(num(raw.lineHeight, d.lineHeight), LIMITS.lineHeight),
    lineWidth: clamp(Math.round(num(raw.lineWidth, d.lineWidth)), LIMITS.lineWidth),
    margin: clamp(num(raw.margin, d.margin), LIMITS.margin),
    fontFamily: (['serif', 'sans', 'kai'] as const).includes(raw.fontFamily as FontFamily) ? (raw.fontFamily as FontFamily) : d.fontFamily,
    columns: raw.columns === 2 ? 2 : 1,
    theme: (['day', 'sepia', 'night'] as const).includes(raw.theme as ReaderTheme) ? (raw.theme as ReaderTheme) : d.theme,
    readMode: raw.readMode === 'paged' ? 'paged' : 'scroll',
  }
}

export const serializePrefs = (p: LayoutPrefs): string => JSON.stringify(p)

/** 侧栏挤窄阅读区时缩小留白，尽量保留至少 24 个全角字的行宽。 */
export function readingPadding(p: LayoutPrefs) {
  const side = `min(${p.margin}px, max(5%, 50% - ${12 * p.fontSize}px))`
  return p.readMode === 'scroll' ? `0 ${side}` : `36px ${side} 32px`
}

/** 调整字号（Ctrl +/-），自动夹取在合法范围内 */
export function stepFontSize(p: LayoutPrefs, delta: number): LayoutPrefs {
  return { ...p, fontSize: clamp(p.fontSize + delta, LIMITS.fontSize) }
}

/** 主题 → 正文配色（供 epub.js themes 与 TXT 阅读器共用） */
export const THEME_COLORS: Record<ReaderTheme, { bg: string; fg: string }> = {
  day: { bg: '#fafbf9', fg: '#242d36' },
  sepia: { bg: '#f5ecd9', fg: '#443629' },
  night: { bg: '#151b23', fg: '#ced5dd' },
}

export const FONT_STACKS: Record<FontFamily, string> = {
  serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif',
  sans: '"Noto Sans SC", "Microsoft YaHei", sans-serif',
  kai: '"LXGW WenKai", "KaiTi", "STKaiti", serif',
}
