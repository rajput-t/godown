import { need, Problem } from './problem.js'

/*
 * Only the browser's own WebCrypto is used. Passwords and PINs go through PBKDF2-SHA256, and
 * backups are gzipped, then sealed with AES-256-GCM, which also detects any change to the file.
 */
export const ITERATIONS = 600000
const text = new TextEncoder()
const random = n => crypto.getRandomValues(new Uint8Array(n))
export const b64 = bytes => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(s)
}
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const material = (secret, use) => crypto.subtle.importKey('raw', text.encode(secret.normalize('NFC')), 'PBKDF2', false, [use])
const pbkdf2 = (salt, iterations) => ({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations })

// ---- PINs and the recovery code

export async function hashSecret(secret, salt = b64(random(16)), iterations = ITERATIONS) {
  const bits = await crypto.subtle.deriveBits(pbkdf2(salt, iterations), await material(secret, 'deriveBits'), 256)
  return { salt, iterations, hash: b64(new Uint8Array(bits)) }
}
export async function checkSecret(secret, stored) {
  const { hash } = await hashSecret(secret, stored.salt, stored.iterations)
  let diff = hash.length ^ stored.hash.length
  for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ stored.hash.charCodeAt(i)
  return diff === 0
}
/** 80 random bits as XXXX-XXXX-XXXX-XXXX, without letters that look like digits. */
export const newCode = () => [...random(16)].map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('').match(/.{4}/g).join('-')
export const cleanCode = s => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '')

// ---- backups

/** The key can't be read back out, so it can stay on the phone for one-tap backups. */
export async function makeKey(password, salt = b64(random(16)), iterations = ITERATIONS) {
  const key = await crypto.subtle.deriveKey(pbkdf2(salt, iterations), await material(password, 'deriveKey'), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  return { key, salt, iterations }
}
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer())
// Everything readable in the file is covered by the seal too.
const label = f => text.encode(JSON.stringify(['godown', 2, f.made, f.salt, f.iterations]))

export async function seal(content, { key, salt, iterations }) {
  const iv = random(12)
  const file = { app: 'godown', format: 2, made: content.made, cipher: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations, salt, iv: b64(iv) }
  const zipped = await pipe(text.encode(JSON.stringify(content)), new CompressionStream('gzip'))
  file.data = b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: label(file) }, key, zipped)))
  return file
}
export const isSealed = file => file?.app === 'godown' && file.format === 2 && typeof file.data === 'string'

export async function unseal(file, { password, stored }) {
  // The limit stops a tampered file from freezing the phone.
  need(isSealed(file) && file.iterations >= 100000 && file.iterations <= 5000000, 'This isn’t a Godown backup file.')
  const { key } = stored || await makeKey(password, file.salt, file.iterations)
  let zipped
  try { zipped = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv), additionalData: label(file) }, key, unb64(file.data))) } catch {
    throw new Problem('Wrong password, or the file is damaged.')
  }
  return JSON.parse(new TextDecoder().decode(await pipe(zipped, new DecompressionStream('gzip'))))
}
