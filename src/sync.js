import { liveQuery } from 'dexie'
import { db, getKv, getSettings, isLinked, saveSettings, setKv, setLinked, SHARED, unsent } from './db.js'
import { need } from './core/problem.js'
import { ask, Offline } from './server.js'
import { actor, currentId, signOut } from './users.js'
import { stockKey } from './ops.js'

/*
 * Bills, movements and the like are only ever added, so two phones can't disagree about them. Items,
 * places, people and settings are edited: the newest edit wins, and the server has the last word.
 *
 * A phone holds only what the person signed in may see, and of that what they will probably need. The
 * server decides both (server/compartments.py). When that changes, such as for another person or a new
 * day, it sends the whole of it once, and the rest leaves the phone.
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
/** Goes back to working alone, with every record. The bill prefix stays this phone's own. `part`: without fetching the rest. */
export async function unlink({ part = false } = {}) {
  await actor('owner')
  if (!part) {
    const rows = await everything()
    await db.transaction('rw', db.tables, async trans => { await apply(trans, rows, { replace: true }) })
  }
  const series = await getKv('series')
  setLinked(false)
  await db.transaction('rw', db.tables, async () => {
    if (series) await saveSettings({ series })
    const mine = (await db.kv.toCollection().primaryKeys()).filter(k => k === 'link' || k === 'series' || k === 'likely' || k.startsWith('session:'))
    await db.kv.bulkDelete(mine)
    await db.outbox.clear()
    await db.dues.clear()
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

const HELD = [...SHARED, 'stock', 'dues']
const ANSWERED = ['settings', 'likely'] // the server's part of kv; the rest is this phone's own

/**
 * Puts rows from the server into this phone without noting them for sending again. Call it inside a
 * transaction on every table. With `replace`, whatever isn't among them leaves the phone, except what the
 * server doesn't have yet.
 *
 * The transaction's own function must be async, or Dexie commits it before this has finished.
 */
async function apply(trans, rows, { force = false, replace = false } = {}) {
  trans.remote = true
  const waiting = new Set((await db.outbox.toArray()).map(o => o.t + '|' + o.id))
  const by = Map.groupBy(rows, r => r.t)
  for (const t of HELD) {
    let mine = by.get(t) || []
    if (t === 'stock') mine = await withUnsent(mine, replace)
    // A change made here that hasn't been sent yet is settled when it is.
    else if (!force) mine = mine.filter(r => !waiting.has(t + '|' + r.id))
    const keep = mine.filter(r => r.row)
    let gone = mine.filter(r => !r.row).map(r => r.id)
    if (replace) {
      const ids = new Set(keep.map(r => r.id))
      const here = t === 'kv' ? ANSWERED : await db.table(t).toCollection().primaryKeys()
      gone = here.filter(id => !ids.has(id) && !waiting.has(t + '|' + id))
    }
    if (gone.length) await db.table(t).bulkDelete(gone)
    if (keep.length) await db.table(t).bulkPut(keep.map(r => r.row))
  }
}
/** The server's stock, plus what was sold or moved here since. */
async function withUnsent(rows, all) {
  const mine = new Map()
  for (const m of await unsent('moves')) {
    const k = stockKey(m.siteId, m.itemId, m.placeId, m.exp)
    const r = mine.get(k) || mine.set(k, { k, siteId: m.siteId, itemId: m.itemId, placeId: m.placeId, exp: m.exp, qty: 0 }).get(k)
    r.qty += m.qty
  }
  if (!mine.size) return rows
  const out = new Map(rows.map(r => [r.id, r]))
  for (const [k, r] of mine) {
    if (!all && !out.has(k)) continue
    const qty = (out.get(k)?.row?.qty || 0) + r.qty
    out.set(k, { id: k, row: qty ? { ...r, qty } : null })
  }
  return [...out.values()]
}

async function round() {
  const link = await getKv('link')
  const batch = await db.outbox.filter(o => !o.held).limit(BATCH).toArray()
  const latest = new Map(batch.map(o => [o.t + '|' + o.id, o])) // several edits of one thing travel as one
  const changes = []
  for (const { t, id, by, at } of latest.values()) changes.push({ t, id, by, at, row: await db.table(t).get(id) ?? null })
  // While the app is locked, the phone stays as the last person left it.
  const me = currentId() || link.user || ''
  const people = [...new Set([me, ...changes.map(c => c.by)].filter(Boolean))], sessions = {}
  for (const id of people) sessions[id] = await getKv('session:' + id, '')
  const got = await ask('sync', { cursor: link.cursor, scope: link.scope || '', me, changes, sessions })
  const why = new Map(got.answers.map(a => [a.t + '|' + a.id, a]))
  await db.transaction('rw', db.tables, async trans => {
    // Only what was just read is ticked off. An edit made since then has its own newer note.
    for (const o of batch) {
      const a = why.get(o.t + '|' + o.id)?.why
      // 1: waits for a sign-in. 2: the server couldn't read it, so it must never leave this phone.
      if (a === 'signin' || (a === 'bad' && !EDITED.includes(o.t))) await db.outbox.update(o.n, { held: a === 'signin' ? 1 : 2 })
      else await db.outbox.delete(o.n)
    }
    await apply(trans, got.answers.filter(a => a.known && (a.why === 'older' || a.why === 'forbidden')), { force: true })
    await apply(trans, got.rows, { replace: !!got.replace })
    await db.kv.update('link', { 'v.cursor': got.cursor, 'v.scope': got.scope, 'v.user': got.known ? me : '', 'v.last': Date.now() })
  })
  // Switched off, or a new PIN set elsewhere.
  if (!got.known && me && me === currentId()) signOut()
  return got.more || batch.length === BATCH
}

// Two open tabs take turns.
const inTurn = fn => (globalThis.navigator?.locks ? navigator.locks.request('godown-sync', fn) : fn())
let running = null, again = false
export function syncNow() {
  if (!isLinked()) return Promise.resolve()
  if (running) { again = true; return running }
  const all = async () => { do { again = false; while (await round()); } while (again) }
  running = inTurn(all).then(() => show({ online: true, problem: null }), e => {
    show({ online: !(e instanceof Offline), problem: e instanceof Offline ? null : e })
    if (e.status === 403) { signOut(); db.kv.update('link', { 'v.gone': true }) } // removed by the owner
    if (!e.key) console.error(e)
    throw e
  }).finally(() => { running = null })
  return running
}

/** Asks the server for something that isn't on this phone. Single records are kept here for the rest of the day. */
export async function look(kind, args = {}) {
  await syncNow() // so that the answer includes what was just done here
  return inTurn(async () => {
    const got = await ask('look', { ask: { ...args, kind }, me: currentId(), session: await getKv('session:' + currentId(), '') })
    if (got.rows && kind !== 'all') await db.transaction('rw', db.tables, async trans => { await apply(trans, got.rows) })
    return got
  })
}
/** Every record of the shop, for the owner's backup, or to go back to one phone. */
export async function everything() {
  const rows = new Map()
  for (let after = 0, more = true; more;) {
    const got = await look('all', { after })
    for (const r of got.rows) rows.set(r.t + '|' + r.id, r)
    ;({ after, more } = got)
  }
  return [...rows.values()]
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
