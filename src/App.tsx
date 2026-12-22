/**
 * 应用根组件：书架 ⇄ 阅读器 两个视图，拖拽导入全局生效。
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { deleteBook, getBook, listBooks, touchBook, type BookRow } from '@/db/books'
import { importFiles, type ImportResult } from '@/import/importBook'
import { enqueueIndex } from '@/ai/rag/indexQueue'
import { migrateNightThemeToDay } from '@/reader/migrations'
import { removeFile } from '@/storage/fileStore'
import DropZone from '@/components/DropZone'
import Bookshelf from '@/components/Bookshelf'
import ErrorBoundary from '@/components/ErrorBoundary'
import LoadingState from '@/components/LoadingState'
import { useInterfacePrefs } from '@/reader/interfacePrefs'
// 阅读器（含 epub.js / pdf.js / Cytoscape）按需加载，书架首屏更快
const Reader = lazy(() => import('@/reader/Reader'))

export default function App() {
  const [interfacePrefs] = useInterfacePrefs()
  useEffect(() => {
    document.documentElement.style.fontSize = `${interfacePrefs.fontSize}px`
  }, [interfacePrefs.fontSize])
  const [books, setBooks] = useState<BookRow[]>([])
  const [loading, setLoading] = useState(true)
  const refreshSeq = useRef(0)
  const [open, setOpen] = useState<{ book: BookRow; jumpTo?: string; initialAiTab?: 'summary' | 'translate' } | null>(null)
  const [importing, setImporting] = useState(false)
  const [importTotal, setImportTotal] = useState(0)
  const [results, setResults] = useState<ImportResult[]>([])
  const [error, setError] = useState<string | null>(null)
  /** 本次会话选过的文件（按文件名），失败后可以重试 */
  const lastFiles = useRef(new Map<string, File>())

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current
    setLoading(true)
    setError(null)
    try {
      const rows = await listBooks()
      if (seq === refreshSeq.current) setBooks(rows)
    } catch (e) {
      if (seq === refreshSeq.current) setError(String(e))
    } finally {
      if (seq === refreshSeq.current) setLoading(false)
    }
  }, [])
  // 启动时先做一次性迁移（旧的深色阅读默认改为日间），再加载书架
  useEffect(() => {
    void migrateNightThemeToDay()
      .catch(() => {
        /* 迁移失败不影响使用，下次启动再试 */
      })
      .finally(() => void refresh())
  }, [refresh])

  /** 导入文件；重试时保留其余结果，只替换失败的那一条 */
  const runImport = useCallback(
    async (files: File[], retryName?: string) => {
      if (!files.length) return
      for (const f of files) lastFiles.current.set(f.name, f)
      setImporting(true)
      setImportTotal(retryName ? 1 : files.length)
      setResults((prev) => (retryName ? prev.filter((r) => !(r.status === 'error' && r.name === retryName)) : []))
      const done = await importFiles(files, (r) => {
        setResults((prev) => [...prev, r])
        void refresh()
      })
      setImporting(false)
      // 新书排入后台建立全书问答索引，不阻塞导入与阅读
      void enqueueIndex(done.flatMap((r) => (r.status === 'added' ? [{ bookId: r.book.id, title: r.book.title }] : [])))
    },
    [refresh],
  )
  const onFiles = useCallback((files: File[]) => runImport(files), [runImport])
  const onRetry = useCallback(
    (name: string) => {
      const f = lastFiles.current.get(name)
      if (f) void runImport([f], name)
    },
    [runImport],
  )

  /** 打开一本书；opts 可以是 jumpTo 字符串或 { jumpTo, initialAiTab } */
  const openBook = async (b: BookRow, opts?: { jumpTo?: string; initialAiTab?: 'summary' | 'translate' } | string) => {
    const jumpTo = typeof opts === 'string' ? opts : opts?.jumpTo
    const initialAiTab = typeof opts === 'object' ? opts?.initialAiTab : undefined
    try {
      await touchBook(b.id)
      const fresh = await getBook(b.id)
      setOpen({ book: fresh ?? b, jumpTo, initialAiTab })
    } catch (e) {
      console.error('打开书籍失败，回退打开:', e)
      setOpen({ book: b, jumpTo, initialAiTab })
    }
  }
  const openById = async (id: string, jumpTo?: string) => {
    const b = await getBook(id)
    if (b) await openBook(b, jumpTo)
  }

  const removeBook = async (b: BookRow) => {
    await deleteBook(b.id)
    await removeFile(b.file_path)
    if (b.cover_path) await removeFile(b.cover_path)
    // PDF 重排缓存（含旧版本）；按需加载，不把重排模块打进书架首屏
    const { removeFlowCache } = await import('@/reader/flow/loadFlowDoc')
    await removeFlowCache(b.id)
    void refresh()
  }

  return (
    <DropZone onFiles={onFiles}>
      {error && books.length > 0 && <div role="alert" className="bg-danger/10 px-4 py-2 text-sm text-danger">书架刷新失败：{error}<button className="ml-4 underline" onClick={() => void refresh()}>重试</button></div>}
      {open ? (
        <ErrorBoundary onReset={() => setOpen(null)}>
          <Suspense fallback={<LoadingState label="正在准备阅读器…" />}>
            <Reader
              key={`${open.book.id}|${open.jumpTo ?? ''}|${open.initialAiTab ?? ''}`}
              book={open.book}
              jumpTo={open.jumpTo}
              initialAiTab={open.initialAiTab}
              onOpenBook={(id, t) => void openById(id, t)}
              onBack={() => {
                setOpen(null)
                void refresh()
              }}
            />
          </Suspense>
        </ErrorBoundary>
      ) : books.length === 0 && (loading || error) ? (
        <LoadingState shelf label="正在加载书架…" error={error ? `书架加载失败：${error}` : null} onRetry={error ? () => void refresh() : undefined} />
      ) : (
        <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto" aria-label="书架内容">
          <Bookshelf
            books={books}
            importing={importing}
            results={results}
            onOpen={(b) => void openBook(b)}
            onOpenById={(id) => void openById(id)}
            onChanged={refresh}
            onDelete={removeBook}
            importTotal={importTotal}
            onPickFiles={onFiles}
            onRetry={onRetry}
            onDismissResults={() => setResults([])}
          />
        </div>
      )}
    </DropZone>
  )
}
