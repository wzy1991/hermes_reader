/**
 * 图谱导出：JSON（完整数据）与 Mermaid（可直接粘贴进 Obsidian / Notion 的 ```mermaid 代码块）。
 * PNG 由视图里的 Cytoscape 直接生成。
 */
import { isTauri } from '@/lib/env'
import { EDGE_KINDS, NODE_TYPES, type BookGraph } from './types'

/** Mermaid 标签里不能出现的字符替换掉 */
const esc = (s: string) => s.replace(/["[\]{}()<>|#;`]/g, ' ').replace(/\s+/g, ' ').trim()

export function toMermaid(g: BookGraph, title?: string): string {
  const ids = new Map(g.nodes.map((n, i) => [n.id, `n${i}`]))
  const lines = ['graph LR']
  if (title) lines.unshift(`%% ${esc(title)}`)
  for (const n of g.nodes) {
    const label = esc(n.name.length > 40 ? `${n.name.slice(0, 40)}…` : n.name)
    // 形状区分类型：概念 [] 人物 ([]) 论点 {{}} 引文 >]
    const shape = { concept: `["${label}"]`, person: `(["${label}"])`, claim: `{{"${label}"}}`, quote: `>"${label}"]` }[n.type]
    lines.push(`  ${ids.get(n.id)}${shape}:::${n.type}`)
  }
  for (const e of g.edges) {
    const a = ids.get(e.source)
    const b = ids.get(e.target)
    if (!a || !b) continue
    lines.push(e.kind === 'cooccur' ? `  ${a} --- ${b}` : e.kind === 'oppose' ? `  ${a} -. ${EDGE_KINDS.oppose.label} .-> ${b}` : `  ${a} -- ${EDGE_KINDS[e.kind].label} --> ${b}`)
  }
  for (const [t, v] of Object.entries(NODE_TYPES)) lines.push(`  classDef ${t} fill:${v.color}22,stroke:${v.color},color:#111`)
  return lines.join('\n')
}

export function toJson(g: BookGraph, meta: Record<string, unknown>): string {
  return JSON.stringify({ ...meta, ...g }, null, 2)
}

/**
 * 保存导出文件：Tauri 下写入系统"下载"文件夹（返回提示语）；浏览器预览走普通下载。
 */
export async function saveExport(name: string, data: Blob | string, type = 'text/plain'): Promise<string> {
  if (isTauri()) {
    const { writeFile, BaseDirectory } = await import('@tauri-apps/plugin-fs')
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(await data.arrayBuffer())
    await writeFile(name, bytes, { baseDir: BaseDirectory.Download })
    return `已保存到「下载」文件夹：${name}`
  }
  download(name, data, type)
  return `已导出 ${name}`
}

/** 触发浏览器下载 */
function download(name: string, data: Blob | string, type = 'text/plain') {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
