import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db.js'
import { Partial, useLook } from '../look.jsx'
import { ACTIVITIES, changeMyPin, LOG, newRecovery, recover, ROLES, saveUser, setUpOwner, signIn, signOut, switchAccounts } from '../users.js'
import { useLink } from './phones.jsx'
import { need } from '../core/problem.js'
import { Choice, Empty, Field, savePrefs, Select, Sheet, timeText, toast, useAction, useMe, useShop, useT } from '../ui.jsx'

// Not a password field: on a shared phone, Chrome would offer to save each PIN and fill it in for the next person.
const Pin = props => <Field type="text" className="pin" inputMode="numeric" maxLength={8} autoComplete="off" required {...props} />

export function SignIn({ people }) {
  const t = useT()
  const shop = useShop()
  const [run, busy] = useAction()
  const active = people.filter(u => u.active)
  const [who, setWho] = useState(active.length === 1 ? active[0].id : '')
  const [pin, setPin] = useState('')
  const [lost, setLost] = useState(false)
  const [code, setCode] = useState('')
  const u = active.find(x => x.id === who)
  const submit = e => { e.preventDefault(); run(async () => { try { await signIn(who, pin) } finally { setPin('') } }) }
  return (
    <main className="signin">
      <h1>{shop.name || 'Godown'}</h1>
      <p>{active.length ? t('Who is using the app?') : t('Copying records…')}</p>
      <ul className="rows">{active.map(x => <li key={x.id}><button type="button" aria-pressed={x.id === who} onClick={() => { setWho(x.id); setPin(''); setLost(false) }}><b>{x.name}</b><span>{x.owner && t('Owner')}</span></button></li>)}</ul>
      {u && !lost && <form key={who} onSubmit={submit}>
        <Pin label={t('PIN for {name}', { name: u.name })} value={pin} onChange={setPin} />
        <button className="btn main" disabled={busy || !pin}>{t('Sign in')}</button>
        {u.owner ? <button type="button" className="btn" onClick={() => setLost(true)}>{t('I forgot my PIN')}</button> : <p className="hint">{t('Forgot it? The owner can give you a new one.')}</p>}
      </form>}
      {lost && <form onSubmit={e => { e.preventDefault(); run(() => recover(code, pin)) }}>
        <Field label={t('Recovery code')} value={code} onChange={setCode} autoCapitalize="characters" placeholder="XXXX-XXXX-XXXX-XXXX" required />
        <Pin label={t('New PIN (6 to 8 digits)')} value={pin} onChange={setPin} />
        <button className="btn main" disabled={busy}>{t('Set the new PIN')}</button>
        <button type="button" className="btn" onClick={() => { setLost(false); setPin('') }}>{t('Back')}</button>
      </form>}
    </main>
  )
}

/** Shown once after the owner signs up or recovers. It waits in this tab's storage until it is confirmed. */
export function RecoveryCode() {
  const t = useT()
  const { owner } = useMe()
  const [code, setCode] = useState(() => sessionStorage.getItem('newcode'))
  if (!code || !owner) return null
  return <CodeSheet code={code} onDone={() => { sessionStorage.removeItem('newcode'); setCode(null) }} />
}
function CodeSheet({ code, onDone }) {
  const t = useT()
  return (
    <Sheet title={t('Write this down')}>
      <p className="code">{code}</p>
      <p>{t('This recovery code is the only way back in if you forget your PIN. Keep it on paper, away from the phone. It won’t be shown again.')}</p>
      <button type="button" className="btn main" onClick={onDone}>{t('I have written it down')}</button>
    </Sheet>
  )
}

const roleOf = u => u.owner ? 'Owner' : Object.keys(ROLES).find(r => ROLES[r].length === u.can.length && ROLES[r].every(a => u.can.includes(a))) || 'Custom'

export function Users() {
  const t = useT()
  const me = useMe()
  const people = useLiveQuery(() => db.users.toArray(), [])
  const [edit, setEdit] = useState(null)
  const [run, busy] = useAction()
  const [f, setF] = useState({ name: '', pin: '', again: '' })
  const [confirm, setConfirm] = useState(false)
  const linked = useLink()
  const [code, setCode] = useState('')
  const set = k => v => setF(o => ({ ...o, [k]: v }))
  if (!people) return null
  if (!me.on && people.length) return (
    <><Empty>{t('Accounts are off. Anyone who opens the app can do everything.')}</Empty>
      <button type="button" className="btn main" disabled={busy} onClick={() => run(() => switchAccounts(true))}>{t('Turn accounts on')}</button></>
  )
  if (!me.on) {
    const start = e => {
      e.preventDefault()
      run(async () => {
        need(f.pin === f.again, 'The two entries don’t match.')
        await setUpOwner(f)
        // Bring along whatever was half finished.
        for (const k of ['cart', 'held', 'receive', 'count']) {
          const v = localStorage.getItem('draft:' + k)
          if (v) { localStorage.setItem(`draft:${sessionStorage.getItem('user')}:${k}`, v); localStorage.removeItem('draft:' + k) }
        }
      })
    }
    return (
      <form onSubmit={start}>
        <p>{t('Give each person their own PIN and choose what they can do, such as billing only or stock only. The app then records who did what.')}</p>
        <h2>{t('First, your own account')}</h2>
        <Field label={t('Your name')} value={f.name} onChange={set('name')} required />
        <Pin label={t('PIN (6 to 8 digits)')} value={f.pin} onChange={set('pin')} />
        <Pin label={t('PIN again')} value={f.again} onChange={set('again')} />
        <button className="btn main" disabled={busy}>{t('Turn accounts on')}</button>
      </form>
    )
  }
  return (
    <>
      <ul className="rows">{people.map(u => <li key={u.id}><button type="button" onClick={() => !u.owner && setEdit(u)}><b>{u.name}<small>{t(roleOf(u))}</small></b><span className={u.active ? '' : 'bad-text'}>{!u.active && t('Switched off')}</span></button></li>)}</ul>
      <button type="button" className="btn main" onClick={() => setEdit({ name: '', can: ROLES.Cashier, active: true })}>{t('Add a person')}</button>
      <a className="btn" href="#/activity">{t('Who did what')}</a>
      <button type="button" className="btn" disabled={busy} onClick={() => run(async () => setCode(await newRecovery()))}>{t('Make a new recovery code')}</button>
      {code && <CodeSheet code={code} onDone={() => setCode('')} />}
      <p className="hint">{t('PINs keep staff to their own work in the app. They don’t protect a stolen phone, so keep the phone’s screen lock on.')}</p>
      {linked ? null : confirm ? <div className="notice warn"><b>{t('Let anyone do everything?')}</b><span>{t('The people and their PINs are kept for when you turn accounts on again.')}</span><div className="two"><button type="button" className="btn" onClick={() => setConfirm(false)}>{t('Keep accounts')}</button><button type="button" className="btn main" onClick={() => run(() => switchAccounts(false))}>{t('Turn off')}</button></div></div>
        : <button type="button" className="btn" onClick={() => setConfirm(true)}>{t('Turn accounts off')}</button>}
      {edit && <UserSheet start={edit} onClose={() => setEdit(null)} />}
    </>
  )
}

function UserSheet({ start, onClose }) {
  const t = useT()
  const [run, busy] = useAction()
  const [f, setF] = useState({ ...start, pin: '' })
  const role = roleOf(f)
  const flip = a => setF(o => ({ ...o, can: o.can.includes(a) ? o.can.filter(x => x !== a) : [...o.can, a] }))
  const submit = e => { e.preventDefault(); run(async () => { await saveUser({ id: f.id, name: f.name, can: f.can, active: f.active, pin: f.pin }); toast(t('Saved')); onClose() }) }
  return (
    <Sheet title={t(start.id ? 'Change account' : 'Add a person')} onClose={onClose}><form onSubmit={submit}>
      <Field label={t('Name')} value={f.name} onChange={name => setF(o => ({ ...o, name }))} required autoFocus={!start.id} />
      <Pin label={t(start.id ? 'New PIN, if it should change' : 'PIN (4 to 8 digits)')} value={f.pin} onChange={pin => setF(o => ({ ...o, pin }))} required={!start.id} />
      <Select label={t('Job')} value={role} onChange={r => ROLES[r] && setF(o => ({ ...o, can: ROLES[r] }))} options={[...Object.keys(ROLES), ...(role === 'Custom' ? ['Custom'] : [])].map(r => [r, t(r)])} />
      <fieldset className="checks"><legend>{t('What they can do')}</legend>{Object.entries(ACTIVITIES).map(([a, label]) => <label key={a}><input type="checkbox" checked={f.can.includes(a)} onChange={() => flip(a)} />{t(label)}</label>)}</fieldset>
      {start.id && <><p className="label">{t('Can sign in')}</p><Choice label={t('Can sign in')} value={f.active} onChange={active => setF(o => ({ ...o, active }))} options={[[true, t('Yes')], [false, t('No')]]} /></>}
      <button className="btn main" disabled={busy}>{t('Save')}</button>
    </form></Sheet>
  )
}

export function Prefs() {
  const t = useT()
  const shop = useShop()
  const now = k => v => savePrefs({ [k]: v })
  return (
    <><p className="label">{t('Language')}</p><Choice label={t('Language')} value={shop.lang} onChange={now('lang')} options={[['en', 'English'], ['hi', 'हिन्दी']]} />
      <p className="label">{t('Colours')}</p><Choice label={t('Colours')} value={shop.theme} onChange={now('theme')} options={[['auto', t('Same as phone')], ['light', t('Light')], ['dark', t('Dark')]]} />
      <p className="label">{t('Beep when scanning')}</p><Choice label={t('Beep when scanning')} value={shop.sound} onChange={now('sound')} options={[[true, t('On')], [false, t('Off')]]} /></>
  )
}

export function Me() {
  const t = useT()
  const me = useMe()
  const [run, busy] = useAction()
  const blank = { old: '', pin: '', again: '' }
  const [f, setF] = useState(blank)
  const set = k => v => setF(o => ({ ...o, [k]: v }))
  const change = e => { e.preventDefault(); run(async () => { need(f.pin === f.again, 'The two entries don’t match.'); await changeMyPin(f.old, f.pin); setF(blank); toast(t('PIN changed')) }) }
  return (
    <>
      <Prefs />
      {me.on && <>
        <button type="button" className="btn main" onClick={signOut}>{t('Sign out')}</button>
        <form onSubmit={change}><h2>{t('Change my PIN')}</h2>
          <Pin label={t('PIN now')} value={f.old} onChange={set('old')} />
          <div className="two"><Pin label={t('New PIN')} value={f.pin} onChange={set('pin')} /><Pin label={t('PIN again')} value={f.again} onChange={set('again')} /></div>
          <button className="btn" disabled={busy}>{t('Change PIN')}</button></form>
      </>}
    </>
  )
}

export function Activity() {
  const t = useT()
  const [who, setWho] = useState('all')
  const [limit, setLimit] = useState(100)
  const people = useLiveQuery(() => db.users.toArray(), [])
  const more = useLook('log', { who, limit })
  const here = useLiveQuery(() => (who === 'all' ? db.log.orderBy('at').reverse() : db.log.orderBy('at').reverse().filter(l => l.by === who)).limit(limit).toArray(), [who, limit])
  if (!people || !here) return null
  const list = more.data?.log || here
  const name = id => people.find(p => p.id === id)?.name || t('No account')
  return (
    <>
      {people.length > 0 && <Select label={t('Person')} value={who} onChange={setWho} options={[['all', t('Everyone')], ...people.map(p => [p.id, p.name])]} />}
      <Partial of={more} />
      {!list.length && <Empty>{t('Nothing yet.')}</Empty>}
      <ul className="rows">{list.map(l => <li key={l.id}><div><b>{t(LOG[l.kind])}<small>{l.note}</small></b><span>{name(l.by)}<small>{new Date(l.at).toLocaleDateString('en-IN')} {timeText(l.at)}</small></span></div></li>)}</ul>
      {list.length === limit && <button type="button" className="btn" onClick={() => setLimit(limit + 200)}>{t('Show more')}</button>}
    </>
  )
}
