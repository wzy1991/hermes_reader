/**
 * GitHub 仓库解压后的文件树扫描与文档目录识别器。
 * 能够自动识别 VitePress、GitBook、Docsify 等文档架构，
 * 探测多语言目录分支（如 docs/zh、docs/en），并提取清晰的章节顺序与插图。
 */
import type JSZip from "jszip"
import { extractFrontmatter } from "./markdownToXhtml"

export interface DocSuiteCandidate {
  id: string
  label: string
  pathPrefix: string
  count: number
  isRecommended: boolean
  language?: string
}

export interface ScannedChapter {
  relPath: string
  title: string
  order: number
  depth: number
}

export interface ScannedRepo {
  /** 仓库根目录下被剔除前缀后的文件映射表 */
  files: Map<string, JSZip.JSZipObject>
  candidates: DocSuiteCandidate[]
  defaultCandidateId: string
  vitepressSidebar?: Array<{ text: string; link: string }>
}

const KNOWN_LANGUAGES: Record<string, string> = {
  zh: "中文",
  "zh-cn": "简体中文",
  "zh-tw": "繁體中文",
  "zh-hk": "繁體中文（香港）",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  ru: "Русский",
  pt: "Português",
  "pt-br": "Português (Brasil)",
  it: "Italiano",
  vi: "Tiếng Việt",
  ar: "العربية",
  tr: "Türkçe",
  uk: "Українська",
  uz: "Oʻzbekcha",
}

/** 自然排序比较（比如 lecture-01 在 lecture-02 前，01 在 10 前） */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })
}

/** 解析 VitePress 配置文件中的侧边栏导航条目 */
function parseVitepressSidebar(
  configText: string,
): Array<{ text: string; link: string }> {
  const items: Array<{ text: string; link: string }> = []
  // 匹配形如 { text: "...", link: "..." }
  const regex =
    /\{\s*text:\s*["'`](.*?)["'`]\s*,\s*link:\s*["'`](.*?)["'`]\s*\}/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(configText)) !== null) {
    items.push({ text: m[1]!, link: m[2]! })
  }
  return items
}

/** 规范化 zip 内的文件路径（去除最外层 github 默认的 repo-branch/ 目录） */
export function normalizeZipFiles(zip: JSZip): Map<string, JSZip.JSZipObject> {
  const map = new Map<string, JSZip.JSZipObject>()
  // 查找公共前缀目录
  const allPaths: string[] = []
  zip.forEach((p, obj) => {
    if (!obj.dir) allPaths.push(p)
  })

  let prefix = ""
  if (allPaths.length > 0) {
    const firstSlash = allPaths[0]!.indexOf("/")
    if (firstSlash > 0) {
      const candidatePrefix = allPaths[0]!.slice(0, firstSlash + 1)
      if (allPaths.every((p) => p.startsWith(candidatePrefix))) {
        prefix = candidatePrefix
      }
    }
  }

  zip.forEach((rawPath, obj) => {
    if (obj.dir) return
    const cleanPath = prefix ? rawPath.slice(prefix.length) : rawPath
    // 过滤掉隐藏文件、git 元信息
    if (cleanPath.startsWith(".git/") || cleanPath.startsWith(".github/"))
      return
    map.set(cleanPath, obj)
  })

  return map
}

/** 扫描仓库并发现所有可供导入的文档套件/语言候选 */
export async function scanRepoCandidates(
  files: Map<string, JSZip.JSZipObject>,
  requestedSubpath?: string,
): Promise<ScannedRepo> {
  const mdPaths: string[] = []
  for (const path of files.keys()) {
    if (path.endsWith(".md") || path.endsWith(".markdown")) {
      mdPaths.push(path)
    }
  }

  // 检查 VitePress 配置
  let vpItems: Array<{ text: string; link: string }> | undefined
  for (const [p, obj] of files.entries()) {
    if (
      p.includes(".vitepress/config.") ||
      p.endsWith("vitepress/config.mts") ||
      p.endsWith("vitepress/config.ts")
    ) {
      try {
        const text = await obj.async("string")
        const parsed = parseVitepressSidebar(text)
        if (parsed.length > 0) {
          vpItems = parsed
        }
      } catch {}
      break
    }
  }

  // 探测多语言目录（如 docs/zh, docs/en, 或 zh/, en/）
  const langGroups = new Map<string, {
    pathPrefix: string
    count: number
    langCode: string
  }>()

  for (const p of mdPaths) {
    const parts = p.split("/")
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!.toLowerCase()
      if (KNOWN_LANGUAGES[seg]) {
        const prefix = parts.slice(0, i + 1).join("/")
        const existing = langGroups.get(prefix) ?? {
          pathPrefix: prefix,
          count: 0,
          langCode: seg,
        }
        existing.count++
        langGroups.set(prefix, existing)
        break
      }
    }
  }

  const candidates: DocSuiteCandidate[] = []

  // 如果探测到了语言分组（例如 docs/zh, docs/en）
  if (langGroups.size > 0) {
    for (const [prefix, { count, langCode }] of langGroups.entries()) {
      const langName = KNOWN_LANGUAGES[langCode] || langCode
      const isZh = langCode.startsWith("zh")
      candidates.push({
        id: prefix,
        label: `${langName}文档 (${prefix})`,
        pathPrefix: prefix,
        count,
        isRecommended: isZh,
        language: langCode,
      })
    }
    // 排序：推荐的中文在前，然后按文章数量降序
    candidates.sort((a, b) => {
      if (a.isRecommended && !b.isRecommended) return -1
      if (!a.isRecommended && b.isRecommended) return 1
      return b.count - a.count
    })
  } else {
    // 没有语言分组，检查是否有常见的 docs 目录
    const docsMd = mdPaths.filter((p) => p.startsWith("docs/"))
    if (docsMd.length > 0) {
      candidates.push({
        id: "docs",
        label: `文档中心 (docs/)`,
        pathPrefix: "docs",
        count: docsMd.length,
        isRecommended: true,
      })
    }
  }

  // 添加全仓兜底选项
  candidates.push({
    id: "all",
    label: `全部文档 (全仓 ${mdPaths.length} 篇)`,
    pathPrefix: "",
    count: mdPaths.length,
    isRecommended: candidates.length === 0,
  })

  // 计算默认选中的候选 ID
  let defaultCandidateId = candidates[0]?.id ?? "all"
  if (requestedSubpath) {
    const cleanSub = requestedSubpath.replace(/^\/+|\/+$/g, "")
    const match = candidates.find(
      (c) => c.pathPrefix === cleanSub || cleanSub.startsWith(c.pathPrefix),
    )
    if (match) {
      defaultCandidateId = match.id
    }
  } else {
    const rec = candidates.find((c) => c.isRecommended)
    if (rec) defaultCandidateId = rec.id
  }

  return {
    files,
    candidates,
    defaultCandidateId,
    vitepressSidebar: vpItems,
  }
}

/** 提取 Markdown 文件的标题（Frontmatter title -> 首个 # 标题 -> 文件名） */
export async function getMarkdownTitle(
  obj: JSZip.JSZipObject,
  fallbackName: string,
): Promise<string> {
  try {
    const raw = await obj.async("string")
    const { frontmatter, content } = extractFrontmatter(raw)
    if (frontmatter.title) return frontmatter.title

    for (const line of content.split(/\r?\n/)) {
      const hMatch = /^#\s+(.+)$/.exec(line.trim())
      if (hMatch) {
        return hMatch[1]!.trim()
      }
    }
  } catch {}

  const base = fallbackName.replace(/\.(md|markdown)$/i, "")
  return base.replace(/[_-]+/g, " ").trim() || fallbackName
}

/** 根据选中的文档路径，组织章节阅读顺序与树状目录 */
export async function buildChapterList(
  scanned: ScannedRepo,
  chosenPrefix: string,
): Promise<Array<{ relPath: string; title: string; depth: number }>> {
  const chosenPrefixClean = chosenPrefix.replace(/^\/+|\/+$/g, "")
  const matchingFiles: string[] = []

  for (const path of scanned.files.keys()) {
    if (!path.endsWith(".md") && !path.endsWith(".markdown")) continue
    if (chosenPrefixClean) {
      if (
        path === chosenPrefixClean ||
        path.startsWith(`${chosenPrefixClean}/`)
      ) {
        matchingFiles.push(path)
      }
    } else {
      matchingFiles.push(path)
    }
  }

  // 若有 VitePress 侧栏配置，优先尝试按侧栏顺序排列
  const vpMap = new Map<string, { title: string; order: number }>()
  if (scanned.vitepressSidebar && scanned.vitepressSidebar.length > 0) {
    scanned.vitepressSidebar.forEach((item, idx) => {
      let linkClean = item.link.replace(/^\/+|\/+$/g, "")
      if (linkClean.endsWith("/")) linkClean = linkClean.slice(0, -1)
      vpMap.set(linkClean, { title: item.text, order: idx })
    })
  }

  // 构造排序权重
  const chaptersWithWeight: Array<{
    relPath: string
    title: string
    depth: number
    weight: number
  }> = []

  for (const relPath of matchingFiles) {
    const obj = scanned.files.get(relPath)!
    const title = await getMarkdownTitle(
      obj,
      relPath.split("/").pop() ?? relPath,
    )

    // 相对 chosenPrefix 的局部路径
    const localPath = chosenPrefixClean
      ? relPath.slice(chosenPrefixClean.length).replace(/^\/+/, "")
      : relPath
    const depth = localPath.split("/").length - 1

    // 权重计算：
    // 1. 如果匹配 VitePress 侧栏，使用侧栏顺序（乘 100）
    let weight = 1000000
    const localNoExt = localPath.replace(/\.(md|markdown)$/i, "")
    const localDir = localNoExt.replace(/\/index$/i, "")

    if (vpMap.has(localDir)) {
      weight = vpMap.get(localDir)!.order * 100
    } else if (vpMap.has(localNoExt)) {
      weight = vpMap.get(localNoExt)!.order * 100
    } else {
      // 2. 规则兜底：index.md / README.md 置顶
      const fileName = relPath.split("/").pop()?.toLowerCase() ?? ""
      if (fileName === "index.md" || fileName === "readme.md") {
        weight = depth * 1000 - 100
      } else {
        weight = depth * 1000 + 500
      }
    }

    chaptersWithWeight.push({ relPath, title, depth, weight })
  }

  // 排序：先按权重，同权重按文件路径自然排序
  chaptersWithWeight.sort((a, b) => {
    if (a.weight !== b.weight) return a.weight - b.weight
    return naturalCompare(a.relPath, b.relPath)
  })

  return chaptersWithWeight.map((c) => ({
    relPath: c.relPath,
    title: c.title,
    depth: c.depth,
  }))
}
