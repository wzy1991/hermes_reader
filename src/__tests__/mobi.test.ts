// @vitest-environment happy-dom
import JSZip from 'jszip'
import { beforeAll, describe, expect, it } from 'vitest'
import { detectFormat } from '@/import/detectFormat'
import { readEpubMeta } from '@/import/epubMeta'
import { buildEpub, type EpubPackage } from '@/import/epubWriter'
import { mobiToEpub } from '@/import/mobiToEpub'
import { bytePos, buildKf7Mobi, PNG_1X1 } from './fixtures/mobi'

/** 带 BOOKMOBI 标识的文件头（PalmDB 类型 + 创建者在第 60 字节） */
const bookmobiHead = (): Uint8Array => {
  const head = new Uint8Array(68)
  head.set(new TextEncoder().encode('BOOKMOBI'), 60)
  return head
}

/**
 * happy-dom 不支持 fetch(blob:)，而应用运行在浏览器 / WebView2 中，原生支持。
 * 这里记录 createObjectURL 产生的 Blob，fetch 时直接返回，让测试走与应用相同的取图路径。
 */
function shimBlobFetch(): void {
  const blobs = new Map<string, Blob>()
  const createObjectURL = URL.createObjectURL.bind(URL)
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    const url = createObjectURL(obj)
    blobs.set(url, obj as Blob)
    return url
  }
  const fetchOriginal = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const blob = blobs.get(String(input))
    return blob ? new Response(blob) : fetchOriginal(input, init)
  }) as typeof fetch
}

/**
 * 三章示例：第一章带插图；第二章放目录（TOC 指向第一、二章），文件头的 reference 指向它；
 * 第三章有指向第一章的正文链接，并带第二张图（作为封面）。
 * 偏移为两遍布局：占位宽度固定，第二遍写入真实偏移。
 * 注意：解析器只在"非末章"中查找目录，且把目录所在章节里所有带 <a> 的段落都当作目录项，
 * 所以目录章节里不放正文链接，目录也不放在最后一章。
 */
function sampleMobi(opts: { encryption?: number } = {}): Uint8Array {
  const pad = (n: number) => String(n).padStart(10, '0')
  const layout = (p: { toc: number; ch1: number; ch2: number }) =>
    [
      '<html><head>',
      `<reference type="toc" title="目录" filepos=${pad(p.toc)}/>`,
      '</head><body>',
      '<h1>第一章 开端</h1><p>他推开门，天已经亮了。</p><img recindex="00001"/>',
      '<mbp:pagebreak/>',
      '<h1>第二章 发展</h1>',
      `<p class="toc"><a filepos="${pad(p.ch1)}">第一章 开端</a></p>`,
      `<p class="toc"><a filepos="${pad(p.ch2)}">第二章 发展</a></p>`,
      '<mbp:pagebreak/>',
      `<h1>第三章 结束</h1><p>见<a filepos="${pad(p.ch1)}">前文</a>。</p><img recindex="00002"/>`,
      '</body></html>',
    ].join('')
  const first = layout({ toc: 0, ch1: 0, ch2: 0 })
  const real = layout({
    toc: bytePos(first, '<p class="toc">'),
    ch1: bytePos(first, '<h1>第一章'),
    ch2: bytePos(first, '<h1>第二章'),
  })
  return buildKf7Mobi(real, [PNG_1X1, PNG_1X1], { title: '测试之书', author: '测试作者', coverOffset: 1, ...opts })
}

const parseXml = (xml: string, type: DOMParserSupportedType) => new DOMParser().parseFromString(xml, type)

describe('detectFormat: MOBI / AZW3', () => {
  it('按 BOOKMOBI 标识与扩展名识别', () => {
    expect(detectFormat('book.mobi', bookmobiHead())).toBe('mobi')
    expect(detectFormat('book.azw3', bookmobiHead())).toBe('azw3')
    expect(detectFormat('BOOK.AZW3', bookmobiHead())).toBe('azw3')
  })
  it('扩展名与内容不符或缺少标识时不识别', () => {
    expect(detectFormat('book.azw', bookmobiHead())).toBeNull()
    expect(detectFormat('book.pdf', bookmobiHead())).toBeNull()
    expect(detectFormat('book.mobi', new Uint8Array(68))).toBeNull()
    expect(detectFormat('book.mobi', bookmobiHead().subarray(0, 4))).toBeNull()
  })
})

describe('buildEpub', () => {
  const pkg: EpubPackage = {
    title: '书名 & <标题>',
    authors: ['甲', '乙'],
    language: 'zh',
    identifier: 'urn:uuid:test-id',
    documents: [
      {
        path: 'text/c0001.xhtml',
        title: '第一章',
        xhtml: '<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head><body><p>正文</p></body></html>',
      },
    ],
    items: [{ path: 'assets/a1.png', mime: 'image/png', data: PNG_1X1, cover: true }],
    toc: [{ label: '第一章', href: 'text/c0001.xhtml', children: [] }],
  }

  it('mimetype 是第一个条目，且不压缩', async () => {
    const bytes = await buildEpub(pkg)
    // ZIP 本地文件头：签名 PK\x03\x04，压缩方法在第 8 字节（0 = 存储），文件名从第 30 字节开始
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    expect(view.getUint16(8, true)).toBe(0)
    expect(new TextDecoder().decode(bytes.subarray(30, 38))).toBe('mimetype')
    const zip = await JSZip.loadAsync(bytes)
    expect(await zip.file('mimetype')!.async('string')).toBe('application/epub+zip')
    expect(await zip.file('META-INF/container.xml')!.async('string')).toContain('OEBPS/content.opf')
  })

  it('OPF 含元数据、清单、封面与阅读顺序，且是合法 XML', async () => {
    const zip = await JSZip.loadAsync(await buildEpub(pkg))
    const opf = await zip.file('OEBPS/content.opf')!.async('string')
    const doc = parseXml(opf, 'application/xml')
    expect(doc.getElementsByTagName('parsererror').length).toBe(0)
    expect(opf).toContain('<dc:title>书名 &amp; &lt;标题&gt;</dc:title>')
    expect(opf).toContain('<dc:creator>甲</dc:creator>')
    expect(opf).toContain('<dc:creator>乙</dc:creator>')
    expect(opf).toContain('properties="cover-image"')
    expect(opf).toContain('<meta name="cover" content="item0"/>')
    expect(opf).toContain('<itemref idref="doc0"/>')
    expect(opf).toMatch(/dcterms:modified">\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z</)
  })

  it('导航文档与 NCX 目录可解析，嵌套目录保留层级', async () => {
    const nested: EpubPackage = {
      ...pkg,
      toc: [{ label: '上篇', href: 'text/c0001.xhtml', children: [{ label: '一', href: 'text/c0001.xhtml#mb1', children: [] }] }],
    }
    const zip = await JSZip.loadAsync(await buildEpub(nested))
    const nav = parseXml(await zip.file('OEBPS/nav.xhtml')!.async('string'), 'application/xhtml+xml')
    expect(nav.getElementsByTagName('parsererror').length).toBe(0)
    const navOl = nav.querySelector('nav > ol')!
    expect(navOl.querySelector('li > ol > li > a')?.getAttribute('href')).toBe('text/c0001.xhtml#mb1')
    const ncx = parseXml(await zip.file('OEBPS/toc.ncx')!.async('string'), 'application/xml')
    expect(ncx.getElementsByTagName('parsererror').length).toBe(0)
    expect(ncx.querySelectorAll('navPoint').length).toBe(2)
    expect(ncx.querySelector('meta[name="dtb:depth"]')?.getAttribute('content')).toBe('2')
  })
})

describe('mobiToEpub', () => {
  beforeAll(shimBlobFetch)

  it('把 KF7 MOBI 转换为可被 EPUB 元数据读取器读取的 EPUB', async () => {
    const epub = await mobiToEpub(sampleMobi(), '兜底书名')
    const meta = await readEpubMeta(epub)
    expect(meta.title).toBe('测试之书')
    expect(meta.author).toBe('测试作者')
    expect(meta.cover?.bytes.length).toBeGreaterThan(0)
  })

  it('章节、目录与内部链接', async () => {
    const zip = await JSZip.loadAsync(await mobiToEpub(sampleMobi(), '兜底书名'))
    const opf = await zip.file('OEBPS/content.opf')!.async('string')
    expect(opf.match(/<itemref /g)?.length).toBe(3)

    const nav = parseXml(await zip.file('OEBPS/nav.xhtml')!.async('string'), 'application/xhtml+xml')
    const links = [...nav.querySelectorAll('nav a')].map((a) => [a.textContent, a.getAttribute('href')])
    expect(links).toEqual([
      ['第一章 开端', 'text/c0001.xhtml'],
      ['第二章 发展', 'text/c0002.xhtml'],
    ])

    // 第三章的正文链接指向第一章所在文件（无锚点时落到章节开头）
    const ch3 = await zip.file('OEBPS/text/c0003.xhtml')!.async('string')
    expect(ch3).toContain('href="c0001.xhtml"')
    expect(ch3).not.toContain('filepos')
  })

  it('章节为合法的 XHTML，图片改写为包内地址并随包写入', async () => {
    const zip = await JSZip.loadAsync(await mobiToEpub(sampleMobi(), '兜底书名'))
    const ch1 = await zip.file('OEBPS/text/c0001.xhtml')!.async('string')
    const doc = parseXml(ch1, 'application/xhtml+xml')
    expect(doc.getElementsByTagName('parsererror').length).toBe(0)
    expect(doc.querySelector('h1')?.textContent).toBe('第一章 开端')

    const src = doc.querySelector('img')?.getAttribute('src') ?? ''
    expect(src).toMatch(/^\.\.\/assets\/a\d+\.png$/)
    const img = zip.file(`OEBPS/${src.slice(3)}`)
    expect(img).not.toBeNull()
    expect((await img!.async('uint8array')).length).toBe(PNG_1X1.length)
    expect(ch1).not.toContain('blob:')
  })

  it('清理脚本、事件属性与 javascript: 链接，拆掉带前缀的元素但保留文字', async () => {
    const text =
      '<html><head></head><body><p onclick="steal()">正文<script>bad()</script></p>' +
      '<p><a href="javascript:alert(1)">链接</a></p><p><o:p>前缀元素</o:p></p></body></html>'
    const zip = await JSZip.loadAsync(await mobiToEpub(buildKf7Mobi(text, []), '兜底书名'))
    const xhtml = await zip.file('OEBPS/text/c0001.xhtml')!.async('string')
    expect(parseXml(xhtml, 'application/xhtml+xml').getElementsByTagName('parsererror').length).toBe(0)
    for (const bad of ['onclick', '<script', 'javascript:', 'o:p']) expect(xhtml).not.toContain(bad)
    expect(xhtml).toContain('正文')
    expect(xhtml).toContain('链接')
    expect(xhtml).toContain('前缀元素')
  })

  it('DRM 加密文件给出明确提示', async () => {
    await expect(mobiToEpub(sampleMobi({ encryption: 2 }), 'x')).rejects.toThrow('DRM 加密')
  })

  it('无法解析的文件给出中文错误，而不是抛出底层异常', async () => {
    const broken = new Uint8Array(200)
    broken.set(new TextEncoder().encode('BOOKMOBI'), 60)
    await expect(mobiToEpub(broken, 'x')).rejects.toThrow('无法解析该 MOBI / AZW3 文件')
  })
})
