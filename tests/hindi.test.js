import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import hi from '../src/hi.js'

const files = [...readdirSync('src').map(f => 'src/' + f), ...readdirSync('src/pages').map(f => 'src/pages/' + f)].filter(f => /\.jsx?$/.test(f) && !f.endsWith('hi.js'))
const S = `'((?:[^'\\\\]|\\\\.)*)'`
const used = new Set()
for (const f of files) {
  const s = readFileSync(f, 'utf8')
  for (const m of s.matchAll(new RegExp(`\\bt\\(${S}`, 'g'))) used.add(m[1])
  for (const m of s.matchAll(/\bt\((?!')([^\n]*?)\)/g)) for (const q of m[1].matchAll(new RegExp(`[?:] ?${S}`, 'g'))) used.add(q[1])
  for (const m of s.matchAll(new RegExp(`(?:need\\([^\\n]*, |new Problem\\()${S}[,)]`, 'g'))) used.add(m[1])
}
const items = readFileSync('src/pages/items.jsx', 'utf8')
for (const m of items.match(/const KINDS = .*/)[0].matchAll(/: '([^']+)'/g)) used.add(m[1])
for (const m of items.match(/\['Expired'.*?\]/)[0].matchAll(/'([^']+)'/g)) used.add(m[1])
const app = readFileSync('src/App.jsx', 'utf8')
for (const m of app.matchAll(new RegExp(`\\[\\w+, ${S}\\]`, 'g'))) if (m[1] !== 'Godown') used.add(m[1])

test('every line of the app has a Hindi version', () => {
  assert.ok(used.size > 200)
  assert.deepEqual([...used].filter(k => !hi[k]), [])
})
test('Hindi keeps every blank to fill in', () => {
  const blanks = s => (s.match(/\{\w+\}/g) || []).sort().join()
  assert.deepEqual(Object.entries(hi).filter(([k, v]) => blanks(k) !== blanks(v)).map(e => e[0]), [])
})
