import { useEffect, useState, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, getKv } from '../db.js'
import { findServer, Offline } from '../server.js'
import { erasePhone, getStatus, invite, joinServer, phones, startServer, syncNow, unlink, watchStatus } from '../sync.js'
import { Empty, Field, Sheet, timeText, toast, useAction, useMe, useT } from '../ui.jsx'
import { Qr } from './qr.jsx'

export const useLink = () => useLiveQuery(() => getKv('link', null), [])
export const useStatus = () => useSyncExternalStore(watchStatus, getStatus)
const dated = at => `${new Date(at).toLocaleDateString('en-IN')} ${timeText(at)}`

/** Shown on Home while something recorded here hasn't reached the other phones. */
export function SyncNotice() {
  const t = useT()
  const link = useLink(), status = useStatus()
  const [waiting, held] = useLiveQuery(async () => { const all = await db.outbox.toArray(); return [all.length, all.filter(o => o.held === 1).length] }, []) || [0, 0]
  if (!link) return null
  if (held) return <div className="notice warn"><b>{t('Changes waiting for a sign-in: {n}', { n: held })}</b><span>{t('Whoever made them needs to sign in again while this phone is online.')}</span></div>
  if (status.online === false) return <div className="notice"><b>{t('Working without the server')}</b><span>{t('Carry on as usual. Records waiting to be sent: {n}', { n: waiting })}</span></div>
  if (status.problem) return <div className="notice warn"><b>{t('This phone isn’t in step with the others')}</b><span>{t(status.problem.key || 'That didn’t work, and nothing was changed.', status.problem.vars)}</span></div>
  return null
}

export function Phones() {
  const t = useT()
  const me = useMe()
  const link = useLink()
  const [server, setServer] = useState()
  useEffect(() => { findServer().then(setServer) }, [])
  if (link === undefined || server === undefined) return <Empty>{t('Looking for the shop’s server…')}</Empty>
  if (link) return <Linked link={link} />
  if (!server) return (
    <><p>{t('One phone needs nothing more than this app. To share the shop between several phones, a computer in the shop runs the small Godown server.')}</p>
      <p>{t('This address isn’t a Godown server. Set one up, make a backup here, open the server’s address on this phone and restore the backup there. Then come back to this page.')}</p>
      <a className="btn main" href="https://github.com/rajput-t/godown#several-phones" target="_blank" rel="noreferrer">{t('How to set up the server')}</a></>
  )
  if (server.ready) return <Join />
  if (!me.on) return <><Empty>{t('Each person needs their own account before phones can share a shop.')}</Empty><a className="btn main" href="#/users">{t('Turn accounts on')}</a></>
  return <LinkForm title={t('Start sharing this shop')} hint={t('The code is in the server’s window on the computer. Everything on this phone is copied to the server. After that, each phone keeps only what the person using it may see and is likely to need.')} action={startServer} label={t('Setup code')} button={t('Start sharing')} />
}

export function Join({ arg }) {
  const t = useT()
  const link = useLink()
  if (link === undefined) return null
  if (link) return <Empty>{t('This phone is already part of the shop.')}</Empty>
  return <LinkForm title={t('Join the shop')} hint={t('The owner makes the code on their phone: More, then Several phones, then Add a phone.')} action={joinServer} label={t('Join code')} start={arg} button={t('Join')} />
}

function LinkForm({ title, hint, action, label, start = '', button }) {
  const t = useT()
  const [run, busy] = useAction()
  const [f, setF] = useState({ code: start, phone: '' })
  const submit = e => { e.preventDefault(); run(async () => { await action(f); toast(t('This phone is now sharing the shop')); location.hash = '#/' }) }
  return (
    <form onSubmit={submit}><h2>{title}</h2><p>{hint}</p>
      <Field label={label} value={f.code} onChange={code => setF(o => ({ ...o, code: code.toUpperCase() }))} placeholder="XXXX-XXXX" autoCapitalize="characters" required />
      <Field label={t('Name for this phone')} value={f.phone} onChange={phone => setF(o => ({ ...o, phone }))} placeholder={t('Counter')} maxLength={40} required />
      <button className="btn main" disabled={busy}>{busy ? t('Copying records…') : button}</button></form>
  )
}

function Linked({ link }) {
  const t = useT()
  const status = useStatus()
  const series = useLiveQuery(() => getKv('series'), [])
  const [run, busy] = useAction()
  const [list, setList] = useState(null)
  const names = useLiveQuery(async () => new Map((await db.users.toArray()).map(u => [u.id, u.name])), [])
  const [code, setCode] = useState('')
  const [confirm, setConfirm] = useState(null)
  const load = remove => run(async () => setList(await phones(remove)))
  useEffect(() => { load() }, [])
  const leave = part => run(async () => { try { await unlink({ part }) } catch (e) { if (part || !(e instanceof Offline)) throw e; setConfirm('part') } })
  const address = `${location.origin}${location.pathname}#/join/${code}`
  return (
    <>
      <div className="facts"><div><span>{t('This phone')}</span><strong>{link.name}</strong></div><div><span>{t('Its bill prefix')}</span><strong>{series}</strong></div></div>
      <p className="hint">{status.online === false ? t('Working without the server') : link.last ? t('In step at {d}', { d: dated(link.last) }) : ''}</p>
      <button type="button" className="btn main" disabled={busy} onClick={() => run(async () => setCode((await invite()).code))}>{t('Add a phone')}</button>
      <button type="button" className="btn" disabled={busy} onClick={() => run(async () => { await syncNow(); toast(t('Up to date')) })}>{t('Update now')}</button>
      <SyncNotice />
      <h2>{t('Phones in this shop')}</h2>
      <ul className="rows">{list?.map(p => <li key={p.id}><div><b>{p.name}<small>{p.here ? t('This phone') : t('Last seen {d}', { d: dated(p.seen) })} · {p.series}</small>{p.user && <small>{t('Set up for {name}, customers on it: {n}', { name: names?.get(p.user) || '?', n: p.customers })}</small>}</b>{!p.here && <button type="button" className="small" onClick={() => setConfirm(p)}>{t('Remove')}</button>}</div></li>)}</ul>
      <button type="button" className="btn" onClick={() => setConfirm('leave')}>{t('Disconnect this phone')}</button>
      {code && <Sheet title={t('Add a phone')} onClose={() => { setCode(''); load() }}>
        <p>{t('Scan this with the other phone’s camera and open the link in Chrome. It works once, for 10 minutes.')}</p>
        <Qr text={address} /><p className="code">{code}</p></Sheet>}
      {confirm && <Sheet title={confirm.id ? t('Remove {name}?', { name: confirm.name }) : t('Disconnect this phone?')} onClose={() => setConfirm(null)}>
        <p>{confirm.id ? t('It can no longer send or fetch anything, and locks itself the next time it is online. Anything it hadn’t sent yet is lost.')
          : confirm === 'part' ? t('The server can’t be reached, so this phone would carry on with only the records it holds now. The rest stay on the shop’s computer.')
            : t('It goes back to working alone, and first fetches every record of the shop. Changes stop going to the other phones. To join again it has to be emptied first.')}</p>
        <button type="button" className="btn main" disabled={busy} onClick={() => { const c = confirm; setConfirm(null); c.id ? load(c.id) : leave(c === 'part') }}>{t(confirm.id ? 'Remove' : confirm === 'part' ? 'Disconnect without the rest' : 'Disconnect')}</button>
        <button type="button" className="btn" onClick={() => setConfirm(null)}>{t('Keep it')}</button></Sheet>}
    </>
  )
}

export function Removed() {
  const t = useT()
  const [run, busy] = useAction()
  return <main className="signin"><h1>Godown</h1><p>{t('This phone was removed from the shop.')}</p><p className="hint">{t('Its copy of the shop’s records should be erased. If this is a mistake, ask the owner before you erase it.')}</p>
    <button type="button" className="btn main" disabled={busy} onClick={() => run(erasePhone)}>{t('Erase the records on this phone')}</button></main>
}
