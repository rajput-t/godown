import { liveQuery } from 'dexie'
import { db, getKv, getSettings, isLinked, saveSettings, setKv, setLinked, SHARED } from './db.js'
import { need } from './core/problem.js'
import { ask, Offline } from './server.js'
import { actor, currentId, signOut } from './users.js'
import { stockKey } from './ops.js'

/*
 * Bills, movements and the like are only ever added, so two phones can't disagree about them. Items,
 * places, people and settings are edited: the newest edit wins, and the server has the last word.
 */
const EDITED = ['items', 'places', 'parties', 'users', 'kv']
const BATCH = 400

const listeners = new Set()
let shown = { online: null, problem: null }
export const watchStatus = f => { listeners.add(f); return () => listeners.delete(f) }
export const getStatus = () => shown
const show = patch => { shown = { ...shown, ...patch }; for (const f of listeners) f() }

// ---- linking

const remember = (made, phone) => db.transaction('rw', db.tables, async () => {
  await setKv('link', { token: made.token, device: made.device, name: phone, cursor: 0 })
  await setKv('series', made.series)
})
/** The first phone hands its whole shop to the server. */
export async function startServer({ code, phone }) {
  const me = await actor('owner')
  need(me.id, 'Make the owner’s account first.')
  await saveSettings({}) // so that there is always something to send
  const [owner, pins, shop] = [await db.users.get(me.id), await db.pins.toArray(), await getSettings()]
  const made = await ask('setup', { code, device: phone, series: shop.series, owner, pins: pins.map(({ id, secret, at }) => ({ id, secret, at })) })
  await remember(made, phone)
  await db.transaction('rw', db.tables, async () => {
    await setKv('session:' + me.id, made.session)
    await db.outbox.clear()
    const at = Date.now()
    // Edits go first, so that names are there before the bills that use them.
    for (const t of SHARED) {
      const ids = t === 'kv' ? ['settings'] : await db.table(t).toCollection().primaryKeys()
      await db.outbox.bulkAdd(ids.map(id => ({ t, id, by: me.id, at })))
    }
    setLinked(true)
  })
  await syncNow()
}
/** Another phone, with nothing on it yet, joins the shop. */
export async function joinServer({ code, phone }) {
  need(!(await db.bills.count()) && !(await db.items.count()) && !(await db.users.count()), 'This phone already has its own records. Join with a phone that has none.')
  const made = await ask('join', { code, device: phone })
  await remember(made, phone)
  await setKv('accounts', true)
  setLinked(true)
  await syncNow()
}
/** Goes back to working alone. The records stay here, and the bill prefix stays this phone's own. */
export async function unlink() {
  await actor('owner')
  const series = await getKv('series')
  setLinked(false)
  await db.transaction('rw', db.tables, async () => {
    if (series) await saveSettings({ series })
    const mine = (await db.kv.toCollection().primaryKeys()).filter(k => k === 'link' || k === 'series' || k.startsWith('session:'))
    await db.kv.bulkDelete(mine)
    await db.outbox.clear()
  })
  show({ online: null, problem: null })
}
export async function erasePhone() {
  await db.delete()
  localStorage.clear(); sessionStorage.clear()
  location.hash = '#/'
  location.reload()
}

// ---- sending and fetching

/** Puts rows from the server into this phone without noting them for sending again. */
const apply = (rows, force = false) => db.transaction('rw', db.tables, async trans => {
  trans.remote = true
  const waiting = force ? new Set() : new Set((await db.outbox.toArray()).map(o => o.t + '|' + o.id))
  for (const t of SHARED) {
    const mine = rows.filter(r => r.t === t)
    if (!mine.length) continue
    if (EDITED.includes(t)) {
      // A change made here that hasn't been sent yet is settled when it is.
      for (const { id, row } of mine) if (!waiting.has(t + '|' + id)) await (row ? db.table(t).put(row) : db.table(t).delete(id))
      continue
    }
    const have = await db.table(t).bulkGet(mine.map(r => r.id))
    const fresh = mine.filter((_, i) => !have[i]).map(r => r.row)
    await db.table(t).bulkAdd(fresh)
    if (t === 'moves') await addToStock(fresh)
  }
})
async function addToStock(moves) {
  const sums = new Map()
  for (const m of moves) {
    const k = stockKey(m.siteId, m.itemId, m.placeId, m.exp)
    const r = sums.get(k) || sums.set(k, { k, siteId: m.siteId, itemId: m.itemId, placeId: m.placeId, exp: m.exp, qty: 0 }).get(k)
    r.qty += m.qty
  }
  for (const r of sums.values()) {
    const qty = ((await db.stock.get(r.k))?.qty || 0) + r.qty
    await (qty ? db.stock.put({ ...r, qty }) : db.stock.delete(r.k))
  }
}

async function round() {
  const link = await getKv('link')
  const batch = await db.outbox.filter(o => !o.held).limit(BATCH).toArray()
  const latest = new Map(batch.map(o => [o.t + '|' + o.id, o])) // several edits of one thing travel as one
  const changes = []
  for (const { t, id, by, at } of latest.values()) changes.push({ t, id, by, at, row: await db.table(t).get(id) ?? null })
  const people = [...new Set(changes.map(c => c.by).filter(Boolean))], sessions = {}
  for (const id of people) sessions[id] = await getKv('session:' + id, '')
  const got = await ask('sync', { cursor: link.cursor, changes, sessions })
  const why = new Map(got.answers.map(a => [a.t + '|' + a.id, a]))
  await db.transaction('rw', db.tables, async () => {
    // Only what was just read is ticked off. An edit made since then has its own newer note.
    for (const o of batch) {
      if (why.get(o.t + '|' + o.id)?.why === 'signin') await db.outbox.update(o.n, { held: 1 })
      else await db.outbox.delete(o.n)
    }
  })
  await apply(got.answers.filter(a => a.known && (a.why === 'older' || a.why === 'forbidden')), true)
  await apply(got.rows)
  await db.kv.update('link', { 'v.cursor': got.cursor, 'v.last': Date.now() })
  return got.more || batch.length === BATCH
}

let running = null, again = false
export function syncNow() {
  if (!isLinked()) return Promise.resolve()
  if (running) { again = true; return running }
  const all = async () => { do { again = false; while (await round()); } while (again) }
  // Two open tabs take turns.
  const work = globalThis.navigator?.locks ? navigator.locks.request('godown-sync', all) : all()
  running = work.then(() => show({ online: true, problem: null }), e => {
    show({ online: !(e instanceof Offline), problem: e instanceof Offline ? null : e })
    if (e.status === 403) { signOut(); db.kv.update('link', { 'v.gone': true }) } // removed by the owner
    if (!e.key) console.error(e)
    throw e
  }).finally(() => { running = null })
  return running
}

/** Keeps the phone in step while the app is open: at once after a change, and every 5 seconds. */
export function keepInStep() {
  let timer
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => { if (!document.hidden) syncNow().catch(() => {}) }, 400) }
  const waiting = liveQuery(() => db.outbox.filter(o => !o.held).count()).subscribe(n => n && soon())
  const every = setInterval(soon, 5000)
  addEventListener('online', soon); document.addEventListener('visibilitychange', soon)
  soon()
  return () => { waiting.unsubscribe(); clearInterval(every); clearTimeout(timer); removeEventListener('online', soon); document.removeEventListener('visibilitychange', soon) }
}
const mine = async () => ({ session: await getKv('session:' + currentId(), '') })
export const invite = async () => ask('invite', await mine())
export const phones = async (remove = '') => (await ask('phones', { ...await mine(), remove })).phones
