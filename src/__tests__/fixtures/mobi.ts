/**
 * 测试用 MOBI（KF7）文件生成器：按 PalmDB / PalmDOC / MOBI / EXTH 的二进制布局写出最小可解析文件。
 * 文本不压缩（compression = 1），图片为独立记录，章节之间用 <mbp:pagebreak/> 分隔。
 */

const enc = new TextEncoder()

const u32 = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n)
  return b
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

function ascii(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0))
}

/** 把 EXTH 记录写成 type / length / data 的序列，整体补齐到 4 字节 */
function buildExth(records: [number, string | number][]): Uint8Array {
  const items = records.map(([type, val]) => {
    const data = typeof val === 'number' ? u32(val) : enc.encode(val)
    return concat(u32(type), u32(8 + data.length), data)
  })
  const body = concat(...items)
  const total = 12 + body.length
  const padded = Math.ceil(total / 4) * 4
  return concat(ascii('EXTH'), u32(padded), u32(records.length), body, new Uint8Array(padded - total))
}

export interface MobiOptions {
  title?: string
  /** EXTH 中的作者（dc:creator） */
  author?: string
  /** 封面在图片记录中的序号（从 0 计） */
  coverOffset?: number
  /** PalmDOC encryption 字段：非 0 视为 DRM 加密 */
  encryption?: number
}

/** 生成 MOBI 文件。text 为完整 HTML（含 <html><head>…<body>…</body></html>），images 为图片字节。 */
export function buildKf7Mobi(text: string, images: Uint8Array[], opts: MobiOptions = {}): Uint8Array {
  const textBytes = enc.encode(text)
  const chunks: Uint8Array[] = []
  for (let i = 0; i < textBytes.length; i += 4096) chunks.push(textBytes.subarray(i, i + 4096))
  const numText = chunks.length

  const exthRecords: [number, string | number][] = [
    [100, opts.author ?? '测试作者'],
    [503, opts.title ?? '测试之书'],
    [524, 'zh'],
  ]
  if (opts.coverOffset !== undefined) exthRecords.push([201, opts.coverOffset])
  const exth = buildExth(exthRecords)
  const titleBytes = enc.encode(opts.title ?? '测试之书')

  // 第 0 条记录：PalmDOC 头（16）+ MOBI 头（232，从 16 起）+ EXTH + 书名
  const titleOffset = 16 + 232 + exth.length
  const rec0 = new Uint8Array(titleOffset + titleBytes.length)
  const dv = new DataView(rec0.buffer)
  dv.setUint16(0, 1) // 不压缩
  dv.setUint32(4, textBytes.length)
  dv.setUint16(8, numText)
  dv.setUint16(10, 4096)
  dv.setUint16(12, opts.encryption ?? 0)
  rec0.set(ascii('MOBI'), 16)
  dv.setUint32(20, 232)
  dv.setUint32(24, 2)
  dv.setUint32(28, 65001) // UTF-8
  dv.setUint32(32, 12345)
  dv.setUint32(36, 6) // MOBI 版本 6：KF7，不含 KF8 段
  dv.setUint32(84, titleOffset)
  dv.setUint32(88, titleBytes.length)
  rec0[95] = 4 // 语言：中文
  dv.setUint32(108, 1 + numText) // 第一条图片记录的序号
  dv.setUint32(128, 0x40) // 含 EXTH
  dv.setUint32(240, 0) // 无尾部条目
  dv.setUint32(244, 0xffffffff) // 无 NCX 索引
  rec0.set(exth, 248)
  rec0.set(titleBytes, titleOffset)

  const records = [rec0, ...chunks, ...images]
  const headerLen = 78 + records.length * 8 + 2
  let offset = headerLen
  const offsets = records.map((r) => {
    const o = offset
    offset += r.length
    return o
  })
  const out = new Uint8Array(offset)
  const view = new DataView(out.buffer)
  out.set(ascii('Book').subarray(0, 4), 0)
  view.setUint16(76, records.length)
  out.set(ascii('BOOK'), 60)
  out.set(ascii('MOBI'), 64)
  offsets.forEach((o, i) => view.setUint32(78 + i * 8, o))
  records.forEach((r, i) => out.set(r, offsets[i]!))
  return out
}

/** 文本在原始字节流中的偏移（与 MOBI 的 filepos 语义一致） */
export function bytePos(text: string, marker: string): number {
  const idx = text.indexOf(marker)
  if (idx < 0) throw new Error(`marker not found: ${marker}`)
  return enc.encode(text.slice(0, idx)).length
}

/** 1x1 PNG，用作图片记录的内容 */
export const PNG_1X1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
)
