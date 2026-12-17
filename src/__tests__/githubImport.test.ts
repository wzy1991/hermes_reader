// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { parseGithubUrl } from "@/import/github/githubUrl"
import {
  markdownToXhtml,
  wrapInEpubXhtml,
} from "@/import/github/markdownToXhtml"
import {
  buildChapterList,
  normalizeZipFiles,
  scanRepoCandidates,
} from "@/import/github/githubRepoScanner"
import { convertRepoToEpub } from "@/import/github/githubToEpub"
import { readEpubMeta } from "@/import/epubMeta"

describe("GitHub 地址解析 (parseGithubUrl)", () => {
  it("支持标准完整 GitHub 链接", () => {
    const res = parseGithubUrl(
      "https://github.com/walkinglabs/learn-harness-engineering",
    )
    expect(res).not.toBeNull()
    expect(res?.owner).toBe("walkinglabs")
    expect(res?.repo).toBe("learn-harness-engineering")
    expect(res?.branch).toBeUndefined()
    expect(res?.subpath).toBeUndefined()
  })

  it("支持 owner/repo 简写", () => {
    const res = parseGithubUrl("walkinglabs/learn-harness-engineering")
    expect(res).not.toBeNull()
    expect(res?.owner).toBe("walkinglabs")
    expect(res?.repo).toBe("learn-harness-engineering")
  })

  it("支持带分支与子路径的链接", () => {
    const res = parseGithubUrl(
      "https://github.com/walkinglabs/learn-harness-engineering/tree/main/docs/zh",
    )
    expect(res).not.toBeNull()
    expect(res?.owner).toBe("walkinglabs")
    expect(res?.repo).toBe("learn-harness-engineering")
    expect(res?.branch).toBe("main")
    expect(res?.subpath).toBe("docs/zh")
  })

  it("自动去除 .git 后缀", () => {
    const res = parseGithubUrl(
      "https://github.com/walkinglabs/learn-harness-engineering.git",
    )
    expect(res?.repo).toBe("learn-harness-engineering")
  })

  it("无效链接返回 null", () => {
    expect(parseGithubUrl("https://gitlab.com/walkinglabs/test")).toBeNull()
    expect(parseGithubUrl("not a url")).toBeNull()
  })
})

describe("Markdown 转 EPUB XHTML (markdownToXhtml)", () => {
  it("正确解析 Frontmatter、首个标题与正文", () => {
    const md = `---
title: "第一讲 自定义标题"
author: "测试作者"
---

# 第一讲 原始标题

这里是正文段落，包含 **粗体** 与 *斜体* 以及 \`console.log("hello")\`。
`
    const parsed = markdownToXhtml(md)
    expect(parsed.title).toBe("第一讲 自定义标题")
    expect(parsed.xhtmlBody).toContain("<strong>粗体</strong>")
    expect(parsed.xhtmlBody).toContain("<em>斜体</em>")
    expect(parsed.xhtmlBody).toContain(
      "<code>console.log(&quot;hello&quot;)</code>",
    )
  })

  it("无 Frontmatter 时自动取首个一级标题为章节名", () => {
    const md = `# 第二讲. Harness 的定义\n\n正文介绍…`
    const parsed = markdownToXhtml(md)
    expect(parsed.title).toBe("第二讲. Harness 的定义")
  })

  it("正确解析 GFM 表格并生成合法 XHTML", () => {
    const md = `
| 机制 | 作用 | 评级 |
| :--- | :---: | ---: |
| 上下文隔离 | 保持清晰 | A |
| 自动验证 | 及时纠偏 | S |
`
    const parsed = markdownToXhtml(md)
    expect(parsed.xhtmlBody).toContain("<table>")
    expect(parsed.xhtmlBody).toContain(
      "<thead><tr><th>机制</th><th>作用</th><th>评级</th></tr></thead>",
    )
    expect(parsed.xhtmlBody).toContain(
      '<td style="text-align: center;">保持清晰</td>',
    )
    expect(parsed.xhtmlBody).toContain("</tbody>")
  })

  it("正确解析代码块与特殊字符转义", () => {
    const md = "```ts\nconst x = a < b && b > c;\n```"
    const parsed = markdownToXhtml(md)
    expect(parsed.xhtmlBody).toContain('<pre><code class="language-ts">')
    expect(parsed.xhtmlBody).toContain(
      "const x = a &lt; b &amp;&amp; b &gt; c;",
    )
  })

  it("支持图片与链接钩子重映射", () => {
    const md = `
![架构图](../assets/diagram.png "示意图")
[进入下一章](./lecture-02/index.md)
`
    const parsed = markdownToXhtml(md, {
      currentPath: "docs/zh/index.md",
      resolveImage: (src) => `/images/${src.replace("../", "")}`,
      resolveLink: (href) => `c0002.xhtml`,
    })

    expect(parsed.xhtmlBody).toContain(
      '<img src="/images/assets/diagram.png" alt="架构图" title="示意图" />',
    )
    expect(parsed.xhtmlBody).toContain('<a href="c0002.xhtml">进入下一章</a>')
  })

  it("生成的完整文档符合 EPUB XML 语法规范", () => {
    const md = `# 测试\n\n- [x] 完成任务\n- [ ] 未完成\n\n> 引用内容\n\n---`
    const parsed = markdownToXhtml(md)
    const xhtml = wrapInEpubXhtml(parsed.title, parsed.xhtmlBody)

    // 使用 DOMParser 校验 XML 合法性
    const doc = new DOMParser().parseFromString(xhtml, "application/xml")
    const parserError = doc.getElementsByTagName("parsererror")
    expect(parserError.length).toBe(0)
  })
})

describe("仓库文档扫描与目录识别 (githubRepoScanner)", () => {
  it("正确探测多语言子目录与文档篇数", async () => {
    const zip = new JSZip()
    // 模拟 GitHub 下载下来的仓库 zip 结构（带 repo-main/ 外层）
    zip.file("repo-main/README.md", "# Learn Harness Engineering\n\nWelcome.")
    zip.file("repo-main/docs/zh/index.md", "# 欢迎来到 Harness\n\n中文首页")
    zip.file(
      "repo-main/docs/zh/lectures/lecture-01/index.md",
      "# 第一讲. 导论\n\n内容",
    )
    zip.file(
      "repo-main/docs/zh/lectures/lecture-02/index.md",
      "# 第二讲. 核心机制\n\n内容",
    )
    zip.file("repo-main/docs/en/index.md", "# Welcome\n\nEnglish home")
    zip.file(
      "repo-main/docs/en/lectures/lecture-01/index.md",
      "# Lecture 1\n\nContent",
    )

    const normalized = normalizeZipFiles(zip)
    const scanned = await scanRepoCandidates(normalized)

    expect(scanned.candidates.length).toBeGreaterThanOrEqual(2)
    const zhCand = scanned.candidates.find((c) => c.pathPrefix === "docs/zh")
    expect(zhCand).toBeDefined()
    expect(zhCand?.count).toBe(3)
    expect(zhCand?.isRecommended).toBe(true)

    const enCand = scanned.candidates.find((c) => c.pathPrefix === "docs/en")
    expect(enCand).toBeDefined()
    expect(enCand?.count).toBe(2)

    // 默认推荐选中文
    expect(scanned.defaultCandidateId).toBe("docs/zh")

    // 组织章节列表
    const chapters = await buildChapterList(scanned, "docs/zh")
    expect(chapters.length).toBe(3)
    // index.md 置顶
    expect(chapters[0]?.relPath).toBe("docs/zh/index.md")
    expect(chapters[0]?.title).toBe("欢迎来到 Harness")
  })
})

describe("端到端打包为标准 EPUB (convertRepoToEpub)", () => {
  it("成功将扫描结果打包为合法 EPUB 并可被 readEpubMeta 完整读取", async () => {
    const zip = new JSZip()
    zip.file(
      "repo-main/docs/zh/index.md",
      "# 课程简介\n\n这是知阅 GitHub 导入测试。",
    )
    zip.file(
      "repo-main/docs/zh/lecture-01.md",
      "# 第一讲 基础概念\n\n详细内容。",
    )
    // 插图
    zip.file(
      "repo-main/assets/logo.png",
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    )

    const normalized = normalizeZipFiles(zip)
    const scanned = await scanRepoCandidates(normalized)
    const chapters = await buildChapterList(scanned, "docs/zh")

    const built = await convertRepoToEpub(scanned, chapters, {
      title: "Harness 智能体工程实战",
      author: "walkinglabs",
      language: "zh-CN",
      candidateLabel: "中文文档",
    })

    expect(built.epubBytes).toBeInstanceOf(Uint8Array)
    expect(built.epubBytes.byteLength).toBeGreaterThan(1000)
    expect(built.title).toBe("Harness 智能体工程实战")
    expect(built.author).toBe("walkinglabs")

    // 验证 EPUB 元数据可以被系统现有的 epubMeta 读取
    const meta = await readEpubMeta(built.epubBytes)
    expect(meta.title).toBe("Harness 智能体工程实战")
    expect(meta.author).toBe("walkinglabs")
    expect(meta.cover).toBeDefined()
  })
})
