import { describe, expect, it } from 'vitest'
import { SseParser, deltaOf } from '@/ai/sse'
import { extractJson } from '@/ai/json'
import { fromHttp } from '@/ai/errors'
import { mergeSettings, defaultSettings } from '@/ai/settings'
import { chunkBook, splitLong, type SourceChapter } from '@/ai/rag/chunker'
import { cosine, decodeVec, encodeVec, topK } from '@/ai/rag/vector'
import { parseCitations, usedCitations } from '@/ai/rag/citations'
import { clipChapter, summarizeBookOutline } from '@/ai/tasks'
import { selectionPrompt, chapterTranslationPrompt, bookSummaryPrompt } from '@/ai/prompts'
import { buildNotesMarkdown } from '@/notes/exportNotes'
import { actionForKey } from '@/reader/shortcuts'

describe('sse', () => {
  it('reassembles events split across chunks', () => {
    const p = new SseParser()
    const a = p.push('data: {"choices":[{"delta":{"content":"你"}}]}\n\ndata: {"choi')
    const b = p.push('ces":[{"delta":{"content":"好"}}]}\r\n\r\ndata: [DONE]\n\n')
    expect([...a, ...b].map(deltaOf).join('')).toBe('你好')
  })

  it('parses anthropic claude content_block_delta chunks', () => {
    const raw = 'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Claude回复"}}\n\n'
    const p = new SseParser()
    const chunks = p.push(raw)
    expect(chunks.map(deltaOf).join('')).toBe('Claude回复')
  })
})

describe('extractJson', () => {
  it('handles fences and surrounding prose', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJson('好的：{"points":["x"]} 以上')).toEqual({ points: ['x'] })
    expect(extractJson('nope')).toBeNull()
  })
})

describe('errors', () => {
  it('maps status codes to kinds', () => {
    expect(fromHttp(401, '{"error":{"message":"bad key"}}', 'Kimi').kind).toBe('auth')
    expect(fromHttp(429, '', 'Kimi').retryable).toBe(true)
    expect(fromHttp(503, '', 'Kimi').kind).toBe('server')
    expect(fromHttp(400, 'x', 'Kimi').retryable).toBe(false)
  })
})

describe('settings', () => {
  it('merges partial saved data with defaults and migrates mimo to minimax', () => {
    const m = mergeSettings({ active: 'mimo' as never, providers: { kimi: { apiKey: 'k' }, mimo: { apiKey: 'mm-key' } } as never })
    expect(m.active).toBe('minimax')
    expect(m.providers.minimax.apiKey).toBe('mm-key')
    expect(m.providers.kimi.apiKey).toBe('k')
    expect(m.providers.kimi.baseUrl).toBe(defaultSettings().providers.kimi.baseUrl)
    expect(m.providers.agnes.model).toBeTruthy()
    expect(mergeSettings({ active: 'gone' as never }).active).toBe('kimi')
  })
})

describe('chunker', () => {
  const para = (t: string, i: number) => ({ text: t, target: `flow:${i}` })
  it('groups paragraphs without crossing chapters and keeps first target', () => {
    const chunks = chunkBook(
      [
        { title: '一', paras: [para('甲'.repeat(400), 0), para('乙'.repeat(400), 1), para('丙'.repeat(100), 2)] },
        { title: '二', paras: [para('丁'.repeat(50), 3)] },
      ],
      700,
    )
    expect(chunks.map((c) => [c.chapter, c.target])).toEqual([['一', 'flow:0'], ['一', 'flow:1'], ['二', 'flow:3']])
    expect(chunks.map((c) => c.idx)).toEqual([0, 1, 2])
  })
  it('splits very long paragraphs', () => {
    const parts = splitLong('这是一句话。'.repeat(500), 700)
    expect(parts.every((p) => p.length <= 1050)).toBe(true)
    expect(parts.join('')).toBe('这是一句话。'.repeat(500))
  })
})

describe('vector', () => {
  it('round-trips base64 and ranks by cosine', () => {
    const v = [0.25, -1, 3.5]
    expect(Array.from(decodeVec(encodeVec(v)))).toEqual(v)
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1)
    expect(topK([1, 0], [[0, 1], [1, 0.1], [-1, 0]], 2).map((h) => h.index)).toEqual([1, 0])
  })
})

describe('citations', () => {
  it('parses single, grouped and full-width citations, ignoring out-of-range', () => {
    const parts = parseCitations('A [1] B [2, 3]【4】 C [9]', 4)
    expect(parts.filter((p) => p.kind === 'cite').map((p) => (p as { n: number }).n)).toEqual([1, 2, 3, 4])
    expect(parts.at(-1)).toEqual({ kind: 'text', text: ' C [9]' })
    expect(usedCitations('x[2][1][2]', 3)).toEqual([2, 1])
  })
})

describe('misc', () => {
  it('clips long chapters keeping head and tail', () => {
    const t = 'a'.repeat(100) + 'b'.repeat(100)
    const c = clipChapter(t, 100)
    expect(c.startsWith('a'.repeat(70))).toBe(true)
    expect(c.endsWith('b'.repeat(30))).toBe(true)
  })
  it('maps Alt+A to ai', () => {
    expect(actionForKey({ key: 'a', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }, false)).toBe('ai')
  })
})

describe('translation & summary', () => {
  it('generates english-to-chinese selection translation prompt with structure', () => {
    const msgs = selectionPrompt('translate', 'It was the best of times, it was the worst of times.', {
      title: 'A Tale of Two Cities',
      chapter: 'Chapter 1',
    })
    expect(msgs).toHaveLength(2)
    expect(msgs[1].content).toContain('双语')
    expect(msgs[1].content).toContain('中文译文')
    expect(msgs[1].content).toContain('核心词汇与术语')
    expect(msgs[1].content).toContain('句式语法解析')
    expect(msgs[1].content).toContain('It was the best of times')
  })

  it('generates chapter translation prompt with bilingual guidelines', () => {
    const msgs = chapterTranslationPrompt('1984', 'Chapter 1', 'It was a bright cold day in April...')
    expect(msgs).toHaveLength(2)
    expect(msgs[0].content).toContain('文学与学术双语翻译')
    expect(msgs[1].content).toContain('全文翻译为简体中文')
    expect(msgs[1].content).toContain('核心术语对照')
    expect(msgs[1].content).toContain('It was a bright cold day in April...')
  })

  it('generates book summary prompt with structured sections', () => {
    const msgs = bookSummaryPrompt('Principles', 'Ray Dalio', ['Part 1', 'Part 2'], 'Overview text...')
    expect(msgs).toHaveLength(2)
    expect(msgs[0].content).toContain('全书深度精读总结')
    expect(msgs[1].content).toContain('核心主旨与中心思想')
    expect(msgs[1].content).toContain('全书架构与章节逻辑脉络')
    expect(msgs[1].content).toContain('核心论点与关键洞见')
    expect(msgs[1].content).toContain('金句提炼与经典引述')
    expect(msgs[1].content).toContain('实践启示与行动建议')
    expect(msgs[1].content).toContain('Principles')
  })

  it('summarizes book outline across multiple chapters without exceeding character budget', () => {
    const chapters: SourceChapter[] = Array.from({ length: 10 }, (_, i) => ({
      title: `Chapter ${i + 1}`,
      paras: [
        { text: `Beginning of chapter ${i + 1}. `.repeat(20), target: `flow:${i}-0` },
        { text: `Middle content of chapter ${i + 1}. `.repeat(100), target: `flow:${i}-1` },
        { text: `Ending conclusion of chapter ${i + 1}. `.repeat(20), target: `flow:${i}-2` },
      ],
    }))

    const outline = summarizeBookOutline(chapters, 6000)
    expect(outline).toContain('【Chapter 1】')
    expect(outline).toContain('【Chapter 10】')
    expect(outline.length).toBeLessThanOrEqual(10000)
  })

  it('exports book notes with full book summary when present', () => {
    const md = buildNotesMarkdown({
      book: { title: 'Thinking, Fast and Slow', author: 'Daniel Kahneman' },
      highlights: [],
      note: 'My personal thoughts.',
      cards: [],
      summary: '### 一、核心主旨\n系统一与系统二的认知双轨模型。',
      exportedAt: new Date(2026, 9, 10),
    })

    expect(md).toContain('《Thinking, Fast and Slow》读书笔记')
    expect(md).toContain('## 全书深度精读总结 (AI)')
    expect(md).toContain('系统一与系统二的认知双轨模型')
    expect(md).toContain('## 我的笔记')
    expect(md).toContain('My personal thoughts.')
  })
})
