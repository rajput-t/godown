import Dexie from 'dexie'

/*
 * `moves` is the truth: an append-only list of every change in stock. `stock` is a running
 * total of it, kept in the same transaction, and can always be rebuilt. Bills, returns,
 * receipts and ledger lines are never edited either. That is what lets phones merge:
 * records made on two phones never collide.
 *
 * A phone that shares its shop holds only some of the records, so there the server adds up
 * `stock` and `dues` (what each customer owes), and the phone adds what it hasn't sent yet.
 */
export const db = new Dexie('godown')
db.version(1).stores({
  kv: 'k',
  items: 'id, *codes, name',
  places: 'id, siteId, code',
  parties: 'id, kind, name',
  stock: 'k, itemId, placeId, exp',
  moves: 'id, at, itemId, docId',
  bills: 'id, no, day, partyId',
  returns: 'id, no, day, billId',
  receipts: 'id, day, partyId',
  ledger: 'id, at, partyId, docId',
})
db.version(2).stores({
  bills: 'id, no, day, partyId, at',
  returns: 'id, no, day, billId, at',
  users: 'id',
  pins: 'id',
  outbox: '++n',
  log: 'id, at, by',
  cash: 'id, at, day, kind',
})
db.version(3).stores({ dues: 'id' })
// Not in backups: `outbox` is this phone's own, and `dues` can be added up from the ledger.
export const TABLES = db.tables.map(t => t.name).filter(t => !['outbox', 'dues'].includes(t))

/*
 * When this phone shares its shop through a server, every change also leaves a note in `outbox`, in the
 * same transaction, so nothing is missed even if the app closes straight after. sync.js sends them.
 */
export const session = { user: '', linked: false }
const inBrowser = 'document' in globalThis
export const isLinked = () => (inBrowser ? localStorage.getItem('linked') === '1' : session.linked) // seen by every open tab
export const setLinked = on => { session.linked = on; if (inBrowser) on ? localStorage.setItem('linked', '1') : localStorage.removeItem('linked') }
export const SHARED = ['items', 'places', 'parties', 'users', 'kv', 'bills', 'returns', 'receipts', 'ledger', 'moves', 'log', 'cash']
const note = (t, id, trans) => {
  if (!isLinked() || trans.remote || (t === 'kv' && id !== 'settings')) return
  trans.table('outbox').add({ t, id, by: session.user, at: Date.now() })
}
for (const t of SHARED) {
  db.table(t).hook('creating', (id, _, trans) => { note(t, id, trans) })
  db.table(t).hook('updating', (_, id, __, trans) => { note(t, id, trans) })
  db.table(t).hook('deleting', (id, _, trans) => { note(t, id, trans) })
}
/** Records of one kind made here that the server doesn't have yet. */
export const unsent = async t => (await db.table(t).bulkGet((await db.outbox.toArray()).filter(o => o.t === t).map(o => o.id))).filter(Boolean)
/** The time of an edit: always later than the last one, even if this phone's clock is behind. */
export const stamp = old => Math.max(Date.now(), (old?.updated || 0) + 1)

export const uid = () => crypto.randomUUID()
export const getKv = async (k, fallback) => (await db.kv.get(k))?.v ?? fallback
export const setKv = (k, v) => db.kv.put({ k, v })

export const DEFAULTS = {
  name: '', address: '', phone: '', regime: 'unregistered', gstin: '', state: '', upi: '', series: 'A',
  expiryDays: 30, lang: 'en', theme: 'auto', sound: true, lockMins: 5,
}
export const getSettings = async () => ({ ...DEFAULTS, ...(await getKv('settings', {})) })
export const saveSettings = patch => db.transaction('rw', db.kv, db.outbox, async () => {
  const old = await getSettings()
  await setKv('settings', { ...old, ...patch, updated: stamp(old) })
})
