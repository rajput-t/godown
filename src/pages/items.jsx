import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db.js'
import { itemsNow } from '../core/likely.js'
import { Partial, useLikely, useLook } from '../look.jsx'
import { archiveItem, saveItem, writeOff } from '../ops.js'
import { plain, qtyText, rupees, toPaise, toQty } from '../core/num.js'
import { pct, RATES } from '../core/gst.js'
import { Choice, dateText, Empty, Field, go, matches, Select, Sheet, timeText, toast, unitOptions, useAction, useItems, useMe, usePlaces, useShop, useT } from '../ui.jsx'

export function ItemSheet({ start = {}, onClose, onSaved }) {
  const t = useT()
  const shop = useShop()
  const [run, busy] = useAction()
  const [f, setF] = useState(() => ({
    name: start.name || '', local: start.local || '', category: start.category || '', unit: start.unit || 'pc',
    price: start.price ? plain(start.price) : '', mrp: start.mrp ? plain(start.mrp) : '', cost: start.cost ? plain(start.cost) : '',
    rate: String(start.rate ?? (shop.regime === 'regular' ? '' : 0)), hsn: start.hsn || '', reorder: start.reorder ? start.reorder / 1000 : '',
    barcodes: (start.barcodes || []).join(' '), expiry: start.expiry ? 'yes' : 'no',
    caseQty: start.packs?.[0] ? start.packs[0].qty / 1000 : '', caseCode: start.packs?.[0]?.code || '',
  }))
  const set = k => v => setF(o => ({ ...o, [k]: v }))
  const submit = e => {
    e.preventDefault()
    run(async () => {
      const item = await saveItem({
        ...start, name: f.name, local: f.local.trim(), category: f.category.trim(), unit: f.unit, price: toPaise(f.price) || 0, mrp: toPaise(f.mrp) || 0, cost: toPaise(f.cost) || 0,
        rate: Number(f.rate) || 0, hsn: f.hsn.trim(), reorder: toQty(f.reorder) || 0, barcodes: f.barcodes.split(/[\s,]+/), expiry: f.expiry === 'yes',
        packs: toQty(f.caseQty) > 0 ? [{ name: 'Case', qty: toQty(f.caseQty), code: f.caseCode }] : [],
      })
      toast(t('Saved {name}', { name: item.name }))
      onSaved(item)
    })
  }
  const money = { inputMode: 'decimal', placeholder: '0.00' }
  return (
    <Sheet title={t(start.id ? 'Change item' : 'New item')} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label={t('Name')} value={f.name} onChange={set('name')} required autoFocus={!start.name} />
        <div className="two"><Field label={t('Selling price (₹)')} value={f.price} onChange={set('price')} required {...money} /><Field label={t('MRP (₹)')} value={f.mrp} onChange={set('mrp')} {...money} /></div>
        <div className="two">
          <Select label={t('Sold by')} value={f.unit} onChange={set('unit')} options={unitOptions.map(([u]) => [u, t({ pc: 'Piece', kg: 'Kilogram', l: 'Litre', m: 'Metre' }[u])])} />
          <Field label={t('Warn me at')} hint={t('Low-stock level')} value={f.reorder} onChange={set('reorder')} inputMode="decimal" placeholder="0" />
        </div>
        <Field label={t('Barcode')} hint={t('Leave empty for loose goods. The app makes a code you can print.')} value={f.barcodes} onChange={set('barcodes')} autoCapitalize="off" />
        {shop.regime === 'regular' && <div className="two">
          <Field label={t('GST rate')}>{id => <select id={id} value={f.rate} required onChange={e => set('rate')(e.target.value)}><option value="" disabled>{t('Choose')}</option>{RATES.map(r => <option key={r} value={r}>{pct(r)}</option>)}</select>}</Field>
          <Field label={t('HSN code')} value={f.hsn} onChange={set('hsn')} inputMode="numeric" />
        </div>}
        <details open={!!start.id}><summary>{t('More details')}</summary>
          <Field label={t('Name in your language')} value={f.local} onChange={set('local')} hint={t('Search finds this too.')} />
          <div className="two"><Field label={t('Cost (₹)')} value={f.cost} onChange={set('cost')} {...money} /><Field label={t('Group')} value={f.category} onChange={set('category')} /></div>
          <div className="two"><Field label={t('In one case')} value={f.caseQty} onChange={set('caseQty')} inputMode="decimal" /><Field label={t('Case barcode')} value={f.caseCode} onChange={set('caseCode')} inputMode="numeric" /></div>
          <p className="label">{t('Ask for an expiry date when receiving')}</p>
          <Choice label={t('Ask for an expiry date when receiving')} value={f.expiry} onChange={set('expiry')} options={[['yes', t('Yes')], ['no', t('No')]]} />
        </details>
        <button className="btn main" disabled={busy}>{t('Save item')}</button>
      </form>
    </Sheet>
  )
}

export function Items() {
  const t = useT()
  const items = useItems()
  const me = useMe()
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [limit, setLimit] = useState(100)
  const totals = useLiveQuery(async () => { const m = new Map(); await db.stock.each(s => m.set(s.itemId, (m.get(s.itemId) || 0) + s.qty)); return m }, [])
  const likely = useLikely()
  const [all, setAll] = useState(false)
  if (!items || !totals || likely === undefined) return null
  // In a long list, start with what is likely to be wanted now.
  const now = items.length > 50 && !q.trim() && !all ? itemsNow(likely, new Date().getHours()).map(id => items.find(i => i.id === id)).filter(Boolean) : []
  const short = now.length >= 8
  const list = short ? now : items.filter(i => matches(i, q))
  return (
    <>
      <div className="search"><input value={q} onChange={e => setQ(e.target.value)} placeholder={t('Name or barcode')} aria-label={t('Name or barcode')} /></div>
      {me.can('items') && <button type="button" className="btn" onClick={() => setAdding(true)}>{t('Add an item')}</button>}
      {short && <h2>{t('Likely now')}</h2>}
      {!list.length && <Empty>{t(items.length ? 'Nothing matches.' : 'No items yet.')}</Empty>}
      <ul className="rows">{list.slice(0, limit).map(i => { const n = totals.get(i.id) || 0; return (
        <li key={i.id}><a href={'#/item/' + i.id}><b>{i.name}<small>{i.local || i.category}</small></b>
          <span>{rupees(i.price)}<small className={n < 0 ? 'bad-text' : n <= i.reorder && i.reorder ? 'warn-text' : ''}>{qtyText(n, i.unit)}</small></span></a></li>) })}</ul>
      {short && <button type="button" className="btn" onClick={() => setAll(true)}>{t('Show all {n} items', { n: items.length })}</button>}
      {list.length > limit && <button type="button" className="btn" onClick={() => setLimit(limit + 200)}>{t('Show more')}</button>}
      {adding && <ItemSheet onClose={() => setAdding(false)} onSaved={i => { setAdding(false); go('item/' + i.id) }} />}
    </>
  )
}

const KINDS = { opening: 'Opening stock', receive: 'Received', sale: 'Sold', return: 'Returned', shift: 'Moved', count: 'Count correction', waste: 'Written off', settle: 'Matched to earlier sale' }

export function ItemPage({ arg }) {
  const t = useT()
  const shop = useShop()
  const me = useMe()
  const item = useLiveQuery(() => db.items.get(arg), [arg])
  const stock = useLiveQuery(() => db.stock.where('itemId').equals(arg).toArray(), [arg])
  const here = useLiveQuery(async () => (await db.moves.where('itemId').equals(arg).sortBy('at')).reverse().slice(0, 30), [arg])
  const history = me.can('stock', 'items', 'money')
  const more = useLook('item', { id: arg }, history)
  const places = new Map(usePlaces()?.map(p => [p.id, p.code]))
  const [editing, setEditing] = useState(false)
  const [waste, setWaste] = useState(null)
  const [run] = useAction()
  if (!item || !stock || !here) return null
  const moves = [...new Map([...(more.data?.moves || []), ...here].map(m => [m.id, m])).values()].sort((a, b) => b.at - a.at).slice(0, 30)
  const total = stock.reduce((a, s) => a + s.qty, 0)
  const where = id => places.get(id) || t('No place')
  const archive = () => run(async () => { await archiveItem(item.id, !item.archived); if (!item.archived) go('items') })
  return (
    <>
      <section className="itemhead"><h2>{item.name}</h2>{item.local && <p>{item.local}</p>}
        <div className="facts"><div><span>{t('In stock')}</span><strong className={total < 0 ? 'bad-text' : ''}>{qtyText(total, item.unit)}</strong></div>
          <div><span>{t('Price')}</span><strong>{rupees(item.price)}</strong></div>{item.mrp > 0 && <div><span>{t('MRP')}</span><strong>{rupees(item.mrp)}</strong></div>}</div>
        <p className="hint">{shop.regime === 'regular' && `GST ${pct(item.rate)} · HSN ${item.hsn || t('missing')} · `}{item.codes.join(', ')}</p>
      </section>
      {me.can('items') && <div className="two"><button type="button" className="btn" onClick={() => setEditing(true)}>{t('Change item')}</button><button type="button" className="btn" onClick={archive}>{t(item.archived ? 'Bring back' : 'Stop selling')}</button></div>}
      <h2>{t('Where it is')}</h2>
      {!stock.length && <Empty>{t('None in stock.')}</Empty>}
      <ul className="rows">{stock.map(s => <li key={s.k}><div><b>{where(s.placeId)}{s.exp && <small>{t('Expires {d}', { d: dateText(s.exp) })}</small>}</b>
        <span className={s.qty < 0 ? 'bad-text' : ''}>{qtyText(s.qty, item.unit)}</span>{s.qty > 0 && me.can('stock') && <button type="button" className="small" onClick={() => setWaste(s)}>{t('Write off')}</button>}</div></li>)}</ul>
      {history && <h2>{t('History')}</h2>}
      <Partial of={more} />
      {history && <ul className="rows">{moves.map(m => <li key={m.id}><div><b>{t(KINDS[m.type])}{m.reason && ` (${t(m.reason)})`}<small>{new Date(m.at).toLocaleDateString('en-IN')} {timeText(m.at)} · {where(m.placeId)}</small></b><span>{m.qty > 0 && '+'}{qtyText(m.qty, item.unit)}</span></div></li>)}</ul>}
      {editing && <ItemSheet start={item} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
      {waste && <WasteSheet row={waste} item={item} onClose={() => setWaste(null)} />}
    </>
  )
}

function WasteSheet({ row, item, onClose }) {
  const t = useT()
  const [run, busy] = useAction()
  const [qty, setQty] = useState(String(row.qty / 1000))
  const [reason, setReason] = useState('Expired')
  const submit = e => { e.preventDefault(); run(async () => { await writeOff({ ...row, qty: toQty(qty) || 0, reason }); toast(t('Written off')); onClose() }) }
  return (
    <Sheet title={t('Write off {name}', { name: item.name })} onClose={onClose}><form onSubmit={submit}>
      <Field label={`${t('Quantity')} (${item.unit})`} value={qty} onChange={setQty} inputMode="decimal" />
      <Choice label={t('Reason')} value={reason} onChange={setReason} options={['Expired', 'Damaged', 'Lost', 'Own use'].map(r => [r, t(r)])} />
      <button className="btn main" disabled={busy}>{t('Write off')}</button>
    </form></Sheet>
  )
}
