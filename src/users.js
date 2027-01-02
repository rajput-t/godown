import { db, getKv, isLinked, session, setKv, stamp, uid } from './db.js'
import { need, Problem } from './core/problem.js'
import { ask, Offline } from './server.js'
import { checkSecret, cleanCode, hashSecret, newCode } from './core/crypto.js'

/*
 * Accounts are off until the owner makes one; until then the app asks for nothing. After that,
 * every action in ops.js checks the signed-in person's activities inside its own transaction.
 * People are never deleted, only switched off, because records carry their id.
 */
export const ACTIVITIES = {
  bill: 'Make bills', discount: 'Give discounts and change prices on a bill', return: 'Take returns', khata: 'Credit accounts and payments',
  stock: 'Receive, move and count stock', items: 'Add and change items', money: 'See sales, profit and cash',
}
export const ROLES = {
  Cashier: ['bill', 'khata'], 'Stock helper': ['stock'], Manager: Object.keys(ACTIVITIES),
}
export const LOG = {
  signin: 'Signed in', wrongpin: 'Wrong PIN', user: 'Account changed', pin: 'PIN changed', price: 'Price changed', item: 'Item added', discount: 'Discount given',
  pricecut: 'Sold at another price', return: 'Took a return', waste: 'Wrote off stock', count: 'Counted stock', settings: 'Shop settings changed', backup: 'Backup made',
  restore: 'Backup restored', close: 'Cash counted', cash: 'Cash book entry', limit: 'Credit limit changed',
}

// ---- who is using the app now. Kept for this tab only, so closing the app signs out.

const box = globalThis.sessionStorage
let current = session.user = box?.getItem('user') || ''
const listeners = new Set()
export const watch = f => { listeners.add(f); return () => listeners.delete(f) }
export const currentId = () => current
function setCurrent(id) {
  current = session.user = id
  box?.setItem('user', id)
  touch()
  for (const f of listeners) f()
}
export const signOut = () => setCurrent('')
export const touch = () => box?.setItem('seen', Date.now())
export const lockIfIdle = minutes => { if (current && minutes > 0 && Date.now() - Number(box?.getItem('seen') || 0) > minutes * 60000) signOut() }

export const accountsOn = () => getKv('accounts', false)
/** The person acting, or a refusal. Any one of the activities is enough; 'owner' means only the owner. */
export async function actor(...activities) {
  if (!(await accountsOn())) return { id: '', can: () => true }
  const u = current && await db.users.get(current)
  need(u?.active, 'Sign in first.')
  const can = a => u.owner || u.can.includes(a)
  need(!activities.length || activities.some(can), 'Your account can’t do this. Ask the owner.')
  return { id: u.id, can }
}
export const log = (kind, by, note = '', at = Date.now()) => db.log.add({ id: uid(), at, kind, by, note })

// ---- managing people

/*
 * PINs are kept apart from people. With a server, a phone holds only the PINs of those who have signed
 * in on it, and the server checks the first sign-in and every change of PIN.
 */
const TABLES = [db.users, db.pins, db.kv, db.log, db.outbox]
const sessionOf = id => getKv('session:' + id, '')
const keepPin = (id, secret, at) => db.pins.put({ id, secret, at, fails: 0, waitUntil: 0 })
/** Tells the server about a new PIN first, so the two can't disagree. Returns when it changed. */
const sharePin = async (id, secret) => (isLinked() ? (await ask('pin', { id, secret, session: await sessionOf(current) })).at : Date.now())
const pinOk = (pin, owner) => owner
  ? need(/^\d{6,8}$/.test(pin), 'The owner’s PIN needs 6 to 8 digits.')
  : need(/^\d{4,8}$/.test(pin), 'A PIN has 4 to 8 digits.')

/** Makes the owner's account and switches accounts on. Returns the recovery code, which is shown once. */
export async function setUpOwner({ name, pin }) {
  name = String(name).trim()
  need(name, 'Give a name.')
  pinOk(pin, true)
  const code = newCode()
  const [secret, recovery] = await Promise.all([hashSecret(pin), hashSecret(cleanCode(code))])
  const id = uid()
  await db.transaction('rw', TABLES, async () => {
    need(!(await db.users.count()), 'There is already an owner.')
    await db.users.add({ id, name, owner: true, active: true, can: [], prefs: {}, pinAt: 0, updated: Date.now() })
    await keepPin(id, secret, 0)
    await keepPin('recovery', recovery, 0)
    await setKv('accounts', true)
    await log('user', id, name)
  })
  showCode(code)
  setCurrent(id)
  return code
}
// Saved before signing in, because that redraws the whole app.
const showCode = code => box?.setItem('newcode', code)
/** Replaces the recovery code, for an owner who lost the paper. */
export async function newRecovery() {
  const code = newCode(), recovery = await hashSecret(cleanCode(code))
  await actor('owner')
  const at = await sharePin('recovery', recovery)
  await db.transaction('rw', TABLES, async () => { const me = await actor('owner'); await keepPin('recovery', recovery, at); await log('pin', me.id) })
  return code
}

export async function switchAccounts(on) {
  await db.transaction('rw', TABLES, async () => {
    const me = await actor('owner')
    need(on || !isLinked(), 'Accounts stay on while several phones share the shop.')
    need(!on || await db.users.count(), 'Make the owner’s account first.')
    await setKv('accounts', on)
    await log('user', me.id, on ? 'On' : 'Off')
  })
  signOut()
}

export async function saveUser({ id, name, can, active = true, pin }) {
  name = String(name).trim()
  need(name, 'Give a name.')
  need(id || pin, 'A PIN has 4 to 8 digits.')
  if (pin) pinOk(pin, false)
  const secret = pin && await hashSecret(pin)
  await actor('owner')
  id ||= uid()
  const pinAt = secret && await sharePin(id, secret)
  return db.transaction('rw', TABLES, async () => {
    const me = await actor('owner')
    const old = await db.users.get(id)
    need(!old?.owner, 'The owner’s account always has everything.')
    need(!(await db.users.toArray()).some(u => u.id !== id && u.name.toLowerCase() === name.toLowerCase()), 'There is already an account called {name}.', { name })
    const u = { prefs: {}, pinAt: 0, ...old, id, name, owner: false, active, can: can.filter(a => a in ACTIVITIES), updated: stamp(old) }
    if (secret) { u.pinAt = pinAt; await keepPin(id, secret, pinAt) }
    await db.users.put(u)
    await log('user', me.id, name)
    return u
  })
}

/** Whether this phone can check this person's PIN by itself: it can't if the PIN was changed elsewhere since. */
const pinHere = async u => { const p = await db.pins.get(u.id); return p && p.at >= (u.pinAt || 0) ? p : null }

/** Five free tries, then 30 seconds more per wrong one, up to 15 minutes. Kept in the database, so reloading doesn't reset it. */
async function checkPin(u, pin) {
  const p = await pinHere(u)
  need(p, isLinked() ? '{name} has to sign in here once while the phone is online.' : 'The owner needs to give {name} a new PIN.', { name: u.name })
  const wait = Math.ceil((p.waitUntil - Date.now()) / 1000)
  need(wait <= 0, 'Too many wrong PINs. Try again in {n} seconds.', { n: wait })
  const ok = await checkSecret(pin, p.secret)
  await db.transaction('rw', TABLES, async () => {
    const fails = ok ? 0 : (await db.pins.get(u.id)).fails + 1
    await db.pins.update(u.id, { fails, waitUntil: fails < 5 ? 0 : Date.now() + Math.min((fails - 4) * 30, 900) * 1000 })
    if (!ok) await log('wrongpin', u.id)
  })
  need(ok, 'That PIN isn’t right.')
}
export async function signIn(id, pin) {
  const u = await db.users.get(id)
  need(u?.active, 'Sign in first.')
  let here = true
  if (isLinked()) try {
    const { session: token, at } = await ask('signin', { user: id, pin })
    const secret = await hashSecret(pin)
    await db.transaction('rw', TABLES, async () => {
      await setKv('session:' + id, token)
      await keepPin(id, secret, Math.max(at, u.pinAt || 0))
      await db.outbox.filter(o => o.held === 1 && o.by === id).modify({ held: 0 })
    })
    here = false
  } catch (e) { if (!(e instanceof Offline)) throw e }
  if (here) await checkPin(u, pin)
  await db.transaction('rw', TABLES, () => log('signin', id))
  setCurrent(id)
}
export async function changeMyPin(old, pin) {
  const id = current, u = await db.users.get(id)
  pinOk(pin, u?.owner)
  await checkPin(u, old)
  const secret = await hashSecret(pin), at = await sharePin(id, secret)
  await db.transaction('rw', TABLES, async () => {
    await keepPin(id, secret, at)
    await db.users.update(id, { pinAt: at, updated: stamp(u) })
    await log('pin', id)
  })
}
/** For an owner who forgot the PIN. The used code stops working, and a new one comes back. */
export async function recover(code, pin) {
  pinOk(pin, true)
  const next = newCode()
  const [secret, recovery] = await Promise.all([hashSecret(pin), hashSecret(cleanCode(next))])
  let id, at = Date.now(), token
  if (isLinked()) ({ at, owner: id, session: token } = await ask('recover', { code, secret, recovery }))
  else {
    const stored = await db.pins.get('recovery')
    if (!stored || !(await checkSecret(cleanCode(code), stored.secret))) throw new Problem('That recovery code isn’t right.')
    id = (await db.users.toArray()).find(u => u.owner).id
  }
  await db.transaction('rw', TABLES, async () => {
    await keepPin(id, secret, at)
    await keepPin('recovery', recovery, at)
    if (token) await setKv('session:' + id, token)
    await log('pin', id)
  })
  showCode(next)
  setCurrent(id)
  return next
}
