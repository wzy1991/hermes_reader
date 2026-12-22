import type { Plugin } from 'vite'
import { createRequire } from 'node:module'
import { createReadStream, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

/** Ship fonts, CMaps and image decoders from the same pdf.js version as the worker. */
export default function pdfAssetsPlugin(): Plugin {
  const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  const files = new Map<string, string>()
  for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.isFile()) files.set(`pdfjs/${dir}/${entry.name}`, path.join(root, dir, entry.name))
    }
  }
  let base = '/'
  return {
    name: 'local-pdf-resources',
    configResolved(config) { base = config.base },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0]!
        const key = url.startsWith(base) ? url.slice(base.length) : url.replace(/^\//, '')
        const file = files.get(key)
        if (!file) return next()
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream')
        createReadStream(file).on('error', () => { res.statusCode = 500; res.end() }).pipe(res)
      })
    },
    generateBundle() {
      for (const [fileName, file] of files) this.emitFile({ type: 'asset', fileName, source: readFileSync(file) })
    },
  }
}
