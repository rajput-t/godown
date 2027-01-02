import 'fake-indexeddb/auto'
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db, getKv, session, setKv, setLinked, saveSettings } from '../src/db.js'
import * as ops from '../src/ops.js'
import { everything, look, syncNow } from '../src/sync.js'
import { itemsNow, likelyFirst, nextItems } from '../src/core/likely.js'

// A stand-in server: each test says what it answers.
let answer, asked
globalThis.fetch = async (url, o) => {
  const path = url.split('/').at(-1), body = JSON.parse(o.body)
  asked.push([path, body])
  const got = answer(path, body)
  if (got instanceof Error) throw got
  return { ok: true, json: async () => JSON.parse(JSON.stringify(got)) }
}
// As ops.js does: the record and its note for the server in one transaction.
const add = (t, r) => db.transaction('rw', db.table(t), db.outbox, () => db.table(t).add(r))
const base = { answers: [], known: true, cursor: 9, scope: 's1', more: false, rows: [] }
const row = (t, r) => ({ t, id: t === 'stock' || t === 'kv' ? r.k : r.id, row: r })
const line = { itemId: 'i', name: 'Soap', unit: 'pc', hsn: '', rate: 0, mrp: 0, price: 4000, qty: 2000 }
const soap = { id: 'i', name: 'Soap', unit: 'pc', price: 4000, codes: ['I:SOAP'], packs: [], rate: 0 }
const shelf = qty => ({ k: 'main|i|A|', siteId: 'main', itemId: 'i', placeId: 'A', exp: '', qty })

beforeEach(async () => {
  setLinked(false); session.user = ''
  await Promise.all(db.tables.map(t => t.clear()))
  await saveSettings({ name: 'Test' })
  await db.items.add(soap)
  await db.stock.add(shelf(10000))
  await setKv('link', { token: 't', cursor: 1, scope: 's1' })
  setLinked(true)
  asked = []
})

test('stock is the server’s figure plus what was sold here since', async () => {
  await ops.makeBill({ lines: [line] }, { mode: 'cash' })
  assert.equal((await db.stock.toArray())[0].qty, 8000)
  let late
  // While the server answers, one more is sold here, and another phone has sold 3.
  answer = () => late ? base : (late = 1, { ...base, rows: [row('stock', shelf(5000))] })
  const real = globalThis.fetch
  globalThis.fetch = async (...a) => { const r = await real(...a); if (late === 1) { late = 2; await ops.makeBill({ lines: [{ ...line, qty: 1000 }] }, { mode: 'cash' }) } return r }
  try { await syncNow() } finally { globalThis.fetch = real }
  assert.equal((await db.stock.toArray())[0].qty, 4000)
})
test('replacing what a phone holds keeps everything the server doesn’t have yet', async () => {
  await db.bills.add({ id: 'old', at: 1, lines: [] })
  await db.outbox.clear()
  await setKv('counter:A:26', 7)
  await ops.saveItem({ name: 'Made here', price: 100 })
  await db.outbox.toCollection().modify({ held: 1 }) // waits for a sign-in
  await add('moves', { id: 'm', at: 2, siteId: 'main', itemId: 'i', placeId: 'A', exp: '', qty: -1000 })
  await db.outbox.toCollection().last(n => db.outbox.update(n.n, { held: 2 }))
  answer = () => ({ ...base, scope: 's2', replace: true, rows: [row('items', { ...soap, price: 5000 }), row('stock', shelf(3000)), row('kv', { k: 'settings', v: { name: 'Shop' } })] })
  await syncNow()
  assert.deepEqual((await db.items.toArray()).map(i => i.name).sort(), ['Made here', 'Soap'])
  assert.equal(await db.bills.count(), 0)
  assert.equal((await db.stock.toArray())[0].qty, 2000)
  assert.deepEqual([await getKv('counter:A:26'), (await getKv('link')).scope, await db.outbox.count()], [7, 's2', 3])
})
test('a record the server can’t read never leaves the phone', async () => {
  await add('bills', { id: 'odd', at: 'x', lines: [] })
  answer = (_, b) => ({ ...base, scope: 's2', replace: !b.changes.length, more: !!b.changes.length, answers: b.changes.map(c => ({ t: c.t, id: c.id, why: 'bad' })) })
  await syncNow()
  assert.ok(await db.bills.get('odd'))
  assert.equal((await db.outbox.toArray())[0].held, 2)
})
test('what a customer owes starts from the server and counts unsent lines once', async () => {
  await db.parties.add({ id: 'p', kind: 'customer', name: 'Gita', limit: 20000 }); await db.outbox.clear()
  await db.dues.add({ id: 'p', amount: 15000 })
  await assert.rejects(ops.makeBill({ lines: [line], partyId: 'p' }, { mode: 'credit' }), /would owe ₹230/)
  await ops.takePayment('p', 5000, 'cash')
  assert.equal(await ops.balance('p'), 10000)
  answer = () => ({ ...base, rows: [row('dues', { id: 'p', amount: 10000 })] })
  await syncNow()
  assert.equal(await ops.balance('p'), 10000)
  await assert.rejects(ops.makeBill({ lines: [line], partyId: 'gone' }, { mode: 'cash' }), /isn’t on this phone/)
})
test('a phone that doesn’t know the cost or the expected cash leaves them for the server', async () => {
  const b = await ops.makeBill({ lines: [line] }, { mode: 'cash' })
  assert.ok(!('cost' in JSON.parse(JSON.stringify(b)).lines[0]))
  assert.equal((await ops.closeDrawer({ counted: 100, left: 0 })).expected, null)
})
test('a bill looked up later can be returned, with or without its stock movements', async () => {
  const sale = { id: 'b', no: 'B1', at: 5, day: '2027-01-01', regime: 'unregistered', partyId: '', lines: [{ ...line, net: 8000 }], total: 8000, mode: 'cash' }
  for (const [rows, where] of [[[], ''], [[row('moves', { id: 'm1', at: 5, docId: 'b', siteId: 'main', itemId: 'i', placeId: 'A', exp: '', qty: -2000 })], 'A']]) {
    await db.returns.clear(); await db.moves.clear()
    answer = path => (path === 'look' ? { rows: [row('bills', sale), ...rows] } : base)
    await look('bill', { id: 'b' })
    await ops.returnBill('b', [1000], { refund: 'cash', restock: true })
    const back = (await db.moves.toArray()).find(m => m.type === 'return')
    assert.deepEqual([back.placeId, back.qty], [where, 1000])
  }
})
test('a backup on a shared shop holds every record, not just this phone’s', async () => {
  const pages = [{ rows: [row('bills', { id: 'b1' }), row('items', soap)], after: 5, more: true }, { rows: [row('bills', { id: 'b2' }), row('stock', shelf(1)), row('dues', { id: 'p', amount: 1 })], after: 9, more: false }]
  answer = (path, b) => (path === 'look' ? pages[b.ask.after ? 1 : 0] : base)
  const file = await ops.exportAll(await everything())
  assert.deepEqual([file.data.bills.length, file.data.stock.length, 'dues' in file.data], [2, 1, false])
  await assert.rejects(ops.exportAll(), /Can’t reach/)
  setLinked(false); await db.kv.delete('link')
  await ops.importAll(file)
  assert.equal(await db.bills.count(), 2)
})
test('suggestions: what goes with the bill first, then the time of day, loose goods ahead', () => {
  const likely = { sell: { morning: ['milk', 'bread', 'dal'], evening: ['soap'] }, with: { milk: ['tea'] }, receive: ['rice'] }
  assert.deepEqual(nextItems(likely, [], { hour: 9 }), ['milk', 'bread', 'dal'])
  assert.deepEqual(nextItems(likely, ['milk'], { hour: 9 }), ['tea', 'bread', 'dal'])
  assert.equal(nextItems(likely, [], { hour: 9, loose: id => id === 'dal' })[0], 'dal')
  assert.deepEqual(nextItems({}, ['x'], { hour: 9 }), [])
  assert.deepEqual(itemsNow(likely, 20), ['soap', 'rice'])
  assert.deepEqual(likelyFirst([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['c']).map(x => x.id), ['c', 'a', 'b'])
})
