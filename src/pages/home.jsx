import { useLiveQuery } from 'dexie-react-hooks'
import { db, getKv } from '../db.js'
import { mayOpen } from '../App.jsx'
import { SyncNotice } from './phones.jsx'
import { addDays, day, qtyText, rupees } from '../core/num.js'
import { dateText, Empty, Icon, useMe, usePlaces, useShop, useT, waLink } from '../ui.jsx'

/** What is running low, expiring, or sold without being recorded as received. */
export function useAlerts() {
  const { expiryDays } = useShop()
  return useLiveQuery(async () => {
    const [items, stock] = await Promise.all([db.items.toArray(), db.stock.toArray()])
    const byId = new Map(items.map(i => [i.id, i])), total = new Map()
    for (const s of stock) total.set(s.itemId, (total.get(s.itemId) || 0) + s.qty)
    const today = day(), limit = addDays(today, expiryDays)
    return {
      low: items.filter(i => !i.archived && i.reorder > 0 && (total.get(i.id) || 0) <= i.reorder).map(i => ({ item: i, qty: total.get(i.id) || 0 })),
      expiry: stock.filter(s => s.qty > 0 && s.exp && s.exp <= limit).sort((a, b) => a.exp.localeCompare(b.exp)).map(s => ({ ...s, item: byId.get(s.itemId), gone: s.exp < today })),
      short: stock.filter(s => s.qty < 0).map(s => ({ ...s, item: byId.get(s.itemId) })),
    }
  }, [expiryDays])
}

const Tile = ({ to, icon, children, big }) => <a className={'tile' + (big ? ' big' : '')} href={'#/' + to}><Icon n={icon} size={big ? 34 : 28} /><span>{children}</span></a>

export function Home() {
  const t = useT()
  const shop = useShop()
  const me = useMe()
  const alerts = useAlerts()
  const data = useLiveQuery(async () => {
    const [bills, returns, items, saved, all] = await Promise.all([db.bills.where('day').equals(day()).toArray(), db.returns.where('day').equals(day()).toArray(), db.items.count(), getKv('lastBackup', ''), db.bills.count()])
    const sum = (l, k = 'total') => l.reduce((a, x) => a + x[k], 0)
    return { count: bills.length, sales: sum(bills) - sum(returns), credit: sum(bills) - sum(bills, 'paidNow'), items, unsafe: all > 0 && saved < addDays(day(), -2) }
  }, [])
  const n = alerts ? alerts.low.length + alerts.expiry.length + alerts.short.length : 0
  return (
    <>
      <section className="today">
        <p>{shop.name || t('Today')}</p>
        {me.can('money') && <strong>{rupees(data?.sales || 0)}</strong>}
        {me.can('money') && <p>{t('Bills today: {n}', { n: data?.count || 0 })}{data?.credit > 0 && ' · ' + t('{x} on credit', { x: rupees(data.credit) })}</p>}
      </section>
      <SyncNotice />
      {!shop.name && me.owner && <a className="notice" href="#/settings"><b>{t('Set up your shop')}</b><span>{t('Name, address, GST and UPI go on every bill.')}</span></a>}
      {data?.unsafe && me.owner && <a className="notice warn" href="#/data"><b>{t('Make a backup')}</b><span>{t('The last one is more than two days old, or there isn’t one. A lost phone would lose everything since.')}</span></a>}
      {data?.items === 0 && me.owner && <a className="notice" href="#/data"><b>{t('Add your items')}</b><span>{t('Scan them one by one, or import a list from a spreadsheet.')}</span></a>}
      {n > 0 && <a className="notice warn" href="#/alerts"><b>{t('Needs attention: {n}', { n })}</b><span>{t('Low stock, expiry dates and missing receipts')}</span></a>}
      <div className="tiles">
        {me.can('bill') && <Tile to="bill" icon="bill" big>{t('New bill')}</Tile>}
        <Tile to="check" icon="scan" big>{t('Check an item')}</Tile>
        {me.can('stock') && <><Tile to="receive" icon="truck">{t('Receive')}</Tile>
        <Tile to="move" icon="move">{t('Move')}</Tile>
        <Tile to="count" icon="count">{t('Count')}</Tile></>}
      </div>
    </>
  )
}

export function More() {
  const t = useT()
  const me = useMe()
  return (
    <ul className="rows menu">
      {[['bills', 'bill', 'Past bills'], ['people', 'people', 'Customers and suppliers'], ['cash', 'cash', 'Cash drawer'], ['alerts', 'alert', 'Needs attention'], ['reports', 'chart', 'Sales and GST'],
        ['places', 'place', 'Places'], ['labels', 'tag', 'Print labels'], ['data', 'file', 'Backup and import'], ['users', 'user', 'People and PINs'], ['activity', 'log', 'Who did what'], ['phones', 'phone', 'Several phones'], ['settings', 'gear', 'Shop settings'], ['me', 'lock', 'My account']].filter(x => mayOpen(me, x[0])).map(([to, icon, label]) =>
        <li key={to}><a href={'#/' + to}><Icon n={icon} /><b>{t(label)}</b></a></li>)}
    </ul>
  )
}

export function Alerts() {
  const t = useT()
  const shop = useShop()
  const a = useAlerts()
  const places = new Map(usePlaces()?.map(p => [p.id, p.code]))
  if (!a) return null
  const order = [`${shop.name || 'Godown'}: ${t('Order list')}`, ...a.low.map(l => `- ${l.item.name} (${t('{q} left', { q: qtyText(l.qty, l.item.unit) })})`)].join('\n')
  if (!a.low.length && !a.expiry.length && !a.short.length) return <Empty>{t('Nothing needs attention.')}</Empty>
  return (
    <>
      {a.low.length > 0 && <section><h2>{t('Running low')}</h2>
        <ul className="rows">{a.low.map(l => <li key={l.item.id}><a href={'#/item/' + l.item.id}><b>{l.item.name}</b><span className="warn-text">{t('{q} left', { q: qtyText(l.qty, l.item.unit) })}</span></a></li>)}</ul>
        <a className="btn" href={waLink('', order)} target="_blank" rel="noreferrer">{t('Send order list on WhatsApp')}</a></section>}
      {a.expiry.length > 0 && <section><h2>{t('Expiry dates')}</h2>
        <ul className="rows">{a.expiry.map(s => <li key={s.k}><a href={'#/item/' + s.itemId}><b>{s.item?.name}<small>{qtyText(s.qty, s.item?.unit)} · {places.get(s.placeId) || t('No place')}</small></b>
          <span className={s.gone ? 'bad-text' : 'warn-text'}>{t(s.gone ? 'Expired {d}' : 'Expires {d}', { d: dateText(s.exp) })}</span></a></li>)}</ul></section>}
      {a.short.length > 0 && <section><h2>{t('Sold but never received')}</h2><p className="hint">{t('Record the delivery, or count the shelf, to put these right.')}</p>
        <ul className="rows">{a.short.map(s => <li key={s.k}><a href={'#/item/' + s.itemId}><b>{s.item?.name}</b><span className="bad-text">{qtyText(s.qty, s.item?.unit)}</span></a></li>)}</ul></section>}
    </>
  )
}
