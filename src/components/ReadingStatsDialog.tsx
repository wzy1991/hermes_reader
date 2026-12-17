/**
 * 阅读时长记录与统计弹窗。
 * 展示今日阅读、累计总时长、目标达成数、近7天走势图、书籍时长排行及完整阅读流水记录。
 */
import { useEffect, useState } from 'react'
import {
  deleteReadingSession,
  getReadingStats,
  listRecentReadingSessions,
  type ReadingSessionWithBook,
  type ReadingStatsSummary,
} from '@/db/readingSessions'
import { flushDb } from '@/db/driver'
import { ConfirmDialog } from './Dialog'

interface Props {
  onClose: () => void
  onOpenBook?: (bookId: string) => void
}

/** 将毫秒转换为人类可读的文字（如：2 小时 15 分钟 或 45 分钟） */
export function formatDurationHuman(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds} 秒`
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)

  if (hours > 0) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`
  }
  return `${minutes} 分钟`
}

/** 格式化时间戳为 MM-DD HH:mm */
function formatTimeRange(start: number, end: number): string {
  const s = new Date(start)
  const e = new Date(end)
  const m = String(s.getMonth() + 1).padStart(2, '0')
  const d = String(s.getDate()).padStart(2, '0')
  const sh = String(s.getHours()).padStart(2, '0')
  const sm = String(s.getMinutes()).padStart(2, '0')
  const eh = String(e.getHours()).padStart(2, '0')
  const em = String(e.getMinutes()).padStart(2, '0')
  return `${m}-${d} ${sh}:${sm} ~ ${eh}:${em}`
}

export default function ReadingStatsDialog({ onClose, onOpenBook }: Props) {
  const [tab, setTab] = useState<'overview' | 'history'>('overview')
  const [stats, setStats] = useState<ReadingStatsSummary | null>(null)
  const [sessions, setSessions] = useState<ReadingSessionWithBook[]>([])
  const [loading, setLoading] = useState(true)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const reload = async () => {
    try {
      const [st, ss] = await Promise.all([getReadingStats(), listRecentReadingSessions(100)])
      setStats(st)
      setSessions(ss)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void reload()
  }, [])

  // 支持 Escape 快捷键关闭
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const handleDeleteSession = async (id: string) => {
    await deleteReadingSession(id)
    await flushDb()
    setDeletingId(null)
    void reload()
  }

  // 计算近 7 天最高值，用于柱状图高度缩放
  const maxDayMs = Math.max(1, ...(stats?.last_7_days.map((d) => d.duration_ms) ?? [1]))

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="stats-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs animate-in fade-in"
      onClick={onClose}
    >
      <div
        className="glass relative flex h-[85vh] max-h-[680px] w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl ring-1 ring-line animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部标题栏与 Tab 切换 */}
        <div className="flex shrink-0 items-center justify-between border-b border-line px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/10 text-accent">
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            </div>
            <div>
              <h2 id="stats-title" className="text-base font-semibold text-ink">
                阅读时长与记录
              </h2>
              <p className="text-xs text-ink-3">记录每一次沉浸专注，见证知识积累</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex rounded-lg bg-muted p-0.5 text-xs">
              <button
                onClick={() => setTab('overview')}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  tab === 'overview' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
                }`}
              >
                统计总览
              </button>
              <button
                onClick={() => setTab('history')}
                className={`rounded-md px-3 py-1 font-medium transition ${
                  tab === 'history' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
                }`}
              >
                明细记录 ({sessions.length})
              </button>
            </div>

            <button
              onClick={onClose}
              aria-label="关闭"
              className="rounded-lg p-1.5 text-ink-3 hover:bg-muted hover:text-ink transition"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        {/* 内容主体 */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {loading ? (
            <div className="grid h-64 place-items-center text-xs text-ink-3">正在加载阅读统计…</div>
          ) : tab === 'overview' ? (
            <>
              {/* 四格关键统计指标 */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-line bg-surface/60 p-3.5">
                  <div className="text-[11px] font-medium text-ink-3">今日阅读</div>
                  <div className="mt-1 font-mono text-xl font-bold tracking-tight text-accent">
                    {formatDurationHuman(stats?.today_duration_ms ?? 0)}
                  </div>
                </div>

                <div className="rounded-xl border border-line bg-surface/60 p-3.5">
                  <div className="text-[11px] font-medium text-ink-3">累计总时长</div>
                  <div className="mt-1 font-mono text-xl font-bold tracking-tight text-ink">
                    {formatDurationHuman(stats?.total_duration_ms ?? 0)}
                  </div>
                </div>

                <div className="rounded-xl border border-line bg-surface/60 p-3.5">
                  <div className="text-[11px] font-medium text-ink-3">阅读天数</div>
                  <div className="mt-1 font-mono text-xl font-bold tracking-tight text-ink">
                    {stats?.active_days ?? 0} <span className="text-xs font-normal text-ink-3">天</span>
                  </div>
                </div>

                <div className="rounded-xl border border-line bg-surface/60 p-3.5">
                  <div className="text-[11px] font-medium text-ink-3">目标达成</div>
                  <div className="mt-1 font-mono text-xl font-bold tracking-tight text-emerald-600 dark:text-emerald-400">
                    {stats?.completed_goals ?? 0} <span className="text-xs font-normal text-ink-3">次</span>
                  </div>
                </div>
              </div>

              {/* 近 7 天阅读走势图 */}
              <div className="rounded-xl border border-line bg-surface/60 p-4">
                <div className="flex items-center justify-between pb-3">
                  <span className="text-xs font-semibold text-ink">近 7 天阅读趋势</span>
                  <span className="text-[11px] text-ink-3">每日有效专注时长</span>
                </div>
                <div className="flex h-36 items-end gap-2 pt-4 px-2">
                  {stats?.last_7_days.map((d) => {
                    const heightPercent = Math.max(8, (d.duration_ms / maxDayMs) * 100)
                    const isToday = d.date === stats.last_7_days[stats.last_7_days.length - 1]?.date
                    return (
                      <div key={d.date} className="group relative flex flex-1 flex-col items-center gap-1.5 h-full justify-end">
                        {/* 悬浮气泡提示 */}
                        <div className="pointer-events-none absolute -top-7 hidden rounded-md bg-ink px-1.5 py-0.5 text-[10px] text-surface shadow-xs group-hover:block whitespace-nowrap z-10 font-mono">
                          {formatDurationHuman(d.duration_ms)}
                        </div>

                        {/* 柱条 */}
                        <div
                          className={`w-full max-w-[32px] rounded-t-md transition-all duration-300 ${
                            isToday ? 'bg-accent' : d.duration_ms > 0 ? 'bg-accent/60 hover:bg-accent' : 'bg-line/60'
                          }`}
                          style={{ height: `${heightPercent}%` }}
                        />

                        {/* X 轴日期标签 */}
                        <span className={`text-[10px] font-mono ${isToday ? 'font-bold text-accent' : 'text-ink-3'}`}>
                          {d.label}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* 每本书阅读时长排行 */}
              <div className="rounded-xl border border-line bg-surface/60 p-4">
                <div className="flex items-center justify-between pb-2 border-b border-line">
                  <span className="text-xs font-semibold text-ink">各书阅读时长分布</span>
                  <span className="text-[11px] text-ink-3">按总时长降序</span>
                </div>
                {stats?.book_stats.length === 0 ? (
                  <div className="py-6 text-center text-xs text-ink-3">暂无书籍阅读记录</div>
                ) : (
                  <div className="divide-y divide-line/60">
                    {stats?.book_stats.map((b) => {
                      const percent = stats.total_duration_ms > 0
                        ? Math.round((b.duration_ms / stats.total_duration_ms) * 100)
                        : 0
                      return (
                        <div key={b.book_id} className="flex items-center justify-between py-2.5 gap-4">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-xs font-medium text-ink">{b.title}</span>
                              <span className="rounded-sm bg-muted px-1.5 py-0.2 text-[10px] text-ink-3">
                                {b.session_count} 次阅读
                              </span>
                            </div>
                            <div className="mt-1 h-1 w-full max-w-[200px] overflow-hidden rounded-full bg-line">
                              <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-mono text-xs font-semibold text-ink">
                              {formatDurationHuman(b.duration_ms)}
                            </div>
                            <div className="text-[10px] text-ink-3">{percent}% 占比</div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            /* 明细记录列表 */
            <div className="space-y-2">
              {sessions.length === 0 ? (
                <div className="py-16 text-center text-xs text-ink-3">
                  暂无阅读记录，打开任意一本书开始阅读吧！
                </div>
              ) : (
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface/60 p-3 hover:bg-muted/40 transition"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium text-ink">{s.book_title}</span>
                        {s.completed === 1 ? (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                            🎉 目标已达成
                          </span>
                        ) : s.target_ms ? (
                          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-ink-3">
                            目标 {Math.round(s.target_ms / 60000)}m
                          </span>
                        ) : (
                          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-ink-3">
                            自由阅读
                          </span>
                        )}
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-ink-3">
                        {formatTimeRange(s.start_time, s.end_time)}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="font-mono text-sm font-semibold text-ink tabular-nums">
                        {formatDurationHuman(s.duration_ms)}
                      </div>

                      <button
                        onClick={() => setDeletingId(s.id)}
                        title="删除此条记录"
                        className="rounded-md p-1 text-ink-3 hover:bg-danger/10 hover:text-danger transition"
                      >
                        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {deletingId && (
        <ConfirmDialog
          title="删除阅读记录"
          description="确定要删除这条阅读时长记录吗？删除后时长统计将自动更新。"
          confirmLabel="删除"
          danger
          onConfirm={() => void handleDeleteSession(deletingId)}
          onCancel={() => setDeletingId(null)}
        />
      )}
    </div>
  )
}
