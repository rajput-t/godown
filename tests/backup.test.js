import 'fake-indexeddb/auto'
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { db, getKv, saveSettings, setKv } from '../src/db.js'
import * as ops from '../src/ops.js'
import * as users from '../src/users.js'

const cash = { mode: 'cash' }
const line = (item, qty, price = item.price) => ({ itemId: item.id, name: item.name, unit: item.unit, hsn: '', rate: item.rate, mrp: 0, price, qty })
const OWNER = '246810'
let soap, owner

beforeEach(async () => {
  users.signOut()
  await Promise.all(db.tables.map(t => t.clear()))
  await saveSettings({ name: 'Test' })
  soap = await ops.saveItem({ name: 'Soap', price: 4000, cost: 3000 })
  await users.setUpOwner({ name: 'Asha', pin: OWNER })
  owner = users.currentId()
})

test('a backup is unreadable without its password, and tampering is noticed', async () => {
  await assert.rejects(ops.setBackupPassword('short'), /10 characters/)
  await ops.setBackupPassword('mango river lamp')
  await ops.makeBill({ lines: [line(soap, 1000)] }, cash)
  const one = await ops.sealedBackup(), two = await ops.sealedBackup()
  assert.notEqual(one.iv, two.iv)
  assert.ok(!JSON.stringify(one).includes('Soap'))
  const file = JSON.parse(JSON.stringify(one))
  assert.equal((await ops.openBackup(file)).data.items[0].name, 'Soap') // this phone still holds the key
  await assert.rejects(ops.openBackup(file, 'wrong password'), /Wrong password/)
  await assert.rejects(ops.openBackup({ ...file, made: '2020-01-01T00:00:00.000Z' }, 'mango river lamp'), /Wrong password/)
  await assert.rejects(ops.openBackup({ ...file, data: 'AAAA' + file.data.slice(4) }, 'mango river lamp'), /Wrong password/)
  await assert.rejects(ops.openBackup({ ...file, iterations: 9e9 }, 'mango river lamp'), /isn’t a Godown/)
  // On another phone: no key, no accounts.
  users.signOut()
  await Promise.all(db.tables.map(t => t.clear()))
  assert.equal(await ops.openBackup(file), null)
  await ops.importAll(await ops.openBackup(file, 'mango river lamp'))
  assert.equal(await getKv('backupKey'), undefined)
  await assert.rejects(ops.changeSettings({}), /Sign in first/)
  await users.signIn(owner, OWNER)
  assert.equal(await db.bills.count(), 1)
})
test('backups from before accounts still open, and don’t remove the accounts', async () => {
  const { data } = await ops.exportAll()
  const old = { app: 'godown', format: 1, data: Object.fromEntries(Object.entries(data).filter(([t]) => !['users', 'log', 'cash'].includes(t))) }
  old.data.kv = old.data.kv.filter(r => r.k === 'settings')
  await setKv('lastBackup', '2026-12-01')
  await ops.importAll(await ops.openBackup(old))
  assert.equal(await db.users.count(), 1)
  assert.equal(await users.accountsOn(), true)
  assert.equal(await getKv('lastBackup'), '2026-12-01')
})
