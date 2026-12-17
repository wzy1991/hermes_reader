/**
 * 全窗口拖拽导入层。
 * tauri.conf.json 里关闭了 dragDropEnabled，WebView2 会把文件当作标准 HTML5 拖放事件交给前端，
 * 因此 Tauri 与浏览器预览走同一套代码。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

export default function DropZone({ onFiles, children }: { onFiles: (f: File[]) => void; children: ReactNode }) {
  const [active, setActive] = useState(false)
  const depth = useRef(0) // dragenter/leave 会在子元素间冒泡，用计数器判断是否真正离开窗口

  useEffect(() => {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth.current++
      setActive(true)
    }
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault()
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1)
      if (!depth.current) setActive(false)
    }
    const drop = (e: DragEvent) => {
      e.preventDefault()
      depth.current = 0
      setActive(false)
      const files = [...(e.dataTransfer?.files ?? [])]
      if (files.length) onFiles(files)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [onFiles])

  return (
    <>
      {children}
      <div
        className={`pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-canvas/80 backdrop-blur-md transition-opacity duration-200 ${active ? 'opacity-100' : 'opacity-0'}`}
      >
        <div className={`relative flex h-[58%] w-[64%] flex-col items-center justify-center gap-5 overflow-hidden rounded-3xl border border-accent/40 bg-accent/[0.03] transition-transform duration-300 ${active ? 'scale-100' : 'scale-95'}`}>
          {/* 扫描线 */}
          <div className="absolute inset-0 overflow-hidden">
            <div className="h-full w-full animate-scan bg-[linear-gradient(180deg,transparent_0%,rgb(43 101 133/0.0)_40%,rgb(43 101 133/0.18)_50%,transparent_51%)]" />
          </div>
          {/* 四角取景框 */}
          {['top-4 left-4 border-t border-l', 'top-4 right-4 border-t border-r', 'bottom-4 left-4 border-b border-l', 'bottom-4 right-4 border-b border-r'].map((c) => (
            <span key={c} className={`absolute h-6 w-6 border-accent ${c}`} />
          ))}
          <span className="font-mono text-[11px] tracking-[0.3em] text-accent">导入书籍</span>
          <p className="text-4xl font-semibold tracking-tight text-ink">松手，即刻入库</p>
          <p className="font-mono text-xs text-ink-2">EPUB · PDF · TXT · MOBI · AZW3 — 自动解析书名 / 作者 / 封面</p>
        </div>
      </div>
    </>
  )
}
