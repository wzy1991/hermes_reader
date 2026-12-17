// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { detectFormat, titleFromFileName } from '@/import/detectFormat'
import { parseContainer, parseOpf, resolvePath } from '@/import/epubMeta'
import { decodeText, parseTxtHeader } from '@/import/txtMeta'

describe('detectFormat', () => {
  it('按魔数识别', () => {
    expect(detectFormat('x.pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBe('pdf')
    expect(detectFormat('x.epub', new Uint8Array([0x50, 0x4b, 3, 4]))).toBe('epub')
    expect(detectFormat('x.zip', new Uint8Array([0x50, 0x4b, 3, 4]))).toBeNull()
    expect(detectFormat('x.txt', new Uint8Array([0xe4, 0xb8, 0, 0]))).toBe('txt')
    expect(detectFormat('x.mobi', new Uint8Array([0, 0, 0, 0]))).toBeNull()
  })
  it('文件名清洗', () => {
    expect(titleFromFileName('三体【完整版】(z-lib).epub')).toBe('三体')
  })
})

describe('epub OPF', () => {
  it('container.xml', () => {
    expect(parseContainer('<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')).toBe('OEBPS/content.opf')
  })
  it('EPUB3 cover-image', () => {
    const opf = `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>三体</dc:title><dc:creator>刘慈欣</dc:creator></metadata>
      <manifest><item id="c" href="../Images/cover.jpg" media-type="image/jpeg" properties="cover-image"/></manifest></package>`
    expect(parseOpf(opf, 'OEBPS/Text/content.opf')).toEqual({ title: '三体', author: '刘慈欣', coverHref: 'OEBPS/Images/cover.jpg' })
  })
  it('EPUB2 meta name=cover', () => {
    const opf = `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>T</dc:title><meta name="cover" content="img1"/></metadata>
      <manifest><item id="img1" href="img/a.png" media-type="image/png"/></manifest></package>`
    expect(parseOpf(opf, 'content.opf').coverHref).toBe('img/a.png')
  })
  it('resolvePath', () => {
    expect(resolvePath('a/b/c.opf', './x/../y%20z.jpg')).toBe('a/b/y z.jpg')
  })
})

describe('txt', () => {
  it('UTF-8 与 GB18030 自动识别', () => {
    const utf8 = new TextEncoder().encode('书名：围城')
    expect(decodeText(utf8)).toBe('书名：围城')
    const gbk = new Uint8Array([0xce, 0xa7, 0xb3, 0xc7]) // "围城" GBK
    expect(decodeText(gbk)).toBe('围城')
  })
  it('首行元数据', () => {
    expect(parseTxtHeader('《围城》\n作者：钱锺书\n第一章')).toEqual({ title: '围城', author: '钱锺书' })
  })
})
