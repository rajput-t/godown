import { db, uid, getKv, isLinked, setKv, getSettings, saveSettings, stamp, TABLES, unsent } from './db.js'
import { amount, day, docNumber, finYear, qtyText, rupees } from './core/num.js'
import { computeBill, docTitle } from './core/gst.js'
import { checkDigitOk, gstinOk, normCode } from './core/codes.js'
import { need, Problem } from './core/problem.js'
import { isSealed, makeKey, seal, unseal } from './core/crypto.js'
import { actor, log } from './users.js'

export const SITE = 'main' // phase 3 adds more shops and godowns
export { Problem }

export const stockKey = (siteId, itemId, placeId, exp) => [siteId, itemId, placeId, exp].join('|')
const sum = (list, f) => list.reduce((a, x) => a + f(x), 0)
// Earliest expiry first; stock without a date goes last.
const byExpiry = (a, b) => (a.exp || '9999').localeCompare(b.exp || '9999') || a.placeId.localeCompare(b.placeId)

/** Every change in stock goes through here. Call it inside a transaction. */
async function post(type, docId, changes, at, by) {
  for (const c of changes) {
    if (!c.qty) continue
    const { itemId, placeId = '', exp = '', qty } = c
    await db.moves.add({ id: uid(), at, type, docId, siteId: SITE, itemId, placeId, exp, qty, by, ...(c.reason && { reason: c.reason }) })
    const k = stockKey(SITE, itemId, placeId, exp)
    const now = (await db.stock.get(k))?.qty || 0
    if (now + qty) await db.stock.put({ k, siteId: SITE, itemId, placeId, exp, qty: now + qty })
    else await db.stock.delete(k)
  }
}
/** One transaction, open only to someone allowed at least one of these activities. */
const tx = (activities, fn) => db.transaction('rw', db.tables, async () => fn(await actor(...activities)))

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

export async function saveItem(input, { quiet = false } = {}) {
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
  return tx(['items'], async me => {
    for (const c of item.codes) {
      const other = await db.items.where('codes').equals(c).first()
      need(!other || other.id === item.id, 'That barcode already belongs to {name}.', { name: other?.name })
    }
    const old = item.id && await db.items.get(item.id)
    item.id ||= uid()
    if (!old) quiet || await log('item', me.id, item.name)
    else if (old.price !== item.price) await log('price', me.id, `${item.name}: ${rupees(old.price)} → ${rupees(item.price)}`)
    // A shop-made code, so loose goods can be labelled and scanned too.
    if (!item.codes.length) item.barcodes = item.codes = ['I:' + item.id.slice(0, 8).toUpperCase()]
    item.updated = stamp(old)
    await db.items.put(item)
    return item
  })
}

/** One line in the log for a whole imported list. */
export const noteImport = n => tx(['items'], me => log('item', me.id, `CSV: ${n}`))
export const archiveItem = (id, archived) => tx(['items'], async () => db.items.update(id, { archived, updated: stamp(await db.items.get(id)) }))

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
  return tx(['stock'], async () => {
    const other = await db.places.where('code').equals(code).first()
    need(!other || other.id === id, 'There is already a place called {p}.', { p: code })
    const place = { id: id || uid(), siteId: SITE, code, name: name.trim(), updated: stamp(id && await db.places.get(id)) }
    await db.places.put(place)
    return place
  })
}

export async function removePlace(id) {
  return tx(['stock'], async () => {
    need(!(await db.stock.where('placeId').equals(id).count()), 'Move the stock out of this place first.')
    await db.places.delete(id)
  })
}

// ---- stock

/** lines: [{ itemId, qty, placeId, exp, cost }]. pay: '' (not tracked), 'later', 'cash' or 'upi'. */
export async function receive({ partyId = '', billNo = '', lines, opening = false, pay = '' }, at = Date.now()) {
  need(lines.length, 'Scan at least one item.')
  need(lines.every(l => l.qty > 0), 'Every quantity must be more than zero.')
  need(!pay || partyId || opening, 'Pick the supplier first.')
  return tx(opening ? ['stock', 'items'] : ['stock'], async ({ id: by }) => {
    const id = uid()
    const full = []
    for (const l of lines) {
      const item = await db.items.get(l.itemId)
      full.push({ ...l, name: item.name, unit: item.unit })
      if (l.cost > 0 && l.cost !== item.cost) await db.items.update(item.id, { cost: l.cost, updated: stamp(item) })
    }
    const total = sum(full, l => amount(l.cost || 0, l.qty))
    await db.receipts.add({ id, at, day: day(at), partyId, billNo: billNo.trim(), lines: full, total, by })
    if (pay && !opening) {
      need(total > 0, 'Fill in the cost of the items first.')
      await db.ledger.add({ id: uid(), at, partyId, amount: -total, kind: 'receipt', docId: '', note: billNo.trim(), by })
      if (pay !== 'later') await db.ledger.add({ id: uid(), at, partyId, amount: total, kind: 'paid', mode: pay, docId: '', by })
    }
    await post(opening ? 'opening' : 'receive', id, full, at, by)
    // Stock that was sold before it was received sits below zero; the new stock covers it.
    for (const l of full) {
      const debt = await db.stock.get(stockKey(SITE, l.itemId, '', ''))
      if (!(debt?.qty < 0)) continue
      const rows = (await db.stock.where('itemId').equals(l.itemId).toArray()).filter(r => r.qty > 0)
      const { out } = pick(rows, -debt.qty)
      await post('settle', id, out.flatMap(o => [{ ...o, qty: -o.qty }, { itemId: l.itemId, qty: o.qty }]), at, by)
    }
    return id
  })
}

export async function moveStock({ itemId, from, exp, to, qty }, at = Date.now()) {
  need(qty > 0, 'Enter how many to move.')
  need(from !== to, 'Pick a different place to move it to.')
  return tx(['stock'], async ({ id: by }) => {
    const row = await db.stock.get(stockKey(SITE, itemId, from, exp))
    need((row?.qty || 0) >= qty, 'There isn’t that much in this place.')
    await post('shift', uid(), [{ itemId, placeId: from, exp, qty: -qty }, { itemId, placeId: to, exp, qty }], at, by)
  })
}

export async function writeOff({ itemId, placeId, exp, qty, reason }, at = Date.now()) {
  need(qty > 0, 'Enter how many to write off.')
  return tx(['stock'], async ({ id: by }) => {
    const row = await db.stock.get(stockKey(SITE, itemId, placeId, exp))
    need((row?.qty || 0) >= qty, 'There isn’t that much in this place.')
    await post('waste', uid(), [{ itemId, placeId, exp, qty: -qty, reason }], at, by)
    const item = await db.items.get(itemId)
    await log('waste', by, `${item?.name}: ${qtyText(qty, item?.unit)}`, at)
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
  return tx(['stock'], async ({ id: by }) => {
    const docId = uid()
    let changed = 0
    for (const { itemId, expected, found, seen } of await countDiff(placeId, counts)) {
      const diff = found - expected
      if (!seen || !diff) continue
      changed++
      const rows = (await db.stock.where('placeId').equals(placeId).toArray()).filter(r => r.itemId === itemId).sort(byExpiry)
      if (diff > 0) await post('count', docId, [{ itemId, placeId, exp: rows.at(-1)?.exp || '', qty: diff }], at, by)
      else {
        const { out } = pick(rows, -diff)
        await post('count', docId, out.map(o => ({ ...o, qty: -o.qty })), at, by)
      }
    }
    await log('count', by, `${(await db.places.get(placeId))?.code || '–'}: ±${changed}`, at)
    return docId
  })
}

export async function rebuildStock() {
  return tx(['owner'], async () => {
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
  p.limit = Math.max(0, p.limit || 0)
  return tx(['khata', 'bill', 'stock'], async me => {
    const old = p.id && await db.parties.get(p.id)
    // Someone who can't manage credit can add a customer, but not decide how much they may owe.
    if (!me.can('khata')) p.limit = old?.limit || 0
    else if ((old?.limit || 0) !== p.limit) await log('limit', me.id, `${p.name}: ${p.limit ? rupees(p.limit) : '–'}`)
    p.id ||= uid()
    p.updated = stamp(old)
    await db.parties.put(p)
    return p
  })
}
/** What each person owes. A phone that shares its shop holds only some lines, so it starts from the server's total. */
export async function balances() {
  const due = new Map(isLinked() ? (await db.dues.toArray()).map(d => [d.id, d.amount]) : [])
  for (const l of isLinked() ? await unsent('ledger') : await db.ledger.toArray()) due.set(l.partyId, (due.get(l.partyId) || 0) + l.amount)
  return due
}
export const balance = async id => isLinked() ? (await balances()).get(id) || 0 : sum(await db.ledger.where('partyId').equals(id).toArray(), l => l.amount)

export async function takePayment(partyId, paise, mode, at = Date.now()) {
  need(paise > 0, 'Enter the amount received.')
  return tx(['khata'], me => db.ledger.add({ id: uid(), at, partyId, amount: -paise, kind: 'payment', mode, docId: '', by: me.id }))
}
/** A supplier's lines run the other way: below zero is what the shop owes them. */
export async function paySupplier(partyId, paise, mode, at = Date.now()) {
  need(paise > 0, 'Enter the amount paid.')
  return tx(['khata'], me => db.ledger.add({ id: uid(), at, partyId, amount: paise, kind: 'paid', mode, docId: '', by: me.id }))
}

// ---- the cash drawer

/** Cash in the drawer since it was last counted, worked out from the records, and what came in other ways. When phones share the shop, drawer() in server/compartments.py does the same sums. */
export async function drawer() {
  const last = await db.cash.where('kind').equals('close').sortBy('at').then(l => l.at(-1))
  const since = table => table.where('at').above(last?.at ?? 0).toArray()
  const [bills, returns, ledger, cash] = await Promise.all([db.bills, db.returns, db.ledger, db.cash].map(since))
  const paid = mode => sum(ledger.filter(l => (l.kind === 'payment' || l.kind === 'paid') && l.mode === mode), l => -l.amount)
  const by = mode => sum(bills.filter(b => b.mode === mode), b => b.total) - sum(returns.filter(r => r.mode === mode), r => r.total)
  const d = {
    since: last?.at || 0, start: last?.left || 0, entries: cash.sort((a, b) => b.at - a.at),
    sales: by('cash') + sum(bills.filter(b => b.mode === 'credit'), b => b.paidNow), payments: paid('cash'),
    other: sum(cash.filter(c => c.mode === 'cash'), c => c.amount), upi: by('upi') + paid('upi') + sum(cash.filter(c => c.mode === 'upi'), c => c.amount), card: by('card'),
  }
  return { ...d, expected: d.start + d.sales + d.payments + d.other }
}
export const CASH_REASONS = { in: ['Opening cash', 'Added by owner'], out: ['Taken by owner', 'Put in the bank'], expense: ['Rent', 'Electricity', 'Wages', 'Transport', 'Other expense'] }
export async function addCash({ kind, amount: paise, reason, note = '', mode = 'cash' }, at = Date.now()) {
  need(paise > 0, 'Enter the amount.')
  need(CASH_REASONS[kind]?.includes(reason), 'Pick a reason.')
  return tx(['money', 'bill'], async me => {
    await db.cash.add({ id: uid(), at, day: day(at), kind, amount: kind === 'in' ? paise : -paise, reason, note: note.trim(), mode: kind === 'expense' ? mode : 'cash', by: me.id })
    await log('cash', me.id, `${kind === 'in' ? '+' : '−'}${rupees(paise)}`, at)
  })
}
/** Counted is what was found. Left is what stays in the drawer to start the next day. */
export async function closeDrawer({ counted, left }, at = Date.now()) {
  need(counted >= 0, 'Enter how much cash you counted.')
  need(left >= 0 && left <= counted, 'You can’t leave more than you counted.')
  return tx(['money', 'bill'], async me => {
    const { expected, sales, payments, other, upi, card } = await drawer()
    // This phone may not hold everyone's sales. Then the server fills in what should have been there.
    const sums = isLinked() ? { expected: null } : { expected, sales, payments, other, upi, card }
    const row = { id: uid(), at, day: day(at), kind: 'close', amount: 0, counted, left, ...sums, by: me.id }
    await db.cash.add(row)
    await log('close', me.id, rupees(counted) + (isLinked() ? '' : ` (${counted - expected > 0 ? '+' : ''}${rupees(counted - expected)})`), at)
    return row
  })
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
  return tx(['bill'], async me => {
    const by = me.id
    const shop = await getSettings()
    const series = await getKv('series', shop.series) // the server gives each phone its own
    const party = cart.partyId ? await db.parties.get(cart.partyId) : null
    need(!cart.partyId || party, 'That customer isn’t on this phone now. Pick them again.')
    const sums = priceCart(cart, shop, party)
    need(pay.mode !== 'credit' || party, 'Pick the customer who is buying on credit.')
    need(shop.regime !== 'regular' || sums.total < 5000000 || (party && party.address), 'A bill of ₹50,000 or more needs the customer’s name and address.')
    const paidNow = pay.mode === 'credit' ? pay.received || 0 : sums.total
    need(paidNow >= 0 && paidNow <= sums.total, 'The amount received is more than the bill.')
    if (party?.limit && paidNow < sums.total) {
      const due = await balance(party.id) + sums.total - paidNow
      need(due <= party.limit, '{name} would owe {x}. Their limit is {m}.', { name: party.name, x: rupees(due), m: rupees(party.limit) })
    }
    const today = day(at)
    const items = await db.items.bulkGet(sums.lines.map(l => l.itemId))
    const changed = sums.lines.filter((l, i) => items[i] && l.price !== items[i].price)
    if (!me.can('discount')) {
      need(!sums.discount, 'Your account can’t give discounts.')
      need(!changed.length, 'The price of {name} isn’t the current one. Remove it and scan it again.', { name: changed[0]?.name })
    }
    const bill = {
      id: uid(), no: await nextNumber(series, today), at, day: today,
      title: docTitle(shop.regime, sums.lines, party?.gstin), regime: shop.regime,
      shop: { name: shop.name, address: shop.address, phone: shop.phone, gstin: shop.regime === 'unregistered' ? '' : shop.gstin, state: shop.state },
      partyId: party?.id || '', party: party && { name: party.name, phone: party.phone, gstin: party.gstin, address: party.address, state: party.state },
      supplyState: party?.gstin ? party.state : shop.state, interstate: isInterstate(shop, party),
      ...sums, lines: sums.lines.map((l, i) => ({ ...l, cost: items[i]?.cost ?? (isLinked() ? undefined : 0) })), // the server adds a cost this phone may not know
      mode: pay.mode, paidNow, by,
    }
    await db.bills.add(bill)
    if (bill.discount) await log('discount', by, `${bill.no}: ${rupees(bill.discount)}`, at)
    if (changed.length) await log('pricecut', by, `${bill.no}: ${changed.map(l => `${l.name} ${rupees(l.price)}`).join(', ')}`, at)
    if (paidNow < bill.total)
      await db.ledger.add({ id: uid(), at, partyId: party.id, amount: bill.total - paidNow, kind: 'bill', docId: bill.id, note: bill.no, by })
    for (const l of bill.lines) {
      const { out, short } = pick(await db.stock.where('itemId').equals(l.itemId).toArray(), l.qty)
      await post('sale', bill.id, [...out.map(o => ({ ...o, qty: -o.qty })), { itemId: l.itemId, qty: -short }], at, by)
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
  return tx(['return'], async ({ id: by }) => {
    const bill = await db.bills.get(billId)
    const before = await returnedSoFar(bill)
    need(qtys.some(q => q > 0), 'Enter what is coming back.')
    need(refund !== 'credit' || bill.partyId, 'This bill has no customer to credit.')
    const lines = bill.lines.flatMap((l, i) => {
      const q = qtys[i] || 0
      need(q >= 0 && before[i] + q <= l.qty, 'Only {q} of {name} can come back.', { q: (l.qty - before[i]) / 1000, name: l.name })
      // Work from running totals, so part returns add up to exactly what was paid.
      const upTo = n => Math.round((l.net * n) / l.qty)
      return q ? [{ i, itemId: l.itemId, name: l.name, unit: l.unit, hsn: l.hsn, rate: l.rate, price: l.price, cost: l.cost, qty: q, gross: upTo(before[i] + q) - upTo(before[i]) }] : []
    })
    const sums = computeBill({ lines, regime: bill.regime, interstate: bill.interstate })
    const shop = await getSettings()
    const today = day(at)
    const note = {
      id: uid(), no: await nextNumber(await getKv('series', shop.series) + 'CN', today), at, day: today, title: 'Credit Note', billId, billNo: bill.no, billDay: bill.day,
      regime: bill.regime, shop: bill.shop, partyId: bill.partyId, party: bill.party, supplyState: bill.supplyState, interstate: bill.interstate,
      ...sums, mode: refund, restock, by,
    }
    await db.returns.add(note)
    await log('return', by, `${note.no}: ${rupees(note.total)}`, at)
    if (refund === 'credit')
      await db.ledger.add({ id: uid(), at, partyId: bill.partyId, amount: -note.total, kind: 'return', docId: note.id, note: note.no, by })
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
        // Without the sale's own movements on this phone, it goes back without a place.
        const { out, short } = pick([...spots.values()], l.qty)
        if (short) out.push({ itemId: l.itemId, placeId: '', exp: '', qty: short })
        await post('return', note.id, out, at, by)
        for (const o of out) past.push(o)
      }
    }
    return note
  })
}

// ---- settings and backup

export const changeSettings = patch => tx(['owner'], async me => { await saveSettings(patch); await log('settings', me.id) })

const isHere = k => ['backupKey', 'lastBackup', 'link', 'likely'].includes(k) || k.startsWith('session:') // belong to this phone, not to the shop
/** `rows`: every record from the server, when this phone holds only some. */
export async function exportAll(rows) {
  need(rows || !isLinked(), 'Can’t reach the shop’s server just now.')
  const data = {}
  await db.transaction('r', db.tables, async () => {
    await actor('owner')
    for (const t of TABLES) data[t] = await db.table(t).toArray()
  })
  if (rows) {
    const from = Map.groupBy(rows, r => r.t)
    for (const t of TABLES) if (t !== 'pins') data[t] = [...(from.get(t) || []).map(r => r.row), ...(t === 'kv' ? data.kv.filter(r => r.k !== 'settings') : [])]
  }
  data.kv = data.kv.filter(r => !isHere(r.k))
  return { app: 'godown', format: 2, made: new Date().toISOString(), data }
}
const LATER = ['users', 'pins', 'log', 'cash'] // tables that format 1 didn't have
export async function importAll(file) {
  need(file?.app === 'godown' && [1, 2].includes(file.format) && TABLES.every(t => Array.isArray(file.data?.[t]) || (file.format === 1 && LATER.includes(t))), 'This isn’t a Godown backup file.')
  need(!isLinked(), 'Disconnect this phone from the server first.')
  await tx(['owner'], async () => {
    const keep = await db.kv.filter(r => isHere(r.k)).toArray()
    // A backup from before accounts must not quietly remove them.
    const people = file.data.users?.length ? null : [await db.users.toArray(), await db.pins.toArray(), await db.kv.get('accounts')]
    for (const t of TABLES) { await db.table(t).clear(); await db.table(t).bulkAdd(file.data[t] || []) }
    if (people) { await db.users.bulkPut(people[0]); await db.pins.bulkPut(people[1]); keep.push(people[2]) }
    await db.kv.bulkPut(keep.filter(Boolean))
    await log('restore', '', String(file.made || '').slice(0, 10))
  })
}

export async function setBackupPassword(password) {
  need(password.length >= 10, 'The backup password needs at least 10 characters.')
  const made = await makeKey(password)
  await tx(['owner'], () => setKv('backupKey', made))
}
export async function sealedBackup(rows) {
  const key = await getKv('backupKey')
  need(key, 'Choose a backup password first.')
  return seal(await exportAll(rows), key)
}
export const backupDone = () => tx(['owner'], async me => { await setKv('lastBackup', day()); await log('backup', me.id) })

/** The backup's contents, or null when its password has to be asked for. Files from before encryption open as they are. */
export async function openBackup(file, password) {
  if (!isSealed(file)) return file
  const stored = await getKv('backupKey')
  if (password) return unseal(file, { password })
  return stored?.salt === file.salt && stored.iterations === file.iterations ? unseal(file, { stored }) : null
}
