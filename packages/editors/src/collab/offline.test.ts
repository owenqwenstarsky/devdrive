import { describe, expect, test } from 'vitest'
import { JournalError, type JournalEntry } from '../session/journal'
import {
  CACHE_LIMITS,
  checkCacheRecord,
  desktopJournal,
  mergeRecords,
  openDeviceJournal,
  type CacheRecord,
  type DesktopEditorCache,
} from './offline'

function memoryCache(): DesktopEditorCache & { data: Map<string, CacheRecord[]> } {
  const data = new Map<string, CacheRecord[]>()
  const key = (a: string, i: string) => a + '/' + i
  return {
    data,
    async get(a, i) {
      return structuredClone(data.get(key(a, i)) ?? [])
    },
    async put(a, i, e) {
      const { record } = checkCacheRecord(e)
      data.set(key(a, i), mergeRecords(data.get(key(a, i)) ?? [], record))
    },
    async delete(a, i, s) {
      if (!s) data.delete(key(a, i))
      else
        data.set(
          key(a, i),
          (data.get(key(a, i)) ?? []).filter((r) => r.session !== s),
        )
    },
    async list(a) {
      return [...data.entries()]
        .filter(([k]) => k.startsWith(a + '/'))
        .map(([k, v]) => ({
          item: k.split('/')[1],
          sessions: v.map((r) => r.session),
          updated: 0,
          bytes: 0,
        }))
    },
    async clear(a) {
      for (const k of [...data.keys()]) if (k.startsWith(a + '/')) data.delete(k)
    },
  }
}

const entry = (session: string, item = 'i1', account = 'u1'): JournalEntry => ({
  origin: 'drive://app',
  account,
  item,
  session,
  kind: 'doc',
  base: 1,
  body: '{}',
  sequence: 1,
  acked: 0,
  format: 2,
  device: 'Desktop',
  updated: 1,
})

describe('desktop offline cache', () => {
  test('records are validated and bounded', () => {
    expect(() => checkCacheRecord(null)).toThrow()
    expect(() => checkCacheRecord({ session: '../x', updated: 1 })).toThrow(/session/)
    expect(() => checkCacheRecord({ session: 's1' })).toThrow(/time/)
    expect(() =>
      checkCacheRecord({ session: 's1', updated: 1, body: 'x'.repeat(CACHE_LIMITS.entry) }),
    ).toThrow(/too large/)
    const { record } = checkCacheRecord({ session: 's1', updated: 1, skip: undefined, fn: () => 1 })
    expect(record).toEqual({ session: 's1', updated: 1 })
    const many = Array.from({ length: CACHE_LIMITS.sessions }, (_, i) => ({
      session: 's' + i,
      updated: 1,
    }))
    expect(() => mergeRecords(many, { session: 'new', updated: 1 })).toThrow(/full/)
    expect(mergeRecords(many, { session: 's3', updated: 2 })).toHaveLength(CACHE_LIMITS.sessions)
  })

  test('journal adapter is account and session scoped', async () => {
    const cache = memoryCache()
    const j = desktopJournal(cache)!
    await j.put(entry('s1'))
    await j.put(entry('s2'))
    await j.put(entry('s1', 'i2'))
    await j.put(entry('s1', 'i1', 'u2'))
    expect(await j.get({ origin: 'x', account: 'u1', item: 'i1', session: 's2' })).toMatchObject({
      session: 's2',
    })
    expect(await j.list({ origin: 'x', account: 'u1', item: 'i1' })).toHaveLength(2)
    expect(await j.list({ origin: 'x', account: 'u1' })).toHaveLength(3)
    await j.delete({ origin: 'x', account: 'u1', item: 'i1', session: 's1' })
    expect(await j.list({ origin: 'x', account: 'u1', item: 'i1' })).toHaveLength(1)
    await j.clear({ origin: 'x', account: 'u1' })
    expect(await j.list({ origin: 'x', account: 'u1' })).toHaveLength(0)
    expect(await j.list({ origin: 'x', account: 'u2' })).toHaveLength(1)
  })

  test('editor sessions in the desktop app journal to the offline cache', async () => {
    const cache = memoryCache()
    const journal = await openDeviceJournal(cache)
    expect(journal.status).toBe('ok')
    await journal.write(entry('s1'))
    expect(cache.data.get('u1/i1')).toHaveLength(1)
    const { entries } = await journal.entries({ origin: 'drive://app', account: 'u1', item: 'i1' })
    expect(entries.map((e) => e.session)).toEqual(['s1'])
    // Outside the desktop app (no cache) the browser journal is used instead.
    const browser = await openDeviceJournal(null)
    expect(browser.status).not.toBe('ok') // no IndexedDB in the node test environment: memory fallback
  })

  test('cache failures surface as journal errors', async () => {
    const cache = memoryCache()
    cache.put = async () => {
      throw new Error("Error invoking remote method 'editor-cache': Error: Offline cache is full")
    }
    await expect(desktopJournal(cache)!.put(entry('s1'))).rejects.toMatchObject({ reason: 'quota' })
    await expect(desktopJournal(cache)!.put(entry('s1'))).rejects.toBeInstanceOf(JournalError)
    expect(desktopJournal(null)).toBeNull()
  })
})
