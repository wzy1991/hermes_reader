/**
 * 段落级双语对照（纯函数，便于单测）。
 * 译文与原文按段落一一对应。段落数不一致时（译文可能合并或拆分了段落，
 * 或超出了单次翻译的长度上限）不强行配对，交由界面分开列出。
 */

/** 按空行或换行切分段落，去掉首尾空白与空段 */
export function splitParas(text: string): string[] {
  return text
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export interface Bilingual {
  /** 段落数相同，可以逐段对照 */
  aligned: boolean
  pairs: { src: string; tr: string }[]
  /** 不对齐时的原文段落（按原顺序） */
  src: string[]
  /** 不对齐时的译文段落（按原顺序） */
  tr: string[]
}

export function pairParas(src: string[], tr: string[]): Bilingual {
  const aligned = src.length > 0 && src.length === tr.length
  return {
    aligned,
    pairs: aligned ? src.map((s, i) => ({ src: s, tr: tr[i]! })) : [],
    src,
    tr,
  }
}
