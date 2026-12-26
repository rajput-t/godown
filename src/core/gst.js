// Prices include GST, as MRP does, so tax is worked backwards out of the price.
// Rates are in hundredths of a percent: 500 = 5%.
export const RATES = [0, 25, 300, 500, 1800, 4000]
export const pct = rate => `${rate / 100}%`

/** Split one tax-inclusive amount. CGST and SGST are always equal, and the parts always add up. */
export function splitTax(gross, rate, interstate) {
  if (interstate) {
    const igst = Math.round((gross * rate) / (10000 + rate))
    return { taxable: gross - igst, cgst: 0, sgst: 0, igst }
  }
  const half = Math.round((gross * rate) / (2 * (10000 + rate)))
  return { taxable: gross - 2 * half, cgst: half, sgst: half, igst: 0 }
}

/** Share `total` across weights so the shares add up to it exactly. */
export function allocate(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0)
  if (!sum) return weights.map(() => 0)
  const raw = weights.map(w => (total * w) / sum)
  const out = raw.map(Math.floor)
  let left = total - out.reduce((a, b) => a + b, 0)
  const order = raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0])
  for (const [, i] of order) if (left-- > 0) out[i]++
  return out
}

/**
 * lines: [{ gross, rate }], where gross is the tax-inclusive amount in paise.
 * regime: 'regular' charges GST. 'composition' and 'unregistered' must not show any.
 */
export function computeBill({ lines, discount = 0, regime, interstate = false }) {
  const subtotal = lines.reduce((a, l) => a + l.gross, 0)
  const off = Math.min(Math.max(discount, 0), subtotal)
  const cuts = allocate(off, lines.map(l => l.gross))
  const out = lines.map((l, i) => {
    const net = l.gross - cuts[i]
    const rate = regime === 'regular' ? l.rate || 0 : 0
    return { ...l, rate, net, ...splitTax(net, rate, interstate) }
  })
  const sum = k => out.reduce((a, l) => a + l[k], 0)
  const net = subtotal - off
  const total = Math.round(net / 100) * 100
  return {
    lines: out, subtotal, discount: off, taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'),
    roundOff: total - net, total,
  }
}

export function docTitle(regime, lines, buyerGstin) {
  if (regime === 'unregistered') return 'Bill'
  if (regime === 'composition' || lines.every(l => !l.rate)) return 'Bill of Supply'
  if (!buyerGstin && lines.some(l => !l.rate)) return 'Invoice-cum-Bill of Supply'
  return 'Tax Invoice'
}
