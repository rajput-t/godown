const CACHE = 'godown-__VERSION__'
const FILES = __FILES__
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))))
self.addEventListener('message', e => { if (e.data === 'update') self.skipWaiting() })
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('godown-') && k !== CACHE) await caches.delete(k)
  await self.clients.claim()
})()))
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin || new URL(e.request.url).pathname.includes('/api/')) return
  e.respondWith(caches.open(CACHE).then(async c =>
    (await c.match(e.request.mode === 'navigate' ? './' : e.request)) || fetch(e.request)))
})
