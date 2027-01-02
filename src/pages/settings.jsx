import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, getKv } from '../db.js'
import { everything } from '../sync.js'
import { backupDone, changeSettings, importAll, noteImport, openBackup, Problem, receive, removePlace, saveItem, savePlace, sealedBackup, setBackupPassword } from '../ops.js'
import { gstinOk, placeCode, STATES } from '../core/codes.js'
import { day, rupees, toPaise, toQty, UNITS } from '../core/num.js'
import { RATES } from '../core/gst.js'
import { parseCsv, toCsv } from '../core/report.js'
import { Choice, dateText, download, Empty, Field, matches, Select, Sheet, toast, useAction, useItems, useMe, usePlaces, useShop, useT } from '../ui.jsx'
import { need } from '../core/problem.js'
import { Prefs } from './users.jsx'
import { useLink } from './phones.jsx'
import { Qr } from './qr.jsx'

export function Settings() {
  const t = useT()
  const shop = useShop()
  const [run, busy] = useAction()
  const [f, setF] = useState(shop)
  const set = k => v => setF(o => ({ ...o, [k]: v }))
  const me = useMe()
  const linked = useLink()
  const gst = f.regime !== 'unregistered'
  const save = e => {
    e.preventDefault()
    run(async () => {
      if (gst && !gstinOk(f.gstin)) throw new Problem('That GSTIN isn’t valid. Check it letter by letter.')
      if (!/^[A-Z]{1,3}$/.test(f.series)) throw new Problem('The bill prefix is one to three letters.')
      if (f.upi && !/^[\w.-]+@[\w.-]+$/.test(f.upi)) throw new Problem('A UPI ID looks like name@bank.')
      const { name, address, phone, regime, gstin, upi, series } = f
      await changeSettings({ name: name.trim(), address: address.trim(), phone, regime, gstin, upi: upi.trim(), series, state: gst ? gstin.slice(0, 2) : f.state, expiryDays: Math.max(1, parseInt(f.expiryDays) || 30), lockMins: Number(f.lockMins) })
      toast(t('Saved'))
    })
  }
  return (
    <form onSubmit={save}>
      {!me.on && <Prefs />}
      <h2>{t('On your bills')}</h2>
      <Field label={t('Shop name')} value={f.name} onChange={set('name')} required />
      <Field label={t('Address')} value={f.address} onChange={set('address')} />
      <div className="two"><Field label={t('Mobile number')} value={f.phone} onChange={set('phone')} inputMode="tel" /><Field label={t('UPI ID')} value={f.upi} onChange={set('upi')} placeholder="name@bank" autoCapitalize="off" /></div>
      <h2>GST</h2>
      <Select label={t('GST registration')} value={f.regime} onChange={set('regime')} options={[['unregistered', t('Not registered')], ['composition', t('Composition scheme')], ['regular', t('Regular')]]}
        hint={t({ unregistered: 'Bills show no tax.', composition: 'You give a Bill of Supply and don’t charge GST.', regular: 'Prices include GST. Bills show the tax inside them.' }[f.regime])} />
      {gst && <Field label="GSTIN" value={f.gstin} onChange={v => set('gstin')(v.toUpperCase().trim())} maxLength={15} autoCapitalize="characters" hint={STATES[f.gstin.slice(0, 2)]} />}
      <div className="two">{!linked && <Field label={t('Bill number prefix')} value={f.series} onChange={v => set('series')(v.toUpperCase())} maxLength={3} hint={t('Use a different one on each phone.')} />}
        <Field label={t('Expiry warning (days)')} value={f.expiryDays} onChange={set('expiryDays')} inputMode="numeric" /></div>
      {me.on && <Select label={t('Lock when not used')} value={f.lockMins} onChange={set('lockMins')} options={[1, 2, 5, 15, 60].map(n => [n, t('After {n} min', { n })])} />}
      <button className="btn main" disabled={busy}>{t('Save')}</button>
    </form>
  )
}

export function Places() {
  const t = useT()
  const [run, busy] = useAction()
  const places = usePlaces()
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  return (
    <>
      <p className="hint">{t('A place is a shelf, rack, fridge or back room. Give each a short code and stick its label there.')}</p>
      <form onSubmit={e => { e.preventDefault(); run(async () => { await savePlace(code, name); setCode(''); setName('') }) }}>
        <div className="two"><Field label={t('Code')} value={code} onChange={v => setCode(v.toUpperCase())} placeholder="A1" required /><Field label={t('What it is')} value={name} onChange={setName} placeholder={t('Front shelf')} /></div>
        <button className="btn main" disabled={busy}>{t('Add place')}</button></form>
      {places && !places.length && <Empty>{t('No places yet.')}</Empty>}
      <ul className="rows">{places?.map(p => <li key={p.id}><div><b>{p.code}<small>{p.name}</small></b><button type="button" className="small" onClick={() => run(() => removePlace(p.id))}>{t('Remove')}</button></div></li>)}</ul>
      {places?.length > 0 && <a className="btn" href="#/labels">{t('Print labels')}</a>}
    </>
  )
}

export function Labels() {
  const t = useT()
  const places = usePlaces(), items = useItems()
  const [kind, setKind] = useState('places')
  const [q, setQ] = useState('')
  if (!places || !items) return null
  // Packed goods already have a barcode, so only shop-made codes need labels unless one is searched for.
  const list = kind === 'places' ? places.map(p => ({ id: p.id, code: placeCode(p.code), big: p.code, small: p.name }))
    : items.filter(i => (q ? matches(i, q) : i.codes[0].startsWith('I:'))).slice(0, 200).map(i => ({ id: i.id, code: i.codes[0], big: i.name, small: `${rupees(i.price)}/${i.unit}` }))
  return (
    <>
      <div className="noprint"><Choice label={t('Show')} value={kind} onChange={setKind} options={[['places', t('Places')], ['items', t('Items')]]} />
        {kind === 'items' && <Field label={t('Find items')} hint={t('Shows loose goods unless you search.')} value={q} onChange={setQ} />}
        <button type="button" className="btn main" disabled={!list.length} onClick={() => print()}>{t('Print labels ({n})', { n: list.length })}</button></div>
      <div className="labels">{list.map(l => <div className="lab" key={l.id}><Qr text={l.code} /><b>{l.big}</b><span>{l.small}</span></div>)}</div>
    </>
  )
}

const HEAD = ['name', 'barcode', 'price', 'mrp', 'cost', 'unit', 'gst', 'hsn', 'stock', 'reorder', 'expiry', 'group', 'local name']

export function Data() {
  const t = useT()
  const [run, busy] = useAction()
  const [problems, setProblems] = useState([])
  const [restore, setRestore] = useState(null)
  const last = useLiveQuery(() => getKv('lastBackup', ''), [])
  const bills = useLiveQuery(() => db.bills.count(), [])
  const sealed = useLiveQuery(async () => !!(await getKv('backupKey')), [])
  const linked = useLink()
  const [locked, setLocked] = useState(null)
  const [choosing, setChoosing] = useState(false)
  const backup = () => run(async () => {
    // Plain text is a kind of file that phones agree to share.
    const name = `godown-backup-${day()}.txt`, text = JSON.stringify(await sealedBackup(linked ? await everything() : null))
    const file = new File([text], name, { type: 'text/plain' })
    if (/Android/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return await backupDone() } catch (e) { if (e.name === 'AbortError') return }
    }
    download(name, text, 'text/plain')
    await backupDone()
  })
  const open = async (file, password) => {
    const got = await openBackup(file, password)
    setLocked(got ? null : file); setRestore(got)
  }
  const choose = async e => {
    const file = e.target.files[0]; e.target.value = ''
    if (file) run(async () => {
      let data
      try { data = JSON.parse(await file.text()) } catch { throw new Problem('This isn’t a Godown backup file.') }
      await open(data)
    })
  }
  const load = async e => {
    const file = e.target.files[0]; e.target.value = ''
    if (!file) return
    run(async () => {
      const [head, ...rows] = parseCsv(await file.text())
      const at = Object.fromEntries((head || []).map((h, i) => [h.trim().toLowerCase(), i]))
      if (!('name' in at) || !('price' in at)) throw new Problem('The first row needs at least the columns name and price.')
      const bad = [], opening = []
      let good = 0
      for (const [n, r] of rows.entries()) {
        const get = k => (r[at[k]] || '').trim()
        try {
          const unit = get('unit').toLowerCase() || 'pc', rate = Math.round(parseFloat(get('gst') || '0') * 100)
          if (!UNITS[unit]) throw new Problem('The unit must be pc, kg, l or m.')
          if (!RATES.includes(rate)) throw new Problem('That isn’t a GST rate.')
          const item = await saveItem({
            name: get('name'), barcodes: get('barcode').split(/[\s;]+/), price: toPaise(get('price')) || 0, mrp: toPaise(get('mrp')) || 0, cost: toPaise(get('cost')) || 0, unit, rate,
            hsn: get('hsn'), reorder: toQty(get('reorder')) || 0, expiry: /^(y|yes|1|true)$/i.test(get('expiry')), category: get('group'), local: get('local name'),
          }, { quiet: true })
          good++
          const qty = toQty(get('stock'))
          if (qty > 0) opening.push({ itemId: item.id, qty, placeId: '', exp: '', cost: item.cost })
        } catch (err) {
          if (!(err instanceof Problem)) throw err
          bad.push(`${t('Row {n}', { n: n + 2 })} (${get('name') || '?'}): ${t(err.key, err.vars)}`)
        }
      }
      if (opening.length) await receive({ lines: opening, opening: true })
      if (good) await noteImport(good)
      setProblems(bad); toast(t('Items added: {n}', { n: good }), bad.length > 0)
    })
  }
  return (
    <>
      <h2>{t('Backup')}</h2>
      <p className="hint">{linked ? t('The shop’s computer has the only full copy, and its daily backups are on it too. This saves everything from there to a file. Do it every day, in case that computer is lost.') : t('Everything is stored on this phone only. If the phone is lost, only a backup brings it back. Save one to Google Drive every day.')}</p>
      <p className="sum"><span>{t('Last backup')}</span><strong>{last ? dateText(last) : t('Never')}</strong></p>
      <button type="button" className="btn main" disabled={busy || sealed === undefined} onClick={sealed ? backup : () => setChoosing(true)}>{t('Back up now')}</button>
      {sealed && <button type="button" className="btn" onClick={() => setChoosing(true)}>{t('Change the backup password')}</button>}
      {choosing && <PasswordSheet onClose={() => setChoosing(false)} />}
      {locked && <OpenSheet made={locked.made} onClose={() => setLocked(null)} onOpen={p => open(locked, p)} />}
      {!linked && <label className="btn">{t('Restore a backup')}<input type="file" accept=".txt,.json,text/plain,application/json" onChange={choose} hidden /></label>}
      {restore && <div className="notice warn"><b>{t('Replace everything on this phone?')}</b><span>{t('Bills here that will be replaced: {n}. The backup is from {d}.', { n: bills, d: restore.made ? dateText(day(Date.parse(restore.made))) : '?' })}</span>
        <div className="two"><button type="button" className="btn" onClick={() => setRestore(null)}>{t('Keep what I have')}</button><button type="button" className="btn main" disabled={busy} onClick={() => run(async () => { await importAll(restore); setRestore(null); toast(t('Backup restored')) })}>{t('Replace')}</button></div></div>}
      <h2>{t('Import items')}</h2>
      <p className="hint">{t('Fill in the sample sheet, save it as CSV and choose it here.')}</p>
      <button type="button" className="btn" onClick={() => download('godown-items.csv', toCsv([HEAD, ['Glucose biscuit 100 g', '', '10', '10', '8.50', 'pc', '5', '1905', '48', '12', 'yes', 'Biscuits', 'बिस्कुट'], ['Toor dal', '', '140', '', '120', 'kg', '0', '0713', '25', '5', 'no', 'Dal', 'अरहर दाल']]), 'text/csv')}>{t('Download the sample sheet')}</button>
      <label className="btn">{t('Choose a CSV file')}<input type="file" accept=".csv,text/csv" onChange={load} hidden /></label>
      {problems.length > 0 && <div className="notice warn"><b>{t('Rows not added: {n}', { n: problems.length })}</b>{problems.slice(0, 20).map(p => <span key={p}>{p}</span>)}</div>}
    </>
  )
}

function PasswordSheet({ onClose }) {
  const t = useT()
  const [run, busy] = useAction()
  const [f, setF] = useState({ a: '', b: '' })
  const submit = e => { e.preventDefault(); run(async () => { need(f.a === f.b, 'The two entries don’t match.'); await setBackupPassword(f.a); toast(t('Password saved. Now back up.')); onClose() }) }
  return (
    <Sheet title={t('Backup password')} onClose={onClose}><form onSubmit={submit}>
      <p>{t('Backups are locked with this password, so nobody else can read your bills and customers. A few unrelated words work well.')}</p>
      <Field label={t('Password')} type="password" autoComplete="new-password" value={f.a} onChange={a => setF({ ...f, a })} minLength={10} required autoFocus />
      <Field label={t('Password again')} type="password" autoComplete="new-password" value={f.b} onChange={b => setF({ ...f, b })} required />
      <p className="notice warn">{t('Write it down and keep it safe. Without it a backup can’t be opened by anyone, including us. Older backups keep the password they were made with.')}</p>
      <button className="btn main" disabled={busy}>{t('Save password')}</button>
    </form></Sheet>
  )
}

function OpenSheet({ made, onClose, onOpen }) {
  const t = useT()
  const [run, busy] = useAction()
  const [p, setP] = useState('')
  return (
    <Sheet title={t('Open the backup')} onClose={onClose}><form onSubmit={e => { e.preventDefault(); run(() => onOpen(p)) }}>
      <p>{t('This backup from {d} is locked.', { d: made ? dateText(day(Date.parse(made))) : '?' })}</p>
      <Field label={t('Its password')} type="password" autoComplete="off" value={p} onChange={setP} required autoFocus />
      <button className="btn main" disabled={busy}>{t('Open')}</button>
    </form></Sheet>
  )
}
