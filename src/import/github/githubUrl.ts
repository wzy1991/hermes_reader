/**
 * GitHub 仓库与文档地址解析工具。
 * 支持完整链接、tree/blob 分支与子路径、以及 owner/repo 简写。
 */

export interface ParsedGithubUrl {
  owner: string
  repo: string
  branch?: string
  subpath?: string
  rawUrl: string
}

export function parseGithubUrl(raw: string): ParsedGithubUrl | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // 纯简写：owner/repo
  const shorthandMatch = /^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/.exec(trimmed)
  if (shorthandMatch) {
    return {
      owner: shorthandMatch[1]!,
      repo: shorthandMatch[2]!.replace(/\.git$/, ""),
      rawUrl: `https://github.com/${shorthandMatch[1]}/${shorthandMatch[2].replace(/\.git$/, "")}`,
    }
  }

  try {
    const withProto = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`
    const url = new URL(withProto)
    if (!url.hostname.toLowerCase().includes("github.com")) {
      return null
    }

    const segments = url.pathname
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean)
    if (segments.length < 2) return null

    const owner = segments[0]!
    const repo = segments[1]!.replace(/\.git$/, "")
    let branch: string | undefined
    let subpath: string | undefined

    if (
      segments.length >= 4 &&
      (segments[2] === "tree" || segments[2] === "blob")
    ) {
      branch = decodeURIComponent(segments[3]!)
      if (segments.length > 4) {
        subpath = segments.slice(4).map(decodeURIComponent).join("/")
      }
    }

    return {
      owner,
      repo,
      branch,
      subpath,
      rawUrl: `https://github.com/${owner}/${repo}`,
    }
  } catch {
    return null
  }
}
