import { useEffect, useMemo, useRef, useState } from 'react'
import { driveThumbnail, type DriveBook, type DriveSession } from '@/import/googleDrive'

const colors: Record<string, string> = {
  EPUB: '#396b63', PDF: '#a05342', TXT: '#58677b', MOBI: '#795c81', AZW3: '#326586',
}
const pageSize = 60
const formatOf = (book: DriveBook) => book.name.slice(book.name.lastIndexOf('.') + 1).toUpperCase()
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })

export function driveSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return Math.ceil(bytes / 1024) + ' KB'
  return (bytes / 1024 ** 2).toFixed(1) + ' MB'
}

function Cover({ book, auth }: { book: DriveBook; auth: DriveSession }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [src, setSrc] = useState('')
  const format = formatOf(book)
  useEffect(() => {
    const link = book.thumbnailLink
    if (!link || !ref.current || !window.IntersectionObserver) return
    const controller = new AbortController()
    let objectUrl = ''
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      driveThumbnail(link, auth, controller.signal).then(blob => {
        if (blob && !controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob)
          setSrc(objectUrl)
        }
      }).catch(() => { /* A missing or expired thumbnail keeps the format cover. */ })
    })
    observer.observe(ref.current)
    return () => {
      observer.disconnect()
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [auth, book.thumbnailLink])

  return <span ref={ref} aria-hidden="true" style={{ backgroundColor: colors[format] }}
    className="relative flex h-[5.25rem] w-[3.75rem] shrink-0 flex-col items-center justify-center gap-2 overflow-hidden rounded-l-sm rounded-r-md bg-linear-to-br from-white/15 to-black/15 text-white shadow-sm">
    <svg width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1" className="ml-1 opacity-80">
      <path d="M3 6q7-2 13 3 6-5 13-3v18q-7-2-13 3-6-5-13-3zM16 9v18" />
      <path d="M6 11q3-1 7 1m-7 3q3-1 7 1m6-4q4-2 7-1m-7 5q4-2 7-1" />
    </svg>
    <span className="ml-1 font-mono text-[10px] font-semibold tracking-wider">{format}</span>
    {src && <img src={src} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" onError={() => setSrc('')} />}
    <span className="absolute inset-y-0 left-0 w-1.5 border-r border-white/20 bg-black/15" />
  </span>
}

interface Props {
  auth: DriveSession
  books: DriveBook[]
  scanning: boolean
  working: boolean
  readingId?: string
  onRead: (book: DriveBook) => void
}

export default function DriveGrid({ auth, books, scanning, working, readingId, onRead }: Props) {
  const [query, setQuery] = useState('')
  const [format, setFormat] = useState('全部')
  const [sort, setSort] = useState('recent')
  const [page, setPage] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const found = books.filter(book => (format === '全部' || format === formatOf(book))
      && book.name.toLowerCase().includes(keyword))
    if (sort === 'name') found.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
    if (sort === 'size') found.sort((a, b) => Number(b.size || 0) - Number(a.size || 0))
    return found
  }, [books, query, format, sort])

  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [page, format, query, sort])
  const pageCount = Math.ceil(filtered.length / pageSize)
  return <>
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-3 sm:px-5">
      <label className="relative min-w-40 flex-1">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="absolute top-2.5 left-3 size-4 text-ink-3">
          <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
        </svg>
        <input type="search" aria-label="搜索云盘图书" placeholder="搜索书名或文件名" value={query}
          onChange={e => { setQuery(e.target.value); setPage(0) }}
          className="h-9 w-full rounded-lg border border-line bg-canvas pr-3 pl-9 text-sm" />
      </label>
      <div className="order-last flex w-full gap-1 overflow-auto lg:order-none lg:w-auto" role="group" aria-label="筛选格式">
        {['全部', ...Object.keys(colors)].map(item =>
          <button key={item} aria-pressed={item === format} onClick={() => { setFormat(item); setPage(0) }}
            className={`shrink-0 rounded-lg px-2.5 py-2 text-xs font-medium ${item === format ? 'bg-accent text-white' : 'text-ink-2 hover:bg-muted'}`}>
            {item}
          </button>)}
      </div>
      <select aria-label="图书排序" className="h-9 rounded-lg border border-line bg-surface px-2 text-xs text-ink-2"
        value={sort} onChange={e => { setSort(e.target.value); setPage(0) }}>
        <option value="recent">最近修改</option><option value="name">书名排序</option><option value="size">文件从大到小</option>
      </select>
    </div>
    <ul ref={list} aria-label="云盘图书" className="grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] content-start gap-2.5 overflow-y-auto overscroll-contain bg-canvas px-4 py-3 sm:px-5">
      {filtered.slice(page * pageSize, (page + 1) * pageSize).map(book => {
        const locked = book.capabilities?.canDownload === false
        const active = book.id === readingId
        const modified = book.modifiedTime ? Date.parse(book.modifiedTime) : NaN
        return <li key={book.id} className="min-w-0">
          <button type="button" title={book.name} disabled={working || locked}
            onClick={() => onRead(book)}
            className={`group flex h-full w-full items-center gap-3 rounded-xl border bg-surface p-2.5 text-left shadow-xs transition enabled:cursor-pointer enabled:hover:border-accent/60 enabled:hover:shadow-md ${active ? 'border-accent ring-1 ring-accent' : 'border-line'} ${locked ? 'opacity-65' : ''}`}>
            <Cover book={book} auth={auth} />
            <span className="flex h-[5.25rem] min-w-0 flex-1 flex-col">
              <span className="line-clamp-2 break-all text-sm leading-5 font-semibold group-hover:text-accent">{book.name.slice(0, book.name.lastIndexOf('.')) || book.name}</span>
              <span className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-ink-2">
                <span className="font-semibold" style={{ color: colors[formatOf(book)] }}>{formatOf(book)}</span>
                {book.size && driveSize(Number(book.size))}
              </span>
              <span className="mt-auto flex items-center justify-between gap-1">
                <span className="truncate text-[11px] text-ink-3">{Number.isFinite(modified) && date.format(modified)}</span>
                <span className="shrink-0 rounded-md bg-accent/10 px-2 py-1 text-xs font-medium text-accent">
                  {locked ? '禁止下载' : active ? '打开中…' : '阅读'}
                </span>
              </span>
            </span>
          </button>
        </li>
      })}
      {!filtered.length && <li className="col-span-full py-12 text-center text-sm text-ink-2">
        {scanning ? '正在查找图书…' : books.length ? '没有匹配的图书，请调整搜索词或格式。' : '云盘中没有支持的图书。'}
      </li>}
    </ul>
    <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-5 py-2 text-xs text-ink-2">
      <span>{filtered.length === books.length ? '共 ' + books.length + ' 本' : '匹配 ' + filtered.length + ' / ' + books.length + ' 本'}</span>
      {pageCount > 1 && <div className="flex items-center gap-3">
        <button className="rounded-md border border-line px-2 py-1 enabled:hover:bg-muted disabled:opacity-40" disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
        <span>{page + 1} / {pageCount}</span>
        <button className="rounded-md border border-line px-2 py-1 enabled:hover:bg-muted disabled:opacity-40" disabled={page + 1 === pageCount} onClick={() => setPage(page + 1)}>下一页</button>
      </div>}
    </footer>
  </>
}
