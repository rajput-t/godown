import 'fake-indexeddb/auto'
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db, saveSettings } from '../src/db.js'
import * as ops from '../src/ops.js'

let biscuit, atta, shelf, back
const stock = async (id = biscuit.id) => (await db.stock.where('itemId').equals(id).toArray()).reduce((a, r) => a + r.qty, 0)
const at = async (place, exp = '', id = biscuit.id) => (await db.stock.get(['main', id, place, exp].join('|')))?.qty || 0
const line = (item, qty, price = item.price) => ({ itemId: item.id, name: item.name, unit: item.unit, hsn: item.hsn, rate: item.rate, mrp: item.mrp, price, qty })
const cash = { mode: 'cash' }

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
  await saveSettings({ name: 'Test', regime: 'regular', gstin: '27AAPFU0939F1ZV', state: '27' })
  biscuit = await ops.saveItem({ name: 'Biscuit', barcodes: ['4006381333931'], packs: [{ name: 'Case', qty: 24000, code: '10012345678902' }], price: 1000, mrp: 1000, rate: 500, hsn: '1905' })
  atta = await ops.saveItem({ name: 'Atta', unit: 'kg', price: 4550, rate: 0, hsn: '1101' })
  shelf = await ops.savePlace('a1'); back = await ops.savePlace('B1')
})

test('scanning a case counts the pieces inside', async () => {
  assert.equal((await ops.findCode('4006381333931')).qty, 1000)
  assert.equal((await ops.findCode('10012345678902')).qty, 24000)
  assert.equal(await ops.findCode('nope'), null)
  assert.match(atta.codes[0], /^I:/)
  await assert.rejects(ops.saveItem({ name: 'Copy', price: 1, barcodes: ['4006381333931'] }), /already belongs to Biscuit/)
  await assert.rejects(ops.saveItem({ name: 'Dear', price: 200, mrp: 100 }), /MRP/)
})
test('sales take the earliest expiry first', async () => {
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 5000, placeId: shelf.id, exp: '2027-06-01' }, { itemId: biscuit.id, qty: 5000, placeId: back.id, exp: '2027-01-01' }] })
  await ops.makeBill({ lines: [line(biscuit, 7000)] }, cash)
  assert.equal(await at(back.id, '2027-01-01'), 0)
  assert.equal(await at(shelf.id, '2027-06-01'), 3000)
})
test('selling unrecorded stock goes below zero and settles when it arrives', async () => {
  await ops.makeBill({ lines: [line(biscuit, 3000)] }, cash)
  assert.equal(await at(''), -3000)
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 2000, placeId: shelf.id, exp: '' }] })
  assert.equal(await at(''), -1000)
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 10000, placeId: shelf.id, exp: '' }] })
  assert.equal(await at(''), 0)
  assert.equal(await at(shelf.id), 9000)
})
test('receiving straight to no place cancels the shortage', async () => {
  await ops.makeBill({ lines: [line(biscuit, 3000)] }, cash)
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 5000, placeId: '', exp: '' }] })
  assert.equal(await at(''), 2000)
})
test('bill numbers run without gaps, even after a refused bill', async () => {
  const t = new Date(2026, 11, 26).getTime()
  const a = await ops.makeBill({ lines: [line(biscuit, 1000)] }, cash, t)
  await assert.rejects(ops.makeBill({ lines: [line(biscuit, 1000)] }, { mode: 'credit' }, t), /credit/)
  const [b, c] = await Promise.all([1, 2].map(() => ops.makeBill({ lines: [line(biscuit, 1000)] }, cash, t)))
  assert.deepEqual([a.no, ...[b.no, c.no].sort()], ['A2627-00001', 'A2627-00002', 'A2627-00003'])
  assert.equal((await ops.makeBill({ lines: [line(biscuit, 1000)] }, cash, new Date(2027, 3, 1).getTime())).no, 'A2728-00001')
})
test('a failed bill changes nothing', async () => {
  await assert.rejects(ops.makeBill({ lines: [line(biscuit, 6000000)] }, cash), /50,000/)
  assert.equal(await db.moves.count(), 0)
  assert.equal(await db.bills.count(), 0)
})
test('credit, part payment and settling', async () => {
  const p = await ops.saveParty({ kind: 'customer', name: 'Ravi' })
  await ops.makeBill({ lines: [line(biscuit, 10000)], partyId: p.id }, { mode: 'credit', received: 4000 })
  assert.equal(await ops.balance(p.id), 6000)
  await ops.takePayment(p.id, 6000, 'upi')
  assert.equal(await ops.balance(p.id), 0)
})
test('a business in another state is charged IGST', async () => {
  // Same PAN-based id re-checked for Karnataka (29).
  const gstin = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(c => '29AAPFU0939F1Z' + c)
  let p
  for (const g of gstin) try { p = await ops.saveParty({ kind: 'customer', name: 'Biz', gstin: g }) } catch {}
  const b = await ops.makeBill({ lines: [line(biscuit, 10500)], partyId: p.id }, cash)
  assert.equal(b.igst, 500); assert.equal(b.cgst, 0); assert.equal(b.title, 'Tax Invoice'); assert.equal(b.supplyState, '29')
})
test('part returns add up to exactly the bill, and stock goes back', async () => {
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 2000, placeId: shelf.id, exp: '2027-01-01' }, { itemId: biscuit.id, qty: 5000, placeId: back.id, exp: '2027-02-01' }] })
  const bill = await ops.makeBill({ lines: [line(biscuit, 3000, 999)], discount: 100 }, cash)
  const opt = { refund: 'cash', restock: true }
  const notes = []
  for (let i = 0; i < 3; i++) notes.push(await ops.returnBill(bill.id, [1000], opt))
  assert.equal(notes.reduce((a, n) => a + n.lines[0].net, 0), bill.lines[0].net)
  assert.equal(await at(shelf.id, '2027-01-01'), 2000)
  assert.equal(await at(back.id, '2027-02-01'), 5000)
  await assert.rejects(ops.returnBill(bill.id, [1000], opt), /Only 0/)
})
test('damaged returns stay out of stock', async () => {
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 5000, placeId: shelf.id, exp: '' }] })
  const bill = await ops.makeBill({ lines: [line(biscuit, 1000)] }, cash)
  await ops.returnBill(bill.id, [1000], { refund: 'cash', restock: false })
  assert.equal(await stock(), 4000)
})
test('counting fixes only what was counted', async () => {
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 5000, placeId: shelf.id, exp: '2027-01-01' }, { itemId: biscuit.id, qty: 5000, placeId: shelf.id, exp: '2027-02-01' }, { itemId: atta.id, qty: 2500, placeId: shelf.id, exp: '' }] })
  await ops.postCount(shelf.id, { [biscuit.id]: 4000 })
  assert.equal(await at(shelf.id, '2027-01-01'), 0)
  assert.equal(await at(shelf.id, '2027-02-01'), 4000)
  assert.equal(await stock(atta.id), 2500)
  await ops.postCount(shelf.id, { [biscuit.id]: 6000, [atta.id]: 0 })
  assert.equal(await at(shelf.id, '2027-02-01'), 6000)
  assert.equal(await stock(atta.id), 0)
})
test('moves and write-offs can’t take more than is there', async () => {
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 5000, placeId: back.id, exp: '' }] })
  await ops.moveStock({ itemId: biscuit.id, from: back.id, exp: '', to: shelf.id, qty: 2000 })
  assert.equal(await at(shelf.id), 2000)
  await assert.rejects(ops.moveStock({ itemId: biscuit.id, from: back.id, exp: '', to: shelf.id, qty: 4000 }), /isn’t that much/)
  await ops.writeOff({ itemId: biscuit.id, placeId: shelf.id, exp: '', qty: 500, reason: 'Damaged' })
  assert.equal(await stock(), 4500)
  await assert.rejects(ops.removePlace(shelf.id), /Move the stock/)
})
test('the running total always matches the ledger, and a backup restores it', async () => {
  await ops.receive({ lines: [{ itemId: biscuit.id, qty: 5000, placeId: back.id, exp: '' }] })
  await ops.makeBill({ lines: [line(biscuit, 6000), line(atta, 1250)] }, cash)
  const before = await db.stock.toArray()
  await ops.rebuildStock()
  assert.deepEqual(await db.stock.toArray(), before)
  const file = JSON.parse(JSON.stringify(await ops.exportAll()))
  await Promise.all(db.tables.map(t => t.clear()))
  await ops.importAll(file)
  assert.deepEqual(await db.stock.toArray(), before)
  assert.equal((await ops.makeBill({ lines: [line(biscuit, 1000)] }, cash)).no.slice(-5), '00002')
  await assert.rejects(ops.importAll({ app: 'godown', format: 1, data: {} }), /isn’t a Godown/)
})
