/**
 * EPUB 元数据读取：container.xml → OPF → dc:title / dc:creator / 封面图片。
 * 只用 JSZip + DOMParser，不启动完整的 epub.js 渲染，导入速度更快。
 */
import JSZip from 'jszip'

export interface ParsedMeta {
  title: string
  author: string
  cover?: { bytes: Uint8Array; ext: string }
}

/** 解析 container.xml，返回 OPF 文件在 ZIP 中的路径 */
export function parseContainer(xml: string): string | null {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  return doc.getElementsByTagName('rootfile')[0]?.getAttribute('full-path') ?? null
}

/** 按本地名取元素（忽略 dc: 等命名空间前缀） */
function byLocal(doc: Document, name: string): Element[] {
  return [...doc.getElementsByTagName('*')].filter((e) => e.localName === name)
}

/**
 * 解析 OPF，返回书名、作者，以及封面在 ZIP 中的路径。
 * 封面查找顺序：EPUB3 properties="cover-image" → EPUB2 <meta name="cover"> → id/href 含 cover 的图片。
 */
export function parseOpf(xml: string, opfPath: string): { title: string; author: string; coverHref: string | null } {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const title = byLocal(doc, 'title')[0]?.textContent?.trim() ?? ''
  const author = byLocal(doc, 'creator')
    .map((e) => e.textContent?.trim())
    .filter(Boolean)
    .join(' / ')

  const items = byLocal(doc, 'item')
  const isImg = (e: Element) => (e.getAttribute('media-type') ?? '').startsWith('image/')
  let cover =
    items.find((e) => (e.getAttribute('properties') ?? '').split(/\s+/).includes('cover-image')) ?? null
  if (!cover) {
    const id = byLocal(doc, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content')
    if (id) cover = items.find((e) => e.getAttribute('id') === id) ?? null
  }
  if (!cover) cover = items.find((e) => isImg(e) && /cover/i.test(`${e.getAttribute('id')}${e.getAttribute('href')}`)) ?? null

  const href = cover?.getAttribute('href')
  return { title, author, coverHref: href ? resolvePath(opfPath, href) : null }
}

/** 把 OPF 中的相对 href 解析为 ZIP 内绝对路径 */
export function resolvePath(base: string, href: string): string {
  const parts = base.split('/').slice(0, -1)
  for (const seg of decodeURIComponent(href).split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

export async function readEpubMeta(bytes: Uint8Array): Promise<ParsedMeta> {
  const zip = await JSZip.loadAsync(bytes)
  const containerXml = await zip.file('META-INF/container.xml')?.async('string')
  const opfPath = containerXml ? parseContainer(containerXml) : null
  const opfXml = opfPath ? await zip.file(opfPath)?.async('string') : undefined
  if (!opfPath || !opfXml) throw new Error('无效的 EPUB：找不到 OPF 包文件')

  const { title, author, coverHref } = parseOpf(opfXml, opfPath)
  const coverFile = coverHref ? zip.file(coverHref) : null
  const cover = coverFile
    ? { bytes: await coverFile.async('uint8array'), ext: coverHref!.split('.').pop() ?? 'jpg' }
    : undefined
  return { title, author, cover }
}
