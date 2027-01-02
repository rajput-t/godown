import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db.js'
import { paySupplier, saveParty, takePayment } from '../ops.js'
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
  const data = useLiveQuery(async () => {
    const due = new Map()
    await db.ledger.each(l => due.set(l.partyId, (due.get(l.partyId) || 0) + l.amount))
    return (await db.parties.where('kind').equals(kind).toArray()).map(p => ({ ...p, due: (kind === 'supplier' ? -1 : 1) * (due.get(p.id) || 0) })).sort((a, b) => b.due - a.due || a.name.localeCompare(b.name))
  }, [kind])
  const total = data?.reduce((a, p) => a + Math.max(0, p.due), 0)
  return (
    <>
      <Choice label={t('Show')} value={kind} onChange={setKind} options={[['customer', t('Customers')], ['supplier', t('Suppliers')]]} />
      {total > 0 && <p className="sum"><span>{t(kind === 'supplier' ? 'You owe' : 'Owed to you')}</span><strong>{rupees(total)}</strong></p>}
      <button type="button" className="btn" onClick={() => setAdding(true)}>{t(kind === 'customer' ? 'Add a customer' : 'Add a supplier')}</button>
      {data && !data.length && <Empty>{t('Nobody here yet.')}</Empty>}
      <ul className="rows">{data?.map(p => <li key={p.id}><a href={'#/person/' + p.id}><b>{p.name}<small>{p.phone}</small></b>{p.due !== 0 && <span className={p.due > 0 ? 'bad-text' : 'ok-text'}>{rupees(p.due)}</span>}</a></li>)}</ul>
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
  if (!p || !lines) return null
  const supplier = p.kind === 'supplier'
  const due = (supplier ? -1 : 1) * lines.reduce((a, l) => a + l.amount, 0)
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
      <ul className="rows">{lines.map(l => { const inner = <><b>{t({ bill: 'Bill', payment: 'Payment', return: 'Returned', receipt: 'Goods received', paid: 'Payment made' }[l.kind])} {l.note}<small>{new Date(l.at).toLocaleDateString('en-IN')} {timeText(l.at)}</small></b><span>{(supplier ? -l.amount : l.amount) > 0 && '+'}{rupees(supplier ? -l.amount : l.amount)}</span></>
        return <li key={l.id}>{l.docId ? <a href={'#/view/' + l.docId}>{inner}</a> : <div>{inner}</div>}</li> })}</ul>
      {editing && <PartySheet start={p} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
    </>
  )
}
