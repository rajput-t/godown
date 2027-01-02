import { getKv } from './db.js'
import { Problem } from './core/problem.js'

/** The server can't be reached. Everything except the few things that need it carries on. */
export class Offline extends Problem { constructor() { super('Can’t reach the shop’s server just now.') } }

/** The app and its server share one address, so there is nothing to configure and no other site is contacted. */
export async function ask(path, body) {
  const link = await getKv('link')
  let res, answer
  try {
    res = await fetch('./api/' + path, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', ...(link && { Authorization: 'Bearer ' + link.token }) }, body: body && JSON.stringify(body),
    })
    answer = await res.json()
  } catch { throw new Offline() }
  if (res.ok) return answer
  if (!answer?.key) throw new Offline() // a proxy's own error page
  throw Object.assign(new Problem(answer.key, answer.vars), { status: res.status })
}
/** { ready } if this address belongs to a Godown server, or null on a plain website. */
export async function findServer() {
  try { const h = await ask('hello'); return h.app === 'godown-server' ? h : null } catch { return null }
}
