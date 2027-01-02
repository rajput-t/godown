import { useState } from 'react'
import { Offline } from '../server.js'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db.js'
import { Partial, useLook } from '../look.jsx'
import { amount, day, rupees } from '../core/num.js'
import { pct } from '../core/gst.js'
import { b2bCsv, gstReport, profit, hsnCsv, rateCsv } from '../core/report.js'
import { download, Empty, Field, useShop, useT } from '../ui.jsx'

const OFFLINE = new Offline().key

export function Reports() {
  const t = useT()
  const shop = useShop()
  const [month, setMonth] = useState(day().slice(0, 7))
  const more = useLook('month', { month }) // every phone's sales
  const d = useLiveQuery(async () => {
    if (more.linked && !more.data) return null
    const inMonth = table => more.data?.[table.name] || table.where('day').between(month + '-01', month + '-31', true, true).toArray()
    const [bills, returns, stock, items, cash, people] = await Promise.all([inMonth(db.bills), inMonth(db.returns), db.stock.toArray(), db.items.toArray(), inMonth(db.cash), db.users.toArray()])
    const cost = new Map(items.map(i => [i.id, i.cost || 0]))
    const sold = new Map()
    for (const b of bills) for (const l of b.lines) sold.set(l.name, (sold.get(l.name) || 0) + l.net)
    const team = new Map()
    for (const b of bills) team.set(b.by || '', (team.get(b.by || '') || 0) + b.total)
    return {
      made: profit(bills, returns), spent: -cash.filter(c => c.kind === 'expense').reduce((a, c) => a + c.amount, 0),
      team: people.length ? [...team].map(([id, v]) => [people.find(p => p.id === id)?.name || t('No account'), v]).sort((a, b) => b[1] - a[1]) : [],
      bills, returns, rep: gstReport(bills, returns), value: stock.reduce((a, s) => a + amount(cost.get(s.itemId) || 0, Math.max(0, s.qty)), 0),
      top: [...sold].sort((a, b) => b[1] - a[1]).slice(0, 10), sales: bills.reduce((a, b) => a + b.total, 0) - returns.reduce((a, b) => a + b.total, 0),
    }
  }, [month, t, more.data, more.linked])
  const save = (name, csv) => download(`${name}-${month}.csv`, csv, 'text/csv')
  return (
    <>
      <Field label={t('Month')} type="month" value={month} max={day().slice(0, 7)} onChange={v => v && setMonth(v)} />
      <Partial of={more.error?.key === OFFLINE ? { error: null } : more} />
      {more.error?.key === OFFLINE && <Empty>{t('Reports need the shop’s server, because no phone holds every sale.')}</Empty>}
      {more.busy && <Empty>{t('Looking…')}</Empty>}
      {d && <>
        <div className="facts"><div><span>{t('Sales')}</span><strong>{rupees(d.sales)}</strong></div><div><span>{t('Bills')}</span><strong>{d.bills.length}</strong></div><div><span>{t('Stock at cost, now')}</span><strong>{rupees(d.value)}</strong></div></div>
        {!d.bills.length && !d.returns.length && <Empty>{t('No bills in this month.')}</Empty>}
        {(d.bills.length > 0 || d.spent > 0) && <><h2>{t('Profit, roughly')}</h2>
          <div className="facts"><div><span>{t('From sales')}</span><strong>{rupees(d.made.profit)}</strong></div><div><span>{t('Expenses')}</span><strong>{rupees(d.spent)}</strong></div><div><span>{t('Left over')}</span><strong className={d.made.profit < d.spent ? 'bad-text' : ''}>{rupees(d.made.profit - d.spent)}</strong></div></div>
          <p className="hint">{t('Sales less the cost of the goods. Write-offs aren’t counted.')}{d.made.noCost.length > 0 && ' ' + t('Too high, because these have no cost: {x}', { x: d.made.noCost.slice(0, 5).join(', ') })}</p></>}
        {d.team.length > 0 && <><h2>{t('Billed by')}</h2><ul className="rows">{d.team.map(([n, v]) => <li key={n}><div><b>{n}</b><span>{rupees(v)}</span></div></li>)}</ul></>}
        {d.top.length > 0 && <><h2>{t('Best sellers')}</h2><ul className="rows">{d.top.map(([n, v]) => <li key={n}><div><b>{n}</b><span>{rupees(v)}</span></div></li>)}</ul></>}
        {shop.regime === 'regular' && d.rep.rates.length > 0 && <>
          <h2>{t('GST, after returns')}</h2>
          <div className="scroll"><table className="figures"><thead><tr><th>{t('Type')}</th><th>{t('Rate')}</th><th>{t('Taxable')}</th><th>CGST</th><th>SGST</th><th>IGST</th></tr></thead>
            <tbody>{d.rep.rates.map(r => <tr key={r.type + r.rate}><td>{r.type}</td><td>{pct(r.rate)}</td>{['taxable', 'cgst', 'sgst', 'igst'].map(k => <td key={k}>{rupees(r[k])}</td>)}</tr>)}</tbody></table></div>
          {d.rep.missingHsn.length > 0 && <p className="notice warn">{t('No HSN code: {x}', { x: d.rep.missingHsn.slice(0, 5).join(', ') })}</p>}
          <button type="button" className="btn" onClick={() => save('gst-by-rate', rateCsv(d.rep))}>{t('Download totals by rate')}</button>
          <button type="button" className="btn" onClick={() => save('gst-hsn', hsnCsv(d.rep))}>{t('Download HSN summary')}</button>
          <button type="button" className="btn" onClick={() => save('gst-b2b', b2bCsv(d.rep))}>{t('Download bills to businesses')}</button>
          <p className="hint">{t('These help with GSTR-1. Have an accountant check them before filing.')}</p>
        </>}
      </>}
    </>
  )
}
