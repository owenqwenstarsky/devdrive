import { describe, expect, test, vi } from 'vitest'
import { fixtures } from '../fixtures'
import {
  IndexedDBJournal,
  Journal,
  MemoryJournal,
  TabPresence,
  guardUnload,
  importLegacyDraft,
  keyId,
  legacyKey,
  unprotected,
  type ChannelLike,
  type JournalEntry,
} from './journal'

const scope = { origin: 'https://drive.test', account: 'u1' }
const entry = (over: Partial<JournalEntry> = {}): JournalEntry => ({
  ...scope,
  item: 'i1',
  session: 's1',
  kind: 'doc',
  base: 2,
  body: '{}',
  sequence: 3,
  acked: 1,
  format: 2,
  device: 'Chrome on macOS',
  updated: 1000,
  ...over,
})

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
    removeItem: vi.fn((k: string) => void data.delete(k)),
  }
}

describe('journal', () => {
  test('stores entries per origin, account, item and session', async () => {
    const j = Journal.memory()
    await j.write(entry())
    await j.write(entry({ session: 's2', body: 'second' }))
    await j.write(entry({ item: 'i2' }))
    await j.write(entry({ account: 'u2' }))
    await j.write(entry({ origin: 'https://other.test' }))
    const { entries } = await j.entries({ ...scope, item: 'i1' })
    expect(entries.map((e) => e.session).sort()).toEqual(['s1', 's2'])
    expect((await j.read(entry({ session: 's2' })))?.body).toBe('second')
    await j.remove(entry())
    expect(await j.read(entry())).toBeUndefined()
  })

  test('logout clears only that account', async () => {
    const store = new MemoryJournal()
    const j = new Journal(store)
    await j.write(entry())
    await j.write(entry({ account: 'u2' }))
    await j.logout(scope)
    expect([...store.records.keys()]).toEqual([keyId(entry({ account: 'u2' }))])
  })

  test('quota failures keep the entry in memory and report status', async () => {
    const j = new Journal(new MemoryJournal({ quota: 400 }))
    const seen: string[] = []
    j.onStatus((s) => seen.push(s))
    expect(await j.write(entry())).toBe('ok')
    expect(await j.write(entry({ session: 'big', body: 'x'.repeat(1000) }))).toBe('quota')
    expect(j.durable).toBe(false)
    expect((await j.read(entry({ session: 'big' })))?.body).toHaveLength(1000)
    const { entries } = await j.entries({ ...scope, item: 'i1' })
    expect(entries).toHaveLength(2)
    expect(seen).toEqual(['quota'])
  })

  test('denied storage falls back to memory with a denied status', async () => {
    const j = await Journal.open(null)
    expect(j.status).toBe('denied')
    await j.write(entry())
    expect((await j.read(entry()))?.body).toBe('{}')
    const denied = new Journal(new MemoryJournal({ deny: true }))
    expect(await denied.write(entry())).toBe('denied')
    expect((await denied.read(entry()))?.sequence).toBe(3)
  })

  test('corrupt records are returned separately and never deleted', async () => {
    const store = new MemoryJournal()
    store.records.set(keyId(entry({ session: 'bad' })), { body: 42, garbage: true })
    const j = new Journal(store)
    await j.write(entry())
    const { entries, broken } = await j.entries({ ...scope, item: 'i1' })
    expect(entries).toHaveLength(1)
    expect(broken).toEqual([{ body: 42, garbage: true }])
    expect(store.records.size).toBe(2)
  })
})

describe('IndexedDB that never answers', () => {
  test('opening gives up, falls back to memory, and closes a late connection', async () => {
    vi.useFakeTimers()
    try {
      const req = {} as {
        onsuccess?: () => void
        result: { close: () => void }
      }
      req.result = { close: vi.fn() }
      const factory = { open: () => req } as unknown as IDBFactory
      const opening = IndexedDBJournal.open(factory, 'hang', 100)
      const failed = expect(opening).rejects.toMatchObject({ reason: 'unavailable' })
      vi.advanceTimersByTime(100)
      await failed
      req.onsuccess?.()
      expect(req.result.close).toHaveBeenCalled()
      const pending = Journal.open(factory)
      vi.advanceTimersByTime(5000)
      const journal = await pending
      expect(journal.status).toBe('memory')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('legacy localStorage drafts', () => {
  const body = JSON.stringify(fixtures.doc.existing)
  const base = { journal: Journal.memory(), scope, item: 'i1', kind: 'doc', device: 'Test', now: 5 }

  test('imports a valid draft after read-back, then removes the original', async () => {
    const storage = fakeStorage({ [legacyKey('u1', 'i1')]: JSON.stringify({ base: 4, body }) })
    const journal = Journal.memory()
    const r = await importLegacyDraft({ ...base, journal, storage })
    expect(r.status).toBe('imported')
    expect(storage.data.has(legacyKey('u1', 'i1'))).toBe(false)
    const { entries } = await journal.entries({ ...scope, item: 'i1' })
    expect(entries[0]).toMatchObject({ base: 4, body, format: 1, session: 'legacy-local' })
  })

  test('malformed data moves to a recovery key instead of being deleted', async () => {
    const raw = '{"base":4,"body":"{not json'
    const storage = fakeStorage({ [legacyKey('u1', 'i1')]: raw })
    const r = await importLegacyDraft({ ...base, storage })
    expect(r).toMatchObject({ status: 'preserved', recoveryKey: 'devdrive-recovery:u1:i1:5' })
    expect(storage.data.get('devdrive-recovery:u1:i1:5')).toBe(raw)
    expect(storage.data.has(legacyKey('u1', 'i1'))).toBe(false)
  })

  test('a body that fails validation is preserved too', async () => {
    const raw = JSON.stringify({ base: 1, body: JSON.stringify({ version: 1, kind: 'sheet' }) })
    const storage = fakeStorage({ [legacyKey('u1', 'i1')]: raw })
    const r = await importLegacyDraft({ ...base, storage })
    expect(r.status).toBe('preserved')
  })

  test('keeps the original when the recovery copy cannot be written', async () => {
    const storage = fakeStorage({ [legacyKey('u1', 'i1')]: 'garbage' })
    storage.setItem.mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    const r = await importLegacyDraft({ ...base, storage })
    expect(r.status).toBe('kept')
    expect(storage.data.get(legacyKey('u1', 'i1'))).toBe('garbage')
  })

  test('keeps the original when the journal is not durable', async () => {
    const storage = fakeStorage({ [legacyKey('u1', 'i1')]: JSON.stringify({ base: 4, body }) })
    const journal = new Journal(new MemoryJournal({ quota: 10 }))
    const r = await importLegacyDraft({ ...base, journal, storage })
    expect(r.status).toBe('kept')
    expect(storage.removeItem).not.toHaveBeenCalled()
  })
})

describe('multiple tabs', () => {
  function bus() {
    const channels: ChannelLike[] = []
    return () => {
      const c: ChannelLike = {
        onmessage: null,
        postMessage: (data) => {
          for (const o of channels) if (o !== c) o.onmessage?.({ data: structuredClone(data) })
        },
        close: () => void channels.splice(channels.indexOf(c), 1),
      }
      channels.push(c)
      return c
    }
  }

  test('detects another tab editing the same file and its departure', () => {
    const open = bus()
    const seenA: string[][] = [],
      seenB: string[][] = []
    const key = { ...scope, item: 'i1' }
    const a = new TabPresence(open(), { ...key, session: 'a' }, (o) => seenA.push(o))
    const b = new TabPresence(open(), { ...key, session: 'b' }, (o) => seenB.push(o))
    const other = new TabPresence(open(), { ...key, item: 'i2', session: 'c' }, () => {
      throw Error('different file')
    })
    a.start()
    other.start()
    b.start()
    expect(seenA.at(-1)).toEqual(['b'])
    expect(seenB.at(-1)).toEqual(['a'])
    b.stop()
    expect(seenA.at(-1)).toEqual([])
  })
})

describe('leaving the page', () => {
  test('warns only when neither the journal nor the server holds the newest edit', () => {
    expect(unprotected({ sequence: 3, journaled: 3, acked: 0 })).toBe(false)
    expect(unprotected({ sequence: 3, journaled: 2, acked: 3 })).toBe(false)
    expect(unprotected({ sequence: 3, journaled: 2, acked: 1 })).toBe(true)
    const listeners: ((e: BeforeUnloadEvent) => void)[] = []
    const target = {
      addEventListener: (_: string, l: (e: BeforeUnloadEvent) => void) => listeners.push(l),
      removeEventListener: vi.fn(),
    } as unknown as Window
    let unsafe = false
    guardUnload(target, () => unsafe)
    const event = () =>
      ({ preventDefault: vi.fn(), returnValue: undefined }) as unknown as BeforeUnloadEvent
    const quiet = event()
    listeners[0](quiet)
    expect(quiet.preventDefault).not.toHaveBeenCalled()
    unsafe = true
    const loud = event()
    listeners[0](loud)
    expect(loud.preventDefault).toHaveBeenCalled()
  })
})
