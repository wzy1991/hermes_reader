# 知阅 · Hermes Reader

知阅是一款以本地书库为主的 Windows 阅读器，使用 React、TypeScript 和 Tauri 2 构建。

[下载最新版本](https://github.com/wzy1991/hermes_reader/releases/latest) · [Windows 在线打包](https://github.com/wzy1991/hermes_reader/actions/workflows/windows-release.yml)

## 安装

在 GitHub Releases 的 Assets 中下载 `Zhiyue-v版本号-windows-x64-setup.exe`，双击安装。当前提供 Windows x64 版本，安装包未签名。缺少 WebView2 的电脑首次安装时需要联网下载运行时。

在书架右上角选择 **更多 → 检查更新**，可查看当前版本、最新正式版本和更新说明。有新版时，点击 **前往下载新版** 打开官方发布页，下载 Windows 安装包，关闭知阅后运行安装包更新。检查失败或超时可重试。

如需验证下载，使用 PowerShell 计算安装包的 SHA-256，并与同一版本的 `SHA256SUMS.txt` 比较。

```powershell
Get-FileHash .\Zhiyue-v0.1.0-windows-x64-setup.exe -Algorithm SHA256
```

## 阅读

- 拖入 EPUB、PDF、TXT、MOBI 或 AZW3 文件。MOBI 和 AZW3 在导入时转换为 EPUB。
- 阅读时可切换滚动、单栏和双栏翻页。每本书独立保存字体、字号、行距、行宽与配色。
- 使用目录、全文搜索、书签、高亮、笔记和阅读计时器。PDF 可以保留原始页面，或在文本可提取时使用重排阅读。
- 支持导入 GitHub 文档和[连接 Google 云盘](docs/google-drive-oauth.md)。这些功能需要联网，阅读本地书籍无需配置云盘。
- AI 伴读、翻译和语义检索需要自行配置模型服务。启用云端模型时，相关文本可能发送给服务提供方。敏感书籍可在阅读器的「更多」中开启隐私模式。

| 快捷键 | 操作 |
| --- | --- |
| ← / → 或 Page Up / Page Down | 上一页 / 下一页 |
| Alt + ↑ / ↓ | 上一章 / 下一章 |
| Ctrl + B / Ctrl + K | 目录 / 搜索 |
| Ctrl + D | 切换书签 |
| Ctrl + 加号 / 减号 | 调整字号 |
| F11 / Esc | 切换沉浸阅读 / 逐层收起 |
| F1 | 查看快捷键 |

## 在 Windows 上开发

准备 Node.js 22、pnpm 10.34.3、Rust stable MSVC、Visual Studio C++ 桌面开发工具、Windows SDK 和 WebView2。首次构建需要联网下载依赖。

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev
```

仅调试网页时可以运行 `pnpm dev`，访问 `http://localhost:8443`。网页和桌面应用分别保存书库。

```powershell
pnpm exec tsc --noEmit
pnpm test
pnpm tauri build --bundles nsis
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --lib
```

安装包位于 `src-tauri/target/release/bundle/nsis/`。

## GitHub Actions 打包与发布

维护者打开 [Windows release](https://github.com/wzy1991/hermes_reader/actions/workflows/windows-release.yml)，选择 **Run workflow** 和 `main`。

- **只打包**。保留默认选项。运行成功后，从任务页面的 Artifacts 下载 `windows-x64`，内含安装包和校验文件，保留 14 天。
- **正式发布**。勾选 `publish`。检查和构建通过后，工作流为该提交创建版本标签，并将安装包和校验文件上传至 GitHub Releases。
- **标签发布**。也可以直接推送形如 `v0.1.1` 的版本标签，触发同一流程。每个版本只选择一种发布方式。
- **补发已有标签**。如果标签已经创建但尚未生成 Release，可从 `main` 手动运行，填写 `existing_tag` 并勾选 `publish`。工作流将从该标签检出源码并校验提交号，不移动标签。

发布新版本前，同步修改 `src-tauri/tauri.conf.json` 和 `src-tauri/Cargo.toml` 的版本号，再运行 `cargo check --manifest-path src-tauri/Cargo.toml` 更新 `Cargo.lock`，将三者一起提交。标签应为 `v` 加版本号。已发布的版本不会被工作流覆盖。
