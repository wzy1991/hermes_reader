import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      // MOBI 解析器的 node 入口会把图片写到磁盘，而应用（浏览器 / Tauri）用的是 blob: 地址版本。
      // 测试固定走浏览器版本，与应用的运行路径保持一致。
      {
        find: /^@lingo-reader\/mobi-parser$/,
        replacement: path.resolve(__dirname, './node_modules/@lingo-reader/mobi-parser/dist/index.browser.mjs'),
      },
    ],
  },
  test: { include: ['src/**/*.test.ts'] },
})
