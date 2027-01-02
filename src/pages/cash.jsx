import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db.js'
import { Partial, useLook } from '../look.jsx'
import { addCash, CASH_REASONS, closeDrawer, drawer } from '../ops.js'
import { rupees, toPaise } from '../core/num.js'
import { Choice, dateText, Empty, Field, Select, Sheet, timeText, toast, useAction, useMe, useT } from '../ui.jsx'

const Line = ({ label, v, big }) => <p className={'sum' + (big ? '' : ' slim')}><span>{label}</span><strong>{rupees(v)}</strong></p>

export function Cash() {
  const t = useT()
  const me = useMe()
  const seesAll = me.can('money')
  const here = useLiveQuery(drawer, [])
  const more = useLook('drawer', { n: here?.entries.length, since: here?.since }, seesAll && !!here) // asked again after each entry
  const d = more.data || here, known = !more.linked || !!more.data
  const closes = useLiveQuery(async () => (await db.cash.where('kind').equals('close').sortBy('at')).reverse().slice(0, 30), [])
  const [sheet, setSheet] = useState(null)
  if (!d || !closes) return null
  return (
    <>
      {d.since > 0 && <p className="hint">{t('Since the last count, {d}', { d: `${new Date(d.since).toLocaleDateString('en-IN')} ${timeText(d.since)}` })}</p>}
      <Partial of={more} />
      {seesAll && !known ? more.busy && <p className="hint">{t('Looking…')}</p> : seesAll ? <>
        <Line label={t('Cash that should be in the drawer')} v={d.expected} big />
        <Line label={t('In the drawer at the start')} v={d.start} /><Line label={t('Cash sales, less refunds')} v={d.sales} />
        <Line label={t('Credit accounts and suppliers')} v={d.payments} /><Line label={t('Expenses and other cash')} v={d.other} />
        <Line label={t('Received by UPI, less paid')} v={d.upi} /><Line label={t('Received by card')} v={d.card} />
      </> : <p className="hint">{t('Count the drawer at the end of your shift. The owner sees the difference.')}</p>}
      <button type="button" className="btn main" onClick={() => setSheet('close')}>{t('Count the drawer')}</button>
      <div className="two"><button type="button" className="btn" onClick={() => setSheet('expense')}>{t('Add an expense')}</button><button type="button" className="btn" onClick={() => setSheet('move')}>{t('Cash in or out')}</button></div>
      {d.entries.length > 0 && <><h2>{t('Entries')}</h2><ul className="rows">{d.entries.map(c => <li key={c.id}><div><b>{t(c.reason)}<small>{[c.note, timeText(c.at), c.mode === 'upi' && 'UPI'].filter(Boolean).join(' · ')}</small></b><span>{c.amount > 0 && '+'}{rupees(c.amount)}</span></div></li>)}</ul></>}
      {seesAll && <><h2>{t('Past counts')}</h2>
        {!closes.length && <Empty>{t('The drawer hasn’t been counted yet.')}</Empty>}
        <ul className="rows">{closes.map(c => { const diff = c.expected == null ? 0 : c.counted - c.expected; return <li key={c.id}><div><b>{dateText(c.day)}<small>{c.expected == null ? t('Counted {a}', { a: rupees(c.counted) }) : t('Counted {a}, expected {b}', { a: rupees(c.counted), b: rupees(c.expected) })}</small></b><span className={diff ? 'bad-text' : 'ok-text'}>{diff ? (diff > 0 ? '+' : '') + rupees(diff) : t('Matches')}</span></div></li> })}</ul></>}
      {sheet === 'close' && <CloseSheet onClose={() => setSheet(null)} />}
      {(sheet === 'expense' || sheet === 'move') && <EntrySheet expense={sheet === 'expense'} onClose={() => setSheet(null)} />}
    </>
  )
}

function EntrySheet({ expense, onClose }) {
  const t = useT()
  const [run, busy] = useAction()
  const [f, setF] = useState({ amount: '', kind: expense ? 'expense' : 'in', reason: CASH_REASONS[expense ? 'expense' : 'in'][0], note: '', mode: 'cash' })
  const set = k => v => setF(o => ({ ...o, [k]: v }))
  const submit = e => { e.preventDefault(); run(async () => { await addCash({ ...f, amount: toPaise(f.amount) || 0 }); toast(t('Saved')); onClose() }) }
  return (
    <Sheet title={t(expense ? 'Add an expense' : 'Cash in or out')} onClose={onClose}><form onSubmit={submit}>
      {!expense && <Choice label={t('Cash in or out')} value={f.kind} onChange={kind => setF(o => ({ ...o, kind, reason: CASH_REASONS[kind][0] }))} options={[['in', t('Cash in')], ['out', t('Cash out')]]} />}
      <Field label={t('Amount (₹)')} value={f.amount} onChange={set('amount')} inputMode="decimal" required autoFocus />
      <Select label={t('Reason')} value={f.reason} onChange={set('reason')} options={CASH_REASONS[f.kind].map(r => [r, t(r)])} />
      {expense && <><p className="label">{t('Paid by')}</p><Choice label={t('Paid by')} value={f.mode} onChange={set('mode')} options={[['cash', t('Cash')], ['upi', 'UPI']]} /></>}
      <Field label={t('Note')} value={f.note} onChange={set('note')} />
      <button className="btn main" disabled={busy}>{t('Save')}</button>
    </form></Sheet>
  )
}

/** The expected amount is shown only after counting, so that the count is a real one. */
function CloseSheet({ onClose }) {
  const t = useT()
  const me = useMe()
  const [run, busy] = useAction()
  const [f, setF] = useState({ counted: '', left: '' })
  const [done, setDone] = useState(null)
  const set = k => v => setF(o => ({ ...o, [k]: v }))
  const submit = e => { e.preventDefault(); run(async () => setDone(await closeDrawer({ counted: toPaise(f.counted) ?? -1, left: f.left ? toPaise(f.left) ?? -1 : 0 }))) }
  const diff = done && done.counted - done.expected
  return (
    <Sheet title={t('Count the drawer')} onClose={onClose}>
      {done ? <>
        <p className="total">{rupees(done.counted)}</p>
        {me.can('money') && done.expected != null ? <p className="hint">{diff ? t(diff > 0 ? '{x} more than expected' : '{x} less than expected', { x: rupees(Math.abs(diff)) }) : t('Exactly as expected')}</p> : <p className="hint">{t('Count saved')}</p>}
        <button type="button" className="btn main" onClick={onClose}>{t('Done')}</button>
      </> : <form onSubmit={submit}>
        <Field label={t('Cash you counted (₹)')} value={f.counted} onChange={set('counted')} inputMode="decimal" required autoFocus />
        <Field label={t('Left in the drawer for next time (₹)')} value={f.left} onChange={set('left')} inputMode="decimal" placeholder="0" hint={t('The rest is counted as taken out.')} />
        <button className="btn main" disabled={busy}>{t('Save the count')}</button>
      </form>}
    </Sheet>
  )
}
