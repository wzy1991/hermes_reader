/**
 * Markdown 转 XHTML 解析器。
 * 针对 EPUB 3 标准设计：严格生成符合 XML 规范的 XHTML 代码段，
 * 支持 Frontmatter、GFM 表格、代码高亮类名、引用块、列表任务、插图重定向与站内链接重映射。
 */

export interface ParsedMarkdown {
  title: string
  frontmatter: Record<string, string>
  xhtmlBody: string
}

const XML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
}

export function escapeXmlText(str: string): string {
  return str.replace(/[&<>"']/g, (c) => XML_ENTITIES[c] ?? c)
}

/** 提取 YAML Frontmatter 并返回纯 Markdown 正文 */
export function extractFrontmatter(
  raw: string,
): { frontmatter: Record<string, string>; content: string } {
  const trimmed = raw.replace(/^\uFEFF/, "")
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(trimmed)
  if (!match) {
    return { frontmatter: {}, content: trimmed }
  }

  const yamlBlock = match[1]!
  const content = trimmed.slice(match[0].length)
  const frontmatter: Record<string, string> = {}

  for (const line of yamlBlock.split(/\r?\n/)) {
    const colonIndex = line.indexOf(":")
    if (colonIndex > 0) {
      const key = line.slice(0, colonIndex).trim()
      let val = line.slice(colonIndex + 1).trim()
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1)
      }
      frontmatter[key] = val
    }
  }

  return { frontmatter, content }
}

/** 从标题文本生成合法的 slug id */
export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .trim()
      .replace(/[^\w\u4e00-\u9fa5\s-]/g, "")
      .replace(/[\s_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section"
  )
}

export interface MarkdownOptions {
  /** 当前文件相对文档根目录的路径（用于解析相对图片/链接） */
  currentPath?: string
  /** 遇到图片相对链接时的解析重定向钩子 */
  resolveImage?: (src: string, currentPath?: string) => string
  /** 遇到站内 Markdown 链接时的重映射钩子 */
  resolveLink?: (href: string, currentPath?: string) => string
}

/** 行内格式解析（粗体、斜体、删除线、行内代码、图片、链接） */
function parseInline(line: string, opts?: MarkdownOptions): string {
  // 先提取行内代码防止其内部格式被错误替换
  const codeTokens: string[] = []
  let safe = line.replace(/(`+)([\s\S]*?)\1/g, (_, __, code) => {
    const idx = codeTokens.length
    codeTokens.push(`<code>${escapeXmlText(code)}</code>`)
    return `\x00CODE_${idx}\x00`
  })

  // 图片：![alt](src "title")
  safe = safe.replace(
    /!\[(.*?)\]\((.*?)(?:\s+"(.*?)")?\)/g,
    (_, alt, src, title) => {
      const cleanSrc = src.trim()
      const resolvedSrc = opts?.resolveImage
        ? opts.resolveImage(cleanSrc, opts.currentPath)
        : cleanSrc
      const titleAttr = title ? ` title="${escapeXmlText(title)}"` : ""
      return `<img src="${escapeXmlText(resolvedSrc)}" alt="${escapeXmlText(alt)}"${titleAttr} />`
    },
  )

  // 链接：[text](href "title")
  safe = safe.replace(
    /\[(.*?)\]\((.*?)(?:\s+"(.*?)")?\)/g,
    (_, text, href, title) => {
      const cleanHref = href.trim()
      const resolvedHref = opts?.resolveLink
        ? opts.resolveLink(cleanHref, opts.currentPath)
        : cleanHref
      const titleAttr = title ? ` title="${escapeXmlText(title)}"` : ""
      const inner = parseInline(text, opts)
      return `<a href="${escapeXmlText(resolvedHref)}"${titleAttr}>${inner}</a>`
    },
  )

  // 粗体 + 斜体：***text*** 或 ___text___
  safe = safe.replace(/([*_]{3})([\s\S]+?)\1/g, "<strong><em>$2</em></strong>")
  // 粗体：**text** 或 __text__
  safe = safe.replace(/([*_]{2})([\s\S]+?)\1/g, "<strong>$2</strong>")
  // 斜体：*text* 或 _text_
  safe = safe.replace(/([*_])([\s\S]+?)\1/g, "<em>$2</em>")
  // 删除线：~~text~~
  safe = safe.replace(/~~([\s\S]+?)~~/g, "<del>$1</del>")

  // 还原行内代码
  safe = safe.replace(
    /\x00CODE_(\d+)\x00/g,
    (_, idx) => codeTokens[Number(idx)] ?? "",
  )

  return safe
}

/**
 * 将 Markdown 字符串完整解析为符合 EPUB XHTML 的结构
 */
export function markdownToXhtml(
  raw: string,
  opts?: MarkdownOptions,
): ParsedMarkdown {
  const { frontmatter, content } = extractFrontmatter(raw)
  const lines = content.split(/\r?\n/)
  const output: string[] = []

  let firstH1Title = ""
  let inCodeBlock = false
  let codeLang = ""
  let codeBuffer: string[] = []

  let inTable = false
  let tableHeaderParsed = false
  let tableAlignments: string[] = []
  let tableRows: string[] = []

  let inBlockquote = false
  let blockquoteBuffer: string[] = []

  let inList: "ul" | "ol" | null = null

  const closeList = () => {
    if (inList) {
      output.push(`</${inList}>`)
      inList = null
    }
  }

  const closeBlockquote = () => {
    if (inBlockquote) {
      const bqText = blockquoteBuffer.join("\n")
      const sub = markdownToXhtml(bqText, opts)
      output.push(`<blockquote>${sub.xhtmlBody}</blockquote>`)
      blockquoteBuffer = []
      inBlockquote = false
    }
  }

  const closeTable = () => {
    if (inTable) {
      output.push("<table>")
      output.push(tableRows.join("\n"))
      output.push("</table>")
      inTable = false
      tableHeaderParsed = false
      tableAlignments = []
      tableRows = []
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()

    // 1. 代码块处理
    if (trimmed.startsWith("```")) {
      if (!inCodeBlock) {
        closeList()
        closeBlockquote()
        closeTable()
        inCodeBlock = true
        codeLang = trimmed.slice(3).trim()
        codeBuffer = []
        continue
      } else {
        inCodeBlock = false
        const codeText = codeBuffer.join("\n")
        const langClass = codeLang
          ? ` class="language-${escapeXmlText(codeLang)}"`
          : ""
        output.push(
          `<pre><code${langClass}>${escapeXmlText(codeText)}</code></pre>`,
        )
        codeBuffer = []
        codeLang = ""
        continue
      }
    }

    if (inCodeBlock) {
      codeBuffer.push(rawLine)
      continue
    }

    // 2. 引用块处理
    if (trimmed.startsWith(">")) {
      closeList()
      closeTable()
      inBlockquote = true
      blockquoteBuffer.push(trimmed.replace(/^>\s?/, ""))
      continue
    } else if (inBlockquote) {
      closeBlockquote()
    }

    // 3. 表格处理（以 | 开头并包含 |）
    if (/^\|(.+)\|$/.test(trimmed)) {
      closeList()
      if (!inTable) {
        inTable = true
        tableHeaderParsed = false
        tableAlignments = []
        tableRows = []
      }

      // 检查是否为分隔行：|:---|:---:|---:|
      if (/^\|(\s*:?-+:?\s*\|)+$/.test(trimmed)) {
        const cols = trimmed.slice(1, -1).split("|")
        tableAlignments = cols.map((c) => {
          const t = c.trim()
          const l = t.startsWith(":")
          const r = t.endsWith(":")
          if (l && r) return "center"
          if (r) return "right"
          return "left"
        })
        tableHeaderParsed = true
        continue
      }

      const cols = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim())
      if (!tableHeaderParsed && tableRows.length === 0) {
        // 第一行为表头
        const ths = cols
          .map((c, colIdx) => {
            const align = tableAlignments[colIdx]
              ? ` style="text-align: ${tableAlignments[colIdx]};"`
              : ""
            return `<th${align}>${parseInline(c, opts)}</th>`
          })
          .join("")
        tableRows.push(`<thead><tr>${ths}</tr></thead><tbody>`)
      } else {
        const tds = cols
          .map((c, colIdx) => {
            const align = tableAlignments[colIdx]
              ? ` style="text-align: ${tableAlignments[colIdx]};"`
              : ""
            return `<td${align}>${parseInline(c, opts)}</td>`
          })
          .join("")
        tableRows.push(`<tr>${tds}</tr>`)
      }
      continue
    } else if (inTable) {
      if (tableRows.length > 0 && tableHeaderParsed) {
        tableRows.push("</tbody>")
      }
      closeTable()
    }

    // 4. 空行
    if (!trimmed) {
      closeList()
      continue
    }

    // 5. 分割线
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      closeList()
      output.push("<hr />")
      continue
    }

    // 6. 标题 (# ~ ######)
    const hMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (hMatch) {
      closeList()
      const level = hMatch[1]!.length
      const titleText = hMatch[2]!.trim()
      if (level === 1 && !firstH1Title) {
        firstH1Title = titleText.trim()
      }
      const id = slugify(titleText)
      output.push(
        `<h${level} id="${id}">${parseInline(titleText, opts)}</h${level}>`,
      )
      continue
    }

    // 7. 列表（无序 / 有序）
    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed)
    const olMatch = /^(\d+)\.\s+(.+)$/.exec(trimmed)

    if (ulMatch) {
      if (inList !== "ul") {
        closeList()
        inList = "ul"
        output.push("<ul>")
      }
      let itemContent = ulMatch[1]!
      // 支持任务列表：- [ ] 或 - [x]
      if (/^\[([ xX])\]\s+/.test(itemContent)) {
        const checked = /^\[[xX]\]/.test(itemContent)
        const rest = itemContent.replace(/^\[[ xX]\]\s+/, "")
        itemContent = `<input type="checkbox" disabled="disabled"${
          checked ? ' checked="checked"' : ""
        } /> ${rest}`
      }
      output.push(`<li>${parseInline(itemContent, opts)}</li>`)
      continue
    }

    if (olMatch) {
      if (inList !== "ol") {
        closeList()
        inList = "ol"
        output.push("<ol>")
      }
      output.push(`<li>${parseInline(olMatch[2]!, opts)}</li>`)
      continue
    }

    closeList()

    // 8. 原生 HTML 单行/块（如 <div class="card-grid"> 或 </div>）
    if (/^<[a-zA-Z\/][\s\S]*>$/.test(trimmed)) {
      output.push(trimmed)
      continue
    }

    // 9. 常规段落
    output.push(`<p>${parseInline(trimmed, opts)}</p>`)
  }

  closeList()
  closeBlockquote()
  if (inTable) {
    if (tableRows.length > 0 && tableHeaderParsed) {
      tableRows.push("</tbody>")
    }
    closeTable()
  }

  const determinedTitle = frontmatter.title || firstH1Title || "未命名章节"

  return {
    title: determinedTitle,
    frontmatter,
    xhtmlBody: output.join("\n"),
  }
}

/** 生成符合 EPUB 3 标准的独立 XHTML 文档内容 */
export function wrapInEpubXhtml(
  title: string,
  bodyContent: string,
  cssStyle?: string,
): string {
  const styleBlock = cssStyle ? `\n  <style>\n${cssStyle}\n  </style>` : ""
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXmlText(title)}</title>${styleBlock}
</head>
<body>
  ${bodyContent}
</body>
</html>`
}
