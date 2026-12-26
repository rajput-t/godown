import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { getSettings } from './db.js'
import { go, Icon, setSound, Shop, Toasts, useT } from './ui.jsx'
import { Alerts, Home, More } from './pages/home.jsx'
import { ItemPage, Items } from './pages/items.jsx'
import { Check, Count, Move, Receive } from './pages/stock.jsx'
import { Bill, Bills, BillView } from './pages/bill.jsx'
import { People, Person } from './pages/people.jsx'
import { Reports } from './pages/reports.jsx'
import { Data, Labels, Places, Settings } from './pages/settings.jsx'

const PAGES = {
  '': [Home, 'Godown'], bill: [Bill, 'New bill'], items: [Items, 'Items'], item: [ItemPage, 'Item'], check: [Check, 'Check an item'],
  receive: [Receive, 'Receive stock'], move: [Move, 'Move stock'], count: [Count, 'Count stock'], alerts: [Alerts, 'Needs attention'],
  people: [People, 'Customers and suppliers'], person: [Person, 'Account'], bills: [Bills, 'Past bills'], view: [BillView, 'Bill'],
  reports: [Reports, 'Sales and GST'], settings: [Settings, 'Shop settings'], places: [Places, 'Places'], labels: [Labels, 'Print labels'],
  data: [Data, 'Backup and import'], more: [More, 'More'],
}
const TABS = [['', 'home', 'Home'], ['bill', 'bill', 'Bill'], ['items', 'box', 'Items'], ['more', 'more', 'More']]
const read = () => location.hash.replace(/^#\/?/, '').split('/')

function Shell() {
  const t = useT()
  const [[page, arg], setRoute] = useState(read)
  const [update, setUpdate] = useState(null)
  useEffect(() => {
    const h = () => { setRoute(read()); scrollTo(0, 0) }
    const u = e => setUpdate(e.detail)
    addEventListener('hashchange', h); addEventListener('godown-update', u)
    return () => { removeEventListener('hashchange', h); removeEventListener('godown-update', u) }
  }, [])
  const [Page, title] = PAGES[page] || PAGES['']
  const tab = TABS.some(x => x[0] === page)
  const refresh = () => {
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
    update.postMessage('update')
  }
  return (
    <>
      <header className="top">
        {!tab && <button type="button" className="icon" onClick={() => (history.length > 1 ? history.back() : go(''))} aria-label={t('Back')}><Icon n="back" /></button>}
        <h1>{t(title)}</h1>
      </header>
      {update && <button type="button" className="update" onClick={refresh}>{t('A new version is ready. Tap to update.')}</button>}
      <main key={page + arg}><Page arg={arg} /></main>
      <nav className="tabs" aria-label={t('Main')}>
        {TABS.map(([p, icon, label]) => <a key={p} href={'#/' + p} aria-current={p === page ? 'page' : undefined}><Icon n={icon} /><span>{t(label)}</span></a>)}
      </nav>
      <Toasts />
    </>
  )
}

export default function App() {
  const shop = useLiveQuery(getSettings, [])
  useEffect(() => {
    if (!shop) return
    document.documentElement.lang = shop.lang
    document.documentElement.dataset.theme = shop.theme
    setSound(shop.sound)
  }, [shop])
  return shop ? <Shop.Provider value={shop}><Shell /></Shop.Provider> : null
}
