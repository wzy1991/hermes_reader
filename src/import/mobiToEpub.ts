/**
 * MOBI / AZW3 → EPUB 3 转换（导入时执行一次，之后阅读走 EPUB 引擎，高亮、目录、AI 索引全部复用）。
 *
 * 解析交给 @lingo-reader/mobi-parser（foliate-js mobi.js 的移植，同时支持 KF7 的 MOBI 与 KF8 的 AZW3）。
 * 它逐章给出 HTML，图片与样式以 blob: 地址返回。这里把它们取回成文件、修正为合法 XHTML、
 * 改写内部链接（目录、正文跳转）后打包。本模块只在导入 MOBI / AZW3 时按需加载。
 */
import { initKf8File, initMobiFile, type Kf8, type Mobi } from '@lingo-reader/mobi-parser'
import { uuid } from '@/lib/env'
import { buildEpub, escapeXml, type EpubItem, type EpubPackage, type TocNode } from './epubWriter'

type Book = Kf8 | Mobi

/** 章节：解析后的 HTML 体，链接改写与资源替换都在这份 DOM 上进行 */
interface Section {
  id: string
  fileName: string
  body: HTMLElement
  title: string
}

/** XML 1.0 不允许的控制字符（MOBI 原文里偶尔会有） */
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g
/** 可以作为 XML 名称使用的元素 / 属性名（不含冒号，冒号是命名空间前缀，包内没有声明） */
const XML_NAME = /^[A-Za-z_][\w.-]*$/
const DROP_ELEMENTS = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'title'])
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
  'font/woff': 'woff',
  'font/woff2': 'woff2',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
}

/** 检查 PalmDB 第 0 条记录的 PalmDOC 头：encryption 字段非 0 即为 DRM 加密，无法解析 */
function assertNoDrm(bytes: Uint8Array): void {
  if (bytes.byteLength < 92) throw new Error('文件过小，不是有效的 MOBI / AZW3')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const rec0 = view.getUint32(78)
  if (rec0 + 14 > bytes.byteLength) throw new Error('文件头损坏，不是有效的 MOBI / AZW3')
  if (view.getUint16(rec0 + 12) !== 0) throw new Error('该文件带有 DRM 加密，无法导入')
}

/** 先按 KF8 解析（AZW3，以及带 KF8 段的 MOBI）；纯 KF7 文件在读取 KF8 头时失败，再按 KF7 解析 */
async function openBook(bytes: Uint8Array): Promise<Book> {
  try {
    return await initKf8File(bytes)
  } catch {
    return await initMobiFile(bytes)
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** 把 MOBI / AZW3 字节转换为 EPUB 字节。失败时抛出可直接展示给用户的中文错误。 */
export async function mobiToEpub(bytes: Uint8Array, fallbackTitle: string): Promise<Uint8Array> {
  assertNoDrm(bytes)
  let book: Book
  try {
    book = await openBook(bytes)
  } catch (e) {
    throw new Error(`无法解析该 MOBI / AZW3 文件（${errorText(e)}）`)
  }
  try {
    return await convert(book, fallbackTitle)
  } finally {
    book.destroy() // 释放解析器创建的 blob: 地址
  }
}

async function convert(book: Book, fallbackTitle: string): Promise<Uint8Array> {
  const meta = readMetadata(book)
  const assets = new Assets()
  const sections = loadSections(book)
  if (!sections.length) throw new Error('没有找到正文内容')
  const byId = new Map(sections.map((s) => [s.id, s]))
  const ids = new IdGen()

  // 1. 先清理全部章节（清理可能拆掉元素，锚点必须在清理之后再分配），再把内部链接改写为包内地址
  for (const s of sections) sanitize(s.body)
  for (const s of sections) linkify(s, (href) => linkTarget(book, href, byId, ids))

  // 2. 目录：解析不了的目录项丢弃，子项提升到上一级；全部失败时退回章节列表
  const toc = tocNodes(book, (href) => linkTarget(book, href, byId, ids))
  const navToc: TocNode[] = toc.length
    ? toc
    : sections.map((s) => ({ label: s.title, href: `text/${s.fileName}`, children: [] }))

  // 3. 样式与资源：章节引用到的 blob: 地址在这里取回成文件（样式内引用的资源也一并取回）
  const xhtmlById = new Map<string, string>()
  for (const s of sections) {
    const cssLinks: string[] = []
    for (const href of s.cssHrefs) {
      const path = await assets.ensure(href)
      if (path?.startsWith('css/')) cssLinks.push(`<link rel="stylesheet" type="text/css" href="../${path}"/>`)
    }
    await localize(s.body, assets)
    xhtmlById.set(s.id, sectionXhtml(s, meta.language, cssLinks))
  }
  const coverUrl = safe(() => book.getCoverImage(), '')
  const coverPath = coverUrl ? await assets.ensure(coverUrl) : null

  const pkg: EpubPackage = {
    title: meta.title || fallbackTitle,
    authors: meta.authors,
    language: meta.language,
    identifier: `urn:uuid:${uuid()}`,
    description: meta.description || undefined,
    publisher: meta.publisher || undefined,
    documents: sections.map((s) => ({ path: `text/${s.fileName}`, title: s.title, xhtml: xhtmlById.get(s.id)! })),
    items: assets.items.map((it): EpubItem => ({ ...it, cover: it.path === coverPath })),
    toc: navToc,
  }
  return buildEpub(pkg)
}

interface Meta {
  title: string
  authors: string[]
  language: string
  description: string
  publisher: string
}

function readMetadata(book: Book): Meta {
  const m = safe(() => book.getMetadata(), undefined)
  const lang = m?.language
  return {
    title: m?.title?.trim() ?? '',
    authors: (m?.author ?? []).map((a) => a.trim()).filter(Boolean),
    language: lang && lang !== 'unknown' ? lang : 'und',
    description: m?.description?.trim() ?? '',
    publisher: m?.publisher?.trim() ?? '',
  }
}

/** 逐章取 HTML 并解析。个别章节解析会失败（例如引用了外链图片），此时退回原始 HTML，保住正文。 */
function loadSections(book: Book): (Section & { cssHrefs: string[] })[] {
  return book.getSpine().map((item, i) => {
    const raw = (item as { text?: string }).text ?? ''
    let html = raw
    let cssHrefs: string[] = []
    try {
      const loaded = book.loadChapter(item.id)
      if (loaded) {
        html = loaded.html
        cssHrefs = loaded.css.map((c) => c.href)
      }
    } catch {
      /* 退回原始 HTML */
    }
    const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`, 'text/html')
    const body = doc.body
    const title = body.querySelector('h1,h2,h3')?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 80) || `第 ${i + 1} 节`
    return { id: item.id, fileName: `c${String(i + 1).padStart(4, '0')}.xhtml`, body, title, cssHrefs }
  })
}

/** 删掉 XHTML 不允许的内容：脚本等无关节点、带冒号的元素（mbp:xxx）拆壳保留子节点、非法属性 */
function sanitize(body: HTMLElement): void {
  for (const el of [...body.querySelectorAll('*')]) {
    const name = el.localName
    if (DROP_ELEMENTS.has(name)) {
      el.remove()
      continue
    }
    if (!XML_NAME.test(name)) {
      el.replaceWith(...el.childNodes)
      continue
    }
    // 旧式 KF7 锚点 <a filepos="N"> 没有 href，改成统一的 filepos: 地址再交给链接改写
    if (name === 'a' && el.hasAttribute('filepos') && !el.hasAttribute('href')) {
      el.setAttribute('href', `filepos:${el.getAttribute('filepos')}`)
    }
    for (const attr of [...el.attributes]) {
      if (attr.name === 'xlink:href' && !el.hasAttribute('href')) el.setAttribute('href', attr.value)
      // 书籍内容来自不可信的文件：去掉事件处理属性（onclick 等）
      const keep = attr.name === 'xml:lang' || (XML_NAME.test(attr.name) && attr.name !== 'filepos' && !/^on/i.test(attr.name))
      if (!keep) el.removeAttribute(attr.name)
    }
  }
}

/** 包内链接：正文跳转（filepos: / kindle:pos:）改写为 章节文件#锚点；外部链接保留；其余无法定位的去掉 href */
function linkify(s: Section, resolve: (href: string) => string | null): void {
  for (const a of [...s.body.querySelectorAll('a[href]')]) {
    const href = a.getAttribute('href')!.trim()
    if (/^(https?:|mailto:|tel:|#|blob:)/i.test(href)) continue
    if (/^(filepos:|kindle:pos:)/i.test(href)) {
      const target = resolve(href)
      if (target) a.setAttribute('href', target)
      else a.removeAttribute('href')
      continue
    }
    a.removeAttribute('href')
  }
}

/** 把 href 解析为 "章节文件#锚点"（相对 text/ 目录）；解析不了返回 null */
function linkTarget(book: Book, href: string, byId: Map<string, Section>, ids: IdGen): string | null {
  const r = safe(() => book.resolveHref(href), undefined)
  const section = r ? byId.get(r.id) : undefined
  if (!r || !section) return null
  let anchor = ''
  if (r.selector) {
    try {
      const el = section.body.querySelector(r.selector)
      if (el) {
        if (!el.id) el.setAttribute('id', ids.next(section.body.ownerDocument))
        anchor = el.id
      }
    } catch {
      /* 选择器不合法时退回章节开头 */
    }
  }
  return anchor ? `${section.fileName}#${encodeURIComponent(anchor)}` : section.fileName
}

function tocNodes(book: Book, resolve: (href: string) => string | null): TocNode[] {
  const walk = (items: { label: string; href: string; children?: unknown[] }[]): TocNode[] =>
    items.flatMap((item) => {
      const children = walk((item.children ?? []) as typeof items)
      const target = resolve(item.href)
      if (!target) return children
      return [{ label: item.label.replace(/\s+/g, ' ').trim() || '（无标题）', href: `text/${target}`, children }]
    })
  return walk(safe(() => book.getToc(), []))
}

/** 把章节中的 blob: 资源地址换成包内相对路径（文档在 text/，所以统一加 ../）；取不回来的资源直接去掉 */
async function localize(root: HTMLElement, assets: Assets): Promise<void> {
  for (const el of [root, ...root.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      if (!attr.value.startsWith('blob:')) continue
      const path = await assets.ensure(attr.value)
      if (path) attr.value = `../${path}`
      else el.removeAttribute(attr.name)
    }
    // 没有图片地址的 <img> 只会显示成破损图标，整个去掉
    if (el.localName === 'img' && !el.hasAttribute('src')) el.remove()
  }
}

/**
 * 把 DOM 写成 XHTML 片段。不用 XMLSerializer：不同引擎对命名实体（如 &nbsp;）的输出不一致，
 * 而 XML 里只认 &amp; &lt; &gt; &quot; &apos; 和数字实体，这里只做必要的转义，结果在任何环境下都一样。
 */
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const escText = (s: string) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;')

function serializeXml(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escText(node.nodeValue ?? '')
  if (node.nodeType !== Node.ELEMENT_NODE) return '' // 注释、处理指令等不写入
  const el = node as Element
  const name = el.localName
  const attrs = [...el.attributes].map((a) => ` ${a.name}="${escAttr(a.value)}"`).join('')
  if (VOID_ELEMENTS.has(name)) return `<${name}${attrs}/>`
  return `<${name}${attrs}>${[...el.childNodes].map(serializeXml).join('')}</${name}>`
}

function sectionXhtml(s: Section, language: string, cssLinks: string[]): string {
  const body = serializeXml(s.body).replace(INVALID_XML, '')
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!DOCTYPE html>',
    `<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">`,
    '<head>',
    '<meta charset="utf-8"/>',
    `<title>${escapeXml(s.title)}</title>`,
    ...cssLinks,
    '</head>',
    body,
    '</html>',
  ].join('\n')
}

/** 锚点 id 生成：保证在同一章内不重复 */
class IdGen {
  private n = 0
  next(doc: Document): string {
    let id = `mb${++this.n}`
    while (doc.getElementById(id)) id = `mb${++this.n}`
    return id
  }
}

/**
 * 资源收集：blob: 地址 → 包内文件。同一地址只取一次。
 * 图片、字体等放在 assets/，样式放在 css/；样式里的 url(blob:...) 同样改写。
 */
class Assets {
  readonly items: EpubItem[] = []
  private readonly paths = new Map<string, Promise<string | null>>()
  private seq = 0

  ensure(url: string): Promise<string | null> {
    let p = this.paths.get(url)
    if (!p) {
      p = this.load(url)
      this.paths.set(url, p)
    }
    return p
  }

  private async load(url: string): Promise<string | null> {
    let blob: Blob
    try {
      blob = await (await fetch(url)).blob()
    } catch {
      return null
    }
    const mime = normalizeMime(blob.type)
    if (mime === 'text/css') {
      const path = `css/s${++this.seq}.css`
      let text = await blob.text()
      const inner = [...new Set(text.match(/blob:[^\s"'()]+/g) ?? [])].filter((u) => u !== url) // 自引用不能等自己
      for (const u of inner) {
        const p = await this.ensure(u)
        if (p) text = text.split(u).join(`../${p}`)
      }
      this.items.push({ path, mime, data: text.replace(INVALID_XML, '') })
      return path
    }
    const path = `assets/a${++this.seq}.${EXT_BY_MIME[mime] ?? 'bin'}`
    this.items.push({ path, mime, data: new Uint8Array(await blob.arrayBuffer()) })
    return path
  }
}

function normalizeMime(type: string): string {
  const t = type.split(';')[0]!.trim().toLowerCase()
  return /^[a-z]+\/[\w.+-]+$/.test(t) ? t : 'application/octet-stream'
}

/** 调用解析器的查询接口，个别接口在异常文件上会抛错，这里统一兜底 */
function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn() ?? fallback
  } catch {
    return fallback
  }
}
