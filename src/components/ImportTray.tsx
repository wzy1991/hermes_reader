/**
 * 导入托盘（右下角）：逐本显示导入结果与失败原因，并汇总后台索引的进度。
 * 失败的书可以直接重试；关闭会清除导入结果与索引失败记录。
 */
import type { ImportResult } from '@/import/importBook'
import type { IndexQueueState } from '@/ai/rag/indexQueue'

interface Props {
  importing: boolean
  /** 本次选择的文件数（用于显示"导入 2/5"） */
  total: number
  results: ImportResult[]
  index: IndexQueueState
  onRetry: (name: string) => void
  onDismiss: () => void
}

const CHIP: Record<ImportResult['status'], { text: string; cls: string }> = {
  added: { text: '已导入', cls: 'bg-accent/15 text-accent' },
  duplicate: { text: '已存在', cls: 'bg-ink/[0.06] text-ink-2' },
  error: { text: '失败', cls: 'bg-danger/10 text-danger' },
}

export default function ImportTray({ importing, total, results, index, onRetry, onDismiss }: Props) {
  const failedIndex = Object.keys(index.failed).length
  const indexBusy = !!index.running || index.waiting.length > 0 || failedIndex > 0
  if (!importing && results.length === 0 && !indexBusy) return null

  const added = results.filter((r) => r.status === 'added').length
  const errors = results.filter((r): r is Extract<ImportResult, { status: 'error' }> => r.status === 'error')

  return (
    <section aria-label="导入与索引进度" className="glass fixed right-6 bottom-6 z-40 w-80 p-3.5 text-xs">
      {(importing || results.length > 0) && (
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink">
              {importing
                ? total > 1
                  ? `正在导入 ${results.length}/${total}`
                  : '正在导入…'
                : `已导入 ${added} 本${errors.length ? `，${errors.length} 本失败` : ''}`}
            </span>
            {!importing && (
              <button onClick={onDismiss} aria-label="关闭提示" className="text-ink-3 hover:text-ink">
                ✕
              </button>
            )}
          </div>
          <ul className="mt-2 max-h-44 space-y-1.5 overflow-y-auto">
            {results.map((r, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${CHIP[r.status].cls}`}>{CHIP[r.status].text}</span>
                <span className="min-w-0 flex-1 truncate text-ink-2">{r.status === 'error' ? r.name : r.book.title}</span>
                {r.status === 'error' && (
                  <button onClick={() => onRetry(r.name)} className="shrink-0 text-accent hover:underline">
                    重试
                  </button>
                )}
              </li>
            ))}
          </ul>
          {errors.length > 0 && (
            <ul className="mt-2 space-y-1 border-t border-line pt-2 text-[11px] leading-relaxed text-danger">
              {errors.map((r, i) => (
                <li key={i}>
                  {r.name}：{r.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {indexBusy && (
        <div className={`${results.length || importing ? 'mt-3 border-t border-line pt-3' : ''}`}>
          <p className="font-medium text-ink">全书问答索引</p>
          {index.running && (
            <p className="mt-1 truncate text-ink-2">
              《{index.running.title}》 · {index.running.msg}
            </p>
          )}
          {index.waiting.length > 0 && <p className="mt-1 text-ink-3">排队中 {index.waiting.length} 本</p>}
          {failedIndex > 0 && (
            <p className="mt-1 flex items-center justify-between gap-2 text-danger">
              <span>{failedIndex} 本未能建立索引，可在问答页查看原因</span>
              {!index.running && index.waiting.length === 0 && (
                <button onClick={onDismiss} className="shrink-0 text-ink-3 hover:text-ink">
                  知道了
                </button>
              )}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
