import { describe, expect, it } from 'vitest'
import { assembleDoc, chapterIndexFor, chunkChapters, decodeFlow, encodeOffset, encodeRange, flowChapters, pdfPageAt, pdfPageOffset, searchFlow, segmentParagraph } from '@/reader/flow/flowDoc'
import { buildTxtDoc, isHeading } from '@/reader/flow/txtDoc'
import { itemsToLines, joinLine, linesToParagraphs, linesToParagraphsWithPos, mergePageContent, type PdfLine } from '@/reader/flow/pdfDoc'

describe('flow 位置编码', () => {
  it('往返 + 兼容模块1的 txt: 前缀', () => {
    expect(decodeFlow(encodeOffset(42))).toEqual({ start: 42, end: 42 })
    expect(decodeFlow(encodeRange(3, 9))).toEqual({ start: 3, end: 9 })
    expect(decodeFlow('txt:7')).toEqual({ start: 7, end: 7 })
    expect(decodeFlow('epubcfi(/6/4)')).toBeNull()
  })
})

describe('assembleDoc / 章节', () => {
  const doc = assembleDoc([{ text: '前言' }, { text: '第一章', heading: true }, { text: '正文甲' }, { text: '第二章', heading: true }, { text: '正文乙' }], [
    { title: '第一章', para: 1 },
    { title: '第二章', para: 3 },
  ])
  it('段落偏移与 text 一致', () => {
    for (const p of doc.paras) expect(doc.text.slice(p.start, p.end)).not.toContain('\n')
    expect(doc.text.slice(doc.paras[2]!.start, doc.paras[2]!.end)).toBe('正文甲')
  })
  it('首章之前补"开篇"，章节覆盖全部段落', () => {
    expect(doc.chapters.map((c) => c.title)).toEqual(['开篇', '第一章', '第二章'])
    expect(doc.chapters.at(-1)!.p1).toBe(doc.paras.length)
  })
  it('chapterIndexFor', () => {
    expect(chapterIndexFor(doc, 0)).toBe(0)
    expect(chapterIndexFor(doc, doc.paras[4]!.start + 1)).toBe(2)
  })
  it('跨章搜索命中', () => {
    const hits = searchFlow(doc, '正文')
    expect(hits.map((h) => h.chapter)).toEqual([1, 2])
    expect(doc.text.slice(hits[1]!.start, hits[1]!.end)).toBe('正文')
  })
  it('chunkChapters 按字数分节', () => {
    const parts = Array.from({ length: 10 }, () => ({ text: 'x'.repeat(100) }))
    expect(chunkChapters(parts, 300).map((c) => c.para)).toEqual([0, 3, 6, 9])
  })
})

describe('segmentParagraph', () => {
  it('重叠高亮切片', () => {
    const segs = segmentParagraph(0, 10, [
      { start: 2, end: 6, id: 'a', color: 'y' },
      { start: 4, end: 12, id: 'b', color: 'g' },
    ])
    expect(segs.map((s) => [s.from, s.to, s.marks.map((m) => m.id).join('')])).toEqual([
      [0, 2, ''], [2, 4, 'a'], [4, 6, 'ab'], [6, 10, 'b'],
    ])
  })
  it('无标记时整段', () => {
    expect(segmentParagraph(5, 9, [])).toEqual([{ from: 5, to: 9, marks: [] }])
  })
})

describe('TXT 章节识别', () => {
  it('isHeading', () => {
    expect(isHeading('第一章 风起')).toBe(true)
    expect(isHeading('第12回')).toBe(true)
    expect(isHeading('Chapter 3 The Road')).toBe(true)
    expect(isHeading('后记')).toBe(true)
    expect(isHeading('第一章的内容很长很长，这其实是一句正文而不是标题，因为它远远超过了标题应有的长度限制。')).toBe(false)
    expect(isHeading('他说第一章写得不好')).toBe(false)
  })
  it('buildTxtDoc', () => {
    const d = buildTxtDoc('书名\r\n　　第一章 起\n　　甲乙\n\n第二章 承\n丙丁')
    expect(d.chapters.map((c) => c.title)).toEqual(['开篇', '第一章 起', '第二章 承'])
    expect(d.text).toBe('书名\n第一章 起\n甲乙\n第二章 承\n丙丁')
  })
})

describe('PDF 重排', () => {
  it('joinLine：中文直连、西文补空格、去连字符', () => {
    expect(joinLine('我们', '认为')).toBe('我们认为')
    expect(joinLine('hello', 'world')).toBe('hello world')
    expect(joinLine('exam-', 'ple')).toBe('example')
  })
  const L = (text: string, y: number, x = 50, width = 400): PdfLine => ({ text, x, y, width, height: 12 })
  it('大字号标题和相邻正文之间没有标点也要断段', () => {
    expect(linesToParagraphs([
      { ...L('雨后', 100, 50, 48), height: 24 },
      L('清晨出门时，', 121),
      L('街上已经没有积水。', 142),
    ])).toEqual(['雨后', '清晨出门时，街上已经没有积水。'])
  })
  it('行距突增 / 短行句末 → 断段；过滤页码', () => {
    const paras = linesToParagraphs([
      L('第一段第一行文字', 100), L('第一段结束。', 116, 50, 120),
      L('第二段开头', 132, 74), L('继续', 148),
      L('第三段', 190),
      L('12', 760, 290, 12),
    ])
    expect(paras).toEqual(['第一段第一行文字第一段结束。', '第二段开头继续', '第三段'])
  })
  it('itemsToLines 合并同一行', () => {
    const lines = itemsToLines(
      [
        { str: 'Hello', transform: [12, 0, 0, 12, 50, 700], width: 30, height: 12 },
        { str: 'world', transform: [12, 0, 0, 12, 86, 700], width: 30, height: 12 },
        { str: '下一行', transform: [12, 0, 0, 12, 50, 684], width: 36, height: 12 },
      ],
      800,
    )
    expect(lines.map((l) => l.text)).toEqual(['Hello world', '下一行'])
    expect(lines[0]!.y).toBe(100)
  })
  it('纯扫描/图片 PDF（无文字项）返回空段落', () => {
    const lines = itemsToLines([], 800)
    expect(lines).toEqual([])
    const paras = linesToParagraphs(lines)
    expect(paras).toEqual([])
  })
  it('linesToParagraphsWithPos 记录段落起始 Y 坐标', () => {
    const paras = linesToParagraphsWithPos([
      L('第一段第一行文字', 100, 50, 400),
      L('第一段结束。', 116, 50, 120),
      L('第二段开头。', 132, 74, 400),
    ])
    expect(paras).toEqual([
      { text: '第一段第一行文字第一段结束。', y: 100 },
      { text: '第二段开头。', y: 132 },
    ])
  })
  it('mergePageContent 按 Y 坐标将插图与文字穿插合并', () => {
    const textParas = [
      { text: '上面的正文', y: 100 },
      { text: '下面的正文', y: 400 },
    ]
    const images = [
      { src: 'data:image/webp;base64,abc', y: 220, width: 300, height: 200 },
    ]
    const merged = mergePageContent(textParas, images)
    expect(merged).toEqual([
      { text: '上面的正文' },
      { text: '', image: { src: 'data:image/webp;base64,abc', width: 300, height: 200 } },
      { text: '下面的正文' },
    ])
  })
  it('assembleDoc 保留 FlowImage 插图并在流式文档中正确定位', () => {
    const docWithImg = assembleDoc(
      [
        { text: '前文引言' },
        { text: '', image: { src: 'data:img', width: 400, height: 300 } },
        { text: '后文结语' },
      ],
      [{ title: '第一章', para: 0 }],
    )
    expect(docWithImg.paras.length).toBe(3)
    expect(docWithImg.paras[1]!.image?.src).toBe('data:img')
    expect(docWithImg.text).toBe('前文引言\n\n后文结语')
  })
})

describe('PDF 原版页 ⇄ 重排偏移', () => {
  // 4 页：第 3 页无文字（扫描插图），指向下一个有文字的位置
  const doc = assembleDoc([{ text: '甲甲甲' }, { text: '乙乙' }, { text: '丙丙丙丙' }], [{ title: '全书', para: 0 }])
  doc.pages = [0, 4, 7, 7]
  it('页 → 偏移', () => {
    expect(pdfPageOffset(doc, 1)).toBe(0)
    expect(pdfPageOffset(doc, 2)).toBe(4)
    expect(pdfPageOffset(doc, 99)).toBe(7) // 越界取末页
    expect(pdfPageOffset(doc, 0)).toBe(0)
  })
  it('偏移 → 页：同起点的空页落到有文字的那页', () => {
    expect(pdfPageAt(doc, 0)).toBe(1)
    expect(pdfPageAt(doc, 3)).toBe(1)
    expect(pdfPageAt(doc, 5)).toBe(2)
    expect(pdfPageAt(doc, 8)).toBe(4)
  })
  it('没有页信息（TXT 或旧缓存）返回 null', () => {
    const plain = assembleDoc([{ text: 'x' }], [])
    expect(pdfPageAt(plain, 0)).toBeNull()
    expect(pdfPageOffset(plain, 1)).toBeNull()
  })
  it('flowChapters 段落目标可解码回原文', () => {
    const [ch] = flowChapters(doc)
    expect(ch!.paras.map((p) => p.text)).toEqual(['甲甲甲', '乙乙', '丙丙丙丙'])
    const r = decodeFlow(ch!.paras[1]!.target)!
    expect(doc.text.slice(r.start, r.end)).toBe('乙乙')
  })
})
