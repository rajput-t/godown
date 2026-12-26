import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db.js'
import { amount, day, rupees } from '../core/num.js'
import { pct } from '../core/gst.js'
import { b2bCsv, gstReport, hsnCsv, rateCsv } from '../core/report.js'
import { download, Empty, Field, useShop, useT } from '../ui.jsx'

export function Reports() {
  const t = useT()
  const shop = useShop()
  const [month, setMonth] = useState(day().slice(0, 7))
  const d = useLiveQuery(async () => {
    const inMonth = table => table.where('day').between(month + '-01', month + '-31', true, true).toArray()
    const [bills, returns, stock, items] = await Promise.all([inMonth(db.bills), inMonth(db.returns), db.stock.toArray(), db.items.toArray()])
    const cost = new Map(items.map(i => [i.id, i.cost || 0]))
    const sold = new Map()
    for (const b of bills) for (const l of b.lines) sold.set(l.name, (sold.get(l.name) || 0) + l.net)
    return {
      bills, returns, rep: gstReport(bills, returns), value: stock.reduce((a, s) => a + amount(cost.get(s.itemId) || 0, Math.max(0, s.qty)), 0),
      top: [...sold].sort((a, b) => b[1] - a[1]).slice(0, 10), sales: bills.reduce((a, b) => a + b.total, 0) - returns.reduce((a, b) => a + b.total, 0),
    }
  }, [month])
  const save = (name, csv) => download(`${name}-${month}.csv`, csv, 'text/csv')
  return (
    <>
      <Field label={t('Month')} type="month" value={month} max={day().slice(0, 7)} onChange={v => v && setMonth(v)} />
      {d && <>
        <div className="facts"><div><span>{t('Sales')}</span><strong>{rupees(d.sales)}</strong></div><div><span>{t('Bills')}</span><strong>{d.bills.length}</strong></div><div><span>{t('Stock at cost, now')}</span><strong>{rupees(d.value)}</strong></div></div>
        {!d.bills.length && !d.returns.length && <Empty>{t('No bills in this month.')}</Empty>}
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
