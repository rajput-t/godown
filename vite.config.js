import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Writes the service worker with the exact list of built files, so the whole app works offline.
const offline = () => ({
  name: 'offline',
  apply: 'build',
  generateBundle(_, bundle) {
    const hash = createHash('sha256')
    for (const f of Object.values(bundle)) hash.update(f.fileName).update(f.code ?? f.source ?? '')
    const files = ['./', './manifest.webmanifest', './icon-192.png', './icon-512.png', ...Object.keys(bundle).filter(f => f !== 'index.html')]
    const source = readFileSync('src/sw.js', 'utf8')
      .replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace('__FILES__', JSON.stringify(files))
    this.emitFile({ type: 'asset', fileName: 'sw.js', source })
  },
})
// The browser itself then stops the page from contacting any other site, so records can't be sent out.
const POLICY = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"
const policy = () => ({
  name: 'policy', apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: POLICY }, injectTo: 'head-prepend' }, { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' }],
})
// Relative paths, so it runs from any folder of any static host.
export default defineConfig({ plugins: [react(), policy(), offline()], base: './', build: { chunkSizeWarningLimit: 700 } })
