import 'fake-indexeddb/auto'
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db, saveSettings } from '../src/db.js'
import * as ops from '../src/ops.js'
import { profit } from '../src/core/report.js'
import { rupees } from '../src/core/num.js'

const cash = { mode: 'cash' }
const line = (item, qty, price = item.price) => ({ itemId: item.id, name: item.name, unit: item.unit, hsn: '', rate: item.rate, mrp: 0, price, qty })
let soap

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()))
  await saveSettings({ name: 'Test' })
  soap = await ops.saveItem({ name: 'Soap', price: 4000, cost: 3000 })
})

test('a minus sign goes before the rupee sign', () => {
  assert.deepEqual([rupees(-100), rupees(-0), rupees(12345650)], ['−₹1', '₹0', '₹1,23,456.50'])
})
test('the drawer adds up sales, refunds, credit, suppliers and expenses, and starts again after a count', async () => {
  const gita = await ops.saveParty({ kind: 'customer', name: 'Gita' }), depot = await ops.saveParty({ kind: 'supplier', name: 'Depot' })
  let t = 1000
  await ops.addCash({ kind: 'in', reason: 'Opening cash', amount: 50000 }, ++t)
  const b = await ops.makeBill({ lines: [line(soap, 2000)] }, cash, ++t) // +8000
  await ops.makeBill({ lines: [line(soap, 1000)] }, { mode: 'upi' }, ++t)
  await ops.makeBill({ lines: [line(soap, 1000)], partyId: gita.id }, { mode: 'credit', received: 1000 }, ++t) // +1000
  await ops.takePayment(gita.id, 500, 'cash', ++t) // +500
  await ops.returnBill(b.id, [1000], { refund: 'cash', restock: true }, ++t) // -4000
  await ops.receive({ partyId: depot.id, pay: 'cash', lines: [{ itemId: soap.id, qty: 2000, cost: 3000 }] }, ++t) // -6000
  await ops.addCash({ kind: 'expense', reason: 'Transport', amount: 1500 }, ++t) // -1500
  await ops.addCash({ kind: 'expense', reason: 'Rent', amount: 2000, mode: 'upi' }, ++t)
  const d = await ops.drawer()
  assert.equal(d.expected, 48000); assert.equal(d.upi, 4000 - 2000)
  const c = await ops.closeDrawer({ counted: 47000, left: 10000 }, ++t)
  assert.equal(c.counted - c.expected, -1000)
  await ops.makeBill({ lines: [line(soap, 1000)] }, cash, ++t)
  assert.equal((await ops.drawer()).expected, 14000)
  await assert.rejects(ops.closeDrawer({ counted: 100, left: 200 }), /leave more/)
})
test('what the shop owes a supplier', async () => {
  const depot = await ops.saveParty({ kind: 'supplier', name: 'Depot' })
  const goods = { partyId: depot.id, lines: [{ itemId: soap.id, qty: 2000, cost: 3000 }] }
  await ops.receive({ ...goods, pay: 'later' })
  assert.equal(await ops.balance(depot.id), -6000)
  await ops.paySupplier(depot.id, 2000, 'upi')
  await ops.receive({ ...goods, pay: 'upi' })
  await ops.receive(goods)
  assert.equal(await ops.balance(depot.id), -4000)
  await assert.rejects(ops.receive({ ...goods, partyId: '', pay: 'later' }), /supplier first/)
})
test('profit leaves GST out, and a damaged return still costs the goods', async () => {
  const tea = await ops.saveItem({ name: 'Tea', price: 10500, cost: 8400, rate: 500, hsn: '0902' })
  await saveSettings({ regime: 'regular', gstin: '27AAPFU0939F1ZV', state: '27' })
  const b = await ops.makeBill({ lines: [line(tea, 3000)] }, cash)
  assert.deepEqual(profit([b], []), { sales: 30000, cost: 24000, profit: 6000, noCost: [] })
  const back = await ops.returnBill(b.id, [1000], { refund: 'cash', restock: true }), broken = await ops.returnBill(b.id, [1000], { refund: 'cash', restock: false })
  assert.equal(profit([b], [back]).profit, 4000)
  assert.equal(profit([b], [back, broken]).profit, -6000)
})
