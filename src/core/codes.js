// UPC-A is EAN-13 with a leading zero; scanners report either, so store one form.
export const normCode = raw => {
  const s = String(raw ?? '').trim()
  return /^\d{12}$/.test(s) ? '0' + s : s
}
export const placeCode = code => 'P:' + code
export const isPlaceCode = s => s.startsWith('P:')

/** True for a retail barcode whose check digit is right (or that isn't a retail barcode at all). */
export const checkDigitOk = code => {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return true
  const d = [...code].map(Number)
  const last = d.pop()
  const sum = d.reverse().reduce((a, n, i) => a + n * (i % 2 ? 1 : 3), 0)
  return (10 - (sum % 10)) % 10 === last
}

const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
export const gstinOk = raw => {
  const s = String(raw ?? '').toUpperCase()
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(s) || !STATES[s.slice(0, 2)]) return false
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const p = ALNUM.indexOf(s[i]) * (i % 2 ? 2 : 1)
    sum += Math.floor(p / 36) + (p % 36)
  }
  return ALNUM[(36 - (sum % 36)) % 36] === s[14]
}

export const STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', 10: 'Bihar', 11: 'Sikkim',
  12: 'Arunachal Pradesh', 13: 'Nagaland', 14: 'Manipur', 15: 'Mizoram', 16: 'Tripura', 17: 'Meghalaya', 18: 'Assam',
  19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha', 22: 'Chhattisgarh', 23: 'Madhya Pradesh', 24: 'Gujarat',
  26: 'Dadra and Nagar Haveli and Daman and Diu', 27: 'Maharashtra', 29: 'Karnataka', 30: 'Goa', 31: 'Lakshadweep',
  32: 'Kerala', 33: 'Tamil Nadu', 34: 'Puducherry', 35: 'Andaman and Nicobar Islands', 36: 'Telangana',
  37: 'Andhra Pradesh', 38: 'Ladakh', 97: 'Other Territory',
}
