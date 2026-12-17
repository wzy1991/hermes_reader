/**
 * GitHub API 与仓库归档下载。
 * - Tauri 桌面端：使用 plugin-http 无 CORS 限制直接请求。
 * - 浏览器端：优先使用 Vite dev 代理或直接请求。
 */
import { isTauri } from "@/lib/env"
import JSZip from "jszip"

export interface RepoMeta {
  owner: string
  repo: string
  name: string
  description: string
  defaultBranch: string
  stars?: number
}

function resolveApiUrl(path: string): string {
  if (isTauri()) {
    return `https://api.github.com${path}`
  }
  return `/proxy/github-api${path}`
}

function resolveCodeloadUrl(
  owner: string,
  repo: string,
  branch: string,
): string {
  if (isTauri()) {
    return `https://codeload.github.com/${owner}/${repo}/zip/refs/heads/${encodeURIComponent(branch)}`
  }
  return `/proxy/codeload/${owner}/${repo}/zip/refs/heads/${encodeURIComponent(branch)}`
}

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  if (isTauri()) {
    const { fetch } = await import("@tauri-apps/plugin-http")
    return fetch(url, init)
  }
  try {
    return await fetch(url, init)
  } catch (err) {
    // 浏览器预览下若代理不可达，尝试直接向 GitHub 请求
    if (url.startsWith("/proxy/github-api")) {
      const direct = url.replace("/proxy/github-api", "https://api.github.com")
      return fetch(direct, init)
    }
    throw err
  }
}

/** 获取仓库元信息（默认分支、描述、名称等） */
export async function fetchRepoMeta(
  owner: string,
  repo: string,
  token?: string,
): Promise<RepoMeta> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "HermesReader/1.0",
  }
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`
  }

  const url = resolveApiUrl(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
  )
  const res = await request(url, { headers })

  if (res.status === 404) {
    throw new Error(
      `未找到仓库 ${owner}/${repo}，请检查仓库名是否正确或是否为私有仓库`,
    )
  }
  if (res.status === 403 || res.status === 429) {
    const msg = token
      ? "GitHub API 限额已用尽，请稍后再试"
      : "GitHub API 请求频率受限，可填入 GitHub Token 后重试"
    throw new Error(msg)
  }
  if (!res.ok) {
    throw new Error(`获取仓库信息失败 (${res.status}): ${res.statusText}`)
  }

  const data = (await res.json()) as {
    name?: string
    description?: string
    default_branch?: string
    stargazers_count?: number
  }

  return {
    owner,
    repo,
    name: data.name || repo,
    description: data.description || "",
    defaultBranch: data.default_branch || "main",
    stars: data.stargazers_count,
  }
}

/** 下载仓库代码包 ZIP 并解压为 JSZip 实例 */
export async function downloadRepoZip(
  owner: string,
  repo: string,
  branch: string,
  token?: string,
  onProgress?: (text: string) => void,
): Promise<JSZip> {
  onProgress?.("正在连接 GitHub 下载代码包…")
  const headers: Record<string, string> = {
    "User-Agent": "HermesReader/1.0",
  }
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`
  }

  const zipUrl = resolveCodeloadUrl(owner, repo, branch)
  let res: Response
  try {
    res = await request(zipUrl, { headers })
  } catch (e) {
    // 降级尝试 api.github.com zipball
    const altUrl = resolveApiUrl(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/zipball/${encodeURIComponent(branch)}`,
    )
    res = await request(altUrl, { headers })
  }

  if (!res.ok) {
    throw new Error(`下载代码包失败 (${res.status}): ${res.statusText}`)
  }

  onProgress?.("正在接收数据…")
  const arrayBuffer = await res.arrayBuffer()
  const bytes = new Uint8Array(arrayBuffer)

  onProgress?.("正在解压文件树…")
  const zip = await JSZip.loadAsync(bytes)
  return zip
}
