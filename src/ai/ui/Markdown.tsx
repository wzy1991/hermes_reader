/**
 * AI 回答渲染：Markdown + 把 [n] 引用渲染为可点击的引用标记。
 */
import ReactMarkdown from 'react-markdown'

interface Props {
  text: string
  /** 有效引用数量；为 0 时不处理引用 */
  cites?: number
  onCite?: (n: number) => void
}

export default function Markdown({ text, cites = 0, onCite }: Props) {
  // [1][2,3] → 链接语法，再由自定义 a 渲染为引用标记
  const src = cites
    ? text.replace(/[[【]\s*(\d+(?:\s*[,，、]\s*\d+)*)\s*[\]】](?!\()/g, (all, g: string) => {
        const ns = g.split(/[,，、]/).map((s) => Number(s.trim())).filter((n) => n >= 1 && n <= cites)
        return ns.length ? ns.map((n) => `[${n}](#cite-${n})`).join('') : all
      })
    : text
  return (
    <div className="ai-md text-[13.5px] leading-[1.75] text-ink/90">
      <ReactMarkdown
        components={{
          a: ({ href, children }) => {
            const m = href?.match(/^#cite-(\d+)$/)
            if (!m) return <a href={href} target="_blank" rel="noreferrer" className="text-accent underline">{children}</a>
            const n = Number(m[1])
            return (
              <button
                onClick={() => onCite?.(n)}
                title="跳转到原文"
                className="mx-0.5 inline-grid h-[18px] min-w-[18px] -translate-y-px place-items-center rounded-[5px] border border-accent/40 bg-accent/10 px-1 align-middle font-mono text-[10px] text-accent transition hover:bg-accent hover:text-white"
              >
                {n}
              </button>
            )
          },
        }}
      >
        {src}
      </ReactMarkdown>
    </div>
  )
}
