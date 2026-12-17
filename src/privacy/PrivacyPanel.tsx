/**
 * 设置页「隐私与数据」：逐项列出哪些数据会外发、发给谁；每书隐私模式开关；隐私段落管理。
 * 本应用没有自己的服务器，所有外发都是从本机直连你填写 Key 的供应商。
 */
import { useEffect, useState } from 'react'
import { listBooks, type BookRow } from '@/db/books'
import { removePrivatePassage, setBookPrivacy, usePrivacy } from './privacy'

const FLOWS: { what: string; when: string; to: string }[] = [
  { what: '选中的文字（≤ 2000 字）+ 书名/章节名', when: '解释 / 大白话 / 讨论', to: '当前对话供应商' },
  { what: '当前章节正文（≤ 约 1.2 万字）', when: '生成章节卡片', to: '当前对话供应商' },
  { what: '你的问题 + 检索到的 ≤ 8 段原文', when: '全书问答', to: '当前对话供应商' },
  { what: '你的问题', when: '全书问答（检索）', to: '向量化服务' },
  { what: '全书正文（约 700 字/块）', when: '建立问答索引', to: '向量化服务' },
  { what: '全书正文（分块）', when: '生成概念图谱', to: '当前对话供应商' },
  { what: '概念名 + 一句话释义', when: '重建跨书关联', to: '向量化服务' },
]

const NEVER = ['API Key 只存本机 SQLite（明文，不出本机，请勿共享数据库文件）', '「备份」导出的文件不含 AI 设置与 API Key', '书籍文件、阅读进度、高亮与笔记不会上传', '无统计、无遥测、无账号']

export default function PrivacyPanel() {
  const { books: priv, passages } = usePrivacy()
  const [books, setBooks] = useState<BookRow[]>([])
  useEffect(() => void listBooks().then(setBooks), [])
  const titleOf = new Map(books.map((b) => [b.id, b.title]))

  return (
    <div className="space-y-7">
      <section>
        <h3 className="mb-2 text-sm font-semibold">会外发的数据</h3>
        <p className="mb-3 text-[12.5px] leading-relaxed text-ink-2">仅在你主动触发对应功能时发送；费用按你自己的 Key 计费。开启隐私模式的书不会发送其中任何一项。</p>
        <div className="overflow-hidden rounded-lg border border-line">
          <table className="w-full text-left text-[12px]">
            <thead className="bg-muted/60 font-mono text-[10px] tracking-[0.12em] text-ink-3">
              <tr><th className="px-3 py-2 font-normal">数据</th><th className="px-3 py-2 font-normal">触发</th><th className="px-3 py-2 font-normal">发往</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {FLOWS.map((f) => (
                <tr key={f.what + f.when}>
                  <td className="px-3 py-2 text-ink">{f.what}</td>
                  <td className="px-3 py-2 text-ink-2">{f.when}</td>
                  <td className={`px-3 py-2 font-mono text-[11px] ${f.to.includes('向量') ? 'text-accent' : 'text-accent'}`}>{f.to}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="mt-3 space-y-1 text-[12px] text-ink-2">
          {NEVER.map((n) => <li key={n}>✓ {n}</li>)}
        </ul>
      </section>

      <section>
        <h3 className="mb-2 text-sm font-semibold">隐私模式（按书）</h3>
        <p className="mb-3 text-[12.5px] text-ink-2">开启后该书所有 AI 功能被拦截在本机，图谱/索引/跨书关联都会跳过它。</p>
        <ul className="max-h-56 space-y-1 overflow-y-auto">
          {books.map((b) => {
            const on = priv.has(b.id)
            return (
              <li key={b.id}>
                <button onClick={() => void setBookPrivacy(b.id, !on)} className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted">
                  <span className={`relative h-4 w-7 shrink-0 rounded-full transition ${on ? 'bg-amber' : 'bg-line'}`}>
                    <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-canvas transition-all ${on ? 'left-3.5' : 'left-0.5'}`} />
                  </span>
                  <span className="truncate">{b.title}</span>
                  {on && <span className="ml-auto text-[11px] text-amber">🔒 不外发</span>}
                </button>
              </li>
            )
          })}
          {!books.length && <li className="text-[12px] text-ink-3">书库为空</li>}
        </ul>
      </section>

      <section>
        <h3 className="mb-2 text-sm font-semibold">隐私段落 · {passages.length}</h3>
        <p className="mb-3 text-[12.5px] text-ink-2">在阅读器中选中文字 → 「隐私」即可添加。这些段落会从所有请求中剔除。</p>
        <ul className="space-y-1.5">
          {passages.map((p) => (
            <li key={p.id} className="flex items-start gap-3 rounded-md border border-line p-2.5 text-[12px]">
              <div className="min-w-0 flex-1">
                <div className="line-clamp-2 text-ink-2">{p.text}</div>
                <div className="mt-1 text-[10.5px] text-ink-3">《{titleOf.get(p.book_id) ?? '已删除的书'}》</div>
              </div>
              <button onClick={() => void removePrivatePassage(p.id)} className="shrink-0 text-ink-3 hover:text-danger">移除</button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
