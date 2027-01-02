/** A message meant for the person using the app. The key and vars let the screen translate it. */
export class Problem extends Error {
  constructor(key, vars = {}) {
    super(key.replace(/\{(\w+)\}/g, (_, k) => vars[k]))
    Object.assign(this, { key, vars })
  }
}
export const need = (ok, key, vars) => { if (!ok) throw new Problem(key, vars) }
