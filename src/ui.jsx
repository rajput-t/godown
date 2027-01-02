import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, saveSettings, stamp } from './db.js'
import { currentId } from './users.js'
import { UNITS } from './core/num.js'
import { Problem } from './core/problem.js'
import hi from './hi.js'

export const Shop = createContext(null)
export const useShop = () => useContext(Shop)
/** The signed-in person: { on, id, name, owner, can(...activities) }. With accounts off, everything is allowed. */
export const Me = createContext(null)
export const useMe = () => useContext(Me)
/** Language, colours and sound belong to the person when there are accounts. */
export const savePrefs = async patch => {
  const u = currentId() && await db.users.get(currentId())
  return u ? db.transaction('rw', db.users, db.outbox, () => db.users.update(u.id, { prefs: { ...u.prefs, ...patch }, updated: stamp(u) })) : saveSettings(patch)
}
export function useT() {
  const { lang } = useShop()
  return useCallback((text, vars) => {
    let s = (lang === 'hi' && hi[text]) || text
    for (const k in vars) s = s.replaceAll(`{${k}}`, vars[k])
    return s
  }, [lang])
}
export const go = path => { location.hash = '#/' + path }

const P = {
  home: 'M3 11l9-8 9 8v10h-6v-6H9v6H3z', bill: 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h6',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10', more: 'M4 6h16M4 12h16M4 18h16',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 8v8M11 8v8M14 8v8M17 8v8', truck: 'M2 6h12v10H2zM14 10h4l4 3v3h-8zM6 19a2 2 0 100-4 2 2 0 000 4zM18 19a2 2 0 100-4 2 2 0 000 4z',
  move: 'M4 8h14l-4-4M20 16H6l4 4', count: 'M5 4h14v17H5zM9 2h6v4H9zM8.5 13l2.5 2.5 4.5-5', alert: 'M12 3l10 18H2zM12 10v5M12 18v.5',
  people: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-7 7-7s7 3 7 7M16 3.5a4 4 0 010 7M18 14.5c2.5.8 4 3.200 4 6.5',
  back: 'M15 4l-8 8 8 8', close: 'M5 5l14 14M19 5L5 19', torch: 'M8 3h8v4l-2 3v11h-4V10L8 7zM12 13v2', plus: 'M12 4v16M4 12h16', minus: 'M4 12h16',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l5 5', chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6',
  user: 'M12 11a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 3-7 8-7s8 3 8 7', cash: 'M3 6h18v12H3zM12 15a3 3 0 100-6 3 3 0 000 6z', lock: 'M5 11h14v10H5zM8 11V7a4 4 0 018 0v4', log: 'M4 6h3M4 12h3M4 18h3M10 6h10M10 12h10M10 18h10',
  phone: 'M4 2h10v20H4zM17 7h3v13h-3M8 18h2', tag: 'M3 3h9l9 9-9 9-9-9zM8 8v.1', file: 'M6 2h8l5 5v15H6zM14 2v5h5M12 11v7M9 15l3 3 3-3', place: 'M3 21V4h18v17M3 10h18M3 16h18',
}
export const Icon = ({ n, size = 24 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n]} /></svg>
)

let say = () => {}
export const toast = (text, bad) => say({ text, bad, id: Math.random() })
export function Toasts() {
  const [m, set] = useState(null)
  say = set
  useEffect(() => { if (m) { const t = setTimeout(() => set(null), m.bad ? 5000 : 2500); return () => clearTimeout(t) } }, [m])
  const ref = useRef()
  // A popover, so that it shows above an open sheet.
  useEffect(() => { const el = ref.current; if (el.matches(':popover-open')) el.hidePopover(); if (m) el.showPopover() }, [m])
  return <div className="toast-wrap" role="status" popover="manual" ref={ref}>{m && <div className={'toast' + (m.bad ? ' bad' : '')}>{m.text}</div>}</div>
}

/** Runs an action once at a time, and shows a plain message if it is refused. */
export function useAction() {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const run = async fn => {
    if (lock.current) return
    lock.current = true; setBusy(true); say(null)
    try { return await fn() } catch (e) {
      if (!(e instanceof Problem)) console.error(e)
      toast(e instanceof Problem ? t(e.key, e.vars) : t('That didn’t work, and nothing was changed.') + ' ' + (e.message || ''), true)
      beep(false)
    } finally { lock.current = false; setBusy(false) }
  }
  return [run, busy]
}

let audio, soundOn = true
export const setSound = on => { soundOn = on }
export function beep(ok = true) {
  navigator.vibrate?.(ok ? 50 : [60, 60, 60])
  if (!soundOn) return
  try {
    audio ||= new AudioContext()
    audio.resume()
    const o = audio.createOscillator(), g = audio.createGain()
    o.frequency.value = ok ? 1760 : 330
    g.gain.setValueAtTime(0.15, audio.currentTime)
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + (ok ? 0.1 : 0.3))
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.3)
  } catch { /* no sound is fine */ }
}

/** State that survives closing the app halfway through a job. */
export function useDraft(name, initial) {
  // Each person has their own half-finished bill.
  const { id } = useMe()
  const key = id ? `${id}:${name}` : name
  const [v, show] = useState(() => { try { return JSON.parse(localStorage.getItem('draft:' + key)) ?? initial } catch { return initial } })
  const now = useRef(v)
  // Saved at once, not in an effect: a finished bill's page closes before its effects would run.
  const set = useCallback(next => {
    now.current = typeof next === 'function' ? next(now.current) : next
    localStorage.setItem('draft:' + key, JSON.stringify(now.current))
    show(now.current)
  }, [key])
  return [v, set]
}

export function Sheet({ title, onClose, children }) {
  const ref = useRef()
  const t = useT()
  useEffect(() => { const d = ref.current; d.showModal(); d.querySelector('[data-focus]')?.focus(); return () => d.close() }, [])
  return (
    <dialog ref={ref} className="sheet" aria-label={title} onCancel={e => { e.preventDefault(); onClose?.() }} onClick={e => e.target === ref.current && onClose?.()}>
      <div className="sheet-in">
        <header><h2>{title}</h2>{onClose && <button type="button" className="icon" onClick={onClose} aria-label={t('Close')}><Icon n="close" /></button>}</header>
        {children}
      </div>
    </dialog>
  )
}

export function Field({ label, hint, children, autoFocus, ...input }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children ? children(id) : <input id={id} autoComplete="off" data-focus={autoFocus || undefined} {...input} onChange={e => input.onChange(e.target.value)} />}
      {hint && <small>{hint}</small>}
    </div>
  )
}
export const Select = ({ label, hint, value, onChange, options }) => (
  <Field label={label} hint={hint}>{id => (
    <select id={id} value={value} onChange={e => onChange(e.target.value)}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  )}</Field>
)
export const Choice = ({ label, value, onChange, options }) => (
  <div className="choice" role="radiogroup" aria-label={label}>
    {options.map(([v, text]) => <button type="button" key={v} role="radio" aria-checked={value === v} onClick={() => onChange(v)}>{text}</button>)}
  </div>
)
export const Stepper = ({ qty, unit, onChange, name }) => {
  const t = useT()
  const step = 1000
  return (
    <div className="stepper">
      <button type="button" onClick={() => onChange(Math.max(0, qty - step))} aria-label={t('One less') + ' ' + name}><Icon n="minus" size={20} /></button>
      <input inputMode="decimal" aria-label={t('Quantity') + ' ' + name} key={qty} defaultValue={qty / 1000}
        onFocus={e => e.target.select()} onKeyDown={e => e.key === 'Enter' && e.target.blur()}
        onBlur={e => { const n = Number(e.target.value); if (e.target.value.trim() && n >= 0 && Number.isFinite(n)) onChange(Math.round(n * 1000)); else e.target.value = qty / 1000 }} />
      <span>{unit}</span>
      <button type="button" onClick={() => onChange(qty + step)} aria-label={t('One more') + ' ' + name}><Icon n="plus" size={20} /></button>
    </div>
  )
}
export const Empty = ({ children }) => <p className="empty">{children}</p>
export const unitOptions = Object.keys(UNITS).map(u => [u, u])

export const usePlaces = () => useLiveQuery(() => db.places.orderBy('code').toArray(), [])
export const useItems = () => useLiveQuery(async () => (await db.items.orderBy('name').toArray()).filter(i => !i.archived), [])
export const useItemMap = () => {
  const items = useLiveQuery(() => db.items.toArray(), [])
  return useMemo(() => new Map(items?.map(i => [i.id, i])), [items])
}
export const matches = (item, q) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const hay = `${item.name} ${item.local || ''} ${item.category || ''} ${item.codes.join(' ')}`.toLowerCase()
  return words.every(w => hay.includes(w))
}
export const waLink = (phone, text) => {
  const d = String(phone || '').replace(/\D/g, '')
  return `https://wa.me/${d.length === 10 ? '91' + d : d}?text=${encodeURIComponent(text)}`
}
export function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  Object.assign(document.createElement('a'), { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
export const dateText = isoDay => {
  const [y, m, d] = isoDay.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}
export const timeText = at => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
