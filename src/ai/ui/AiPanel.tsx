/**
 * 右侧 AI 面板（Alt+A 开关，默认收起）。作为正文的 flex 兄弟节点，展开时正文让出宽度、收起时完全不占位 —— 从不覆盖正文。
 * 顶部：供应商切换与模型选择 → 功能标签页（伴读 / 翻译 / 全书总结 / 全书问答）。
 */
import { useEffect, useRef, useState } from 'react'
import type { ReaderHandle } from '@/reader/types'
import { friendly } from '../errors'
import type { ChatMessage } from '../gateway'
import type { SelectionMode } from '../prompts'
import { PROVIDER_IDS, PROVIDERS } from '../providers'
import { buildIndex, indexState, type IndexState } from '../rag/rag'
import { isQueued, useIndexQueue } from '../rag/indexQueue'
import { pairParas, splitParas } from '../bilingual'
import type { StoredChunk } from '../rag/store'
import { saveSettings, useAiSettings, modelLabel } from '../settings'
import {
  askBook,
  cachedBookSummary,
  cachedCard,
  cachedTranslation,
  generateBookSummary,
  generateCard,
  generateChapterTranslation,
  runSelection,
  type Answer,
  type BookCtx,
  type ChapterCard,
  type SummaryResult,
  type TranslationResult,
} from '../tasks'
import Markdown from './Markdown'
import SettingsDialog from './SettingsDialog'

export type AiTab = 'companion' | 'translate' | 'summary' | 'qa'

export interface SelectionRequest {
  id: number
  mode: SelectionMode
  text: string
}

interface Props {
  bookId: string
  title: string
  author?: string
  chapter: string
  engine: React.RefObject<ReaderHandle | null>
  request: SelectionRequest | null
  /** 外部发起的全书提问（如图谱里"问 AI 关于这个概念"） */
  question: { id: number; text: string } | null
  /** 外部指定的当前选项卡 */
  activeTab?: AiTab
  onTabChange?: (tab: AiTab) => void
  /** 本书开启了隐私模式 */
  privateMode: boolean
  onCite: (target: string) => void
  onClose: () => void
  /** 将内容一键存入读书笔记 */
  onSaveToNote?: (text: string) => void
}

const MODES: { id: SelectionMode; label: string }[] = [
  { id: 'translate', label: '翻译' },
  { id: 'explain', label: '解释' },
  { id: 'plain', label: '大白话' },
  { id: 'discuss', label: '讨论' },
]

/** 每次 AI 结果下方的"由哪家模型生成"标记 */
const Badge = ({ label }: { label: string }) => (
  <div className="mt-2 inline-flex max-w-full items-center gap-1.5 font-mono text-[10px] tracking-wide text-ink-3" title={label}>
    <span className="h-1 w-1 shrink-0 rounded-full bg-accent" />
    <span className="truncate">{label}</span>
  </div>
)

const Section = ({ n, title, right, children }: { n?: string; title: string; right?: React.ReactNode; children: React.ReactNode }) => (
  <section className="border-b border-line px-4 py-4">
    <div className="mb-3 flex items-center gap-2">
      {n && <span className="font-mono text-[10px] text-accent">{n}</span>}
      <h3 className="text-[13px] font-semibold tracking-wide">{title}</h3>
      <div className="ml-auto">{right}</div>
    </div>
    {children}
  </section>
)

const ghost = 'rounded-md border border-line px-2 py-1 text-[11px] text-ink-2 transition hover:border-accent/50 hover:text-accent disabled:opacity-40'
const actionBtn = 'rounded-md border border-line px-2.5 py-1 text-[11px] text-ink-2 transition hover:border-accent/60 hover:text-ink hover:bg-muted disabled:opacity-40'
const Err = ({ msg }: { msg: string }) => <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger">{msg}</div>
const Dots = () => <span className="inline-flex gap-1 align-middle">{[0, 1, 2].map((i) => <span key={i} className="h-1 w-1 animate-pulse rounded-full bg-accent" style={{ animationDelay: `${i * 150}ms` }} />)}</span>

export default function AiPanel({
  bookId,
  title,
  author,
  chapter,
  engine,
  request,
  question,
  activeTab,
  onTabChange,
  privateMode,
  onCite,
  onClose,
  onSaveToNote,
}: Props) {
  const settings = useAiSettings()
  const queue = useIndexQueue()
  const active = settings.providers[settings.active]
  const [settingsOpen, setSettingsOpen] = useState(false)
  const ctx: BookCtx = { bookId, title, chapter }

  const [tab, setTabState] = useState<AiTab>(activeTab ?? 'companion')
  const setTab = (t: AiTab) => {
    setTabState(t)
    onTabChange?.(t)
  }

  useEffect(() => {
    if (activeTab && activeTab !== tab) setTabState(activeTab)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab])

  // 临时复制成功状态提示
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copyText = (txt: string, id: string) => {
    void navigator.clipboard.writeText(txt)
    setCopiedId(id)
    setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 2000)
  }

  // ---------- 选区伴读 ----------
  const [sel, setSel] = useState<{ text: string; mode: SelectionMode; out: string; label?: string; err?: string; busy: boolean } | null>(null)
  const selAbort = useRef<AbortController>(undefined)
  const runSel = (text: string, mode: SelectionMode) => {
    selAbort.current?.abort()
    const ac = (selAbort.current = new AbortController())
    setSel({ text, mode, out: '', busy: true })
    runSelection(mode, text, ctx, (full) => setSel((s) => (s && !ac.signal.aborted ? { ...s, out: full } : s)), ac.signal)
      .then((r) => !ac.signal.aborted && setSel((s) => s && { ...s, out: r.text, label: r.label, busy: false }))
      .catch((e) => !ac.signal.aborted && setSel((s) => s && { ...s, err: friendly(e), busy: false }))
  }

  useEffect(() => {
    if (request) {
      if (request.mode === 'translate') {
        setTab('translate')
        setCustomInput(request.text)
        void runCustomTrans(request.text)
      } else {
        setTab('companion')
        runSel(request.text, request.mode)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.id])

  // ---------- 章节卡片 ----------
  const [card, setCard] = useState<ChapterCard | null>(null)
  const [cardState, setCardState] = useState<{ busy?: boolean; err?: string }>({})
  const cardAbort = useRef<AbortController>(undefined)
  useEffect(() => {
    let alive = true
    setCard(null)
    setCardState({})
    if (chapter) void cachedCard(bookId, chapter).then((c) => alive && setCard(c))
    return () => {
      alive = false
      cardAbort.current?.abort()
    }
  }, [bookId, chapter])

  const makeCard = async () => {
    const ac = (cardAbort.current = new AbortController())
    setCardState({ busy: true })
    try {
      const ch = await engine.current?.currentChapter()
      if (!ch?.text.trim()) throw new Error('当前章节没有可读取的正文')
      const c = await generateCard(ctx, ch, ac.signal)
      if (!ac.signal.aborted) (setCard(c), setCardState({}))
    } catch (e) {
      if (!ac.signal.aborted) setCardState({ err: friendly(e) })
    }
  }

  // ---------- 章节全文英译中 ----------
  const [trans, setTrans] = useState<TranslationResult | null>(null)
  const [transState, setTransState] = useState<{ busy?: boolean; err?: string; streamText?: string }>({})
  const transAbort = useRef<AbortController>(undefined)

  useEffect(() => {
    let alive = true
    setTrans(null)
    setTransState({})
    if (chapter) void cachedTranslation(bookId, chapter).then((t) => alive && setTrans(t))
    return () => {
      alive = false
      transAbort.current?.abort()
    }
  }, [bookId, chapter])

  // 段落级对照：译文出现后取当前章节的原文段落（译文按同一章节生成）
  const [transView, setTransView] = useState<'bi' | 'tr'>('bi')
  const [origParas, setOrigParas] = useState<string[] | null>(null)
  useEffect(() => {
    if (!trans) {
      setOrigParas(null)
      return
    }
    let alive = true
    void engine.current
      ?.currentChapter()
      .then((ch) => {
        if (alive) setOrigParas(ch ? splitParas(ch.text) : null)
      })
      .catch(() => {
        if (alive) setOrigParas(null)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trans, chapter])

  const makeChapterTrans = async () => {
    transAbort.current?.abort()
    const ac = (transAbort.current = new AbortController())
    setTransState({ busy: true, streamText: '' })
    try {
      const ch = await engine.current?.currentChapter()
      if (!ch?.text.trim()) throw new Error('当前章节没有可读取的正文')
      const r = await generateChapterTranslation(
        ctx,
        ch,
        (full) => {
          if (!ac.signal.aborted) setTransState((s) => ({ ...s, streamText: full }))
        },
        ac.signal,
      )
      if (!ac.signal.aborted) {
        setTrans(r)
        setTransState({})
      }
    } catch (e) {
      if (!ac.signal.aborted) setTransState({ err: friendly(e) })
    }
  }

  // 自选文本 / 自由翻译
  const [customInput, setCustomInput] = useState('')
  const [customTrans, setCustomTrans] = useState<{ text: string; label?: string; busy?: boolean; err?: string } | null>(null)
  const customAbort = useRef<AbortController>(undefined)

  const runCustomTrans = async (textToTrans?: string) => {
    const target = (textToTrans ?? customInput).trim()
    if (!target) return
    customAbort.current?.abort()
    const ac = (customAbort.current = new AbortController())
    setCustomTrans({ text: '', busy: true })
    try {
      const r = await runSelection(
        'translate',
        target,
        ctx,
        (full) => {
          if (!ac.signal.aborted) setCustomTrans((s) => (s ? { ...s, text: full } : s))
        },
        ac.signal,
      )
      if (!ac.signal.aborted) setCustomTrans({ text: r.text, label: r.label, busy: false })
    } catch (e) {
      if (!ac.signal.aborted) setCustomTrans({ text: '', err: friendly(e), busy: false })
    }
  }

  // ---------- 全文深度精读总结 ----------
  const [summary, setSummary] = useState<SummaryResult | null>(null)
  const [summaryState, setSummaryState] = useState<{ busy?: boolean; err?: string; streamText?: string }>({})
  const summaryAbort = useRef<AbortController>(undefined)

  useEffect(() => {
    let alive = true
    setSummary(null)
    setSummaryState({})
    void cachedBookSummary(bookId).then((s) => alive && setSummary(s))
    return () => {
      alive = false
      summaryAbort.current?.abort()
    }
  }, [bookId])

  const makeSummary = async () => {
    summaryAbort.current?.abort()
    const ac = (summaryAbort.current = new AbortController())
    setSummaryState({ busy: true, streamText: '' })
    try {
      if (!engine.current) throw new Error('阅读引擎尚未准备就绪')
      const chapters = await engine.current.extractChapters(ac.signal)
      if (!chapters.length) throw new Error('未能从本书中提取到章节文本，请确认书籍已正常加载')
      const tocTitles = chapters.map((c) => c.title)
      const r = await generateBookSummary(
        ctx,
        author || '',
        tocTitles,
        chapters,
        (full) => {
          if (!ac.signal.aborted) setSummaryState((s) => ({ ...s, streamText: full }))
        },
        ac.signal,
      )
      if (!ac.signal.aborted) {
        setSummary(r)
        setSummaryState({})
      }
    } catch (e) {
      if (!ac.signal.aborted) setSummaryState({ err: friendly(e) })
    }
  }

  // ---------- 全书问答 ----------
  const [idx, setIdx] = useState<IndexState | null>(null)
  const [building, setBuilding] = useState<string | null>(null)
  const [buildErr, setBuildErr] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [answers, setAnswers] = useState<(Answer & { busy?: boolean; err?: string })[]>([])
  const askAbort = useRef<AbortController>(undefined)
  const buildAbort = useRef<AbortController>(undefined)
  const feed = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void indexState(bookId).then(setIdx)
  }, [bookId, settings.embedding.model, settings.embedding.baseUrl, queue.version])

  useEffect(
    () => () => {
      askAbort.current?.abort()
      buildAbort.current?.abort()
      selAbort.current?.abort()
      transAbort.current?.abort()
      customAbort.current?.abort()
      summaryAbort.current?.abort()
    },
    [],
  )

  const build = async () => {
    const ac = (buildAbort.current = new AbortController())
    setBuildErr(null)
    try {
      const n = await buildIndex(bookId, (s) => engine.current!.extractChapters(s), setBuilding, ac.signal)
      setBuilding(`已索引 ${n} 个片段`)
      setIdx('ready')
      setTimeout(() => setBuilding(null), 1600)
    } catch (e) {
      setBuilding(null)
      if (!ac.signal.aborted) setBuildErr(friendly(e))
    }
  }

  const ask = async (text = q) => {
    const questionText = text.trim()
    if (!questionText || answers.some((a) => a.busy)) return
    setQ('')
    const ac = (askAbort.current = new AbortController())
    const history: ChatMessage[] = answers
      .filter((a) => !a.err)
      .flatMap((a) => [{ role: 'user', content: a.question }, { role: 'assistant', content: a.text }] as ChatMessage[])
    const i = answers.length
    const patch = (p: Partial<Answer & { busy?: boolean; err?: string }>) => setAnswers((as) => as.map((a, j) => (j === i ? { ...a, ...p } : a)))
    setAnswers((as) => [...as, { question: questionText, text: '', sources: [], label: modelLabel(settings.active, active.model), busy: true }])
    requestAnimationFrame(() => feed.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }))
    try {
      const r = await askBook(ctx, questionText, history, (full, sources) => patch({ text: full, sources }), ac.signal)
      patch({ ...r, busy: false })
    } catch (e) {
      patch({ busy: false, err: friendly(e) })
    }
  }

  // 外部提问：索引就绪则直接问，否则填入输入框并切到问答页
  useEffect(() => {
    if (!question) return
    setTab('qa')
    if (idx === 'ready') void ask(question.text)
    else setQ(question.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question?.id, idx === null])

  const cite = (s: StoredChunk | undefined) => s && onCite(s.target)

  return (
    <aside
      className="flex h-full min-w-0 w-full flex-col border-l border-line bg-surface"
      aria-label="AI 面板"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* 顶部两层：第一层服务商与模型、设置与收起；第二层功能标签 */}
      <header className="shrink-0 border-b border-line px-3 pt-3 pb-3">
        <div className="flex items-center gap-1.5">
          <select
            value={settings.active}
            onChange={(e) => void saveSettings({ ...settings, active: e.target.value as typeof settings.active })}
            aria-label="服务商"
            className="w-24 shrink-0 truncate rounded-md border border-line bg-muted px-2 py-1.5 text-xs text-ink outline-none transition hover:border-accent/60 focus:border-accent"
          >
            {PROVIDER_IDS.map((id) => (
              <option key={id} value={id}>
                {PROVIDERS[id].label}
                {settings.providers[id].apiKey ? '' : '（未配置）'}
              </option>
            ))}
          </select>
          {active?.apiKey ? (
            <select
              value={active.model}
              aria-label="模型"
              onChange={(e) => {
                const prov = settings.providers[settings.active]
                void saveSettings({
                  ...settings,
                  providers: {
                    ...settings.providers,
                    [settings.active]: { ...prov, model: e.target.value },
                  },
                })
              }}
              className="min-w-0 flex-1 truncate rounded-md border border-line bg-muted px-2 py-1.5 font-mono text-[11px] text-accent outline-none transition hover:border-accent/60 focus:border-accent"
            >
              {Array.from(new Set([active.model, ...(active.availableModels ?? [])])).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <button className="min-w-0 flex-1 truncate text-left text-xs text-accent underline-offset-2 hover:underline" onClick={() => setSettingsOpen(true)}>
              尚未配置 Key →
            </button>
          )}
          <button onClick={() => setSettingsOpen(true)} title="AI 设置" aria-label="AI 设置" className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-muted hover:text-ink">
            ⚙
          </button>
          <button onClick={onClose} title="收起（Alt+A）" aria-label="收起 AI 面板" className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-muted hover:text-ink">
            ⇥
          </button>
        </div>

        {/* 功能 Tab 导航 */}
        <div className="mt-3 grid grid-cols-4 gap-1 rounded-lg border border-line bg-canvas/60 p-1">
          <button
            onClick={() => setTab('companion')}
            title="伴读与选区交互"
            className={`truncate rounded-md py-1.5 text-center text-xs font-medium transition ${tab === 'companion' ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-2 hover:text-ink'}`}
          >
            伴读
          </button>
          <button
            onClick={() => setTab('translate')}
            title="英文书籍翻译"
            className={`truncate rounded-md py-1.5 text-center text-xs font-medium transition ${tab === 'translate' ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-2 hover:text-ink'}`}
          >
            翻译
          </button>
          <button
            onClick={() => setTab('summary')}
            title="全书深度精读总结"
            className={`truncate rounded-md py-1.5 text-center text-xs font-medium transition ${tab === 'summary' ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-2 hover:text-ink'}`}
          >
            总结
          </button>
          <button
            onClick={() => setTab('qa')}
            title="全书问答（RAG 检索）"
            className={`truncate rounded-md py-1.5 text-center text-xs font-medium transition ${tab === 'qa' ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-2 hover:text-ink'}`}
          >
            问答
          </button>
        </div>
      </header>

      {/* 滚动正文区域 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {privateMode && (
          <div className="m-4 mb-0 rounded-lg border border-amber/30 bg-amber/[0.06] px-3 py-2.5 text-[12px] leading-relaxed text-amber">
            🔒 本书已开启隐私模式，AI 功能不会向云端发送任何内容。可在工具栏关闭。
          </div>
        )}

        {/* ==================== 01 伴读 TAB ==================== */}
        {tab === 'companion' && (
          <>
            {/* 选区区 */}
            <Section n="01" title="选区交互">
              {sel ? (
                <>
                  <blockquote className="mb-3 line-clamp-3 border-l-2 border-accent/60 pl-3 text-[12.5px] leading-relaxed text-ink-2">{sel.text}</blockquote>
                  <div className="mb-3 flex gap-1">
                    {MODES.map((m) => (
                      <button
                        key={m.id}
                        onClick={() => runSel(sel.text, m.id)}
                        className={`rounded-md px-2.5 py-1 text-xs transition ${sel.mode === m.id ? 'bg-accent/15 text-accent' : 'text-ink-2 hover:text-ink'}`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {sel.err ? <Err msg={sel.err} /> : sel.out ? <Markdown text={sel.out} /> : <Dots />}
                  {sel.label && <Badge label={sel.label} />}
                </>
              ) : (
                <p className="text-[12.5px] leading-relaxed text-ink-3">
                  在正文中选中文字，浮动菜单可选择 <span className="text-ink-2">翻译 / 解释 / 大白话 / 讨论</span>，解析结果会实时呈现在这里。
                </p>
              )}
            </Section>

            {/* 本章要点卡片 */}
            <Section
              n="02"
              title="本章要点 · 遗留疑问"
              right={
                card && (
                  <button className={ghost} disabled={cardState.busy} onClick={makeCard}>
                    重新生成
                  </button>
                )
              }
            >
              <div className="mb-2 truncate text-[11px] text-ink-3">{chapter || '—'}</div>
              {cardState.err && <Err msg={cardState.err} />}
              {cardState.busy ? (
                <div className="text-[12px] text-ink-2">
                  阅读本章中 <Dots />
                </div>
              ) : card ? (
                <div className="space-y-3">
                  <ol className="space-y-1.5">
                    {card.points.map((p, i) => (
                      <li key={i} className="flex gap-2 text-[13px] leading-relaxed">
                        <span className="mt-[3px] font-mono text-[10px] text-accent">{String(i + 1).padStart(2, '0')}</span>
                        <span>{p}</span>
                      </li>
                    ))}
                  </ol>
                  {card.questions.length > 0 && (
                    <div className="rounded-lg border border-accent/25 bg-accent/[0.06] p-3">
                      <div className="mb-1.5 font-mono text-[10px] tracking-[0.16em] text-accent">遗留疑问</div>
                      <ul className="space-y-1">
                        {card.questions.map((x, i) => (
                          <li key={i} className="text-[12.5px] leading-relaxed text-ink/85">
                            ？{x}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <Badge label={`${card.label} · 已缓存`} />
                </div>
              ) : (
                <button className="btn-primary rounded-lg px-3 py-1.5 text-xs font-medium" disabled={!chapter} onClick={makeCard}>
                  生成本章卡片
                </button>
              )}
            </Section>
          </>
        )}

        {/* ==================== 02 翻译 TAB ==================== */}
        {tab === 'translate' && (
          <div className="space-y-4 p-4">
            {/* 本章全文英译中 */}
            <div className="rounded-xl border border-line bg-canvas/40 p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-mono text-[10px] tracking-wider text-accent">本章译文</div>
                  <h4 className="text-sm font-semibold text-ink">当前章节全文翻译</h4>
                </div>
                {trans && !transState.busy && (
                  <button className={ghost} onClick={makeChapterTrans}>
                    重新翻译
                  </button>
                )}
              </div>

              <div className="mt-1 truncate text-[11px] text-ink-3">{chapter ? `章节：${chapter}` : '未选择章节'}</div>

              {transState.err && <div className="mt-3"><Err msg={transState.err} /></div>}

              {transState.busy ? (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center gap-2 text-[12px] text-ink-2">
                    正在翻译本章正文 <Dots />
                    <button className="ml-auto text-ink-3 hover:text-ink text-[11px]" onClick={() => transAbort.current?.abort()}>
                      取消
                    </button>
                  </div>
                  {transState.streamText && (
                    <div className="rounded-lg border border-line/60 bg-muted/40 p-3">
                      <Markdown text={transState.streamText} />
                    </div>
                  )}
                </div>
              ) : trans ? (
                <div className="mt-3 space-y-3">
                  <div className="flex items-center gap-2">
                    <button
                      className={actionBtn}
                      onClick={() => copyText(trans.text, 'chapter-trans')}
                    >
                      {copiedId === 'chapter-trans' ? '✓ 已复制' : '📋 复制译文'}
                    </button>
                    {onSaveToNote && (
                      <button
                        className={actionBtn}
                        onClick={() => onSaveToNote(`\n\n### 📖 ${chapter} 译文\n\n${trans.text}`)}
                      >
                        📝 存入读书笔记
                      </button>
                    )}
                  </div>
                  {origParas && (
                    <div className="flex items-center gap-1 rounded-lg bg-muted p-0.5 text-[11px]">
                      {(['bi', 'tr'] as const).map((v) => (
                        <button
                          key={v}
                          onClick={() => setTransView(v)}
                          aria-pressed={transView === v}
                          className={`flex-1 rounded-md py-1 transition ${transView === v ? 'bg-surface font-medium text-ink shadow-sm ring-1 ring-line' : 'text-ink-3 hover:text-ink'}`}
                        >
                          {v === 'bi' ? '原文对照' : '仅译文'}
                        </button>
                      ))}
                    </div>
                  )}
                  {(() => {
                    if (!origParas || transView === 'tr') {
                      return (
                        <div className="rounded-lg border border-line/60 bg-muted/30 p-3 text-[13px] leading-relaxed">
                          <Markdown text={trans.text} />
                        </div>
                      )
                    }
                    const b = pairParas(origParas, splitParas(trans.text))
                    if (b.aligned) {
                      // 逐段对应：原文在上，译文在下，段落之间用竖线分隔
                      return (
                        <div className="space-y-3">
                          {b.pairs.map((p, i) => (
                            <div key={i} className="grid gap-1 border-l-2 border-accent/40 pl-3">
                              <p className="text-[12px] leading-relaxed text-ink-3">{p.src}</p>
                              <div className="text-[13px] leading-relaxed text-ink">
                                <Markdown text={p.tr} />
                              </div>
                            </div>
                          ))}
                        </div>
                      )
                    }
                    // 段落数不一致（译文合并或截断了段落）：不硬配对，分开显示
                    return (
                      <div className="space-y-2">
                        <p className="rounded-lg border border-amber/30 bg-amber-soft px-3 py-2 text-[12px] leading-relaxed text-amber">
                          原文 {b.src.length} 段，译文 {b.tr.length} 段，段落数不一致，无法逐段对照。下面是完整译文，原文可展开查看。
                        </p>
                        <div className="rounded-lg border border-line/60 bg-muted/30 p-3 text-[13px] leading-relaxed">
                          <Markdown text={trans.text} />
                        </div>
                        <details className="rounded-lg border border-line/60 p-3 text-[12px] leading-relaxed text-ink-2">
                          <summary className="cursor-pointer text-ink-3 hover:text-ink">查看原文（{b.src.length} 段）</summary>
                          <div className="mt-2 space-y-2">
                            {b.src.map((s, i) => (
                              <p key={i}>{s}</p>
                            ))}
                          </div>
                        </details>
                      </div>
                    )
                  })()}
                  <Badge label={`${trans.label} · 已缓存`} />
                </div>
              ) : (
                <div className="mt-3">
                  <p className="mb-3 text-[12px] leading-relaxed text-ink-3">
                    一键将当前整章英文翻译为信达雅的规范中文，保留段落逻辑并提炼核心术语。
                  </p>
                  <button
                    className="btn-primary rounded-lg px-3.5 py-1.5 text-xs font-medium"
                    disabled={!chapter}
                    onClick={makeChapterTrans}
                  >
                    翻译本章正文
                  </button>
                </div>
              )}
            </div>

            {/* 自选 / 划词文本英译中 */}
            <div className="rounded-xl border border-line bg-canvas/40 p-4">
              <div className="font-mono text-[10px] tracking-wider text-accent">划词译文</div>
              <h4 className="text-sm font-semibold text-ink">自选文本 / 划词深度翻译</h4>
              <p className="mt-0.5 text-[11px] text-ink-3">支持输入任意英文段落或从正文直接划词传入：</p>

              <div className="mt-3 space-y-2">
                <textarea
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  rows={3}
                  placeholder="在此粘贴或输入需要翻译的英文文字…"
                  className="w-full resize-none rounded-lg border border-line bg-canvas/70 p-2 text-xs leading-relaxed outline-none focus:border-accent/60 placeholder:text-ink-3"
                />
                <div className="flex items-center justify-between">
                  <button
                    className="btn-primary rounded-lg px-3 py-1 text-xs font-medium disabled:opacity-40"
                    disabled={!customInput.trim() || customTrans?.busy}
                    onClick={() => void runCustomTrans()}
                  >
                    {customTrans?.busy ? '翻译中…' : '深度翻译'}
                  </button>
                  {customTrans?.busy && (
                    <button className="text-xs text-ink-3 hover:text-ink" onClick={() => customAbort.current?.abort()}>
                      取消
                    </button>
                  )}
                </div>
              </div>

              {customTrans?.err && <div className="mt-3"><Err msg={customTrans.err} /></div>}

              {customTrans?.busy && !customTrans.text && (
                <div className="mt-3 text-[12px] text-ink-2">
                  AI 正在翻译与解析词汇 <Dots />
                </div>
              )}

              {customTrans?.text && (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <button
                      className={actionBtn}
                      onClick={() => copyText(customTrans.text, 'custom-trans')}
                    >
                      {copiedId === 'custom-trans' ? '✓ 已复制' : '📋 复制结果'}
                    </button>
                    {onSaveToNote && (
                      <button
                        className={actionBtn}
                        onClick={() => onSaveToNote(`\n\n### 🌐 划词译注\n\n${customTrans.text}`)}
                      >
                        📝 存入笔记
                      </button>
                    )}
                  </div>
                  <div className="rounded-lg border border-line/60 bg-muted/30 p-3">
                    <Markdown text={customTrans.text} />
                  </div>
                  {customTrans.label && <Badge label={customTrans.label} />}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== 03 全书总结 TAB ==================== */}
        {tab === 'summary' && (
          <div className="p-4 space-y-4">
            <div className="rounded-xl border border-line bg-canvas/40 p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-mono text-[10px] tracking-wider text-accent">全书总结</div>
                  <h4 className="text-sm font-semibold text-ink">全书深度精读总结</h4>
                </div>
                {summary && !summaryState.busy && (
                  <button className={ghost} onClick={makeSummary}>
                    重新生成
                  </button>
                )}
              </div>

              <div className="mt-1 text-[11px] text-ink-3 truncate">
                《{title}》{author ? `· ${author}` : ''}
              </div>

              {summaryState.err && <div className="mt-3"><Err msg={summaryState.err} /></div>}

              {summaryState.busy ? (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center gap-2 text-[12px] text-ink-2">
                    正在梳理全书各章逻辑并生成深度总结 <Dots />
                    <button className="ml-auto text-ink-3 hover:text-ink text-[11px]" onClick={() => summaryAbort.current?.abort()}>
                      取消
                    </button>
                  </div>
                  {summaryState.streamText && (
                    <div className="rounded-lg border border-line/60 bg-muted/40 p-3">
                      <Markdown text={summaryState.streamText} />
                    </div>
                  )}
                </div>
              ) : summary ? (
                <div className="mt-3 space-y-3">
                  <div className="flex items-center gap-2">
                    <button
                      className={actionBtn}
                      onClick={() => copyText(summary.text, 'book-summary')}
                    >
                      {copiedId === 'book-summary' ? '✓ 已复制' : '📋 复制全文'}
                    </button>
                    {onSaveToNote && (
                      <button
                        className={actionBtn}
                        onClick={() => onSaveToNote(`\n\n## 📑 全书精读总结\n\n${summary.text}`)}
                      >
                        📝 保存至读书笔记
                      </button>
                    )}
                  </div>
                  <div className="rounded-lg border border-line/60 bg-muted/30 p-3 text-[13px] leading-relaxed">
                    <Markdown text={summary.text} />
                  </div>
                  <Badge label={`${summary.label} · 已缓存`} />
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  <p className="text-[12px] leading-relaxed text-ink-2">
                    自动遍历全书章节脉络，跨篇章提炼全书核心主旨、思维架构逻辑、关键洞见、精辟金句与实践启示。
                  </p>
                  <ul className="space-y-1.5 text-[11.5px] text-ink-3">
                    <li className="flex items-center gap-2">
                      <span className="text-accent">✓</span> 🎯 核心主旨与中心思想剖析
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="text-accent">✓</span> 🗺️ 全书章节逻辑递进脉络全景
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="text-accent">✓</span> 💡 4-7 条全书核心论点与关键洞见
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="text-accent">✓</span> 💬 3-5 条经典金句与权威引述
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="text-accent">✓</span> 🚀 针对读者的实践启示与行动建议
                    </li>
                  </ul>
                  <button className="btn-primary w-full rounded-lg py-2 text-xs font-medium" onClick={makeSummary}>
                    一键生成全书总结
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== 04 全书问答 TAB ==================== */}
        {tab === 'qa' && (
          <Section
            title="全书问答（RAG 检索）"
            right={idx === 'ready' && !building && <button className={ghost} onClick={build}>重建索引</button>}
          >
            {idx !== 'ready' || building ? (
              <div className="rounded-lg border border-dashed border-line p-3 text-[12px] leading-relaxed text-ink-2">
                {building ? (
                  <div className="flex items-center gap-2">
                    <Dots /> {building}
                    <button className="ml-auto text-ink-3 hover:text-ink" onClick={() => buildAbort.current?.abort()}>
                      取消
                    </button>
                  </div>
                ) : isQueued(bookId) ? (
                  <div className="flex items-center gap-2">
                    <Dots /> 已加入后台索引，完成后即可提问
                  </div>
                ) : (
                  <>
                    <p className="mb-2">{idx === 'stale' ? '向量化模型已更换，需要重建本书索引。' : '导入后会在后台自动建立索引；未建立时可以在这里手动建立（分块 → 向量化 → 存入本地）。'}</p>
                    {(buildErr || queue.failed[bookId]) && <div className="mb-2"><Err msg={buildErr ?? queue.failed[bookId] ?? ''} /></div>}
                    <button className="btn-primary rounded-lg px-3 py-1.5 text-xs font-medium" onClick={build} disabled={idx === null}>
                      建立索引
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div ref={feed} className="space-y-5">
                {answers.length === 0 && <p className="text-[12.5px] leading-relaxed text-ink-3">例如：作者在第几章否定了什么前提？回答会标注出处，点击编号跳回原文。</p>}
                {answers.map((a, i) => (
                  <div key={i}>
                    <div className="mb-2 text-[13px] font-medium text-accent">› {a.question}</div>
                    {a.err ? (
                      <Err msg={a.err} />
                    ) : a.text ? (
                      <Markdown text={a.text} cites={a.sources.length} onCite={(n) => cite(a.sources[n - 1])} />
                    ) : (
                      <div className="text-[12px] text-ink-2">
                        {a.sources.length ? '组织答案' : '检索原文'} <Dots />
                      </div>
                    )}
                    {!a.busy && !a.err && a.sources.length > 0 && (
                      <details className="mt-2 group">
                        <summary className="cursor-pointer list-none font-mono text-[10.5px] text-ink-3 hover:text-ink">
                          ▸ {a.sources.length} 个原文片段
                        </summary>
                        <ul className="mt-2 space-y-1.5">
                          {a.sources.map((s, n) => (
                            <li key={s.idx}>
                              <button onClick={() => cite(s)} className="w-full rounded-md border border-line p-2 text-left transition hover:border-accent/50">
                                <div className="flex items-center gap-1.5 font-mono text-[10px] text-accent">
                                  <span>[{n + 1}]</span>
                                  <span className="truncate text-ink-2">{s.chapter}</span>
                                </div>
                                <div className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-ink-2">{s.text}</div>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {!a.busy && !a.err && <Badge label={a.label} />}
                  </div>
                ))}
              </div>
            )}
          </Section>
        )}
      </div>

      {/* 问答输入框（仅在问答标签且索引就绪时常驻底部） */}
      {tab === 'qa' && idx === 'ready' && !building && (
        <form className="shrink-0 border-t border-line p-3" onSubmit={(e) => (e.preventDefault(), void ask())}>
          <div className="flex items-end gap-2 rounded-xl border border-line bg-canvas/70 p-2 focus-within:border-accent/50">
            <textarea
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), void ask())
              }}
              rows={2}
              placeholder="向整本书提问…（Enter 发送）"
              className="min-h-0 flex-1 resize-none bg-transparent text-[13px] leading-relaxed outline-none placeholder:text-ink-3"
            />
            {answers.some((a) => a.busy) ? (
              <button type="button" onClick={() => askAbort.current?.abort()} className="rounded-lg border border-line px-2.5 py-1.5 text-xs text-ink-2">
                停止
              </button>
            ) : (
              <button type="submit" disabled={!q.trim()} className="btn-primary rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-40">
                问
              </button>
            )}
          </div>
        </form>
      )}

      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </aside>
  )
}
