import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, isLinked } from '../db.js'
import { likelyFirst } from '../core/likely.js'
import { Partial, useLikely, useLook } from '../look.jsx'
import { balance, balances, paySupplier, saveParty, takePayment } from '../ops.js'
import { plain, rupees, toPaise } from '../core/num.js'
import { STATES } from '../core/codes.js'
import { Choice, Empty, Field, Sheet, timeText, toast, useAction, useMe, useShop, useT, waLink } from '../ui.jsx'

export function PartySheet({ start, onClose, onSaved }) {
  const t = useT()
  const [run, busy] = useAction()
  const [f, setF] = useState({ name: '', phone: '', gstin: '', address: '', ...start, limit: start.limit ? plain(start.limit) : '' })
  const me = useMe()
  const set = k => v => setF(o => ({ ...o, [k]: v }))
  return (
    <Sheet title={t(start.kind === 'supplier' ? 'Supplier' : 'Customer')} onClose={onClose}><form onSubmit={e => { e.preventDefault(); e.stopPropagation(); run(async () => onSaved(await saveParty({ ...f, limit: toPaise(f.limit) || 0 }))) }}>
      <Field label={t('Name')} value={f.name} onChange={set('name')} required autoFocus />
      <Field label={t('Mobile number')} value={f.phone} onChange={set('phone')} inputMode="tel" />
      <Field label={t('Address')} value={f.address} onChange={set('address')} />
      <Field label={t('GSTIN, if they are a business')} value={f.gstin} onChange={v => set('gstin')(v.toUpperCase())} maxLength={15} autoCapitalize="characters" hint={STATES[f.gstin.slice(0, 2)]} />
      {start.kind === 'customer' && me.can('khata') && <Field label={t('Credit limit (₹)')} value={f.limit} onChange={set('limit')} inputMode="decimal" hint={t('Leave empty for no limit.')} />}
      <button className="btn main" disabled={busy}>{t('Save')}</button>
    </form></Sheet>
  )
}

export function People() {
  const t = useT()
  const [kind, setKind] = useState('customer')
  const [adding, setAdding] = useState(false)
  const linked = isLinked(), likely = useLikely()
  const [q, setQ] = useState('')
  const [all, setAll] = useState(false)
  const more = useLook('parties', { who: kind, q: q.trim() }, all || q.trim().length > 1)
  const here = useLiveQuery(async () => {
    const due = await balances()
    return (await db.parties.where('kind').equals(kind).toArray()).map(p => ({ ...p, due: (kind === 'supplier' ? -1 : 1) * (due.get(p.id) || 0) })).sort((a, b) => b.due - a.due || a.name.localeCompare(b.name))
  }, [kind])
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const data = more.data?.parties || (here && (linked && kind === 'customer' ? likelyFirst(here, likely?.parties) : here).filter(p => words.every(w => `${p.name} ${p.phone}`.toLowerCase().includes(w))))
  // On a shared shop, a total of the few people on this phone would mislead.
  const total = linked ? (q.trim() ? 0 : more.data?.total) : here?.reduce((a, p) => a + Math.max(0, p.due), 0)
  return (
    <>
      <Choice label={t('Show')} value={kind} onChange={setKind} options={[['customer', t('Customers')], ['supplier', t('Suppliers')]]} />
      {total > 0 && <p className="sum"><span>{t(kind === 'supplier' ? 'You owe' : 'Owed to you')}</span><strong>{rupees(total)}</strong></p>}
      <button type="button" className="btn" onClick={() => setAdding(true)}>{t(kind === 'customer' ? 'Add a customer' : 'Add a supplier')}</button>
      <div className="search"><input value={q} onChange={e => setQ(e.target.value)} placeholder={t('Name or mobile number')} aria-label={t('Name or mobile number')} /></div>
      <Partial of={more} />
      {linked && !q.trim() && !all && kind === 'customer' && data?.length > 0 && <h2>{t('Likely today')}</h2>}
      {data && !data.length && !more.busy && <Empty>{t('Nobody here yet.')}</Empty>}
      <ul className="rows">{data?.map(p => <li key={p.id}><a href={'#/person/' + p.id}><b>{p.name}<small>{p.phone}</small></b>{p.due !== 0 && <span className={p.due > 0 ? 'bad-text' : 'ok-text'}>{rupees(p.due)}</span>}</a></li>)}</ul>
      {linked && !all && !q.trim() && <button type="button" className="btn" onClick={() => setAll(true)}>{t(kind === 'supplier' ? 'Show the total you owe' : 'Show everyone')}</button>}
      {adding && <PartySheet start={{ kind }} onClose={() => setAdding(false)} onSaved={() => setAdding(false)} />}
    </>
  )
}

export function Person({ arg }) {
  const t = useT()
  const shop = useShop()
  const [run, busy] = useAction()
  const [amt, setAmt] = useState('')
  const [mode, setMode] = useState('cash')
  const [editing, setEditing] = useState(false)
  const p = useLiveQuery(() => db.parties.get(arg), [arg])
  const lines = useLiveQuery(async () => (await db.ledger.where('partyId').equals(arg).sortBy('at')).reverse(), [arg])
  const owed = useLiveQuery(() => balance(arg), [arg])
  const more = useLook('party', { id: arg })
  if (!p && more.linked && lines) return <><Partial of={more} />{more.busy && <Empty>{t('Looking…')}</Empty>}</>
  if (!p || !lines || owed === undefined) return null
  const supplier = p.kind === 'supplier'
  const due = (supplier ? -1 : 1) * owed
  const words = t('Hello {name}, your balance at {shop} is {x}.', { name: p.name, shop: shop.name || 'our shop', x: rupees(due) })
  const pay = e => { e.preventDefault(); run(async () => { await (supplier ? paySupplier : takePayment)(p.id, toPaise(amt) || 0, mode); setAmt(''); toast(t('Payment saved')) }) }
  return (
    <>
      <section className="itemhead"><h2>{p.name}</h2><p className="hint">{[p.phone, p.address, p.gstin].filter(Boolean).join(' · ')}</p></section>
      {p.limit > 0 && <p className="hint">{t('Credit limit: {x}', { x: rupees(p.limit) })}</p>}
      {<>
        <p className="sum"><span>{t(due < 0 ? 'Paid in advance' : supplier ? 'You owe' : 'Owed to you')}</span><strong className={due > 0 ? 'bad-text' : ''}>{rupees(Math.abs(due))}</strong></p>
        <form onSubmit={pay}><Field label={t(supplier ? 'Payment made (₹)' : 'Payment received (₹)')} value={amt} onChange={setAmt} inputMode="decimal" />
          <Choice label={t('Paid by')} value={mode} onChange={setMode} options={[['cash', t('Cash')], ['upi', 'UPI']]} />
          <button className="btn main" disabled={busy || !amt}>{t('Save payment')}</button></form>
        {due > 0 && p.phone && !supplier && <a className="btn" href={waLink(p.phone, words)} target="_blank" rel="noreferrer">{t('Send a reminder on WhatsApp')}</a>}
      </>}
      <button type="button" className="btn" onClick={() => setEditing(true)}>{t('Change details')}</button>
      <Partial of={more} />
      <ul className="rows">{lines.map(l => { const inner = <><b>{t({ bill: 'Bill', payment: 'Payment', return: 'Returned', receipt: 'Goods received', paid: 'Payment made' }[l.kind])} {l.note}<small>{new Date(l.at).toLocaleDateString('en-IN')} {timeText(l.at)}</small></b><span>{(supplier ? -l.amount : l.amount) > 0 && '+'}{rupees(supplier ? -l.amount : l.amount)}</span></>
        return <li key={l.id}>{l.docId ? <a href={'#/view/' + l.docId}>{inner}</a> : <div>{inner}</div>}</li> })}</ul>
      {editing && <PartySheet start={p} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
    </>
  )
}
