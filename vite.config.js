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
// Relative paths, so it runs from any folder of any static host.
export default defineConfig({ plugins: [react(), offline()], base: './' })
