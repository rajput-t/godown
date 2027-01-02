import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, getKv, isLinked } from '../db.js'
import { likelyFirst, nextItems } from '../core/likely.js'
import { Partial, useLikely, useLook } from '../look.jsx'
import { look } from '../sync.js'
import { makeBill, priceCart, returnBill, returnedSoFar } from '../ops.js'
import { addDays, amount, day, plain, qtyText, rupees, toPaise, toQty } from '../core/num.js'
import { pct } from '../core/gst.js'
import { STATES } from '../core/codes.js'
import { Choice, dateText, Empty, Field, go, Select, Sheet, Stepper, timeText, toast, useAction, useDraft, useMe, useShop, useT, waLink } from '../ui.jsx'
import { ScanBox } from '../scan.jsx'
import { PartySheet } from './people.jsx'
import { Qr } from './qr.jsx'

const EMPTY = { lines: [], discount: 0, partyId: '' }
const MODES = t => [['cash', t('Cash')], ['upi', 'UPI'], ['card', t('Card')], ['credit', t('Credit')]]

export function Bill() {
  const t = useT()
  const shop = useShop()
  const me = useMe()
  const [cart, setCart] = useDraft('cart', EMPTY)
  const quick = useQuick(cart.lines)
  const [held, setHeld] = useDraft('held', [])
  const [edit, setEdit] = useState(null)
  const [paying, setPaying] = useState(false)
  const party = useLiveQuery(async () => (cart.partyId ? await db.parties.get(cart.partyId) : null) ?? null, [cart.partyId])
  useLook('party', { id: cart.partyId }, !!cart.partyId && party === null) // an unfinished bill from another day
  const setLine = (id, p) => setCart(c => ({ ...c, lines: c.lines.map(l => (l.itemId === id ? { ...l, ...p } : l)) }))
  const drop = id => setCart(c => ({ ...c, lines: c.lines.filter(l => l.itemId !== id) }))
  const add = (item, qty) => {
    setCart(c => c.lines.some(l => l.itemId === item.id)
      ? { ...c, lines: c.lines.map(l => (l.itemId === item.id ? { ...l, qty: l.qty + qty } : l)) }
      : { ...c, lines: [{ itemId: item.id, name: item.name, unit: item.unit, hsn: item.hsn, rate: item.rate, mrp: item.mrp, price: item.price, qty }, ...c.lines] })
    if (item.unit !== 'pc') setEdit(item.id)
  }
  const sums = priceCart(cart, shop, party)
  const line = cart.lines.find(l => l.itemId === edit)
  return (
    <>
      {held.length > 0 && <div className="chips">{held.map((h, i) => <button type="button" key={i} onClick={() => { setHeld([...held.filter(x => x !== h), ...(cart.lines.length ? [cart] : [])]); setCart(h) }}>
        {t('Held, items: {n}', { n: h.lines.length })}, {h.lines[0].name}</button>)}</div>}
      <ScanBox onItem={add} />
      {quick?.length > 0 && <div className="chips" role="group" aria-label={t('Likely next')}>{quick.map(i => <button type="button" key={i.id} onClick={() => add(i, 1000)}>{i.name}</button>)}</div>}
      {!cart.lines.length && <Empty>{t('Scan the first item. Tap a line to change its weight or price.')}</Empty>}
      <ul className="rows lines">{cart.lines.map(l => <li key={l.itemId}><div>
        <button type="button" className="name" onClick={() => setEdit(l.itemId)}><b>{l.name}</b><small>{rupees(l.price)}/{l.unit} · <strong>{rupees(amount(l.price, l.qty))}</strong></small></button>
        <Stepper qty={l.qty} unit={l.unit} name={l.name} onChange={qty => (qty ? setLine(l.itemId, { qty }) : drop(l.itemId))} /></div></li>)}</ul>
      {cart.lines.length > 0 && <>
        <div className="two"><button type="button" className="btn" onClick={() => { setHeld([...held, cart]); setCart(EMPTY) }}>{t('Hold this bill')}</button>
          <button type="button" disabled={!me.can('discount')} className="btn" onClick={() => setPaying('discount')}>{t('Discount')}{cart.discount > 0 && ' ' + rupees(cart.discount)}</button></div>
        <div className="dock"><button type="button" className="btn main" onClick={() => setPaying('pay')}>{t('Take payment')}<b>{rupees(sums.total)}</b></button></div>
      </>}
      {line && <EditLine key={edit} line={line} onClose={() => setEdit(null)} onDrop={() => { drop(edit); setEdit(null) }} onSave={p => { setLine(edit, p); setEdit(null) }} />}
      {paying === 'discount' && <DiscountSheet cart={cart} onClose={() => setPaying(false)} onSave={discount => { setCart(c => ({ ...c, discount })); setPaying(false) }} />}
      {paying === 'pay' && <PaySheet cart={cart} setCart={setCart} sums={sums} party={party} onClose={() => setPaying(false)} onDone={b => { setCart(EMPTY); go('view/' + b.id) }} />}
    </>
  )
}

/**
 * Buttons for what probably comes next. With a server, its guesses are used. A phone working alone offers
 * the loose goods it sold most in the last month, as they can't be scanned off the packet.
 */
const useQuick = lines => useLiveQuery(async () => {
  const likely = isLinked() && await getKv('likely')
  if (likely?.sell) {
    const on = lines.map(l => l.itemId), all = new Map((await db.items.toArray()).map(i => [i.id, i]))
    const ids = nextItems(likely, on, { hour: new Date().getHours(), most: 12, loose: id => !!all.get(id)?.codes[0]?.startsWith('I:') })
    return ids.map(id => all.get(id)).filter(i => i && !i.archived).slice(0, 8)
  }
  const n = new Map()
  for (const b of await db.bills.where('day').aboveOrEqual(addDays(day(), -30)).reverse().limit(300).toArray()) for (const l of b.lines) n.set(l.itemId, (n.get(l.itemId) || 0) + 1)
  const items = (await db.items.bulkGet([...n.keys()])).filter(i => i && !i.archived && i.codes[0]?.startsWith('I:'))
  return items.sort((a, b) => n.get(b.id) - n.get(a.id)).slice(0, 8)
}, [lines.map(l => l.itemId).join()])

function EditLine({ line, onClose, onSave, onDrop }) {
  const t = useT()
  const fixed = !useMe().can('discount')
  const [qty, setQty] = useState(line.unit === 'pc' ? String(line.qty / 1000) : '')
  const [worth, setWorth] = useState('')
  const [price, setPrice] = useState(plain(line.price))
  const p = toPaise(price) || 0
  const q = toPaise(worth) > 0 && p ? Math.round((toPaise(worth) * 1000) / p) : qty ? toQty(qty) : line.qty
  const over = line.mrp && p > line.mrp
  return (
    <Sheet title={line.name} onClose={onClose}><form onSubmit={e => { e.preventDefault(); if (q > 0 && p && !over) onSave({ qty: q, price: p }) }}>
      <div className="two"><Field label={`${t('Quantity')} (${line.unit})`} value={qty} placeholder={String(line.qty / 1000)} onChange={v => { setQty(v); setWorth('') }} inputMode="decimal" autoFocus />
        {line.unit !== 'pc' && <Field label={t('Or worth (₹)')} value={worth} onChange={setWorth} inputMode="decimal" />}</div>
      <Field label={t('Price per {u} (₹)', { u: line.unit })} value={price} onChange={setPrice} disabled={fixed} inputMode="decimal" hint={over ? t('Can’t be above the MRP of {m}.', { m: rupees(line.mrp) }) : ''} />
      <p className="sum"><span>{q > 0 ? qtyText(q, line.unit) : '–'}</span><strong>{rupees(q > 0 ? amount(p, q) : 0)}</strong></p>
      <button className="btn main" disabled={!(q > 0) || !p || !!over}>{t('Done')}</button><button type="button" className="btn" onClick={onDrop}>{t('Remove from bill')}</button>
    </form></Sheet>
  )
}

function DiscountSheet({ cart, onClose, onSave }) {
  const t = useT()
  const [v, setV] = useState(cart.discount ? plain(cart.discount) : '')
  return <Sheet title={t('Discount')} onClose={onClose}><form onSubmit={e => { e.preventDefault(); onSave(Math.max(0, toPaise(v) || 0)) }}>
    <Field label={t('Amount off the whole bill (₹)')} value={v} onChange={setV} inputMode="decimal" autoFocus /><button className="btn main">{t('Done')}</button></form></Sheet>
}

function PaySheet({ cart, setCart, sums, party, onClose, onDone }) {
  const t = useT()
  const shop = useShop()
  const [run, busy] = useAction()
  const [mode, setMode] = useState('cash')
  const [given, setGiven] = useState('')
  const [adding, setAdding] = useState(false)
  const likely = useLikely()
  const people = likelyFirst(useLiveQuery(() => db.parties.where('kind').equals('customer').sortBy('name'), []) || [], likely?.parties)
  const g = toPaise(given) || 0
  const pick = id => setCart(c => ({ ...c, partyId: id }))
  const upi = `upi://pay?pa=${encodeURIComponent(shop.upi)}&pn=${encodeURIComponent(shop.name)}&am=${plain(sums.total)}&cu=INR`
  return (
    <Sheet title={t('Take payment')} onClose={onClose}>
      <p className="total">{rupees(sums.total)}</p>
      {shop.regime === 'regular' && <p className="hint">{t('Includes GST of {x}', { x: rupees(sums.cgst + sums.sgst + sums.igst) })}{sums.igst > 0 && ' (IGST)'}</p>}
      <Choice label={t('Paid by')} value={mode} onChange={m => { setMode(m); setGiven('') }} options={MODES(t)} />
      {mode === 'cash' && <><Field label={t('Cash given (₹)')} value={given} onChange={setGiven} inputMode="decimal" />{g > sums.total && <p className="sum"><span>{t('Change to give')}</span><strong>{rupees(g - sums.total)}</strong></p>}</>}
      {mode === 'upi' && (shop.upi ? <div className="upi"><Qr text={upi} /><p className="hint">{t('Check that the money has arrived before you finish. The app can’t see your bank.')}</p></div> : <p className="hint">{t('Add your UPI ID in Shop settings to show a payment QR here.')}</p>)}
      {mode === 'credit' && <Field label={t('Paid now, in cash (₹)')} value={given} onChange={setGiven} inputMode="decimal" hint={t('{x} goes on the account', { x: rupees(Math.max(0, sums.total - g)) })} />}
      <Select label={t('Customer')} value={cart.partyId} onChange={pick} options={[['', t('Walk-in')], ...people.map(p => [p.id, p.phone ? `${p.name} (${p.phone})` : p.name])]} />
      {isLinked() && <FindCustomer onPick={pick} />}
      <button type="button" className="btn" onClick={() => setAdding(true)}>{t('Add a customer')}</button>
      <button type="button" className="btn main" disabled={busy || party === undefined} onClick={() => run(async () => onDone(await makeBill(cart, { mode, received: g })))}>{t('Finish bill')}</button>
      {adding && <PartySheet start={{ kind: 'customer' }} onClose={() => setAdding(false)} onSaved={p => { pick(p.id); setAdding(false) }} />}
    </Sheet>
  )
}

/** The phone holds the customers who are likely today. Anyone else is found by name or number. */
function FindCustomer({ onPick }) {
  const t = useT()
  const [run, busy] = useAction()
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  const find = e => { e.preventDefault(); run(async () => setFound((await look('parties', { who: 'customer', q })).parties)) }
  const take = p => run(async () => { await look('party', { id: p.id }); onPick(p.id); setFound(null); setQ('') })
  return (
    <form onSubmit={find}>
      <Field label={t('Someone not in the list')} hint={t('At least 3 letters of the name, or digits of the number.')} value={q} onChange={v => { setQ(v); setFound(null) }} enterKeyHint="search" />
      {q.trim().length > 2 && !found && <button className="btn" disabled={busy}>{t('Find')}</button>}
      {found && <ul className="rows found">{found.map(p => <li key={p.id}><button type="button" disabled={busy} onClick={() => take(p)}><b>{p.name}</b><span>{p.phone}</span></button></li>)}{!found.length && <li><div>{t('Nothing matches.')}</div></li>}</ul>}
    </form>
  )
}

export function Bills() {
  const t = useT()
  const me = useMe()
  // A cashier sees their own bills. Returns and money need everyone's.
  const all = me.can('return', 'money')
  const [d, setD] = useState(day())
  const here = useLiveQuery(async () => [...(await db.bills.where('day').equals(d).toArray()), ...(await db.returns.where('day').equals(d).toArray())].filter(b => all || b.by === me.id), [d, all, me.id])
  const more = useLook('day', { day: d })
  const list = here && [...new Map([...(more.data ? [...more.data.bills, ...more.data.returns] : []), ...here].map(b => [b.id, b])).values()].sort((a, b) => b.at - a.at)
  return (
    <><Field label={t('Day')} type="date" value={d} max={day()} onChange={v => v && setD(v)} />
      <Partial of={more} />
      {list && !list.length && !more.error && <Empty>{t(more.busy ? 'Looking…' : 'No bills on this day.')}</Empty>}
      <ul className="rows">{list?.map(b => <li key={b.id}><a href={'#/view/' + b.id}><b>{b.no}<small>{timeText(b.at)} · {b.party?.name || t('Walk-in')} · {MODES(t).find(m => m[0] === b.mode)?.[1]}</small></b><span>{b.billId && '−'}{rupees(b.total)}</span></a></li>)}</ul></>
  )
}

const billText = (b, t) => [
  `*${b.shop.name || 'Godown'}*`, `${b.title} ${b.no}, ${dateText(b.day)}`, b.shop.gstin ? `GSTIN ${b.shop.gstin}` : false, '',
  ...b.lines.map(l => `${l.name}: ${qtyText(l.qty, l.unit)} = ${rupees(l.gross)}`), '',
  b.discount > 0 && `${t('Discount')}: ${rupees(b.discount)}`, `*${t('Total')}: ${rupees(b.total)}*`,
  b.cgst + b.igst > 0 && t('Includes GST of {x}', { x: rupees(b.cgst + b.sgst + b.igst) }),
  !b.billId && b.paidNow < b.total && `${t('Still to pay')}: ${rupees(b.total - b.paidNow)}`,
].filter(x => typeof x === 'string').join('\n')

export function BillView({ arg }) {
  const t = useT()
  const b = useLiveQuery(async () => (await db.bills.get(arg)) || (await db.returns.get(arg)), [arg])
  const notes = useLiveQuery(() => db.returns.where('billId').equals(arg).toArray(), [arg])
  const [returning, setReturning] = useState(false)
  const me = useMe()
  const more = useLook('bill', { id: arg }) // also brings returns made on other phones
  const by = useLiveQuery(async () => (b?.by ? (await db.users.get(b.by))?.name : ''), [b?.by])
  if (!b) return more.linked ? <><Partial of={more} />{!more.error && <Empty>{t(more.busy ? 'Looking…' : 'That bill wasn’t found.')}</Empty>}</> : null
  return (
    <>
      <Paper b={b} />
      {by && <p className="hint noprint">{t('Made by {name}', { name: by })}</p>}
      <div className="two noprint"><button type="button" className="btn" onClick={() => print()}>{t('Print')}</button><a className="btn" href={waLink(b.party?.phone, billText(b, t))} target="_blank" rel="noreferrer">WhatsApp</a></div>
      {!b.billId && <div className="noprint">{me.can('bill') && <a className="btn main" href="#/bill">{t('Next bill')}</a>}{me.can('return') && <button type="button" className="btn" onClick={() => setReturning(true)}>{t('Return items')}</button>}</div>}
      {notes?.map(n => <a className="notice noprint" key={n.id} href={'#/view/' + n.id}><b>{t('Credit Note')} {n.no}</b><span>{rupees(n.total)}</span></a>)}
      {returning && <ReturnSheet bill={b} onClose={() => setReturning(false)} />}
    </>
  )
}

// The printed bill stays in English, which is what tax papers and small printers handle best.
function Paper({ b }) {
  const taxed = b.regime === 'regular'
  const byRate = new Map()
  for (const l of b.lines) { const r = byRate.get(l.rate) || byRate.set(l.rate, { taxable: 0, cgst: 0, sgst: 0, igst: 0 }).get(l.rate); for (const k in r) r[k] += l[k] }
  return (
    <article className="paper" lang="en">
      <h2>{b.shop.name || 'Godown'}</h2>
      <p>{b.shop.address}</p>{b.shop.phone && <p>Ph {b.shop.phone}</p>}{b.shop.gstin && <p>GSTIN {b.shop.gstin}</p>}
      <h3>{b.title}</h3>
      {b.regime === 'composition' && <p>Composition taxable person, not eligible to collect tax on supplies</p>}
      <p className="lr"><span>{b.no}</span><span>{dateText(b.day)} {timeText(b.at)}</span></p>
      {b.billId && <p className="l">Against bill {b.billNo} of {dateText(b.billDay)}</p>}
      {b.party && <p className="l">To {b.party.name}{b.party.address && ', ' + b.party.address}{b.party.gstin && <><br />GSTIN {b.party.gstin}</>}</p>}
      {taxed && b.supplyState && <p className="l">Place of supply: {b.supplyState} {STATES[b.supplyState]}</p>}
      <table><thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead>
        <tbody>{b.lines.map((l, i) => <tr key={i}><td>{l.name}{taxed && <small>{l.hsn && `HSN ${l.hsn} · `}GST {pct(l.rate)}</small>}</td><td>{qtyText(l.qty, l.unit)}</td><td>{plain(l.price)}</td><td>{plain(l.gross)}</td></tr>)}</tbody></table>
      {b.discount > 0 && <p className="lr"><span>Discount</span><span>-{plain(b.discount)}</span></p>}
      {b.roundOff !== 0 && <p className="lr"><span>Round off</span><span>{plain(b.roundOff)}</span></p>}
      <p className="lr grand"><span>{b.billId ? 'Refund' : 'Total'}</span><span>{rupees(b.total)}</span></p>
      {!b.billId && b.paidNow < b.total && <><p className="lr"><span>Paid</span><span>{plain(b.paidNow)}</span></p><p className="lr"><span>On account</span><span>{plain(b.total - b.paidNow)}</span></p></>}
      {taxed && <table className="tax"><thead><tr><th>GST</th><th>Taxable</th>{b.interstate ? <th>IGST</th> : <><th>CGST</th><th>SGST</th></>}</tr></thead>
        <tbody>{[...byRate].map(([r, x]) => <tr key={r}><td>{pct(r)}</td><td>{plain(x.taxable)}</td>{b.interstate ? <td>{plain(x.igst)}</td> : <><td>{plain(x.cgst)}</td><td>{plain(x.sgst)}</td></>}</tr>)}</tbody></table>}
      {taxed && <p>Prices include GST</p>}
      {b.party?.gstin && <p className="sign">Authorised signatory</p>}
      {!b.billId && <p>Thank you</p>}
    </article>
  )
}

function ReturnSheet({ bill, onClose }) {
  const t = useT()
  const [run, busy] = useAction()
  const [q, setQ] = useState(bill.lines.map(() => 0))
  const [refund, setRefund] = useState(bill.mode === 'credit' ? 'credit' : 'cash')
  const [restock, setRestock] = useState('yes')
  const before = useLiveQuery(() => returnedSoFar(bill), [bill.id])
  if (!before) return null
  return (
    <Sheet title={t('Return items')} onClose={onClose}>
      <ul className="rows lines">{bill.lines.map((l, i) => { const left = l.qty - before[i]; return <li key={i}><div><b className="name">{l.name}<small>{t('{q} left', { q: qtyText(left, l.unit) })}</small></b>
        {left > 0 && <Stepper qty={q[i]} unit={l.unit} name={l.name} onChange={v => setQ(q.map((x, j) => (j === i ? Math.min(v, left) : x)))} />}</div></li> })}</ul>
      <p className="label">{t('Refund by')}</p>
      <Choice label={t('Refund by')} value={refund} onChange={setRefund} options={MODES(t).filter(m => m[0] !== 'card' && (m[0] !== 'credit' || bill.partyId))} />
      <p className="label">{t('Put back in stock?')}</p>
      <Choice label={t('Put back in stock?')} value={restock} onChange={setRestock} options={[['yes', t('Yes')], ['no', t('No, damaged')]]} />
      <button type="button" className="btn main" disabled={busy} onClick={() => run(async () => { const n = await returnBill(bill.id, q, { refund, restock: restock === 'yes' }); onClose(); go('view/' + n.id) })}>{t('Make credit note')}</button>
    </Sheet>
  )
}
