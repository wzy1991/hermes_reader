/**
 * PDF 综合阅读引擎：
 * 1. 秒开原版：默认立即加载原版 Canvas 页面（0 延迟直接看封面/正文，支持扫描版与全部 PDF）；
 * 2. 重排：没有缓存时后台整本重排（进度显示在切换按钮上），结果缓存；扫描版检测到后隐藏入口；
 *    重排全文同时供原版模式的文字层对齐 —— 选中、高亮、搜索闪烁在原版页上同样可用；
 * 3. 统一代理：ReaderHandle 转发给当前引擎。原版模式下的搜索 / 正文抽取 / 当前章节基于重排文本，
 *    位置 "pdf:<页>" 与 "flow:<偏移>" 借助 FlowDoc.pages 互转 —— 标注、AI 引用、跨书跳转在两种模式下都能定位。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { EngineProps, ReaderHandle, Relocation } from '../types'
import FlowReader from '../flow/FlowReader'
import PdfPageReader from './PdfPageReader'
import { chapterIndexFor, decodeFlow, encodeOffset, encodeRange, flowChapters, pdfPageAt, pdfPageOffset, searchFlow, type FlowDoc } from '../flow/flowDoc'
import { cachedPdfDoc, loadFlowDoc, ScannedPdfError } from '../flow/loadFlowDoc'

type CacheState = 'probing' | 'ready' | 'scanned' | 'none'

const pageOf = (pos: string | null | undefined) => {
  const m = pos?.match(/^pdf:(\d+)/)
  return m ? Number(m[1]) : null
}

const PdfReader = forwardRef<ReaderHandle, EngineProps>(function PdfReader(props, ref) {
  const { bookId, filePath } = props
  // 默认使用原版页面模式秒开；上次停在重排位置（或跳转目标是重排范围）则直接进重排
  const [mode, setMode] = useState<'page' | 'flow'>(props.initialPos?.startsWith('flow:') ? 'flow' : 'page')
  const [startPos, setStartPos] = useState(props.initialPos)
  const [cache, setCache] = useState<CacheState>('probing')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [flowDoc, setFlowDoc] = useState<FlowDoc | null>(null)

  const doc = useRef<FlowDoc | null>(null)
  const lastPos = useRef(props.initialPos)
  const navSeq = useRef(0)
  const modeRef = useRef(mode)
  modeRef.current = mode
  const pageReaderRef = useRef<ReaderHandle>(null)
  const flowReaderRef = useRef<ReaderHandle>(null)
  const alive = useRef(true)
  const cb = useRef(props)
  cb.current = props

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const showNotice = useCallback((t: string) => {
    setNotice(t)
    setTimeout(() => alive.current && setNotice((n) => (n === t ? null : n)), 4000)
  }, [])

  /** 取重排文本：没有就整本重排（显示进度）；扫描版抛 ScannedPdfError */
  const ensureDoc = useCallback(async (): Promise<FlowDoc> => {
    if (doc.current) return doc.current
    if (alive.current) setBusy('重排中…')
    try {
      const d = await loadFlowDoc(bookId, 'pdf', filePath, (n, t) => alive.current && setBusy(`重排中 ${n}/${t} 页`))
      doc.current = d
      if (alive.current) (setFlowDoc(d), setCache('ready'))
      return d
    } catch (e) {
      if (e instanceof ScannedPdfError && alive.current) setCache('scanned')
      throw e
    } finally {
      if (alive.current) setBusy(null)
    }
  }, [bookId, filePath])

  // 读取已有重排缓存；没有则后台重排（原版页的文字层标注依赖它）
  useEffect(() => {
    void cachedPdfDoc(bookId).then((r) => {
      if (!alive.current) return
      if (r.state === 'ready') (doc.current = r.doc), setFlowDoc(r.doc)
      setCache(r.state)
      if (r.state === 'none') void ensureDoc().catch(() => {})
    })
  }, [bookId, ensureDoc])

  const onRelocate = useCallback((r: Relocation) => {
    lastPos.current = r.pos
    const d = doc.current
    const p = pageOf(r.pos)
    // 原版目录就绪后保留它的章节名；后台重排的自动分节不能覆盖原始目录。
    if (d && p && !r.chapterTarget) {
      const o = pdfPageOffset(d, p)
      if (o != null) r = { ...r, chapter: d.chapters[chapterIndexFor(d, o)]?.title || r.chapter }
    }
    cb.current.onRelocate(r)
  }, [])

  const toFlow = useCallback(async () => {
    const seq = ++navSeq.current
    try {
      const d = await ensureDoc()
      const p = pageOf(lastPos.current)
      const o = p ? pdfPageOffset(d, p) : null
      if (!alive.current || seq !== navSeq.current) return
      setStartPos(o != null ? encodeOffset(o) : decodeFlow(lastPos.current) ? lastPos.current : null)
      setMode('flow')
    } catch (e) {
      if (alive.current) showNotice(e instanceof ScannedPdfError ? e.message : `重排失败：${e instanceof Error ? e.message : e}`)
    }
  }, [ensureDoc, showNotice])

  const toPage = useCallback(() => {
    navSeq.current++
    const d = doc.current
    const f = decodeFlow(lastPos.current)
    const p = d && f ? pdfPageAt(d, f.start) : pageOf(lastPos.current)
    setStartPos(p ? `pdf:${p}` : null)
    setMode('page')
  }, [])

  const onLoadError = useCallback(
    (e: unknown) => {
      if (!(e instanceof ScannedPdfError)) return
      setCache('scanned')
      showNotice(e.message)
      toPage()
    },
    [showNotice, toPage],
  )

  useImperativeHandle(
    ref,
    () => {
      const active = () => (mode === 'flow' ? flowReaderRef.current : pageReaderRef.current)
      return {
        goTo(target: string) {
          const seq = ++navSeq.current
          const page = pageOf(target)
          const flow = decodeFlow(target)
          if (mode === 'flow') {
            if (flow) return flowReaderRef.current?.goTo(target)
            const o = page && doc.current ? pdfPageOffset(doc.current, page) : null
            if (o != null) flowReaderRef.current?.goTo(encodeOffset(o))
            return
          }
          if (!flow) return pageReaderRef.current?.goTo(target)
          // 原版模式下跳到重排范围（标注、搜索命中、AI 引用）：换算成页码
          void ensureDoc()
            .then((d) => {
              if (!alive.current || seq !== navSeq.current || modeRef.current !== 'page') return
              const p = pdfPageAt(d, flow.start)
              if (p) pageReaderRef.current?.goTo(`pdf:${p}`)
            })
            .catch(() => {})
        },
        next: () => { navSeq.current++; active()?.next() },
        prev: () => { navSeq.current++; active()?.prev() },
        scrollLines: (dir) => { navSeq.current++; active()?.scrollLines(dir) },
        clearSelection: () => active()?.clearSelection(),
        async search(q, signal) {
          if (mode === 'flow') return flowReaderRef.current?.search(q, signal) ?? []
          let d: FlowDoc
          try {
            d = await ensureDoc()
          } catch {
            return [] // 扫描版无文字可搜
          }
          return searchFlow(d, q).map((h) => ({ target: encodeRange(h.start, h.end), chapter: d.chapters[h.chapter]?.title ?? '', excerpt: h.excerpt }))
        },
        async extractChapters(signal) {
          if (mode === 'flow') return flowReaderRef.current?.extractChapters(signal) ?? []
          return flowChapters(await ensureDoc())
        },
        async currentChapter() {
          if (mode === 'flow') return flowReaderRef.current?.currentChapter() ?? null
          const d = await ensureDoc()
          const o = pdfPageOffset(d, pageOf(lastPos.current) ?? 1) ?? 0
          const c = d.chapters[chapterIndexFor(d, o)]
          return c ? { title: c.title, text: d.text.slice(c.start, c.end) } : null
        },
      }
    },
    [mode, ensureDoc],
  )

  const engineProps = { ...props, initialPos: startPos, onRelocate }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* 扫描版不提供重排入口；未知（尚未重排过）时也允许尝试 */}
      {(cache === 'ready' || cache === 'none') && (
        <div className="absolute top-3 right-4 z-20">
          <button
            onClick={() => (mode === 'page' ? void toFlow() : toPage())}
            disabled={!!busy}
            title={mode === 'page' ? '切换到流式重排' : '切换到原版页面'}
            className="flex items-center gap-1.5 rounded-lg border border-line bg-canvas/80 px-2.5 py-1 text-xs text-ink-2 backdrop-blur transition hover:border-accent/60 hover:text-ink disabled:opacity-60"
          >
            <span className="font-mono text-[10px] text-accent">{mode === 'page' ? '原版' : '重排'}</span>
            <span>⇄</span>
            <span>{busy ?? (mode === 'page' ? '重排模式' : '原版页面')}</span>
          </button>
        </div>
      )}
      {notice && (
        <div className="absolute top-14 left-1/2 z-20 -translate-x-1/2 glass px-4 py-2 text-xs text-ink">{notice}</div>
      )}

      {mode === 'flow' ? (
        <FlowReader ref={flowReaderRef} format="pdf" {...engineProps} onLoadError={onLoadError} />
      ) : (
        <PdfPageReader ref={pageReaderRef} isScanned={cache === 'scanned'} flowDoc={flowDoc} {...engineProps} />
      )}
    </div>
  )
})

export default PdfReader
