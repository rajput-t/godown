import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, getKv, getSettings } from './db.js'
import { accountsOn, currentId, lockIfIdle, signOut, touch, watch } from './users.js'
import { Empty, go, Icon, Me as MeContext, setSound, Shop, Toasts, useMe, useT } from './ui.jsx'
import { Alerts, Home, More } from './pages/home.jsx'
import { ItemPage, Items } from './pages/items.jsx'
import { Check, Count, Move, Receive } from './pages/stock.jsx'
import { Bill, Bills, BillView } from './pages/bill.jsx'
import { People, Person } from './pages/people.jsx'
import { Reports } from './pages/reports.jsx'
import { Data, Labels, Places, Settings } from './pages/settings.jsx'
import { Cash } from './pages/cash.jsx'
import { Join, Phones, Removed } from './pages/phones.jsx'
import { keepInStep } from './sync.js'
import { Activity, Me, RecoveryCode, SignIn, Users } from './pages/users.jsx'

// The last part is who may open the page: anyone allowed one of these activities. ops.js checks again.
const PAGES = {
  '': [Home, 'Godown'], bill: [Bill, 'New bill', ['bill']], items: [Items, 'Items'], item: [ItemPage, 'Item'], check: [Check, 'Check an item'],
  receive: [Receive, 'Receive stock', ['stock']], move: [Move, 'Move stock', ['stock']], count: [Count, 'Count stock', ['stock']], alerts: [Alerts, 'Needs attention'],
  people: [People, 'Customers and suppliers', ['khata']], person: [Person, 'Account', ['khata']], bills: [Bills, 'Past bills', ['bill', 'return', 'money']], view: [BillView, 'Bill', ['bill', 'return', 'money', 'khata']],
  reports: [Reports, 'Sales and GST', ['money']], settings: [Settings, 'Shop settings', ['owner']], places: [Places, 'Places', ['stock']], labels: [Labels, 'Print labels'],
  data: [Data, 'Backup and import', ['owner']], more: [More, 'More'], cash: [Cash, 'Cash drawer', ['bill', 'money']],
  users: [Users, 'People and PINs', ['owner']], activity: [Activity, 'Who did what', ['owner']], me: [Me, 'My account'],
  phones: [Phones, 'Several phones', ['owner']], join: [Join, 'Join the shop', ['owner']],
}
export const mayOpen = (me, page) => !PAGES[page]?.[2] || me.can(...PAGES[page][2])
const TABS = [['', 'home', 'Home'], ['bill', 'bill', 'Bill'], ['items', 'box', 'Items'], ['more', 'more', 'More']]
const read = () => location.hash.replace(/^#\/?/, '').split('/')

function Shell() {
  const t = useT()
  const me = useMe()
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
        {me.on && <button type="button" className="who" onClick={signOut} aria-label={t('Lock')}><Icon n="lock" size={18} />{me.name}</button>}
      </header>
      {update && <button type="button" className="update" onClick={refresh}>{t('A new version is ready. Tap to update.')}</button>}
      <main key={page + arg}>{mayOpen(me, page) ? <Page arg={arg} /> : <Empty>{t('Your account can’t do this. Ask the owner.')}</Empty>}</main>
      <nav className="tabs" aria-label={t('Main')}>
        {TABS.filter(x => mayOpen(me, x[0])).map(([p, icon, label]) => <a key={p} href={'#/' + p} aria-current={p === page ? 'page' : undefined}><Icon n={icon} /><span>{t(label)}</span></a>)}
      </nav>
      <RecoveryCode />
    </>
  )
}

export default function App() {
  const id = useSyncExternalStore(watch, currentId)
  const base = useLiveQuery(getSettings, [])
  const people = useLiveQuery(async () => ({ on: await accountsOn(), list: await db.users.toArray() }), [])
  const link = useLiveQuery(async () => { const l = await getKv('link'); return { id: l?.device || '', gone: l?.gone } }, [])
  useEffect(() => (link?.id && !link.gone ? keepInStep() : undefined), [link?.id, link?.gone])
  const user = people?.on ? people.list.find(u => u.id === id && u.active) : null
  const shop = useMemo(() => base && { ...base, ...user?.prefs }, [base, user])
  const me = useMemo(() => ({
    on: !!people?.on, id: user?.id || '', name: user?.name || '', owner: !people?.on || !!user?.owner,
    can: (...acts) => !people?.on || (!!user && (user.owner || acts.some(a => user.can.includes(a)))),
  }), [people, user])
  useEffect(() => {
    if (!shop) return
    document.documentElement.lang = shop.lang
    document.documentElement.dataset.theme = shop.theme
    setSound(shop.sound)
  }, [shop])
  const minutes = me.id ? base?.lockMins : 0
  useEffect(() => {
    if (!minutes) return
    const check = () => lockIfIdle(minutes)
    check() // the phone may have been put away for hours
    const timer = setInterval(check, 10000)
    // Checked before it counts as a touch, so waking the phone can't slip past the lock.
    const used = () => { check(); touch() }
    document.addEventListener('visibilitychange', check)
    addEventListener('pointerdown', used, true); addEventListener('keydown', used, true)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); removeEventListener('pointerdown', used, true); removeEventListener('keydown', used, true) }
  }, [minutes])
  if (!shop || !people || !link) return null
  if (link.gone) return <Shop.Provider value={shop}><MeContext.Provider value={me}><Removed /><Toasts /></MeContext.Provider></Shop.Provider>
  return <Shop.Provider value={shop}><MeContext.Provider value={me}>{people.on && !user ? <SignIn people={people.list} /> : <Shell key={me.id} />}<Toasts /></MeContext.Provider></Shop.Provider>
}
