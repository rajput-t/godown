// Money is whole paise and quantity is whole thousandths (1 piece = 1000, 1 kg = 1000),
// so sums never pick up floating point errors.
export const UNITS = { pc: 'PCS', kg: 'KGS', l: 'LTR', m: 'MTR' } // app unit -> GST unit code

const parse = (text, scale) => {
  const s = String(text ?? '').replace(/[₹,\s]/g, '')
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null
  return Math.round(Number(s) * scale)
}
export const toPaise = text => parse(text, 100)
export const toQty = text => parse(text, 1000)

export const rupees = paise =>
  (paise < 0 ? '−₹' : '₹') + (Math.abs(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })
export const plain = paise => (paise / 100).toFixed(2)
export const qtyText = (qty, unit) => {
  const n = String(qty / 1000)
  return unit ? `${n} ${unit}` : n
}
export const amount = (paise, qty) => Math.round((paise * qty) / 1000)

const pad = (n, w = 2) => String(n).padStart(w, '0')
/** The phone's own calendar day, not UTC: a 1 a.m. bill in India belongs to that day. */
export const day = (at = Date.now()) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
export const addDays = (isoDay, n) => {
  const [y, m, d] = isoDay.split('-').map(Number)
  return day(new Date(y, m - 1, d + n).getTime())
}
/** Indian financial year, April to March: '2627' for 2026-27. */
export const finYear = isoDay => {
  const [y, m] = isoDay.split('-').map(Number)
  const start = m >= 4 ? y : y - 1
  return pad(start % 100) + pad((start + 1) % 100)
}
/** GST allows 16 characters at most, unique within the financial year. */
export const docNumber = (series, isoDay, n) => `${series}${finYear(isoDay)}-${pad(n, 5)}`
