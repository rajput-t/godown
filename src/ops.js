import { db, uid, getKv, setKv, getSettings, TABLES } from './db.js'
import { amount, day, docNumber, finYear } from './core/num.js'
import { computeBill, docTitle } from './core/gst.js'
import { checkDigitOk, gstinOk, normCode } from './core/codes.js'

export const SITE = 'main' // phase 3 adds more shops and godowns
/** A message meant for the person using the app. The key and vars let the screen translate it. */
export class Problem extends Error {
  constructor(key, vars = {}) {
    super(key.replace(/\{(\w+)\}/g, (_, k) => vars[k]))
    Object.assign(this, { key, vars })
  }
}
const need = (ok, key, vars) => { if (!ok) throw new Problem(key, vars) }

const stockKey = (siteId, itemId, placeId, exp) => [siteId, itemId, placeId, exp].join('|')
const sum = (list, f) => list.reduce((a, x) => a + f(x), 0)
// Earliest expiry first; stock without a date goes last.
const byExpiry = (a, b) => (a.exp || '9999').localeCompare(b.exp || '9999') || a.placeId.localeCompare(b.placeId)

/** Every change in stock goes through here. Call it inside a transaction. */
async function post(type, docId, changes, at) {
  for (const c of changes) {
    if (!c.qty) continue
    const { itemId, placeId = '', exp = '', qty } = c
    await db.moves.add({ id: uid(), at, type, docId, siteId: SITE, itemId, placeId, exp, qty, ...(c.reason && { reason: c.reason }) })
    const k = stockKey(SITE, itemId, placeId, exp)
    const now = (await db.stock.get(k))?.qty || 0
    if (now + qty) await db.stock.put({ k, siteId: SITE, itemId, placeId, exp, qty: now + qty })
    else await db.stock.delete(k)
  }
}
const tx = fn => db.transaction('rw', db.tables, fn)

/** Which stock rows a sale takes from. Anything beyond what is recorded goes below zero, unplaced. */
export function pick(rows, qty) {
  const out = []
  for (const r of rows.filter(r => r.qty > 0).sort(byExpiry)) {
    if (!qty) break
    const take = Math.min(qty, r.qty)
    out.push({ itemId: r.itemId, placeId: r.placeId, exp: r.exp, qty: take })
    qty -= take
  }
  return { out, short: qty }
}

// ---- items and places

export async function saveItem(input) {
  const item = { unit: 'pc', packs: [], rate: 0, hsn: '', mrp: 0, price: 0, cost: 0, reorder: 0, ...input }
  item.name = String(item.name || '').trim()
  item.packs = item.packs.filter(p => p.qty > 0).map(p => ({ ...p, code: normCode(p.code) }))
  const own = [...new Set((item.barcodes || []).map(normCode).filter(Boolean))]
  item.barcodes = own
  item.codes = [...new Set([...own, ...item.packs.map(p => p.code).filter(Boolean)])]
  need(item.name, 'Give the item a name.')
  need(item.price > 0, 'Give the item a selling price.')
  need(!item.mrp || item.price <= item.mrp, 'The selling price can’t be above the MRP.')
  need(!item.hsn || /^(\d{4}|\d{6}|\d{8})$/.test(item.hsn), 'An HSN code has 4, 6 or 8 digits.')
  need(item.codes.every(checkDigitOk), 'That barcode has a wrong digit. Scan it again.')
  need(!item.packs.some(p => own.includes(p.code)), 'The case and the single item need different barcodes.')
  return tx(async () => {
    for (const c of item.codes) {
      const other = await db.items.where('codes').equals(c).first()
      need(!other || other.id === item.id, 'That barcode already belongs to {name}.', { name: other?.name })
    }
    item.id ||= uid()
    // A shop-made code, so loose goods can be labelled and scanned too.
    if (!item.codes.length) item.barcodes = item.codes = ['I:' + item.id.slice(0, 8).toUpperCase()]
    item.updated = Date.now()
    await db.items.put(item)
    return item
  })
}

/** A scanned code -> the item, and how many it stands for (a case barcode counts as a full case). */
export async function findCode(raw) {
  const code = normCode(raw)
  const item = await db.items.where('codes').equals(code).first()
  if (!item || item.archived) return null
  return { item, qty: item.packs.find(p => p.code === code)?.qty || 1000 }
}

export async function savePlace(code, name = '', id) {
  code = String(code).trim().toUpperCase()
  need(/^[A-Z0-9-]{1,12}$/.test(code), 'A place code is up to 12 letters, numbers or dashes, like A1-2.')
  return tx(async () => {
    const other = await db.places.where('code').equals(code).first()
    need(!other || other.id === id, 'There is already a place called {p}.', { p: code })
    const place = { id: id || uid(), siteId: SITE, code, name: name.trim(), updated: Date.now() }
    await db.places.put(place)
    return place
  })
}

export async function removePlace(id) {
  return tx(async () => {
    need(!(await db.stock.where('placeId').equals(id).count()), 'Move the stock out of this place first.')
    await db.places.delete(id)
  })
}

// ---- stock

/** lines: [{ itemId, qty, placeId, exp, cost }] */
export async function receive({ partyId = '', billNo = '', lines, opening = false }, at = Date.now()) {
  need(lines.length, 'Scan at least one item.')
  need(lines.every(l => l.qty > 0), 'Every quantity must be more than zero.')
  return tx(async () => {
    const id = uid()
    const full = []
    for (const l of lines) {
      const item = await db.items.get(l.itemId)
      full.push({ ...l, name: item.name, unit: item.unit })
      if (l.cost > 0 && l.cost !== item.cost) await db.items.update(item.id, { cost: l.cost, updated: at })
    }
    await db.receipts.add({ id, at, day: day(at), partyId, billNo: billNo.trim(), lines: full, total: sum(full, l => amount(l.cost || 0, l.qty)) })
    await post(opening ? 'opening' : 'receive', id, full, at)
    // Stock that was sold before it was received sits below zero; the new stock covers it.
    for (const l of full) {
      const debt = await db.stock.get(stockKey(SITE, l.itemId, '', ''))
      if (!(debt?.qty < 0)) continue
      const rows = (await db.stock.where('itemId').equals(l.itemId).toArray()).filter(r => r.qty > 0)
      const { out } = pick(rows, -debt.qty)
      await post('settle', id, out.flatMap(o => [{ ...o, qty: -o.qty }, { itemId: l.itemId, qty: o.qty }]), at)
    }
    return id
  })
}

export async function moveStock({ itemId, from, exp, to, qty }, at = Date.now()) {
  need(qty > 0, 'Enter how many to move.')
  need(from !== to, 'Pick a different place to move it to.')
  return tx(async () => {
    const row = await db.stock.get(stockKey(SITE, itemId, from, exp))
    need((row?.qty || 0) >= qty, 'There isn’t that much in this place.')
    await post('shift', uid(), [{ itemId, placeId: from, exp, qty: -qty }, { itemId, placeId: to, exp, qty }], at)
  })
}

export async function writeOff({ itemId, placeId, exp, qty, reason }, at = Date.now()) {
  need(qty > 0, 'Enter how many to write off.')
  return tx(async () => {
    const row = await db.stock.get(stockKey(SITE, itemId, placeId, exp))
    need((row?.qty || 0) >= qty, 'There isn’t that much in this place.')
    await post('waste', uid(), [{ itemId, placeId, exp, qty: -qty, reason }], at)
  })
}

/** What a count would change. counts: { itemId: qty found }. Compared with the stock right now. */
export async function countDiff(placeId, counts) {
  const rows = (await db.stock.where('placeId').equals(placeId).toArray())
  const expected = {}
  for (const r of rows) expected[r.itemId] = (expected[r.itemId] || 0) + r.qty
  const ids = [...new Set([...Object.keys(counts), ...Object.keys(expected)])]
  const items = await db.items.bulkGet(ids)
  return ids.map((itemId, i) => ({
    itemId, item: items[i], expected: expected[itemId] || 0, found: counts[itemId], seen: itemId in counts,
  }))
}

/** Only items in `counts` change. Shortages come off the earliest expiry, extras join the latest. */
export async function postCount(placeId, counts, at = Date.now()) {
  need(Object.keys(counts).length, 'Count at least one item.')
  need(Object.values(counts).every(q => q >= 0), 'A count can’t be below zero.')
  return tx(async () => {
    const docId = uid()
    for (const { itemId, expected, found, seen } of await countDiff(placeId, counts)) {
      const diff = found - expected
      if (!seen || !diff) continue
      const rows = (await db.stock.where('placeId').equals(placeId).toArray()).filter(r => r.itemId === itemId).sort(byExpiry)
      if (diff > 0) await post('count', docId, [{ itemId, placeId, exp: rows.at(-1)?.exp || '', qty: diff }], at)
      else {
        const { out } = pick(rows, -diff)
        await post('count', docId, out.map(o => ({ ...o, qty: -o.qty })), at)
      }
    }
    return docId
  })
}

export async function rebuildStock() {
  return tx(async () => {
    const totals = new Map()
    await db.moves.each(m => {
      const k = stockKey(m.siteId, m.itemId, m.placeId, m.exp)
      const r = totals.get(k) || totals.set(k, { k, siteId: m.siteId, itemId: m.itemId, placeId: m.placeId, exp: m.exp, qty: 0 }).get(k)
      r.qty += m.qty
    })
    await db.stock.clear()
    await db.stock.bulkAdd([...totals.values()].filter(r => r.qty))
  })
}

// ---- people and credit

export async function saveParty(input) {
  const p = { phone: '', gstin: '', address: '', state: '', ...input, name: String(input.name || '').trim() }
  p.gstin = p.gstin.trim().toUpperCase()
  need(p.name, 'Give a name.')
  need(!p.gstin || gstinOk(p.gstin), 'That GSTIN isn’t valid. Check it letter by letter.')
  if (p.gstin) p.state = p.gstin.slice(0, 2)
  p.id ||= uid()
  p.updated = Date.now()
  await db.parties.put(p)
  return p
}
export const balance = async partyId => sum(await db.ledger.where('partyId').equals(partyId).toArray(), l => l.amount)

export async function takePayment(partyId, paise, mode, at = Date.now()) {
  need(paise > 0, 'Enter the amount received.')
  await db.ledger.add({ id: uid(), at, partyId, amount: -paise, kind: 'payment', mode, docId: '' })
}

// ---- bills

async function nextNumber(series, today) {
  const k = `counter:${series}:${finYear(today)}`
  const n = (await getKv(k, 0)) + 1
  await setKv(k, n)
  return docNumber(series, today, n)
}

export const isInterstate = (shop, party) =>
  shop.regime === 'regular' && !!party?.gstin && !!shop.state && party.state !== shop.state

export const priceCart = (cart, shop, party) => computeBill({
  lines: cart.lines.map(l => ({ ...l, gross: amount(l.price, l.qty) })),
  discount: cart.discount || 0, regime: shop.regime, interstate: isInterstate(shop, party),
})

/**
 * cart: { lines: [{ itemId, name, unit, hsn, rate, mrp, price, qty }], discount, partyId }
 * pay: { mode: 'cash' | 'upi' | 'card' | 'credit', received } - received is only read for credit (part payment).
 */
export async function makeBill(cart, pay, at = Date.now()) {
  need(cart.lines.length, 'Scan at least one item.')
  need(cart.lines.every(l => l.qty > 0), 'Every quantity must be more than zero.')
  need(cart.lines.every(l => !l.mrp || l.price <= l.mrp), 'A price is above the MRP.')
  return tx(async () => {
    const shop = await getSettings()
    const party = cart.partyId ? await db.parties.get(cart.partyId) : null
    const sums = priceCart(cart, shop, party)
    need(pay.mode !== 'credit' || party, 'Pick the customer who is buying on credit.')
    need(shop.regime !== 'regular' || sums.total < 5000000 || (party && party.address), 'A bill of ₹50,000 or more needs the customer’s name and address.')
    const paidNow = pay.mode === 'credit' ? pay.received || 0 : sums.total
    need(paidNow >= 0 && paidNow <= sums.total, 'The amount received is more than the bill.')
    const today = day(at)
    const items = await db.items.bulkGet(sums.lines.map(l => l.itemId))
    const bill = {
      id: uid(), no: await nextNumber(shop.series, today), at, day: today,
      title: docTitle(shop.regime, sums.lines, party?.gstin), regime: shop.regime,
      shop: { name: shop.name, address: shop.address, phone: shop.phone, gstin: shop.regime === 'unregistered' ? '' : shop.gstin, state: shop.state },
      partyId: party?.id || '', party: party && { name: party.name, phone: party.phone, gstin: party.gstin, address: party.address, state: party.state },
      supplyState: party?.gstin ? party.state : shop.state, interstate: isInterstate(shop, party),
      ...sums, lines: sums.lines.map((l, i) => ({ ...l, cost: items[i]?.cost || 0 })),
      mode: pay.mode, paidNow,
    }
    await db.bills.add(bill)
    if (paidNow < bill.total)
      await db.ledger.add({ id: uid(), at, partyId: party.id, amount: bill.total - paidNow, kind: 'bill', docId: bill.id, note: bill.no })
    for (const l of bill.lines) {
      const { out, short } = pick(await db.stock.where('itemId').equals(l.itemId).toArray(), l.qty)
      await post('sale', bill.id, [...out.map(o => ({ ...o, qty: -o.qty })), { itemId: l.itemId, qty: -short }], at)
    }
    return bill
  })
}

export const returnedSoFar = async bill => {
  const back = bill.lines.map(() => 0)
  for (const r of await db.returns.where('billId').equals(bill.id).toArray()) for (const l of r.lines) back[l.i] += l.qty
  return back
}

/** Credit note. qtys[i] is how much of bill line i comes back. refund: 'cash' | 'upi' | 'credit'. */
export async function returnBill(billId, qtys, { refund, restock }, at = Date.now()) {
  return tx(async () => {
    const bill = await db.bills.get(billId)
    const before = await returnedSoFar(bill)
    need(qtys.some(q => q > 0), 'Enter what is coming back.')
    need(refund !== 'credit' || bill.partyId, 'This bill has no customer to credit.')
    const lines = bill.lines.flatMap((l, i) => {
      const q = qtys[i] || 0
      need(q >= 0 && before[i] + q <= l.qty, 'Only {q} of {name} can come back.', { q: (l.qty - before[i]) / 1000, name: l.name })
      // Work from running totals, so part returns add up to exactly what was paid.
      const upTo = n => Math.round((l.net * n) / l.qty)
      return q ? [{ i, itemId: l.itemId, name: l.name, unit: l.unit, hsn: l.hsn, rate: l.rate, price: l.price, qty: q, gross: upTo(before[i] + q) - upTo(before[i]) }] : []
    })
    const sums = computeBill({ lines, regime: bill.regime, interstate: bill.interstate })
    const shop = await getSettings()
    const today = day(at)
    const note = {
      id: uid(), no: await nextNumber(shop.series + 'CN', today), at, day: today, title: 'Credit Note', billId, billNo: bill.no, billDay: bill.day,
      regime: bill.regime, shop: bill.shop, partyId: bill.partyId, party: bill.party, supplyState: bill.supplyState, interstate: bill.interstate,
      ...sums, mode: refund, restock,
    }
    await db.returns.add(note)
    if (refund === 'credit')
      await db.ledger.add({ id: uid(), at, partyId: bill.partyId, amount: -note.total, kind: 'return', docId: note.id, note: note.no })
    if (restock) {
      // Put it back where the sale took it from, skipping what earlier returns already put back.
      const ids = [bill.id, ...(await db.returns.where('billId').equals(bill.id).primaryKeys())]
      const past = await db.moves.where('docId').anyOf(ids).toArray()
      for (const l of lines) {
        const spots = new Map()
        for (const m of past) if (m.itemId === l.itemId) {
          const k = m.placeId + '|' + m.exp
          const s = spots.get(k) || spots.set(k, { itemId: l.itemId, placeId: m.placeId, exp: m.exp, qty: 0 }).get(k)
          s.qty -= m.qty
        }
        const { out } = pick([...spots.values()], l.qty)
        await post('return', note.id, out, at)
        for (const o of out) past.push(o)
      }
    }
    return note
  })
}

// ---- backup

export async function exportAll() {
  const data = {}
  await db.transaction('r', db.tables, async () => { for (const t of TABLES) data[t] = await db.table(t).toArray() })
  return { app: 'godown', format: 1, made: new Date().toISOString(), data }
}
export async function importAll(file) {
  need(file?.app === 'godown' && file.format === 1 && TABLES.every(t => Array.isArray(file.data?.[t])), 'This isn’t a Godown backup file.')
  await tx(async () => { for (const t of TABLES) { await db.table(t).clear(); await db.table(t).bulkAdd(file.data[t]) } })
}
