import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db.js'
import { countDiff, moveStock, postCount, receive } from '../ops.js'
import { amount, plain, qtyText, rupees, toPaise, toQty } from '../core/num.js'
import { dateText, Empty, Field, go, Select, Sheet, Stepper, toast, useAction, useDraft, useItemMap, usePlaces, useT } from '../ui.jsx'
import { ScanBox } from '../scan.jsx'
import { useLikely } from '../look.jsx'

export const Check = () => <ScanBox onItem={i => go('item/' + i.id)} />

const placeOptions = (places, t) => [['', t('No place')], ...places.map(p => [p.id, p.name ? `${p.code} · ${p.name}` : p.code])]

export function Receive() {
  const t = useT()
  const [run, busy] = useAction()
  const places = usePlaces()
  const suppliers = useLiveQuery(() => db.parties.where('kind').equals('supplier').sortBy('name'), [])
  const blank = { partyId: '', billNo: '', placeId: '', pay: '', lines: [] }
  const [d, setD] = useDraft('receive', blank)
  const likely = useLikely(), items = useItemMap()
  const next = (likely?.receive || []).map(id => items.get(id)).filter(i => i && !i.archived && !d.lines.some(l => l.itemId === i.id)).slice(0, 8)
  const [open, setOpen] = useState(null)
  if (!places || !suppliers) return null
  const patch = p => setD(o => ({ ...o, ...p }))
  const setLine = (key, p) => setD(o => ({ ...o, lines: o.lines.map(l => (l.key === key ? { ...l, ...p } : l)) }))
  const add = (item, qty) => {
    const same = d.lines.find(l => l.itemId === item.id && l.placeId === d.placeId)
    if (same) return setLine(same.key, { qty: same.qty + qty })
    const line = { key: crypto.randomUUID(), itemId: item.id, name: item.name, unit: item.unit, expiry: item.expiry, qty, placeId: d.placeId, exp: '', cost: item.cost }
    patch({ lines: [line, ...d.lines] })
    if (item.expiry) setOpen(line.key)
  }
  const save = opening => run(async () => {
    const undated = d.lines.find(l => l.expiry && !l.exp)
    if (undated) { setOpen(undated.key); return toast(t('Add the expiry date for {name}.', { name: undated.name }), true) }
    await receive({ ...d, pay: d.partyId ? d.pay : '', opening })
    setD(blank); toast(t('Stock received')); go('')
  })
  const line = d.lines.find(l => l.key === open)
  return (
    <>
      <ScanBox onItem={add} onPlace={p => { patch({ placeId: p.id }); toast(t('Putting items in {p}', { p: p.code })) }} />
      <div className="two">
        <Select label={t('Put items in')} value={d.placeId} onChange={v => patch({ placeId: v })} options={placeOptions(places, t)} />
        <Select label={t('Supplier')} value={d.partyId} onChange={v => patch({ partyId: v })} options={[['', t('Not given')], ...suppliers.map(s => [s.id, s.name])]} />
      </div>
      {next.length > 0 && <div className="chips" role="group" aria-label={t('Likely next')}>{next.map(i => <button type="button" key={i.id} onClick={() => add(i, 1000)}>{i.name}</button>)}</div>}
      {!d.lines.length && <Empty>{t('Scan each item as you unpack. Scanning a case barcode adds the full case.')}</Empty>}
      <ul className="rows lines">{d.lines.map(l => <li key={l.key}><div>
        <button type="button" className="name" onClick={() => setOpen(l.key)}><b>{l.name}</b><small>{places.find(p => p.id === l.placeId)?.code || t('No place')} · {l.exp ? t('Expires {d}', { d: dateText(l.exp) }) : t('No expiry date')} · {rupees(l.cost || 0)}/{l.unit}</small></button>
        <Stepper qty={l.qty} unit={l.unit} name={l.name} onChange={qty => (qty ? setLine(l.key, { qty }) : patch({ lines: d.lines.filter(x => x !== l) }))} /></div></li>)}</ul>
      {d.lines.length > 0 && <>
        <Field label={t('Supplier’s bill number')} value={d.billNo} onChange={v => patch({ billNo: v })} />
        {d.partyId && <Select label={t('Paid to the supplier')} value={d.pay || ''} onChange={v => patch({ pay: v })} options={[['', t('Don’t record it')], ['later', t('Pay later')], ['cash', t('Paid in cash')], ['upi', t('Paid by UPI')]]} />}
        <div className="dock"><button type="button" className="btn main" disabled={busy} onClick={() => save(false)}>{t('Receive items ({n})', { n: d.lines.length })}<b>{rupees(d.lines.reduce((a, l) => a + amount(l.cost || 0, l.qty), 0))}</b></button></div>
        <button type="button" className="btn" disabled={busy} onClick={() => save(true)}>{t('Save as opening stock instead')}</button>
      </>}
      {line && <LineSheet key={line.key} line={line} places={places} onClose={() => setOpen(null)} onSave={p => { setLine(line.key, p); setOpen(null) }} />}
    </>
  )
}

function LineSheet({ line, places, onClose, onSave }) {
  const t = useT()
  const [qty, setQty] = useState(String(line.qty / 1000))
  const [cost, setCost] = useState(line.cost ? plain(line.cost) : '')
  const [exp, setExp] = useState(line.exp)
  const [placeId, setPlace] = useState(line.placeId)
  return (
    <Sheet title={line.name} onClose={onClose}><form onSubmit={e => { e.preventDefault(); onSave({ qty: toQty(qty) || line.qty, cost: toPaise(cost) || 0, exp, placeId }) }}>
      <div className="two"><Field label={`${t('Quantity')} (${line.unit})`} value={qty} onChange={setQty} inputMode="decimal" /><Field label={t('Cost each (₹)')} value={cost} onChange={setCost} inputMode="decimal" hint={t('With GST')} /></div>
      <Field label={t('Expiry date')} type="date" value={exp} onChange={setExp} />
      <Select label={t('Place')} value={placeId} onChange={setPlace} options={placeOptions(places, t)} />
      <button className="btn main">{t('Done')}</button>
    </form></Sheet>
  )
}

export function Move() {
  const t = useT()
  const [run, busy] = useAction()
  const places = usePlaces()
  const [item, setItem] = useState(null)
  const [f, setF] = useState({ row: '', to: '', qty: '' })
  const rows = useLiveQuery(async () => (item ? (await db.stock.where('itemId').equals(item.id).toArray()).filter(r => r.qty > 0) : []), [item?.id])
  if (!places || !rows) return null
  if (!places.length) return <><Empty>{t('Add your shelves and back room as places first.')}</Empty><a className="btn main" href="#/places">{t('Add places')}</a></>
  const from = rows.find(r => r.k === f.row) || rows[0]
  const code = id => places.find(p => p.id === id)?.code || t('No place')
  const submit = e => {
    e.preventDefault()
    run(async () => {
      await moveStock({ itemId: item.id, from: from.placeId, exp: from.exp, to: f.to, qty: toQty(f.qty || String(from.qty / 1000)) || 0 })
      toast(t('Moved to {p}', { p: code(f.to) })); setItem(null); setF({ row: '', to: f.to, qty: '' })
    })
  }
  return (
    <>
      <ScanBox onItem={i => { setItem(i); setF(o => ({ ...o, row: '', qty: '' })) }} onPlace={p => { setF(o => ({ ...o, to: p.id })); toast(t('Moving to {p}', { p: p.code })) }} />
      {!item && <Empty>{t('Scan an item, then scan or pick where it is going.')}</Empty>}
      {item && !rows.length && <Empty>{t('No recorded stock of {name}.', { name: item.name })}</Empty>}
      {item && from && <form onSubmit={submit}><h2>{item.name}</h2>
        <Select label={t('From')} value={from.k} onChange={v => setF({ ...f, row: v, qty: '' })} options={rows.map(r => [r.k, `${code(r.placeId)} · ${qtyText(r.qty, item.unit)}${r.exp ? ' · ' + dateText(r.exp) : ''}`])} />
        <Select label={t('To')} value={f.to} onChange={v => setF({ ...f, to: v })} options={placeOptions(places, t)} />
        <Field label={`${t('Quantity')} (${item.unit})`} value={f.qty} onChange={v => setF({ ...f, qty: v })} inputMode="decimal" placeholder={String(from.qty / 1000)} hint={t('Leave empty to move all of it.')} />
        <button className="btn main" disabled={busy}>{t('Move')}</button></form>}
    </>
  )
}

export function Count() {
  const t = useT()
  const [run, busy] = useAction()
  const places = usePlaces()
  const items = useItemMap()
  const [d, setD] = useDraft('count', { placeId: null, counts: {} })
  const [review, setReview] = useState(null)
  if (!places) return null
  const start = placeId => setD({ placeId, counts: {} })
  const set = (id, qty) => setD(o => ({ ...o, counts: { ...o.counts, [id]: qty } }))
  if (d.placeId === null)
    return (
      <><h2>{t('Which place are you counting?')}</h2>
        <ul className="rows">{[...places, { id: '', code: t('No place') }].map(p => <li key={p.id}><button type="button" onClick={() => start(p.id)}><b>{p.code}</b><span>{p.name}</span></button></li>)}</ul>
        <a className="btn" href="#/places">{t('Add places')}</a></>
    )
  const code = places.find(p => p.id === d.placeId)?.code || t('No place')
  const finish = () => run(async () => { await postCount(d.placeId, d.counts); setReview(null); setD({ placeId: null, counts: {} }); toast(t('Count saved')); go('') })
  const ids = Object.keys(d.counts).reverse()
  return (
    <>
      <ScanBox onItem={(i, qty) => setD(o => ({ ...o, counts: { ...o.counts, [i.id]: (o.counts[i.id] || 0) + qty } }))} />
      <div className="bar"><h2>{t('Counting {p}', { p: code })}</h2><button type="button" className="small" onClick={() => start(null)}>{t('Start over')}</button></div>
      {!ids.length && <Empty>{t('Scan every pack you see, or scan once and type the number.')}</Empty>}
      <ul className="rows lines">{ids.map(id => <li key={id}><div><b className="name">{items.get(id)?.name}</b><Stepper qty={d.counts[id]} unit={items.get(id)?.unit} name={items.get(id)?.name} onChange={q => set(id, q)} /></div></li>)}</ul>
      {<div className="dock"><button type="button" className="btn main" onClick={async () => setReview(await countDiff(d.placeId, d.counts))}>{t('Compare with records')}</button></div>}
      {review && <Sheet title={t('Counting {p}', { p: code })} onClose={() => setReview(null)}>
        <ul className="rows">{review.map(r => { const diff = (r.found || 0) - r.expected; return (
          <li key={r.itemId}><div><b>{r.item?.name}<small>{t('Recorded {a}', { a: qtyText(r.expected, r.item?.unit) })}{r.seen && ' · ' + t('Found {b}', { b: qtyText(r.found, r.item?.unit) })}</small></b>
            {r.seen ? <span className={diff ? 'bad-text' : 'ok-text'}>{diff ? (diff > 0 ? '+' : '') + diff / 1000 : t('Matches')}</span>
              : <button type="button" className="small" onClick={async () => { const counts = { ...d.counts, [r.itemId]: 0 }; setD({ ...d, counts }); setReview(await countDiff(d.placeId, counts)) }}>{t('None left')}</button>}</div></li>) })}</ul>
        <p className="hint">{t('Items you didn’t count stay as they are, unless you mark them “None left”.')}</p>
        <button type="button" className="btn main" disabled={busy || !ids.length} onClick={finish}>{t('Save the count')}</button>
      </Sheet>}
    </>
  )
}
