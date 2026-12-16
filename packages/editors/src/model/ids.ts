// Identifiers for blocks, tabs, axes, slides, objects and assets.
// Random IDs for new content, deterministic IDs for migrated legacy content.
const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz'

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/

/**
 * A new random identifier (10 base36 characters, ~51 bits). Uses crypto.getRandomValues, which
 * (unlike crypto.randomUUID) also exists on plain-HTTP origins; Math.random covers runtimes with no
 * Web Crypto at all. IDs only need to be unique within a file, which freshIds checks.
 */
export function newId(prefix = ''): string {
  const bytes = new Uint8Array(10)
  const crypto = globalThis.crypto as Crypto | undefined
  if (typeof crypto?.getRandomValues === 'function') crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  let out = prefix
  for (const b of bytes) out += alphabet[b % 36]
  return out
}

/** 53-bit FNV-1a style hash, stable across browsers and Node. */
export function hash53(text: string): number {
  let h1 = 0x811c9dc5 ^ 0,
    h2 = 0x01000193 ^ 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x5bd1e995)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b) ^ Math.imul(h2 ^ (h2 >>> 13), 0xc2b2ae35)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 0x85ebca6b) ^ Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/**
 * Deterministic ID for legacy content derived from file, original revision and structural position.
 * The same inputs always produce the same ID so repeated migrations agree.
 */
export function legacyId(
  prefix: string,
  file: string,
  revision: number,
  ...position: (string | number)[]
) {
  return prefix + hash53([file, revision, ...position].join('\u0000')).toString(36)
}

/** Generate `count` fresh IDs that do not collide with `taken`. */
export function freshIds(count: number, taken: Iterable<string> = [], prefix = '') {
  const seen = new Set(taken),
    out: string[] = []
  while (out.length < count) {
    const id = newId(prefix)
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}
