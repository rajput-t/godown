import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import Dexie from 'dexie'

test('a phone with records from the first version keeps them all', async () => {
  const old = new Dexie('godown')
  old.version(1).stores({ kv: 'k', items: 'id, *codes, name', places: 'id, siteId, code', parties: 'id, kind, name', stock: 'k, itemId, placeId, exp', moves: 'id, at, itemId, docId', bills: 'id, no, day, partyId', returns: 'id, no, day, billId', receipts: 'id, day, partyId', ledger: 'id, at, partyId, docId' })
  await old.kv.bulkAdd([{ k: 'settings', v: { name: 'Old shop', series: 'A' } }, { k: 'counter:A:2627', v: 7 }])
  await old.items.add({ id: 'i', name: 'Soap', unit: 'pc', price: 4000, cost: 3000, rate: 0, codes: ['I:1'], packs: [] })
  await old.stock.add({ k: 'main|i||', siteId: 'main', itemId: 'i', placeId: '', exp: '', qty: 5000 })
  const at = new Date(2026, 11, 27).getTime()
  await old.bills.add({ id: 'b', no: 'A2627-00007', day: '2026-12-27', at, mode: 'cash', total: 4000, paidNow: 4000, lines: [] })
  old.close()
  const { db } = await import('../src/db.js'), ops = await import('../src/ops.js')
  assert.equal((await db.bills.get('b')).no, 'A2627-00007')
  assert.equal((await ops.drawer()).sales, 4000)
  const bill = await ops.makeBill({ lines: [{ itemId: 'i', name: 'Soap', unit: 'pc', hsn: '', rate: 0, mrp: 0, price: 4000, qty: 1000 }] }, { mode: 'cash' }, at + 1)
  assert.equal(bill.no, 'A2627-00008')
  assert.equal((await db.stock.get('main|i||')).qty, 4000)
})
