import { useEffect, useRef, useState } from 'react'
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'
import { findCode } from './ops.js'
import { db } from './db.js'
import { touch } from './users.js'
import { isPlaceCode, normCode } from './core/codes.js'
import { beep, Icon, matches, toast, useItems, useMe, useT } from './ui.jsx'
import { ItemSheet } from './pages/items.jsx'
import { rupees } from './core/num.js'

// Chrome on Android reads barcodes with Google's own scanner. Elsewhere a bundled one is used.
const NATIVE = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code']
const FALLBACK = ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'ITF', 'QRCode']
let reader
const getReader = () => (reader ||= (async () => {
  try {
    const have = (await window.BarcodeDetector?.getSupportedFormats()) || []
    if (have.includes('ean_13')) {
      const d = new BarcodeDetector({ formats: NATIVE.filter(f => have.includes(f)) })
      return async video => (await d.detect(video)).map(r => r.rawValue)
    }
  } catch { /* use the bundled one */ }
  const { prepareZXingModule, readBarcodes } = await import('zxing-wasm/reader')
  await prepareZXingModule({ overrides: { locateFile: () => wasmUrl }, fireImmediately: true })
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  return async video => {
    canvas.width = video.videoWidth; canvas.height = video.videoHeight
    ctx.drawImage(video, 0, 0)
    const found = await readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), { formats: FALLBACK, maxNumberOfSymbols: 2 })
    return found.filter(r => r.isValid).map(r => r.text)
  }
})().catch(e => { reader = null; throw e }))

/** Live camera strip. The same code counts again only after it has been out of view for a moment. */
export function Scanner({ onCode }) {
  const t = useT()
  const video = useRef(), cb = useRef(onCode)
  cb.current = onCode
  const [state, setState] = useState('starting')
  const [torch, setTorch] = useState(null) // null: this camera has no light
  const [flash, setFlash] = useState(false)
  const [on, setOn] = useState(() => localStorage.getItem('camera') !== 'off')
  const track = useRef()

  useEffect(() => {
    if (!on) return
    let dead = false, stream, timer
    const seen = new Map()
    const stop = () => { clearTimeout(timer); stream?.getTracks().forEach(s => s.stop()); stream = null }
    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setState('insecure')
      try {
        setState('starting')
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } })
        if (dead || document.hidden) return s.getTracks().forEach(x => x.stop())
        stop(); stream = s
        track.current = stream.getVideoTracks()[0]
        const caps = track.current.getCapabilities?.() || {}
        setTorch(caps.torch ? false : null)
        if (caps.focusMode?.includes('continuous')) track.current.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {})
        video.current.srcObject = stream
        await video.current.play()
        const read = await getReader()
        if (dead) return
        setState('live')
        const loop = async () => {
          if (dead || stream !== s) return
          try {
            // A sheet on top means the person is doing something else.
            if (video.current?.readyState >= 2 && !document.querySelector('dialog[open]')) {
              for (const raw of await read(video.current)) {
                if (dead) return
                const code = normCode(raw), now = Date.now(), last = seen.get(code) || 0
                seen.set(code, now)
                if (now - last < 900) continue
                setFlash(true); setTimeout(() => setFlash(false), 180)
                cb.current(code)
              }
            }
          } catch { /* one bad frame */ }
          timer = setTimeout(loop, 90)
        }
        loop()
      } catch (e) {
        if (!dead) setState(e.name === 'NotAllowedError' ? 'blocked' : e.name === 'NotFoundError' ? 'none' : 'failed')
      }
    }
    const vis = () => (document.hidden ? stop() : !stream && start())
    document.addEventListener('visibilitychange', vis)
    start()
    return () => { dead = true; stop(); document.removeEventListener('visibilitychange', vis) }
  }, [on])

  const toggle = () => { localStorage.setItem('camera', on ? 'off' : 'on'); setOn(!on) }
  const light = async () => { try { await track.current.applyConstraints({ advanced: [{ torch: !torch }] }); setTorch(!torch) } catch { setTorch(null) } }
  if (!on) return <button type="button" className="cam-off" onClick={toggle}><Icon n="scan" />{t('Turn on the camera')}</button>
  const why = {
    starting: t('Starting the camera…'), blocked: t('Camera access is blocked. Tap the lock next to the address, allow Camera, then reopen this page.'),
    none: t('No camera found. Search by name, or use a USB or Bluetooth scanner.'), failed: t('The camera didn’t start. Another app may be using it.'),
    insecure: t('The camera only works when the app is opened over https.'),
  }[state]
  return (
    <div className={'cam' + (flash ? ' hit' : '')} data-state={state}>
      <video ref={video} muted playsInline aria-label={t('Camera view')} />
      {state === 'live' ? <div className="aim" aria-hidden="true" /> : <p>{why}</p>}
      <div className="cam-tools">
        {torch !== null && <button type="button" className="icon" onClick={light} aria-pressed={torch} aria-label={t('Torch')}><Icon n="torch" /></button>}
        <button type="button" className="icon" onClick={toggle} aria-label={t('Turn off the camera')}><Icon n="close" /></button>
      </div>
    </div>
  )
}

/** USB and Bluetooth scanners type the code very fast and press Enter. */
function useWedge(onCode) {
  const cb = useRef(onCode)
  cb.current = onCode
  useEffect(() => {
    let buf = '', last = 0
    const key = e => {
      if (e.target.closest('input,textarea,select,dialog')) return
      if (e.timeStamp - last > 80) buf = ''
      last = e.timeStamp
      if (e.key === 'Enter') { if (buf.length >= 3) { e.preventDefault(); cb.current(normCode(buf)) } buf = '' }
      else if (e.key.length === 1) buf += e.key
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
}

/** Camera, hardware scanner and name search in one. Unknown barcodes offer to add the item. */
export function ScanBox({ onItem, onPlace }) {
  const t = useT()
  const items = useItems()
  const canAdd = useMe().can('items')
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(null)
  const take = async code => {
    touch() // scanning without touching the screen still counts as using the app
    if (isPlaceCode(code)) {
      const place = await db.places.where('code').equals(code.slice(2)).first()
      if (place && onPlace) { beep(); return onPlace(place) }
      beep(false)
      return toast(t(place ? 'That is a place label. Scan an item.' : 'No place has that label.'), true)
    }
    const hit = await findCode(code)
    if (hit) { beep(); return onItem(hit.item, hit.qty) }
    beep(false)
    if (canAdd) setAdding({ barcodes: [code] })
    else toast(t('No item has that barcode. Ask someone who can add items.'), true)
  }
  useWedge(take)
  const found = q.trim() && items ? items.filter(i => matches(i, q)).slice(0, 8) : []
  const choose = i => { setQ(''); onItem(i, 1000) }
  const enter = e => {
    e.preventDefault()
    const code = q.trim()
    if (/^\d{8,14}$/.test(code) || /^[IP]:/.test(code)) { setQ(''); take(normCode(code)) } else if (found.length === 1) choose(found[0])
  }
  return (
    <section className="scanbox">
      <Scanner onCode={take} />
      <form className="search" onSubmit={enter}>
        <Icon n="search" size={20} />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('Name or barcode')} aria-label={t('Name or barcode')} enterKeyHint="search" autoComplete="off" />
      </form>
      {q.trim() && <ul className="rows found">
        {found.map(i => <li key={i.id}><button type="button" onClick={() => choose(i)}><b>{i.name}</b><span>{rupees(i.price)}/{i.unit}</span></button></li>)}
        {canAdd && <li><button type="button" className="link" onClick={() => { const code = /^\d{8,14}$/.test(q.trim()); setAdding(code ? { barcodes: [q.trim()] } : { name: q.trim() }); setQ('') }}>{t('Add “{q}” as a new item', { q: q.trim() })}</button></li>}
        {!canAdd && !found.length && <li><div>{t('Nothing matches.')}</div></li>}
      </ul>}
      {adding && <ItemSheet start={adding} onClose={() => setAdding(null)} onSaved={i => { setAdding(null); onItem(i, 1000) }} />}
    </section>
  )
}
