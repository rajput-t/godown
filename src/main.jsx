import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'

createRoot(document.getElementById('root')).render(<App />)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const reg = await navigator.serviceWorker.register('./sw.js')
  const offer = () => reg.waiting && navigator.serviceWorker.controller && window.dispatchEvent(new CustomEvent('godown-update', { detail: reg.waiting }))
  offer()
  reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', offer))
}
// Ask Chrome not to clear the shop's records when the phone runs low on space.
navigator.storage?.persist?.()
