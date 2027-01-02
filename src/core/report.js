import { amount, plain, UNITS } from './num.js'

const TAX = ['taxable', 'cgst', 'sgst', 'igst']
const add = (map, key, base, line, sign) => {
  const row = map.get(key) || map.set(key, { ...base, qty: 0, net: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 }).get(key)
  row.qty += sign * line.qty
  row.net += sign * line.net
  for (const k of TAX) row[k] += sign * line[k]
}

/** Figures for a GST return from the bills and credit notes of one period. */
export function gstReport(bills, returns) {
  const rates = new Map(), hsn = new Map()
  const docs = [...bills.map(d => [d, 1]), ...returns.map(d => [d, -1])]
  const totals = { net: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 }
  for (const [d, sign] of docs)
    for (const l of d.lines) {
      const type = d.party?.gstin ? 'B2B' : 'B2C'
      add(rates, `${type}|${l.rate}`, { type, rate: l.rate }, l, sign)
      add(hsn, `${type}|${l.hsn}|${l.rate}|${l.unit}`, { type, hsn: l.hsn || '', rate: l.rate, unit: UNITS[l.unit] || l.unit }, l, sign)
      totals.net += sign * l.net
      for (const k of TAX) totals[k] += sign * l[k]
    }
  const by = (...ks) => (a, b) => ks.reduce((r, k) => r || (a[k] > b[k]) - (a[k] < b[k]), 0)
  // One line for each phone's run of numbers, as each has its own prefix.
  const range = (type, list) => {
    const runs = Map.groupBy(list.map(d => d.no).sort(), no => no.split('-')[0])
    return [...runs.values()].map(nos => ({ type, from: nos[0], to: nos.at(-1), count: nos.length }))
  }
  return {
    totals,
    rates: [...rates.values()].sort(by('type', 'rate')),
    hsn: [...hsn.values()].sort(by('type', 'hsn', 'rate')),
    b2b: docs.filter(([d]) => d.party?.gstin).map(([d, sign]) => ({ ...d, sign })),
    issued: [...range('Invoices', bills), ...range('Credit notes', returns)],
    missingHsn: [...new Set(bills.flatMap(b => b.lines.filter(l => !l.hsn).map(l => l.name)))],
  }
}

/**
 * A rough profit: sales without GST, less what the goods cost. A regular shop claims back the GST in
 * its cost, so that is taken out too. Damaged returns lose the goods, so their cost stays in.
 */
export function profit(bills, returns) {
  const costs = new Map(bills.map(b => [b.id, b.lines]))
  const out = { sales: 0, cost: 0, noCost: new Set() }
  for (const [d, sign] of [...bills.map(b => [b, 1]), ...returns.map(r => [r, -1])])
    for (const l of d.lines) {
      const each = l.cost ?? costs.get(d.billId)?.[l.i]?.cost ?? 0
      out.sales += sign * l.taxable
      if (sign > 0 && !each) out.noCost.add(l.name)
      if (sign < 0 && !d.restock) continue
      const cost = amount(each, l.qty)
      out.cost += sign * (d.regime === 'regular' ? Math.round((cost * 10000) / (10000 + l.rate)) : cost)
    }
  return { sales: out.sales, cost: out.cost, profit: out.sales - out.cost, noCost: [...out.noCost] }
}

// A leading = + - @ would run as a formula when the file is opened in Excel.
const cell = v => {
  let s = String(v ?? '')
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
export const toCsv = rows => '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'

export function parseCsv(text) {
  const rows = [[]]
  let f = '', quoted = false
  const s = text.replace(/^\ufeff/, '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c !== '"') f += c
      else if (s[i + 1] === '"') (f += '"'), i++
      else quoted = false
    } else if (c === '"' && !f) quoted = true
    else if (c === ',') rows.at(-1).push(f), (f = '')
    else if (c === '\n') rows.at(-1).push(f), (f = ''), rows.push([])
    else if (c !== '\r') f += c
  }
  rows.at(-1).push(f)
  return rows.filter(r => r.some(x => x.trim()))
}

const TAX_HEAD = ['Taxable value', 'CGST', 'SGST', 'IGST']
const tax = r => TAX.map(k => plain(r[k]))
export const hsnCsv = rep => toCsv([
  ['Type', 'HSN', 'Unit', 'Quantity', 'Rate %', 'Total value', ...TAX_HEAD],
  ...rep.hsn.map(r => [r.type, r.hsn, r.unit, r.qty / 1000, r.rate / 100, plain(r.net), ...tax(r)]),
])
export const b2bCsv = rep => toCsv([
  ['GSTIN', 'Customer', 'Document', 'Against', 'Date', 'Document value', 'Place of supply', 'Rate %', ...TAX_HEAD],
  ...rep.b2b.flatMap(d => {
    const byRate = new Map()
    for (const l of d.lines) {
      const r = byRate.get(l.rate) || byRate.set(l.rate, { taxable: 0, cgst: 0, sgst: 0, igst: 0 }).get(l.rate)
      for (const k of TAX) r[k] += d.sign * l[k]
    }
    return [...byRate].map(([rate, r]) =>
      [d.party.gstin, d.party.name, d.no, d.billNo || '', d.day, plain(d.sign * d.total), d.supplyState, rate / 100, ...tax(r)])
  }),
])
export const rateCsv = rep => toCsv([
  ['Type', 'Rate %', 'Total value', ...TAX_HEAD],
  ...rep.rates.map(r => [r.type, r.rate / 100, plain(r.net), ...tax(r)]),
  [], ['Documents', 'From', 'To', 'Count'], ...rep.issued.map(r => [r.type, r.from, r.to, r.count]),
])
