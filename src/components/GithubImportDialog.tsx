/**
 * 从 GitHub 导入文档/电子书对话框。
 * 支持输入 GitHub 仓库链接或 owner/repo，
 * 自动下载、解压文件树、探测多语言文档目录（如 docs/zh、docs/en），
 * 并打包为知阅原生的 EPUB 电子书。
 */
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import type { BookRow } from "@/db/books"
import { parseGithubUrl } from "@/import/github/githubUrl"
import {
  downloadRepoZip,
  fetchRepoMeta,
  type RepoMeta,
} from "@/import/github/githubApi"
import {
  buildChapterList,
  normalizeZipFiles,
  scanRepoCandidates,
  type DocSuiteCandidate,
  type ScannedRepo,
} from "@/import/github/githubRepoScanner"
import { convertRepoToEpub } from "@/import/github/githubToEpub"
import { saveGithubBook } from "@/import/github/importGithubBook"
import BookCover from "./BookCover"

interface Props {
  onClose: () => void
  onSuccess: (book: BookRow) => void
  onOpenBook: (book: BookRow) => void
}

type Step = "input" | "inspecting" | "select" | "importing" | "done"

const SAMPLE_URL = "https://github.com/walkinglabs/learn-harness-engineering"

export default function GithubImportDialog({
  onClose,
  onSuccess,
  onOpenBook,
}: Props) {
  const [step, setStep] = useState<Step>("input")
  const [url, setUrl] = useState(SAMPLE_URL)
  const [token, setToken] = useState(
    () => localStorage.getItem("hermes_gh_token") || "",
  )
  const [showAdvanced, setShowAdvanced] = useState(false)

  // 状态与结果
  const [statusText, setStatusText] = useState("")
  const [error, setError] = useState<string | null>(null)

  // 检查出的仓库信息
  const [repoMeta, setRepoMeta] = useState<RepoMeta | null>(null)
  const [scannedRepo, setScannedRepo] = useState<ScannedRepo | null>(null)
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>("")
  const [customTitle, setCustomTitle] = useState("")
  const [customAuthor, setCustomAuthor] = useState("")

  // 导入成功产物
  const [importedBook, setImportedBook] = useState<BookRow | null>(null)

  // ESC 键关闭
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && step !== "importing" && step !== "inspecting") {
        onClose()
      }
    }
    window.addEventListener("keydown", handleKey)
    return () => window.removeEventListener("keydown", handleKey)
  }, [step, onClose])

  // 保存 token
  const handleTokenChange = (val: string) => {
    setToken(val)
    if (val.trim()) {
      localStorage.setItem("hermes_gh_token", val.trim())
    } else {
      localStorage.removeItem("hermes_gh_token")
    }
  }

  // 第一步：解析与下载代码包
  const handleInspect = async () => {
    setError(null)
    const parsed = parseGithubUrl(url)
    if (!parsed) {
      setError(
        "请输入有效的 GitHub 仓库地址，例如：https://github.com/walkinglabs/learn-harness-engineering",
      )
      return
    }

    try {
      setStep("inspecting")
      setStatusText("正在获取仓库元信息…")

      const meta = await fetchRepoMeta(parsed.owner, parsed.repo, token)
      setRepoMeta(meta)

      const branch = parsed.branch || meta.defaultBranch || "main"
      setStatusText(
        `正在下载仓库代码包 (${meta.owner}/${meta.repo}@${branch})…`,
      )

      const zip = await downloadRepoZip(
        meta.owner,
        meta.repo,
        branch,
        token,
        setStatusText,
      )

      setStatusText("正在分析文档结构与多语言目录…")
      const normalizedFiles = normalizeZipFiles(zip)
      const scanned = await scanRepoCandidates(normalizedFiles, parsed.subpath)

      setScannedRepo(scanned)
      setSelectedCandidateId(scanned.defaultCandidateId)

      // 默认书名与作者设置
      const defaultCandidate = scanned.candidates.find(
        (c) => c.id === scanned.defaultCandidateId,
      )
      const langSuffix = defaultCandidate?.label.includes("中文")
        ? " (中文)"
        : ""
      setCustomTitle(`${meta.name}${langSuffix}`)
      setCustomAuthor(meta.owner)

      setStep("select")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setStep("input")
    }
  }

  // 切换候选目录时更新预填书名
  const handleSelectCandidate = (cand: DocSuiteCandidate) => {
    setSelectedCandidateId(cand.id)
    if (repoMeta) {
      const isZh = cand.label.includes("中文")
      const isEn = cand.label.includes("English")
      const suffix = isZh ? " (中文)" : isEn ? " (English)" : ""
      setCustomTitle(`${repoMeta.name}${suffix}`)
    }
  }

  // 第二步：开始生成并入库
  const handleStartImport = async () => {
    if (!scannedRepo || !repoMeta) return
    setError(null)
    setStep("importing")

    try {
      const candidate = scannedRepo.candidates.find(
        (c) => c.id === selectedCandidateId,
      )
      const pathPrefix = candidate?.pathPrefix ?? ""

      setStatusText("正在构建章节顺序与目录树…")
      const chapters = await buildChapterList(scannedRepo, pathPrefix)

      if (chapters.length === 0) {
        throw new Error("所选目录中未找到有效的 Markdown 文档")
      }

      const built = await convertRepoToEpub(
        scannedRepo,
        chapters,
        {
          title: customTitle.trim() || repoMeta.name,
          author: customAuthor.trim() || repoMeta.owner,
          language: candidate?.language || "zh-CN",
          candidateLabel: candidate?.label,
        },
        setStatusText,
      )

      setStatusText("正在写入书库…")
      const outcome = await saveGithubBook(built)

      setImportedBook(outcome.book)
      setStep("done")
      onSuccess(outcome.book)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setStep("select")
    }
  }

  const modal = (
    <div
      className="fixed inset-0 z-[100] grid place-items-center bg-ink/30 backdrop-blur-sm px-4"
      onMouseDown={() => {
        if (step !== "importing" && step !== "inspecting") onClose()
      }}
    >
      <div
        className="glass w-full max-w-[620px] rounded-2xl p-6 shadow-2xl transition-all"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="github-import-dialog-title"
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between border-b border-line pb-3">
          <div className="flex items-center gap-2">
            <div className="grid h-7 w-7 place-items-center rounded-lg bg-ink text-white">
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                <path
                  fillRule="evenodd"
                  clipRule="evenodd"
                  d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
                />
              </svg>
            </div>
            <div>
              <h2
                id="github-import-dialog-title"
                className="text-sm font-semibold text-ink"
              >
                从 GitHub 导入文档
              </h2>
              <p className="text-[11px] text-ink-3">
                自动解析在线课程、开源文档与教程，转换为离线电子书
              </p>
            </div>
          </div>
          {step !== "importing" && step !== "inspecting" && (
            <button
              onClick={onClose}
              className="grid h-6 w-6 place-items-center rounded-md text-ink-3 hover:bg-muted hover:text-ink text-sm"
              aria-label="关闭"
            >
              ✕
            </button>
          )}
        </div>

        {/* 错误提示 */}
        {error && (
          <div className="mt-3 rounded-lg border border-danger/20 bg-danger/10 px-3.5 py-2 text-xs text-danger flex items-start gap-2">
            <span className="font-bold">✕</span>
            <div className="flex-1 leading-relaxed">{error}</div>
          </div>
        )}

        {/* 步骤 1：输入地址 */}
        {step === "input" && (
          <div className="mt-4 space-y-4">
            <div>
              <label className="block text-xs font-medium text-ink-2 mb-1.5">
                GitHub 仓库地址或简写：
              </label>
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/walkinglabs/learn-harness-engineering"
                className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-xs text-ink placeholder-ink-3 outline-none transition focus:border-accent focus:shadow-[0_0_0_2px_rgba(43,101,133,0.15)]"
              />
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-3">
                <span>例如：</span>
                <button
                  type="button"
                  onClick={() =>
                    setUrl(
                      "https://github.com/walkinglabs/learn-harness-engineering",
                    )
                  }
                  className="rounded border border-line bg-surface px-2 py-0.5 hover:border-accent hover:text-ink transition"
                >
                  learn-harness-engineering
                </button>
              </div>
            </div>

            {/* 高级设置折叠 */}
            <div className="rounded-xl border border-line bg-surface/50 p-3">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex w-full items-center justify-between text-xs text-ink-2 font-medium"
              >
                <span>高级设置 (GitHub Token)</span>
                <span className="text-[10px] text-ink-3">
                  {showAdvanced ? "收起 ▴" : "展开 ▾"}
                </span>
              </button>
              {showAdvanced && (
                <div className="mt-3 space-y-2 border-t border-line/60 pt-2.5 text-xs">
                  <div>
                    <label className="block text-[11px] text-ink-3 mb-1">
                      Personal Access Token (可选，私有仓库或避免 API
                      限额时使用)：
                    </label>
                    <input
                      type="password"
                      value={token}
                      onChange={(e) => handleTokenChange(e.target.value)}
                      placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                      className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink font-mono outline-none focus:border-accent"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-line px-4 py-2 text-xs text-ink-2 hover:text-ink transition"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleInspect}
                className="btn-primary rounded-lg px-5 py-2 text-xs font-semibold shadow-sm transition hover:scale-[1.02]"
              >
                解析仓库
              </button>
            </div>
          </div>
        )}

        {/* 步骤 1.5：正在解析中 */}
        {step === "inspecting" && (
          <div className="py-12 flex flex-col items-center justify-center text-center">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            <p className="mt-4 text-xs font-medium text-ink">{statusText}</p>
            <p className="mt-1 text-[11px] text-ink-3">
              正在拉取并解压代码包，请稍候…
            </p>
          </div>
        )}

        {/* 步骤 2：选择文档模块与自定义信息 */}
        {step === "select" && repoMeta && scannedRepo && (
          <div className="mt-4 space-y-4 max-h-[70vh] overflow-y-auto pr-1">
            {/* 仓库卡片 */}
            <div className="rounded-xl border border-line bg-surface p-3.5 flex items-start gap-3">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/10 text-accent font-bold text-xs">
                GH
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-xs text-ink truncate">
                    {repoMeta.owner} / {repoMeta.name}
                  </span>
                  <span className="rounded bg-muted px-1.5 py-0.2 font-mono text-[10px] text-ink-3">
                    {repoMeta.defaultBranch}
                  </span>
                </div>
                {repoMeta.description && (
                  <p className="mt-1 text-[11.5px] leading-relaxed text-ink-2 line-clamp-2">
                    {repoMeta.description}
                  </p>
                )}
              </div>
            </div>

            {/* 文档目录 / 语言选择列表 */}
            <div>
              <label className="block text-xs font-semibold text-ink mb-2">
                选择要导入的文档模块 / 语言版本：
              </label>
              <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto">
                {scannedRepo.candidates.map((cand) => {
                  const isSelected = selectedCandidateId === cand.id
                  return (
                    <div
                      key={cand.id}
                      onClick={() => handleSelectCandidate(cand)}
                      className={`cursor-pointer rounded-xl border p-3 transition flex items-center justify-between ${
                        isSelected
                          ? "border-accent bg-accent/5 ring-1 ring-accent/30"
                          : "border-line bg-surface hover:border-ink-3"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <div
                          className={`h-4 w-4 rounded-full border flex items-center justify-center ${
                            isSelected
                              ? "border-accent bg-accent text-white"
                              : "border-ink-3"
                          }`}
                        >
                          {isSelected && (
                            <div className="h-1.5 w-1.5 rounded-full bg-white" />
                          )}
                        </div>
                        <div>
                          <div className="text-xs font-medium text-ink flex items-center gap-2">
                            <span>{cand.label}</span>
                            {cand.isRecommended && (
                              <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                                推荐
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-ink-3 font-mono">
                            路径: {cand.pathPrefix || "根目录"}
                          </div>
                        </div>
                      </div>
                      <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-mono text-ink-2">
                        {cand.count} 篇章节
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* 书籍信息自定义 */}
            <div className="grid grid-cols-2 gap-3 border-t border-line/60 pt-3">
              <div>
                <label className="block text-[11px] font-medium text-ink-2 mb-1">
                  生成书籍名称：
                </label>
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-ink-2 mb-1">
                  作者：
                </label>
                <input
                  type="text"
                  value={customAuthor}
                  onChange={(e) => setCustomAuthor(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink outline-none focus:border-accent"
                />
              </div>
            </div>

            <div className="flex justify-between items-center pt-2">
              <button
                type="button"
                onClick={() => setStep("input")}
                className="rounded-lg border border-line px-3.5 py-1.5 text-xs text-ink-2 hover:text-ink transition"
              >
                上一步
              </button>
              <button
                type="button"
                onClick={handleStartImport}
                className="btn-primary rounded-lg px-5 py-2 text-xs font-semibold shadow-sm transition hover:scale-[1.02]"
              >
                开始制作并导入电子书
              </button>
            </div>
          </div>
        )}

        {/* 步骤 3：导入制作中 */}
        {step === "importing" && (
          <div className="py-12 flex flex-col items-center justify-center text-center">
            <div className="h-9 w-9 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            <h3 className="mt-4 text-xs font-semibold text-ink">
              正在打包并制作电子书
            </h3>
            <p className="mt-1.5 text-[11.5px] font-mono text-ink-2">
              {statusText}
            </p>
            <p className="mt-2 text-[10.5px] text-ink-3">
              解析章节、整理图片与目录结构中，完成后将自动进入书架…
            </p>
          </div>
        )}

        {/* 步骤 4：导入完成 */}
        {step === "done" && importedBook && (
          <div className="mt-4 space-y-5">
            <div className="rounded-xl border border-line bg-surface p-4 flex items-center gap-4">
              <div className="h-24 w-18 shrink-0 overflow-hidden rounded-lg shadow-sm border border-line/60">
                <BookCover book={importedBook} />
              </div>
              <div className="min-w-0 flex-1">
                <span className="rounded bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent uppercase">
                  GITHUB · EPUB
                </span>
                <h3 className="mt-1.5 text-sm font-semibold text-ink truncate">
                  {importedBook.title}
                </h3>
                <p className="mt-0.5 text-xs text-ink-2">
                  {importedBook.author || "GitHub"}
                </p>
                <p className="mt-2 text-[11px] text-ink-3">
                  ✓ 章节目录已解析 · 插图离线已嵌入 · 全书 AI 问答已就绪
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-line px-4 py-2 text-xs text-ink-2 hover:text-ink transition"
              >
                完成，返回书架
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onOpenBook(importedBook)
                }}
                className="btn-primary rounded-lg px-5 py-2 text-xs font-semibold shadow-sm transition hover:scale-[1.02]"
              >
                立即开始阅读
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )

  return typeof document !== "undefined"
    ? createPortal(modal, document.body)
    : modal
}
