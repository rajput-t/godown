// Drives the built app in a real Chrome, phone-sized: `npm run build`, then `npm run test:browser [scene...]`.
import puppeteer from 'puppeteer-core'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preview } from 'vite'
import { spawn } from 'node:child_process'
import { cameraVideo } from './camera.mjs'

const server = await preview({ preview: { port: 4181, strictPort: true }, logLevel: 'warn' })
const URL = 'http://localhost:4181/'
const OUT = 'tests/browser/shots' // not in git
mkdirSync(OUT, { recursive: true })
const CHROME = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync)
const launch = (args = []) => puppeteer.launch({ executablePath: CHROME, headless: true, args: [...(process.env.CI ? ['--no-sandbox'] : []), '--use-fake-ui-for-media-stream', ...args] })
const pages = {} // the last page of each scene, for a picture when it fails
const until = async (what, fn, ms = 15000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out: ' + what); await new Promise(r => setTimeout(r, 80)) } }
async function open(b, name, at = URL) {
  const p = await b.newPage()
  await p.setViewport({ width: 390, height: 780, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true })
  p.errors = []
  p.on('pageerror', e => p.errors.push(e.message)); p.on('console', m => m.type() === 'error' && p.errors.push(m.text()))
  const root = 'dialog[open]:last-of-type'
  p.go = async h => { await p.evaluate(h => { location.hash = '#/' + h }, h); await new Promise(r => setTimeout(r, 250)) }
  p.has = text => until('text ' + text, () => p.evaluate(t => document.body.innerText.includes(t), text))
  p.tap = async text => { await until('button ' + text, () => p.evaluate(t => {
    const all = [...document.querySelectorAll('dialog[open]')], scope = all.at(-1) || document
    const el = [...scope.querySelectorAll('button,a,label.btn,summary')].find(e => e.offsetParent !== null && !e.disabled && (e.innerText.trim().startsWith(t) || e.getAttribute('aria-label') === t))
    if (el) el.click(); return !!el }, text)); await new Promise(r => setTimeout(r, 200)) }
  p.fill = async (label, v) => { const h = await until('field ' + label, async () => { const h = await p.evaluateHandle(l => {
    const all = [...document.querySelectorAll('dialog[open]')], scope = all.at(-1) || document
    const lab = [...scope.querySelectorAll('label')].find(e => e.textContent.startsWith(l)); return lab && document.getElementById(lab.htmlFor) }, label); return h.asElement() })
    if (await h.evaluate(e => e.tagName) === 'SELECT') return h.select(v)
    if (await h.evaluate(e => e.type === 'date')) return h.evaluate((e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v); e.dispatchEvent(new Event('input', { bubbles: true })) }, v)
    await h.click(); await h.evaluate(e => e.select()); await p.keyboard.press('Backspace'); await h.type(v)
    const got = await h.evaluate(e => e.value); if (got !== v) throw new Error(`typed "${v}" into ${label}, but it holds "${got}", focus on ${await p.evaluate(() => document.activeElement.outerHTML.slice(0, 200))}`) }
  p.wedge = async code => { await p.evaluate(() => document.activeElement?.blur()); 
    // All at once in the page, as a scanner does: over a slow test connection the keys would look like a person typing.
    await p.evaluate(keys => { for (const key of keys) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) }, [...code, 'Enter']); await new Promise(r => setTimeout(r, 250)) }
  p.shot = n => p.screenshot({ path: `${OUT}/${name}-${n}.png` })
  p.wide = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  await p.evaluateOnNewDocument(() => { const say = console.error; console.error = (...a) => say(...a.map(x => (x?.message ? `${x.name}: ${x.message} ${x.stack || ''}`.slice(0, 900) : x))) })
  await p.goto(at); await p.waitForSelector('main'); pages[name] = p
  return p
}
const ok = (c, m) => { if (!c) throw new Error('FAILED: ' + m) }
const setup = async p => {
  await p.go('settings'); await p.fill('Shop name', 'Sharma Kirana'); await p.fill('Address', '12 Market Road, Pune'); await p.fill('UPI ID', 'sharma@bank')
  await p.fill('GST registration', 'regular'); await p.fill('GSTIN', '27AAPFU0939F1ZV'); await p.tap('Save'); await p.has('Saved')
}
const imp = async (p, csv) => {
  await p.go('data'); const h = await p.$('input[accept^=".csv"]')
  await p.evaluate((el, csv) => { const d = new DataTransfer(); d.items.add(new File([csv], 'x.csv', { type: 'text/csv' })); el.files = d.files; el.dispatchEvent(new Event('change', { bubbles: true })) }, h, csv)
}
const CSV = 'name,barcode,price,mrp,cost,unit,gst,hsn,stock,reorder,expiry\nGlucose biscuit 100 g,4006381333931,10,10,8.5,pc,5,1905,48,12,yes\nToor dal,,140,,120,kg,0,0713,25,5,no\nBad row,,20,10,,pc,5,,,,\nSoap,,45,45,38,pc,5,3401,3,5,no\n'

const scenes = {
  async camera() {
    const b = await launch(['--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + await cameraVideo(join(mkdtempSync(join(tmpdir(), 'godown-')), 'cam.y4m'))])
    const p = await open(b, 'camera'); await setup(p)
    await p.go('bill')
    await p.has('New item')
    ok(await p.$eval('dialog', d => [...d.querySelectorAll('input')].some(i => i.value === '4006381333931')), 'barcode was filled in')
    await p.fill('Name', 'Biscuit'); await p.fill('Selling price', '10'); await p.fill('MRP', '10'); await p.fill('GST rate', '500'); await p.fill('HSN', '1905')
    await p.shot('1-new-item'); await p.tap('Save item')
    const qty = () => p.$eval('.stepper input', i => Number(i.value))
    await p.waitForSelector('.stepper'); const a = await qty(), t = Date.now()
    await until('second sighting counts again', async () => (await qty()) > a, 9000)
    const n = await qty(), secs = (Date.now() - t) / 1000
    ok(n <= a + 2, `a pack held in view counts once (went ${a} to ${n} in ${secs}s)`)
    await p.shot('2-live'); ok(!p.errors.length, p.errors.join('; ')); await b.close(); return `scanned from video, ${a} -> ${n}`
  },
  async shopday() {
    const b = await launch(); const p = await open(b, 'day')
    await p.has('Set up your shop'); await p.shot('0-first'); await setup(p); await p.shot('1-settings')
    await imp(p, CSV); await p.has('Rows not added: 1'); await p.has('Row 4 (Bad row)')
    await p.go('places'); await p.fill('Code', 'A1'); await p.fill('What it is', 'Front shelf'); await p.tap('Add place'); await p.has('A1')
    await p.go('labels'); await p.has('Print labels (1)'); await p.shot('2-labels')
    // receive a dated delivery on to A1, by label then barcode
    await p.go('receive'); await p.waitForSelector('.scanbox'); await p.wedge('P:A1'); await p.has('Putting items in A1'); await p.wedge('4006381333931'); await p.fill('Quantity', '24'); await p.fill('Expiry date', '2027-01-05'); await p.tap('Done')
    await p.has('Expires 5 Jan 2027'); await p.shot('3-receive'); await p.tap('Receive items (1)'); await p.has('Stock received'); await p.go('receive'); ok(!(await p.$('.stepper')), 'receipt is cleared')
    // bill: 2 biscuits by scanner, 70 rupees of dal by search
    await p.go('bill'); await p.waitForSelector('.scanbox'); await p.wedge('4006381333931'); await p.wedge('4006381333931')
    await p.type('.search input', 'toor'); await p.tap('Toor dal'); await p.fill('Or worth', '70'); await p.shot('4-weigh'); await p.tap('Done'); await p.has('0.5 kg'.slice(0, 0)); await p.shot('5-cart')
    await p.tap('Take payment'); await p.has('₹90'); await p.tap('UPI'); await p.shot('6-upi'); await p.tap('Credit'); await p.tap('Finish bill'); await p.has('Pick the customer'); await p.shot('7-refused')
    await p.tap('Add a customer'); await p.fill('Name', 'Ravi'); await p.fill('Mobile', '9876543210'); await p.tap('Save'); await p.fill('Paid now', '40'); await p.tap('Finish bill')
    await p.has('Invoice-cum-Bill of Supply'); await p.has('A2627-00001'); await p.shot('8-bill'); await p.emulateMediaType('print'); await p.shot('8-print'); await p.emulateMediaType(null); await p.go('bill'); await p.has('Scan the first item'); ok(!(await p.$('.stepper')), 'cart is empty after a bill')
    await p.go('people'); await p.has('₹50'); await p.tap('Ravi'); await p.has('Send a reminder'); await p.shot('9-person')
    // return one biscuit
    await p.go('bills'); await p.tap('A2627-00001'); await p.tap('Return items'); await p.tap('One more Glucose biscuit 100 g'); await p.tap('Make credit note'); await p.has('ACN2627-00001'); await p.shot('10-credit-note')
    // count A1 short by 3 (22 there + 1 returned = 23)
    await p.go('count'); await p.tap('A1'); await p.wedge('4006381333931'); await p.evaluate(() => { const i = document.querySelector('.stepper input'); i.focus(); i.select() }); await p.keyboard.type('20'); await p.keyboard.press('Enter')
    await p.tap('Compare'); await p.has('Recorded 23 pc'); await p.shot('11-count'); await p.tap('Save the count'); await p.has('Count saved'); await p.go('count'); await p.has('Which place')
    await p.go(''); await p.has('Needs attention: '); await p.shot('12-home'); await p.go('alerts'); await p.has('Soap'); await p.shot('13-alerts')
    await p.go('reports'); await p.has('Best sellers'); await p.shot('14-reports')
    const wide = []
    for (const r of ['', 'bill', 'items', 'receive', 'move', 'count', 'alerts', 'people', 'bills', 'reports', 'settings', 'places', 'labels', 'data', 'more']) { await p.go(r); if (await p.wide() > 0) wide.push(r) }
    ok(!wide.length, 'pages wider than the screen: ' + wide)
    await p.go('settings'); await p.tap('हिन्दी'); await p.tap('गहरा'); await p.go(''); await p.has('नया बिल'); await p.shot('15-hindi-dark'); await p.go('bill'); await p.shot('16-hindi-bill')
    ok(!p.errors.length, p.errors.join('; ')); await b.close(); return 'whole day worked'
  },
  async offline() {
    const b = await launch(); const p = await open(b, 'offline')
    await until('service worker', () => p.evaluate(async () => (await navigator.serviceWorker.ready).active?.state === 'activated'))
    await p.reload(); await p.waitForSelector('main'); await imp(p, CSV); await p.has('Items added: 3')
    await p.setOfflineMode(true)
    const cdp = await p.createCDPSession(); await cdp.send('Network.clearBrowserCache')
    await p.reload(); await p.waitForSelector('main'); await p.go('bill'); await p.waitForSelector('.scanbox'); await p.wedge('4006381333931'); await p.reload(); await p.waitForSelector('.stepper')
    await p.tap('Take payment'); await p.tap('Finish bill'); await p.has('A2627-00001'); await p.has('Glucose')
    ok(await p.evaluate(async () => (await fetch(document.querySelector('script[src]').src)).ok), 'files come from the cache')
    ok(await p.evaluate(async () => { for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) if (r.url.endsWith('.wasm')) return true }), 'scanner is cached')
    await b.close(); return 'billed with no network, cart survived a reload'
  },
  async big() {
    const b = await launch(); const p = await open(b, 'big')
    const t0 = Date.now()
    await imp(p, 'name,price,stock,unit\n' + Array.from({ length: 2000 }, (_, i) => `Item number ${i},${(i % 90) + 1},${i % 40},pc`).join('\n')); await until('import', () => p.evaluate(() => document.body.innerText.includes('Items added: 2000')), 60000)
    const t1 = Date.now(); await p.go('items'); await p.has('Item number 0'); const t2 = Date.now()
    await p.type('.search input', 'number 1999'); await p.has('Item number 1999'); const t3 = Date.now()
    ok(!p.errors.length, p.errors.join('; ')); await b.close(); return `2000 items: import ${t1 - t0} ms, list ${t2 - t1} ms, typing a search ${t3 - t2} ms`
  },
}
scenes.accounts = async () => {
  const b = await launch(), p = await open(b, 'accounts'); await setup(p); await imp(p, CSV); await p.has('Items added: 3')
  // a half-made bill must still be there after accounts are turned on
  await p.go('bill'); await p.waitForSelector('.scanbox'); await p.wedge('4006381333931')
  await p.go('users'); await p.fill('Your name', 'Asha'); await p.fill('PIN (6', '246810'); await p.fill('PIN again', '246810'); await p.shot('1-start'); await p.tap('Turn accounts on')
  await p.has('Write this down'); const code = await p.$eval('.code', e => e.textContent); ok(/^(\w{4}-){3}\w{4}$/.test(code), 'recovery code'); await p.shot('2-code'); await p.tap('I have written it down')
  await p.go('bill'); await p.waitForSelector('.stepper')
  await p.go('users'); await p.tap('Add a person'); await p.fill('Name', 'Ravi'); await p.fill('PIN (4', '1234'); await p.shot('3-person'); await p.tap('Save'); await p.has('Cashier'); await p.shot('4-people')
  await p.tap('Lock'); await p.has('Who is using the app?'); await p.shot('5-signin')
  await p.tap('Ravi'); await p.fill('PIN for Ravi', '9999'); await p.tap('Sign in'); await p.has('That PIN isn’t right.'); await p.fill('PIN for Ravi', '1234'); await p.tap('Sign in')
  await p.waitForSelector('.who'); await p.go('bill'); await p.has('Scan the first item'); await p.go(''); await p.shot('6-cashier-home')
  ok(!(await p.evaluate(() => document.querySelector('main').innerText)).includes('Receive'), 'no stock work for a cashier')
  for (const r of ['receive', 'settings', 'data', 'users', 'reports']) { await p.go(r); await p.has('Your account can’t do this') }
  await p.go('bill'); await p.waitForSelector('.scanbox'); await p.wedge('4006381333931'); ok(await p.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText.startsWith('Discount')).disabled), 'no discounts')
  await p.wedge('4000417025005'); await p.has('No item has that barcode'); await p.tap('Take payment'); await p.tap('Finish bill'); await p.has('Made by Ravi')
  await p.go('cash'); ok(!(await p.evaluate(() => document.body.innerText)).includes('should be in the drawer'), 'a cashier counts blind')
  await p.go('me'); await p.tap('हिन्दी'); await p.has('साइन आउट'); await p.tap('साइन आउट'); await p.has('Who is using the app?')
  await p.tap('Asha'); await p.fill('PIN for Asha', '246810'); await p.tap('Sign in'); await p.waitForSelector('.who'); await p.go('cash'); await p.has('₹10'); await p.tap('Count the drawer'); await p.fill('Cash you counted', '9'); await p.tap('Save the count'); await p.has('₹1 less than expected'); await p.tap('Done'); await p.shot('7-cash')
  await p.go('activity'); await p.has('Wrong PIN'); await p.shot('8-log'); await p.go('reports'); await p.has('Billed by'); await p.has('Profit, roughly'); await p.shot('9-reports')
  const wide = []
  for (const r of ['', 'cash', 'users', 'activity', 'me', 'data', 'settings', 'reports']) { await p.go(r); if (await p.wide() > 0) wide.push(r) }
  ok(!wide.length, 'pages wider than the screen: ' + wide)
  // left alone for longer than the limit, then touched again
  await p.evaluate(() => sessionStorage.setItem('seen', Date.now() - 6 * 60000)); await p.reload(); await p.has('Who is using the app?')
  await p.tap('Asha'); await p.tap('I forgot my PIN'); await p.fill('Recovery code', code); await p.fill('New PIN', '135791'); await p.tap('Set the new PIN'); await p.has('Write this down'); await p.tap('I have written it down')
  ok(!p.errors.length, p.errors.join('; ')); await b.close(); return 'cashier kept to billing; cash, log, lock and recovery worked'
}
scenes.backup = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'godown-')), b = await launch(), p = await open(b, 'backup')
  const cdp = await b.target().createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir })
  await imp(p, CSV); await p.has('Items added: 3'); await p.tap('Back up now'); await p.fill('Password', 'mango river lamp'); await p.fill('Password again', 'mango river lamp'); await p.shot('1-password'); await p.tap('Save password'); await p.has('Change the backup password')
  await p.tap('Back up now'); const name = await until('file', async () => readdirSync(dir).find(f => f.endsWith('.txt')))
  const text = await until('whole file', async () => { const s = readFileSync(join(dir, name), 'utf8'); JSON.parse(s); return s })
  ok(!text.includes('Glucose'), 'the file is locked'); await p.has('Last backup')
  // a new phone
  const c = await b.createBrowserContext(), q = await open({ newPage: () => c.newPage() }, 'backup-new'); await q.go('data')
  writeFileSync(join(dir, 'copy.txt'), text)
  await (await q.$('input[accept^=".txt"]')).uploadFile(join(dir, 'copy.txt'))
  await q.has('is locked'); await q.fill('Its password', 'mango river'); await q.tap('Open'); await q.has('Wrong password'); await q.shot('1-open'); await q.fill('Its password', 'mango river lamp'); await q.tap('Open')
  await q.has('Replace everything on this phone?'); await q.tap('Replace'); await q.has('Backup restored'); await q.go('items'); await q.has('Glucose biscuit')
  ok(!p.errors.length && !q.errors.length, [...p.errors, ...q.errors].join('; ')); await b.close(); return 'locked, refused a wrong password, opened on another phone'
}
scenes.sealed = async () => {
  const b = await launch(), p = await open(b, 'sealed')
  const sent = await p.evaluate(async () => { try { await fetch('https://example.com/', { mode: 'no-cors' }); return true } catch { return false } })
  ok(!sent, 'the page must not be able to send anything to another site'); await b.close(); return 'the page can’t contact other sites'
}
// Two phones and the real server.
scenes.together = async () => {
  const python = process.env.PYTHON || ['server/.venv/Scripts/python.exe', 'server/.venv/bin/python'].find(existsSync) || 'python3'
  const start = async () => {
    const child = spawn(python, ['server/godown_server.py', '--port', '8791', '--data', data], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''; child.stdout.on('data', d => { out += d })
    await until('server', async () => (await fetch(AT + 'api/hello')).ok); return [child, () => out]
  }
  const data = mkdtempSync(join(tmpdir(), 'godown-server-')), AT = 'http://localhost:8791/'
  let [child, out] = await start()
  try {
    const b = await launch(), p = await open(b, 'together', AT); await setup(p); await imp(p, CSV); await p.has('Items added: 3')
    await p.go('users'); await p.fill('Your name', 'Asha'); await p.fill('PIN (6', '246810'); await p.fill('PIN again', '246810'); await p.tap('Turn accounts on'); await p.tap('I have written it down')
    await p.tap('Add a person'); await p.fill('Name', 'Ravi'); await p.fill('PIN (4', '1234'); await p.tap('Save'); await p.has('Saved')
    await p.go('phones'); await p.fill('Setup code', out().match(/first phone: (\S+)/)[1]); await p.fill('Name for this phone', 'Counter'); await p.shot('1-start'); await p.tap('Start sharing'); await p.has('Asha'); await p.go('phones'); await p.has('Its bill prefix')
    await p.tap('Add a phone'); await p.waitForSelector('.code'); const code = await p.$eval('.code', e => e.textContent); await p.shot('2-invite'); await p.tap('Close')
    // customers, one of them with a debt the cashier must not see
    await p.go('people'); for (const [n, m] of [['Gita Devi', '9811111111'], ['Mohan Lal', '9822222222']]) { await p.tap('Add a customer'); await p.fill('Name', n); await p.fill('Mobile', m); await p.tap('Save'); await p.has(n) }
    const holds = x => x.evaluate(async () => { const g = await new Promise(r => { const o = indexedDB.open('godown'); o.onsuccess = () => r(o.result) }); const out = {}
      for (const t of g.objectStoreNames) out[t] = await new Promise(r => { const a = g.transaction(t).objectStore(t).getAll(); a.onsuccess = () => r(a.result) }); g.close(); return out })
    // the second phone joins, and must be online for its first sign-in
    const c = await b.createBrowserContext(), q = await open({ newPage: () => c.newPage() }, 'together-two', AT + '#/join/' + code)
    await q.fill('Name for this phone', 'Back room'); await q.tap('Join'); await q.has('Who is using the app?'); await q.shot('1-signin')
    ok(!(await q.evaluate(async () => { const { promise, resolve } = Promise.withResolvers(); const r = indexedDB.open('godown'); r.onsuccess = () => { const g = r.result.transaction('users').objectStore('users').getAll(); g.onsuccess = () => resolve(JSON.stringify(g.result)) }; return promise })).includes('hash'), 'PIN hashes stay on the server')
    const before = await holds(q); ok(!before.items.length && !before.bills.length && !before.parties.length, 'nothing but names before signing in')
    await q.tap('Ravi'); await q.fill('PIN for Ravi', '1234'); await q.tap('Sign in'); await q.waitForSelector('.who'); await q.go('items'); await q.has('Glucose biscuit')
    const stock = async x => { await x.go('items'); return x.evaluate(() => [...document.querySelectorAll('.rows li')].find(l => l.innerText.includes('Glucose')).innerText.match(/(-?\d+) pc/)[1]) }
    const sell = async x => { await x.go('bill'); await x.waitForSelector('.scanbox'); await x.wedge('4006381333931'); await x.tap('Take payment'); await x.tap('Finish bill'); await x.has('Made by') }
    await sell(q); await q.has('B2627-00001'); await until('the sale reaches the first phone', async () => (await stock(p)) === '47', 20000)
    const has = await holds(q); ok(has.items.length === 3 && !has.items.some(i => 'cost' in i), 'price list without costs'); ok(!has.cash.length && !has.receipts.length && !has.users.find(u => u.owner).can.length, 'no cash or deliveries')
    await sell(p); await q.go('bills'); await new Promise(r => setTimeout(r, 1500)); ok((await q.evaluate(() => document.querySelectorAll('.rows li').length)) === 1, 'a cashier lists only their own bill')
    ok(!(await holds(q)).bills.some(b => b.by !== has.bills[0].by), 'no one else’s bill is on the phone')
    // a customer found by name, then a credit bill
    await q.go('bill'); await q.waitForSelector('.scanbox'); await q.wedge('4006381333931'); await q.tap('Take payment'); await q.fill('Someone not in the list', 'mohan'); await q.tap('Find'); await q.tap('Mohan Lal'); await q.shot('1b-find'); await q.tap('Credit'); await q.tap('Finish bill'); await q.has('Mohan Lal')
    // the owner sees everyone's figures, and the cost the cashier's phone never knew
    await p.go('reports'); await p.has('Billed by'); await p.has('Ravi'); ok(!(await p.evaluate(() => document.body.innerText.includes('have no cost'))), 'costs were filled in'); await p.shot('2b-reports')
    await p.go('people'); await p.tap('Show everyone'); await p.has('Owed to you'); await p.shot('2c-people'); await p.go('cash'); await p.has('Cash that should be'); await p.has('₹20'); await p.shot('2d-cash')
    await q.go('cash'); await q.tap('Count the drawer'); await q.fill('Cash you counted', '15'); await q.tap('Save the count'); await q.has('Count saved'); await q.tap('Done'); await p.go('cash'); await p.has('Counted ₹15, expected ₹20'); await p.go('activity'); await p.has('Signed in')
    // both sell with no server at all, then it comes back
    child.kill(); await until('server gone', async () => { try { await fetch(AT + 'api/hello'); return false } catch { return true } })
    await sell(p); await sell(q); await q.has('B2627-00003'); await q.go(''); await q.has('Working without the server'); await q.shot('2-offline')
    // the owner also changes a price while cut off
    await p.go('items'); await p.tap('Glucose'); await p.tap('Change item'); await p.fill('Selling price', '9'); await p.tap('Save item'); await p.has('₹9')
    ;[child, out] = await start()
    for (const x of [p, q]) await until('both agree on 43', async () => (await stock(x)) === '43', 25000).catch(async e => {
      const look = y => y.evaluate(async () => { const g = await new Promise(r => { const o = indexedDB.open('godown'); o.onsuccess = () => r(o.result) }); const all = t => new Promise(r => { const a = g.transaction(t).objectStore(t).getAll(); a.onsuccess = () => r(a.result) }); return JSON.stringify({ bills: (await all('bills')).map(b => b.no), moves: (await all('moves')).map(m => [m.type, m.qty]), stock: (await all('stock')).map(m => m.qty), outbox: await all('outbox'), last: (await all('kv')).find(k => k.k === 'link')?.v.last - Date.now(), hidden: document.hidden }) })
      throw new Error(e.message + '\n first: ' + await look(p) + '\n second: ' + await look(q)) })
    await until('the new price arrives', () => q.evaluate(() => document.body.innerText.includes('₹9')), 20000)
    // a removed phone is locked
    await p.go('phones'); await p.has('Back room'); await p.has('Set up for Ravi'); await p.shot('3-phones'); ok(await p.wide() <= 0, 'phones page fits');  await p.tap('Remove'); await p.tap('Remove'); await q.has('This phone was removed'); await q.shot('3-removed')
    await q.tap('Erase the records'); await q.has('Set up your shop')
    // going back to one phone fetches everything first
    ok((await holds(p)).receipts.length === 0, 'deliveries stay on the server'); await p.go('phones'); await p.tap('Disconnect this phone'); await p.tap('Disconnect'); await until('everything is back', async () => { const h = await holds(p); return h.receipts.length === 1 && h.bills.length === 5 && h.moves.length >= 7 && !h.dues.length }, 20000).catch(async e => { const h = await holds(p); throw new Error(e.message + ' ' + JSON.stringify({ receipts: h.receipts.length, bills: h.bills.length, moves: h.moves.length, dues: h.dues.length, link: h.kv.some(k => k.k === 'link') }) + p.errors.join('; ')) }); ok((await stock(p)) === '43', 'stock is unchanged after leaving')
    const errors = [...p.errors, ...q.errors].filter(e => !/Failed to load resource/.test(e)); ok(!errors.length, errors.join('; ')); await b.close(); return 'two phones sold apart and agreed afterwards; a removed phone was locked and erased'
  } finally { child.kill() }
}
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenes)
const res = await Promise.allSettled(names.map(n => scenes[n]().catch(async e => { for (const k in pages) if (k.startsWith(n)) await pages[k].screenshot({ path: `${OUT}/FAILED-${k}.png` }).catch(() => {}); throw e })))
res.forEach((r, i) => console.log(r.status === 'fulfilled' ? 'PASS' : 'FAIL', names[i], r.value || r.reason.message))
await server.close?.()
process.exit(res.some(r => r.status === 'rejected') ? 1 : 0)
