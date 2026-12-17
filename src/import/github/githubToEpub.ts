/**
 * 将扫描到的 GitHub Markdown 文档与本地插图转换为标准 EPUB 3 电子书。
 * 复用现有的 epubWriter 进行安全打包，内置优美的技术文档排版样式表与自动封面生成。
 */
import type JSZip from "jszip"
import { uuid } from "@/lib/env"
import {
  buildEpub,
  type EpubDocument,
  type EpubItem,
  type EpubPackage,
  type TocNode,
} from "../epubWriter"
import { markdownToXhtml, wrapInEpubXhtml } from "./markdownToXhtml"
import type { ScannedRepo } from "./githubRepoScanner"

export interface EpubBuildResult {
  epubBytes: Uint8Array
  title: string
  author: string
  cover?: { bytes: Uint8Array; ext: string }
}

const CSS_CONTENT = `
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.75;
  color: #1f2328;
  padding: 1.5rem 1.2rem;
  margin: 0 auto;
  max-width: 860px;
  word-wrap: break-word;
}
h1, h2, h3, h4, h5, h6 {
  font-weight: 600;
  line-height: 1.35;
  margin-top: 1.8em;
  margin-bottom: 0.8em;
  color: #111827;
}
h1 { font-size: 1.85rem; border-bottom: 1px solid #e5e7eb; padding-bottom: 0.3em; }
h2 { font-size: 1.45rem; border-bottom: 1px solid #f3f4f6; padding-bottom: 0.25em; }
h3 { font-size: 1.2rem; }
h4 { font-size: 1.05rem; }
p, ul, ol, blockquote, table, pre {
  margin-top: 0;
  margin-bottom: 1.1em;
}
code {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 0.88em;
  padding: 0.15em 0.4em;
  background-color: rgba(175, 184, 193, 0.2);
  border-radius: 4px;
}
pre {
  background-color: #f6f8fa;
  border-radius: 6px;
  padding: 1rem;
  overflow-x: auto;
  border: 1px solid #e1e4e8;
  line-height: 1.5;
}
pre code {
  background-color: transparent;
  padding: 0;
  font-size: 0.85rem;
}
blockquote {
  border-left: 4px solid #2b6585;
  padding: 0.6em 1em;
  color: #4b5563;
  background: #f8fafc;
  margin-left: 0;
  margin-right: 0;
  border-radius: 0 4px 4px 0;
}
table {
  border-collapse: collapse;
  width: 100%;
  margin-bottom: 1.5em;
  display: table;
}
th, td {
  border: 1px solid #d0d7de;
  padding: 7px 13px;
  font-size: 0.9em;
}
th {
  background-color: #f6f8fa;
  font-weight: 600;
}
tr:nth-child(2n) {
  background-color: #fafbfc;
}
img {
  max-width: 100%;
  height: auto;
  border-radius: 4px;
  display: block;
  margin: 1.4em auto;
  box-shadow: 0 2px 8px rgba(0,0,0,0.06);
}
hr {
  height: 2px;
  padding: 0;
  margin: 2em 0;
  background-color: #e5e7eb;
  border: 0;
}
a {
  color: #2b6585;
  text-decoration: none;
}
a:hover {
  text-decoration: underline;
}
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
  margin: 1.2em 0;
}
.card {
  display: block;
  padding: 12px 14px;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  background: #f9fafb;
  text-decoration: none;
  color: inherit;
}
.card h3 {
  margin: 0 0 6px 0;
  font-size: 1rem;
}
.card p {
  margin: 0;
  font-size: 0.85rem;
  color: #6b7280;
}
`

/** 相对路径标准化 */
function resolveRelative(baseFile: string, targetRel: string): string {
  const parts = baseFile.split("/").slice(0, -1)
  const segments = targetRel.split("/")
  for (const seg of segments) {
    if (seg === "." || !seg) continue
    if (seg === "..") {
      if (parts.length > 0) parts.pop()
    } else {
      parts.push(seg)
    }
  }
  return parts.join("/")
}

const MIME_MAP: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
}

/** 生成精致的高清 SVG 电子书封面 */
function generateSvgCover(
  title: string,
  author: string,
  suiteLabel?: string,
): Uint8Array {
  const escapeSvg = (s: string) =>
    s.replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&apos;",
        })[c]!,
    )

  const safeTitle = escapeSvg(title)
  const safeAuthor = escapeSvg(author || "GitHub")
  const safeBadge = escapeSvg(
    suiteLabel ? `GitHub · ${suiteLabel}` : "GitHub Repository",
  )

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1200" width="800" height="1200">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#141e30"/>
      <stop offset="100%" stop-color="#243b55"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#2b6585"/>
      <stop offset="100%" stop-color="#4ba3d8"/>
    </linearGradient>
  </defs>

  <rect width="800" height="1200" fill="url(#bg)"/>

  <!-- 几何微纹理 -->
  <g opacity="0.06">
    <circle cx="700" cy="200" r="350" fill="none" stroke="#ffffff" stroke-width="2"/>
    <circle cx="100" cy="1000" r="400" fill="none" stroke="#ffffff" stroke-width="2"/>
    <line x1="0" y1="150" x2="800" y2="150" stroke="#ffffff" stroke-width="1"/>
    <line x1="0" y1="1050" x2="800" y2="1050" stroke="#ffffff" stroke-width="1"/>
  </g>

  <!-- 顶部徽标 -->
  <g transform="translate(70, 90)">
    <rect width="180" height="34" rx="17" fill="url(#accent)" opacity="0.9"/>
    <text x="90" y="22" font-family="-apple-system, sans-serif" font-size="14" font-weight="600" fill="#ffffff" text-anchor="middle">${safeBadge}</text>
  </g>

  <!-- 书名 -->
  <g transform="translate(70, 360)">
    <text x="0" y="0" font-family="-apple-system, sans-serif" font-size="52" font-weight="700" fill="#ffffff" letter-spacing="-0.5">
      <tspan x="0" dy="0">${safeTitle.slice(0, 18)}</tspan>
      ${
        safeTitle.length > 18
          ? `<tspan x="0" dy="70">${safeTitle.slice(18, 36)}</tspan>`
          : ""
      }
      ${
        safeTitle.length > 36
          ? `<tspan x="0" dy="70">${safeTitle.slice(36, 54)}</tspan>`
          : ""
      }
    </text>
  </g>

  <!-- 装饰线条 -->
  <line x1="70" y1="620" x2="220" y2="620" stroke="#4ba3d8" stroke-width="4" stroke-linecap="round"/>

  <!-- 作者与知阅出处 -->
  <g transform="translate(70, 1080)">
    <text x="0" y="0" font-family="-apple-system, sans-serif" font-size="20" font-weight="500" fill="#cbd5e1">作者：${safeAuthor}</text>
    <text x="0" y="32" font-family="-apple-system, sans-serif" font-size="14" fill="#64748b">知阅 · 知识引擎智能打包</text>
  </g>
</svg>`

  return new TextEncoder().encode(svg)
}

/**
 * 将扫描的文档套件打包为标准 EPUB 文件
 */
export async function convertRepoToEpub(
  scanned: ScannedRepo,
  chapters: Array<{ relPath: string; title: string; depth: number }>,
  meta: {
    title: string
    author: string
    language?: string
    candidateLabel?: string
  },
  onProgress?: (text: string) => void,
): Promise<EpubBuildResult> {
  const documents: EpubDocument[] = []
  const items: EpubItem[] = []
  const imageCache = new Map<string, string>() // original resolved path -> epub internal path (e.g. images/img0.png)
  let imageCounter = 0

  // 1. 样式表
  items.push({
    path: "style.css",
    mime: "text/css",
    data: CSS_CONTENT,
  })

  // 2. 建立章节路径到目标 XHTML 文件名的快速映射表（供站内链接重定向）
  const chapterLinkMap = new Map<string, string>()
  chapters.forEach((c, idx) => {
    const xhtmlName = `text/c${String(idx + 1).padStart(4, "0")}.xhtml`
    chapterLinkMap.set(c.relPath, xhtmlName)
    // 兼容没有扩展名或以 index 结尾的别名
    chapterLinkMap.set(c.relPath.replace(/\.(md|markdown)$/i, ""), xhtmlName)
    if (c.relPath.endsWith("/index.md")) {
      chapterLinkMap.set(c.relPath.replace(/\/index\.md$/, ""), xhtmlName)
    }
  })

  // 3. 逐个转换章节
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i]!
    onProgress?.(`正在处理章节 (${i + 1}/${chapters.length}): ${c.title}`)

    const fileObj = scanned.files.get(c.relPath)
    if (!fileObj) continue
    const rawMd = await fileObj.async("string")

    const xhtmlName = `text/c${String(i + 1).padStart(4, "0")}.xhtml`

    const parsed = markdownToXhtml(rawMd, {
      currentPath: c.relPath,
      resolveImage: (rawSrc, currentPath) => {
        // 如果是网络图片，保留原样
        if (/^(https?:|\/\/|data:)/i.test(rawSrc)) return rawSrc

        const resolved = resolveRelative(currentPath || "", rawSrc)
        if (imageCache.has(resolved)) {
          return `../${imageCache.get(resolved)!}`
        }

        const imgObj = scanned.files.get(resolved)
        if (imgObj) {
          const ext = resolved.split(".").pop()?.toLowerCase() ?? "png"
          const mime = MIME_MAP[ext] || "image/png"
          const itemPath = `images/img_${++imageCounter}.${ext}`
          imageCache.set(resolved, itemPath)

          // 异步加载并在后续挂载
          void imgObj.async("uint8array").then((bytes) => {
            items.push({
              path: itemPath,
              mime,
              data: bytes,
            })
          })

          return `../${itemPath}`
        }
        return rawSrc
      },
      resolveLink: (rawHref, currentPath) => {
        if (/^(https?:|\/\/|mailto:|#)/i.test(rawHref)) return rawHref
        const targetClean = rawHref.split("#")[0] ?? ""
        const hash = rawHref.includes("#") ? `#${rawHref.split("#")[1]}` : ""
        const resolved = resolveRelative(currentPath || "", targetClean)

        if (chapterLinkMap.has(resolved)) {
          const targetXhtml = chapterLinkMap.get(resolved)!
          // 章节在同一 text/ 目录下，使用相对链接
          return `${targetXhtml.replace("text/", "")}${hash}`
        }
        return rawHref
      },
    })

    const fullXhtml = wrapInEpubXhtml(c.title, parsed.xhtmlBody, CSS_CONTENT)
    documents.push({
      path: xhtmlName,
      title: c.title,
      xhtml: fullXhtml,
    })
  }

  // 等待可能尚未 resolve 的图片对象加载完成
  await new Promise((r) => setTimeout(r, 50))

  // 4. 构建目录树（TOC）
  const toc: TocNode[] = documents.map((doc, i) => ({
    label: doc.title,
    href: doc.path,
    children: [],
  }))

  // 5. 封面处理
  let coverBytes: Uint8Array
  let coverExt = "svg"

  // 检查仓库根目录或 assets 中是否有现成的 cover 图片
  const coverCandidate =
    scanned.files.get("cover.png") ||
    scanned.files.get("cover.jpg") ||
    scanned.files.get("docs/cover.png") ||
    scanned.files.get("assets/cover.png")

  if (coverCandidate) {
    coverBytes = await coverCandidate.async("uint8array")
    coverExt = coverCandidate.name.split(".").pop()?.toLowerCase() || "png"
  } else {
    coverBytes = generateSvgCover(meta.title, meta.author, meta.candidateLabel)
    coverExt = "svg"
  }

  items.push({
    path: `cover.${coverExt}`,
    mime: MIME_MAP[coverExt] || "image/svg+xml",
    data: coverBytes,
    cover: true,
  })

  const pkg: EpubPackage = {
    title: meta.title,
    authors: [meta.author || "GitHub"],
    language: meta.language || "zh-CN",
    identifier: uuid(),
    description: `从 GitHub 仓库导入：${meta.title}`,
    documents,
    items,
    toc,
  }

  onProgress?.("正在打包生成标准 EPUB 电子书…")
  const epubBytes = await buildEpub(pkg)

  return {
    epubBytes,
    title: meta.title,
    author: meta.author || "GitHub",
    cover: { bytes: coverBytes, ext: coverExt },
  }
}
