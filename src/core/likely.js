// The server guesses what is likely today (server/guess.py). This turns its lists into what to show right now.

const partOf = hour => (hour < 11 ? 'morning' : hour < 16 ? 'day' : 'evening')

/** Items to offer next on a bill: what goes with the ones on it, then what usually sells at this time of day. */
export function nextItems(likely, inCart, { hour, loose = () => false, most = 8 }) {
  const score = new Map(), on = new Set(inCart)
  const add = (id, n) => !on.has(id) && score.set(id, (score.get(id) || 0) + n)
  for (const id of on) (likely.with?.[id] || []).forEach((x, i) => add(x, 2 - i * 0.3))
  ;(likely.sell?.[partOf(hour)] || []).forEach((x, i) => add(x, 1 - i / 40))
  // Loose goods have no barcode to scan, so a button saves the most time there.
  return [...score].map(([id, n]) => [id, n + (loose(id) ? 1 : 0)]).sort((a, b) => b[1] - a[1]).slice(0, most).map(x => x[0])
}
/** The likely ones first, in their order; the others keep theirs. */
export function likelyFirst(list, ids = []) {
  const at = new Map(ids.map((id, i) => [id, i]))
  return [...list].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity) || 0)
}
/** Items worth showing before the whole list: for selling now, then for receiving. */
export const itemsNow = (likely, hour) => [...new Set([...(likely?.sell?.[partOf(hour)] || []).slice(0, 20), ...(likely?.receive || []).slice(0, 20)])].slice(0, 25)
