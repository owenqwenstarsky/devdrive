// New IDs on origins without a secure context (plain HTTP on a LAN): crypto.randomUUID is missing
// there, and some runtimes have no Web Crypto at all.
import { afterEach, expect, test, vi } from 'vitest'
import { freshIds, ID_PATTERN, newId } from './ids'

afterEach(() => vi.unstubAllGlobals())

test('generates IDs without crypto.randomUUID (insecure context)', () => {
  const real = globalThis.crypto
  const getRandomValues = vi.fn((a: Uint8Array) => real.getRandomValues(a))
  vi.stubGlobal('crypto', { getRandomValues })
  const id = newId('b')
  expect(id).toMatch(/^b[0-9a-z]{10}$/)
  expect(ID_PATTERN.test(id)).toBe(true)
  expect(getRandomValues).toHaveBeenCalled()
})

test('generates distinct IDs without any Web Crypto', () => {
  vi.stubGlobal('crypto', undefined)
  const ids = freshIds(200, [], 'o')
  expect(new Set(ids).size).toBe(200)
  for (const id of ids) expect(id).toMatch(/^o[0-9a-z]{10}$/)
})
