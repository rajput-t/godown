import 'fake-indexeddb/auto'
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db, saveSettings } from '../src/db.js'
import * as ops from '../src/ops.js'
import * as users from '../src/users.js'

const cash = { mode: 'cash' }
const line = (item, qty, price = item.price) => ({ itemId: item.id, name: item.name, unit: item.unit, hsn: '', rate: item.rate, mrp: 0, price, qty })
const OWNER = '246810'
let soap, code, owner
const person = async (name, can, pin = '1234') => (await users.saveUser({ name, can, pin })).id

beforeEach(async () => {
  users.signOut()
  await Promise.all(db.tables.map(t => t.clear()))
  await saveSettings({ name: 'Test' })
  soap = await ops.saveItem({ name: 'Soap', price: 4000, cost: 3000 })
  code = await users.setUpOwner({ name: 'Asha', pin: OWNER })
  owner = users.currentId()
})

test('each account can do only its own activities, in the records and not just on screen', async () => {
  const cashier = await person('Ravi', ['bill']), helper = await person('Meena', ['stock'])
  await users.signIn(cashier, '1234')
  const bill = await ops.makeBill({ lines: [line(soap, 2000)] }, cash)
  assert.equal(bill.by, cashier)
  const no = /can’t do this/
  await assert.rejects(ops.receive({ lines: [{ itemId: soap.id, qty: 1000 }] }), no)
  await assert.rejects(ops.returnBill(bill.id, [1000], { refund: 'cash' }), no)
  await assert.rejects(ops.saveItem({ ...soap, price: 1 }), no)
  await assert.rejects(ops.changeSettings({ name: 'Mine' }), no)
  await assert.rejects(ops.exportAll(), no)
  await assert.rejects(ops.importAll({ app: 'godown', format: 1, data: Object.fromEntries(db.tables.map(t => [t.name, []])) }), no)
  await assert.rejects(ops.setBackupPassword('long enough words'), no)
  await assert.rejects(users.saveUser({ name: 'X', can: [], pin: '1111' }), no)
  await assert.rejects(users.switchAccounts(false), no)
  await assert.rejects(users.newRecovery(), no)
  await users.signIn(helper, '1234')
  await ops.receive({ lines: [{ itemId: soap.id, qty: 5000 }] })
  await assert.rejects(ops.makeBill({ lines: [line(soap, 1000)] }, cash), no)
  users.signOut()
  await assert.rejects(ops.makeBill({ lines: [line(soap, 1000)] }, cash), /Sign in first/)
  assert.equal(await db.bills.count(), 1)
})
test('discounts and changed prices need permission, and are logged', async () => {
  const cashier = await person('Ravi', ['bill']), senior = await person('Dev', ['bill', 'discount'])
  await users.signIn(cashier, '1234')
  await assert.rejects(ops.makeBill({ lines: [line(soap, 1000)], discount: 100 }, cash), /discounts/)
  await assert.rejects(ops.makeBill({ lines: [line(soap, 1000, 1000)] }, cash), /current one/)
  await users.signIn(senior, '1234')
  await ops.makeBill({ lines: [line(soap, 1000, 3500)], discount: 100 }, cash)
  assert.deepEqual((await db.log.where('by').equals(senior).toArray()).map(l => l.kind).sort(), ['discount', 'pricecut', 'signin'])
})
test('switching someone off stops them at once', async () => {
  const id = await person('Ravi', ['bill'])
  await users.signIn(id, '1234')
  await db.users.update(id, { active: false })
  await assert.rejects(ops.makeBill({ lines: [line(soap, 1000)] }, cash), /Sign in first/)
  await assert.rejects(users.signIn(id, '1234'), /Sign in first/)
})
test('five wrong PINs make even the right one wait', async () => {
  const id = await person('Ravi', ['bill'])
  users.signOut()
  for (let i = 0; i < 5; i++) await assert.rejects(users.signIn(id, '0000'), /isn’t right/)
  await assert.rejects(users.signIn(id, '1234'), /Too many wrong PINs/)
  await db.pins.update(id, { waitUntil: 0 })
  await users.signIn(id, '1234')
  assert.equal((await db.pins.get(id)).fails, 0)
})
test('PINs are not stored, and must be long enough', async () => {
  const id = await person('Ravi', ['bill'], '4321')
  assert.ok(!JSON.stringify([await db.users.toArray(), await db.pins.toArray(), await db.log.toArray()]).includes('4321"'))
  assert.equal((await db.pins.get(id)).secret.iterations, 600000)
  await assert.rejects(users.saveUser({ name: 'B', can: [], pin: '12' }), /4 to 8/)
  await assert.rejects(users.saveUser({ name: 'ravi', can: [], pin: '1234' }), /already an account/)
  await assert.rejects(users.saveUser({ id: owner, name: 'Asha', can: [], active: false }), /always has everything/)
  await assert.rejects(users.setUpOwner({ name: 'Second', pin: OWNER }), /already an owner/)
})
test('the recovery code sets a new PIN and works once', async () => {
  users.signOut()
  await assert.rejects(users.recover('AAAA-AAAA-AAAA-AAAA', '111111'), /recovery code/)
  await users.recover(code.toLowerCase().replaceAll('-', ' '), '111111')
  assert.equal(users.currentId(), owner)
  await assert.rejects(users.recover(code, '222222'), /recovery code/)
  await assert.rejects(users.signIn(owner, OWNER), /isn’t right/)
  await users.signIn(owner, '111111')
})
test('accounts can be turned off and on without losing anyone', async () => {
  await person('Ravi', ['bill'])
  await users.switchAccounts(false)
  assert.equal((await ops.makeBill({ lines: [line(soap, 1000)] }, cash)).by, '')
  await users.switchAccounts(true)
  await assert.rejects(ops.makeBill({ lines: [line(soap, 1000)] }, cash), /Sign in first/)
  assert.equal(await db.users.count(), 2)
})
test('a cashier can add a customer but not set how much they may owe', async () => {
  const p = await ops.saveParty({ kind: 'customer', name: 'Gita', limit: 5000 })
  await users.signIn(await person('Ravi', ['bill']), '1234')
  await ops.saveParty({ ...p, phone: '98', limit: 900000 })
  assert.equal((await db.parties.get(p.id)).limit, 5000)
  await assert.rejects(ops.makeBill({ lines: [line(soap, 2000)], partyId: p.id }, { mode: 'credit' }), /limit is ₹50/)
  await ops.makeBill({ lines: [line(soap, 2000)], partyId: p.id }, { mode: 'credit', received: 3000 })
  assert.equal(await ops.balance(p.id), 5000)
})
