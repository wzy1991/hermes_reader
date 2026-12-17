/**
 * EPUB 3 打包：把已经准备好的章节 XHTML、样式与资源装进 ZIP。
 * 只负责包结构（container / OPF / nav / NCX），内容由调用方准备好。
 */
import JSZip from 'jszip'

export interface TocNode {
  label: string
  /** 相对 OEBPS 目录的地址，如 text/c0001.xhtml#mb3 */
  href: string
  children: TocNode[]
}

export interface EpubDocument {
  /** 相对 OEBPS 目录的路径，如 text/c0001.xhtml；顺序即阅读顺序 */
  path: string
  title: string
  /** 完整的 XHTML 文档（已是合法 XML） */
  xhtml: string
}

export interface EpubItem {
  path: string
  mime: string
  data: string | Uint8Array
  /** 封面图片（manifest 中标记 cover-image） */
  cover?: boolean
}

export interface EpubPackage {
  title: string
  authors: string[]
  language: string
  identifier: string
  description?: string
  publisher?: string
  documents: EpubDocument[]
  items: EpubItem[]
  toc: TocNode[]
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }
export const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!)

const CONTAINER = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`

/** dcterms:modified 要求的 UTC 时间格式（不带毫秒） */
const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')

function opf(p: EpubPackage, modified: string): string {
  const coverIndex = p.items.findIndex((it) => it.cover)
  const manifest = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    ...p.documents.map((d, i) => `<item id="doc${i}" href="${escapeXml(d.path)}" media-type="application/xhtml+xml"/>`),
    ...p.items.map(
      (it, i) =>
        `<item id="item${i}" href="${escapeXml(it.path)}" media-type="${escapeXml(it.mime)}"${it.cover ? ' properties="cover-image"' : ''}/>`,
    ),
  ]
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${escapeXml(p.language)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(p.identifier)}</dc:identifier>
    <dc:title>${escapeXml(p.title)}</dc:title>
    <dc:language>${escapeXml(p.language)}</dc:language>
${p.authors.map((a) => `    <dc:creator>${escapeXml(a)}</dc:creator>`).join('\n')}
${p.publisher ? `    <dc:publisher>${escapeXml(p.publisher)}</dc:publisher>\n` : ''}${p.description ? `    <dc:description>${escapeXml(p.description)}</dc:description>\n` : ''}    <meta property="dcterms:modified">${modified}</meta>
${coverIndex >= 0 ? `    <meta name="cover" content="item${coverIndex}"/>\n` : ''}  </metadata>
  <manifest>
    ${manifest.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${p.documents.map((_, i) => `<itemref idref="doc${i}"/>`).join('\n    ')}
  </spine>
</package>`
}

function navList(nodes: TocNode[]): string {
  return `<ol>${nodes
    .map((n) => `<li><a href="${escapeXml(n.href)}">${escapeXml(n.label)}</a>${n.children.length ? navList(n.children) : ''}</li>`)
    .join('')}</ol>`
}

function nav(p: EpubPackage, toc: TocNode[]): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(p.language)}">
<head>
<meta charset="utf-8"/>
<title>${escapeXml(p.title)}</title>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>目录</h1>
${navList(toc)}
</nav>
</body>
</html>`
}

function depthOf(nodes: TocNode[]): number {
  return nodes.length ? 1 + Math.max(...nodes.map((n) => depthOf(n.children))) : 0
}

/** EPUB 2 的 NCX 目录：给只认 NCX 的旧阅读器用 */
function ncx(p: EpubPackage, toc: TocNode[]): string {
  let order = 0
  const points = (nodes: TocNode[]): string =>
    nodes
      .map((n) => {
        const o = ++order
        return `<navPoint id="np${o}" playOrder="${o}"><navLabel><text>${escapeXml(n.label)}</text></navLabel><content src="${escapeXml(n.href)}"/>${points(n.children)}</navPoint>`
      })
      .join('\n')
  const body = points(toc)
  return `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head>
<meta name="dtb:uid" content="${escapeXml(p.identifier)}"/>
<meta name="dtb:depth" content="${depthOf(toc)}"/>
<meta name="dtb:totalPageCount" content="0"/>
<meta name="dtb:maxPageNumber" content="0"/>
</head>
<docTitle><text>${escapeXml(p.title)}</text></docTitle>
<navMap>
${body}
</navMap>
</ncx>`
}

/** 生成 EPUB 文件内容（ZIP）。mimetype 必须是第一个条目且不压缩。 */
export async function buildEpub(p: EpubPackage, now = new Date()): Promise<Uint8Array> {
  const modified = isoSeconds(now)
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', CONTAINER)
  zip.file('OEBPS/content.opf', opf(p, modified))
  zip.file('OEBPS/nav.xhtml', nav(p, p.toc))
  zip.file('OEBPS/toc.ncx', ncx(p, p.toc))
  for (const d of p.documents) zip.file(`OEBPS/${d.path}`, d.xhtml)
  for (const it of p.items) zip.file(`OEBPS/${it.path}`, it.data)
  return zip.generateAsync({ type: 'uint8array', mimeType: 'application/epub+zip', compression: 'DEFLATE' })
}
