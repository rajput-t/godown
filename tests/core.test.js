import test from 'node:test'
import assert from 'node:assert/strict'
import { toPaise, toQty, finYear, docNumber, rupees, addDays } from '../src/core/num.js'
import { splitTax, allocate, computeBill, docTitle, RATES } from '../src/core/gst.js'
import { checkDigitOk, gstinOk, normCode } from '../src/core/codes.js'
import { parseCsv, toCsv, gstReport } from '../src/core/report.js'

test('numbers parse strictly and stay whole', () => {
  assert.equal(toPaise('1,234.56'), 123456)
  assert.equal(toPaise('₹ 10'), 1000)
  assert.equal(toQty('.25'), 250)
  for (const bad of ['', 'abc', '1.2.3', '.', null]) assert.equal(toPaise(bad), null)
  assert.equal(rupees(12345600), '₹1,23,456')
})
test('financial year runs April to March', () => {
  assert.equal(finYear('2026-03-31'), '2526')
  assert.equal(finYear('2026-04-01'), '2627')
  assert.equal(finYear('2099-12-01'), '9900')
  assert.ok(docNumber('ABCN', '2026-12-26', 99999).length <= 16)
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
})
test('tax parts always add up to the price, and CGST equals SGST', () => {
  for (const rate of RATES) for (let g = 0; g < 3000; g += 7) for (const inter of [true, false]) {
    const t = splitTax(g, rate, inter)
    assert.equal(t.taxable + t.cgst + t.sgst + t.igst, g)
    assert.equal(t.cgst, t.sgst)
  }
  assert.deepEqual(splitTax(11800, 1800, false), { taxable: 10000, cgst: 900, sgst: 900, igst: 0 })
  assert.deepEqual(splitTax(10500, 500, true), { taxable: 10000, cgst: 0, sgst: 0, igst: 500 })
})
test('discount is shared out exactly', () => {
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33])
  assert.deepEqual(allocate(5, [0, 0]), [0, 0])
  const b = computeBill({ lines: [{ gross: 9999, rate: 500 }, { gross: 3333, rate: 1800 }], discount: 1000, regime: 'regular' })
  assert.equal(b.taxable + b.cgst + b.sgst + b.igst, b.subtotal - 1000)
  assert.equal(b.total % 100, 0)
  assert.equal(b.total, b.subtotal - b.discount + b.roundOff)
})
test('only a regular dealer shows tax', () => {
  for (const regime of ['composition', 'unregistered'])
    assert.equal(computeBill({ lines: [{ gross: 11800, rate: 1800 }], regime }).cgst, 0)
  const t = [{ rate: 500 }], free = [{ rate: 0 }]
  assert.equal(docTitle('unregistered', t), 'Bill')
  assert.equal(docTitle('composition', free), 'Bill of Supply')
  assert.equal(docTitle('regular', free), 'Bill of Supply')
  assert.equal(docTitle('regular', [...t, ...free]), 'Invoice-cum-Bill of Supply')
  assert.equal(docTitle('regular', t, 'x'), 'Tax Invoice')
})
test('barcodes and GSTINs are checked', () => {
  assert.ok(checkDigitOk('8901030865237') === checkDigitOk('08901030865237'))
  assert.ok(checkDigitOk('4006381333931'))
  assert.ok(!checkDigitOk('4006381333932'))
  assert.equal(normCode('036000291452'), '0036000291452')
  assert.ok(gstinOk('27AAPFU0939F1ZV'))
  assert.ok(!gstinOk('27AAPFU0939F1ZW'))
  assert.ok(!gstinOk('99AAPFU0939F1ZV'))
})
test('CSV survives a round trip and defuses formulas', () => {
  const rows = [['a,b', 'say "hi"', 'दाल'], ['1', '', 'x\ny']]
  assert.deepEqual(parseCsv(toCsv(rows)), rows)
  assert.match(toCsv([['=1+1', '-5.00']]), /'=1\+1,-5\.00/)
})
test('the GST report nets credit notes and splits B2B from B2C', () => {
  const line = (net, extra) => ({ name: 'x', hsn: '1905', unit: 'pc', rate: 500, qty: 1000, net, ...splitTax(net, 500), ...extra })
  const r = gstReport(
    [{ no: 'A-2', day: 'd', lines: [line(10500)] }, { no: 'A-1', day: 'd', party: { gstin: 'G' }, lines: [line(21000), line(100, { hsn: '' })] }],
    [{ no: 'CN-1', day: 'd', lines: [line(10500)] }])
  assert.equal(r.rates.find(x => x.type === 'B2C').taxable, 0)
  assert.equal(r.hsn.filter(x => x.type === 'B2B').length, 2)
  assert.deepEqual(r.issued[0], { type: 'Invoices', from: 'A-1', to: 'A-2', count: 2 })
  assert.deepEqual(r.missingHsn, ['x'])
})
