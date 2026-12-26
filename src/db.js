import Dexie from 'dexie'

/*
 * `moves` is the truth: an append-only list of every change in stock. `stock` is a running
 * total of it, kept in the same transaction, and can always be rebuilt. Bills, returns,
 * receipts and ledger lines are never edited either. That is what lets phones merge in
 * phase 2: records made on two phones never collide.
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
export const TABLES = db.tables.map(t => t.name)

export const uid = () => crypto.randomUUID()
export const getKv = async (k, fallback) => (await db.kv.get(k))?.v ?? fallback
export const setKv = (k, v) => db.kv.put({ k, v })

export const DEFAULTS = {
  name: '', address: '', phone: '', regime: 'unregistered', gstin: '', state: '', upi: '', series: 'A',
  expiryDays: 30, lang: 'en', theme: 'auto', sound: true,
}
export const getSettings = async () => ({ ...DEFAULTS, ...(await getKv('settings', {})) })
export const saveSettings = async patch => setKv('settings', { ...(await getSettings()), ...patch, updated: Date.now() })
