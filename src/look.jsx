import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getKv, isLinked } from './db.js'
import { Offline } from './server.js'
import { look } from './sync.js'
import { useT } from './ui.jsx'

/** Asks the shop's server for something this phone doesn't hold. Does nothing on a phone working alone. */
export function useLook(kind, args = {}, on = true) {
  const key = JSON.stringify([kind, args]), linked = isLinked()
  const [s, set] = useState({})
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!on || !linked) return
    let dead = false
    look(kind, args).then(data => !dead && set({ key, data }), error => { if (!error.key) console.error(error); if (!dead) set({ key, error }) })
    return () => { dead = true }
  }, [key, on, linked, n])
  const now = s.key === key ? s : {}
  return { linked, data: now.data, error: now.error, busy: linked && on && !now.data && !now.error, again: () => setN(x => x + 1) }
}
/** Says when a page shows only what is on this phone. */
export function Partial({ of }) {
  const t = useT()
  if (!of.error) return null
  return <div className="notice"><b>{of.error instanceof Offline ? t('Only what is on this phone') : t(of.error.key || 'That didn’t work, and nothing was changed.', of.error.vars)}</b>{of.error instanceof Offline && <span>{t('The rest is on the shop’s server, which can’t be reached just now.')}</span>}</div>
}
export const useLikely = () => useLiveQuery(async () => (isLinked() ? await getKv('likely', {}) : null), [])
