import { afterEach, describe, expect, test, vi } from 'vitest'
import { fixtures, future } from '../fixtures'
import {
  IndexedDBJournal,
  Journal,
  JournalError,
  MemoryJournal,
  TabPresence,
  describeDevice,
  importLegacyDraft,
  keyId,
  legacyKey,
  openChannel,
  recoveryKeyPrefix,
  type ChannelLike,
  type JournalEntry,
  type JournalStore,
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

/* ───────────── A small in-memory IndexedDB double (only what journal.ts uses) ───────────── */

type Handlers = { onsuccess: (() => void) | null; onerror: (() => void) | null }
type Fail = { error: unknown }

class FakeRequest<T> implements Handlers {
  result!: T
  error: unknown = null
  onsuccess: (() => void) | null = null
  onerror: (() => void) | null = null
  settle(value: T | Fail) {
    setTimeout(() => {
      if (value && typeof value === 'object' && 'error' in (value as object)) {
        this.error = (value as Fail).error
        this.onerror?.()
      } else {
        this.result = value as T
        this.onsuccess?.()
      }
    }, 0)
    return this
  }
}

type Row = Record<string, unknown> & { id: string; itemScope: string; accountScope: string }

class FakeDb {
  rows = new Map<string, Row>()
  stores = new Set<string>()
  indexes: string[] = []
  closed = false
  /** Injected failures, consumed in order. */
  failRequest: unknown[] = []
  failTransaction: unknown = null
  txOutcome: 'complete' | 'error' | 'abort' = 'complete'
  txError: unknown = null
  close() {
    this.closed = true
  }
  createObjectStore(name: string) {
    this.stores.add(name)
    return { createIndex: (index: string) => void this.indexes.push(index) }
  }
  private req<T>(value: () => T) {
    const failure = this.failRequest.shift()
    return new FakeRequest<T>().settle(failure ? { error: failure } : value())
  }
  transaction(_store: string, _mode: string) {
    if (this.failTransaction) throw this.failTransaction
    const tx = {
      error: this.txError,
      oncomplete: null as null | (() => void),
      onerror: null as null | (() => void),
      onabort: null as null | (() => void),
    }
    const db = this
    const store = {
      transaction: tx,
      put(v: Row) {
        const r = db.req(() => {
          db.rows.set(v.id, structuredClone(v))
          return v.id
        })
        // The transaction finishes after the put request's success handler has run.
        setTimeout(() => {
          if (db.txOutcome === 'complete') tx.oncomplete?.()
          else if (db.txOutcome === 'error') tx.onerror?.()
          else tx.onabort?.()
        }, 5)
        return r
      },
      get: (id: string) => db.req(() => structuredClone(db.rows.get(id))),
      delete: (id: string) => db.req(() => void db.rows.delete(id)),
      index: (name: 'item' | 'account') => {
        const field = name === 'item' ? 'itemScope' : 'accountScope'
        const matching = (v: string) => [...db.rows.values()].filter((r) => r[field] === v)
        return {
          getAll: (v: string) => db.req(() => matching(v).map((r) => structuredClone(r))),
          getAllKeys: (v: string) => db.req(() => matching(v).map((r) => r.id)),
        }
      },
    }
    return { objectStore: () => store }
  }
}

type OpenRequest = Handlers & {
  result: FakeDb
  error: unknown
  onupgradeneeded: (() => void) | null
  onblocked: (() => void) | null
}

/** Factory whose open request behaves as `mode` says. */
function factory(
  mode: 'ok' | 'error' | 'blocked' | 'throw' = 'ok',
  error: unknown = null,
  db = new FakeDb(),
) {
  const f = {
    db,
    open: vi.fn((_name: string, _version: number) => {
      if (mode === 'throw') throw error
      const req: OpenRequest = {
        result: db,
        error,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      }
      setTimeout(() => {
        if (mode === 'ok') {
          if (!db.stores.size) req.onupgradeneeded?.()
          req.onsuccess?.()
        } else if (mode === 'error') req.onerror?.()
        else req.onblocked?.()
      }, 0)
      return req
    }),
  }
  return f
}
const asFactory = (f: ReturnType<typeof factory>) => f as unknown as IDBFactory
const named = (name: string, message = '') => Object.assign(new Error(message), { name })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('IndexedDB journal', () => {
  test('creates the store on first open and round-trips entries through the indexes', async () => {
    const f = factory()
    const journal = await Journal.open(asFactory(f))
    expect(journal.status).toBe('ok')
    expect(journal.durable).toBe(true)
    expect(f.open).toHaveBeenCalledWith('devdrive-editor-journal', 1)
    expect([...f.db.stores]).toEqual(['entries'])
    expect(f.db.indexes).toEqual(['item', 'account'])

    expect(await journal.write(entry())).toBe('ok')
    await journal.write(entry({ session: 's2' }))
    await journal.write(entry({ item: 'i2' }))
    await journal.write(entry({ account: 'u2' }))
    // Stored rows carry the key and scope strings for the indexes…
    expect(f.db.rows.get(keyId(entry()))).toMatchObject({ id: keyId(entry()) })
    // …but they are stripped on the way out.
    const back = await journal.read(entry())
    expect(back).toEqual(entry())
    const { entries } = await journal.entries({ ...scope, item: 'i1' })
    expect(entries.map((e) => e.session).sort()).toEqual(['s1', 's2'])
    expect(await journal.read(entry({ session: 'missing' }))).toBeUndefined()

    await journal.remove(entry({ session: 's2' }))
    expect(f.db.rows.has(keyId(entry({ session: 's2' })))).toBe(false)
    await journal.logout(scope)
    expect([...f.db.rows.keys()]).toEqual([keyId(entry({ account: 'u2' }))])
  })

  test('the store lists a whole account when no item is given', async () => {
    const f = factory()
    const store = await IndexedDBJournal.open(asFactory(f))
    await store.put(entry())
    await store.put(entry({ item: 'i2' }))
    await store.put(entry({ account: 'u2' }))
    expect(((await store.list(scope)) as JournalEntry[]).map((e) => e.item).sort()).toEqual(['i1', 'i2'])
  })

  test('a reopened database skips the upgrade', async () => {
    const db = new FakeDb()
    await IndexedDBJournal.open(asFactory(factory('ok', null, db)))
    await IndexedDBJournal.open(asFactory(factory('ok', null, db)), 'other')
    expect(db.indexes).toEqual(['item', 'account'])
  })

  test('open failures map to journal reasons', async () => {
    vi.stubGlobal('indexedDB', undefined)
    await expect(IndexedDBJournal.open()).rejects.toMatchObject({ reason: 'denied' })
    await expect(
      IndexedDBJournal.open(asFactory(factory('throw', named('SecurityError')))),
    ).rejects.toMatchObject({
      reason: 'denied',
      message: 'Storage is not allowed in this browser window',
    })
    await expect(
      IndexedDBJournal.open(asFactory(factory('error', named('QuotaExceededError')))),
    ).rejects.toMatchObject({ reason: 'quota', message: 'Local storage is full' })
    await expect(
      IndexedDBJournal.open(asFactory(factory('error', named('InvalidAccessError')))),
    ).rejects.toMatchObject({ reason: 'denied' })
    await expect(
      IndexedDBJournal.open(asFactory(factory('error', named('NotAllowedError')))),
    ).rejects.toMatchObject({ reason: 'denied' })
    await expect(
      IndexedDBJournal.open(asFactory(factory('error', named('VersionError', 'too new')))),
    ).rejects.toMatchObject({ reason: 'unavailable', message: 'too new' })
    await expect(IndexedDBJournal.open(asFactory(factory('error', null)))).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Local storage is unavailable',
    })
    await expect(IndexedDBJournal.open(asFactory(factory('blocked')))).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Local storage is busy in another tab',
    })
  })

  test('Journal.open defaults to the global indexedDB', async () => {
    const f = factory()
    vi.stubGlobal('indexedDB', asFactory(f))
    expect((await Journal.open()).status).toBe('ok')
    expect(f.open).toHaveBeenCalledOnce()
  })

  test('an error after the open timed out is ignored', async () => {
    vi.useFakeTimers()
    try {
      const req = { onerror: null as null | (() => void), error: named('QuotaExceededError') }
      const opening = IndexedDBJournal.open({ open: () => req } as unknown as IDBFactory, 'slow', 10)
      const failed = expect(opening).rejects.toMatchObject({ reason: 'unavailable' })
      vi.advanceTimersByTime(10)
      await failed
      expect(() => req.onerror!()).not.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })

  test('Journal.open reports denied storage and unexpected failures', async () => {
    const denied = await Journal.open(asFactory(factory('throw', named('SecurityError'))))
    expect(denied.status).toBe('denied')
    vi.spyOn(IndexedDBJournal, 'open').mockRejectedValueOnce(new TypeError('boom'))
    const odd = await Journal.open(asFactory(factory()))
    expect(odd.status).toBe('memory')
    // Still usable: writes go to memory.
    expect(await odd.write(entry())).toBe('memory')
  })

  test('request, transaction and commit failures are mapped and fall back to memory', async () => {
    const f = factory()
    const store = await IndexedDBJournal.open(asFactory(f))
    f.db.failTransaction = named('InvalidStateError', 'closing')
    await expect(store.get(entry())).rejects.toMatchObject({ reason: 'unavailable', message: 'closing' })
    f.db.failTransaction = null

    f.db.failRequest.push(named('QuotaExceededError'))
    await expect(store.put(entry())).rejects.toMatchObject({ reason: 'quota' })

    f.db.txOutcome = 'error'
    f.db.txError = named('QuotaExceededError')
    await expect(store.put(entry())).rejects.toMatchObject({ reason: 'quota' })
    f.db.txOutcome = 'abort'
    f.db.txError = null
    await expect(store.put(entry())).rejects.toMatchObject({ reason: 'unavailable' })

    const journal = new Journal(store)
    f.db.txOutcome = 'error'
    f.db.txError = named('QuotaExceededError')
    expect(await journal.write(entry({ session: 'q' }))).toBe('quota')
    // The entry is readable from the memory fallback even though IndexedDB refused it.
    f.db.failRequest.push(named('UnknownError', 'gone'))
    expect((await journal.read(entry({ session: 'q' })))?.session).toBe('q')
  })
})

/* ───────────── Journal facade with a scripted store ───────────── */

function scripted(base: JournalStore = new MemoryJournal()) {
  const fail: Partial<Record<keyof JournalStore, unknown>> = {}
  const store: JournalStore = {
    put: async (e) => {
      if (fail.put) throw fail.put
      return base.put(e)
    },
    get: async (k) => {
      if (fail.get) throw fail.get
      return base.get(k)
    },
    list: async (s) => {
      if (fail.list) throw fail.list
      return base.list(s)
    },
    delete: async (k) => {
      if (fail.delete) throw fail.delete
      return base.delete(k)
    },
    clear: async (s) => {
      if (fail.clear) throw fail.clear
      return base.clear(s)
    },
  }
  return { store, fail, base }
}

describe('journal facade', () => {
  test('recovers to ok after a transient quota failure and reports each change once', async () => {
    const s = scripted()
    const j = new Journal(s.store)
    const seen: string[] = []
    const off = j.onStatus((x) => seen.push(x))
    s.fail.put = new JournalError('quota')
    expect(await j.write(entry())).toBe('quota')
    expect(await j.write(entry({ session: 's2' }))).toBe('quota')
    s.fail.put = undefined
    expect(await j.write(entry({ session: 's3' }))).toBe('ok')
    s.fail.put = new Error('not a journal error')
    expect(await j.write(entry({ session: 's4' }))).toBe('unavailable')
    s.fail.put = undefined
    expect(await j.write(entry({ session: 's5' }))).toBe('ok')
    expect(seen).toEqual(['quota', 'ok', 'unavailable', 'ok'])
    off()
    s.fail.put = new JournalError('denied')
    await j.write(entry())
    expect(seen).toHaveLength(4)
  })

  test('a denied status sticks after later successful writes', async () => {
    const s = scripted()
    const j = new Journal(s.store)
    s.fail.put = new JournalError('denied')
    await j.write(entry())
    s.fail.put = undefined
    expect(await j.write(entry())).toBe('denied')
  })

  test('reads, lists, removes and logs out through the fallback when storage fails', async () => {
    const s = scripted()
    const j = new Journal(s.store)
    await j.write(entry({ session: 'durable' }))
    s.fail.put = new JournalError('quota')
    await j.write(entry({ session: 'mem' }))
    await j.write(entry({ session: 'durable', body: 'newer in memory' }))
    s.fail.put = undefined

    // Both stores hold 'durable': the durable copy wins and is listed once.
    let listed = await j.entries({ ...scope, item: 'i1' })
    expect(listed.entries.map((e) => e.session).sort()).toEqual(['durable', 'mem'])
    expect(listed.entries.find((e) => e.session === 'durable')!.body).toBe('{}')

    s.fail.list = new Error('list failed')
    listed = await j.entries({ ...scope, item: 'i1' })
    expect(listed.entries.map((e) => e.session).sort()).toEqual(['durable', 'mem'])
    s.fail.list = undefined

    s.fail.get = new Error('get failed')
    expect((await j.read(entry({ session: 'mem' })))?.session).toBe('mem')
    s.fail.get = undefined
    expect(await j.read(entry({ session: 'nowhere' }))).toBeUndefined()

    s.fail.delete = new Error('delete failed')
    await j.remove(entry({ session: 'mem' }))
    expect(await j.read(entry({ session: 'mem' }))).toBeUndefined()
    s.fail.delete = undefined

    s.fail.clear = new Error('clear failed')
    await expect(j.logout(scope)).resolves.toBeUndefined()
    // The durable store could not be cleared, so its entry remains.
    expect((await j.read(entry({ session: 'durable' })))?.body).toBe('{}')
  })

  test('broken records from the memory fallback are reported, not hidden', async () => {
    const s = scripted()
    const j = new Journal(s.store)
    s.fail.put = new JournalError('quota')
    await j.write(entry({ session: 'ok' }))
    const fallback = (j as unknown as { fallback: MemoryJournal }).fallback
    fallback.records.set(keyId(entry({ session: 'bad' })), { nonsense: true })
    const { entries, broken } = await j.entries({ ...scope, item: 'i1' })
    expect(entries.map((e) => e.session)).toEqual(['ok'])
    expect(broken).toEqual([{ nonsense: true }])
  })

  test('memory journal quota accounts for replaced records', async () => {
    const m = new MemoryJournal({ quota: JSON.stringify(entry()).length + 50 })
    await m.put(entry())
    await expect(m.put(entry({ body: '{"x":1}' }))).resolves.toBeUndefined()
    await expect(m.put(entry({ session: 'second' }))).rejects.toMatchObject({ reason: 'quota' })
    expect(await m.get(entry({ session: 'none' }))).toBeUndefined()
    expect(await m.list(scope)).toHaveLength(1)
    const denied = new MemoryJournal({ deny: true })
    await expect(denied.get(entry())).rejects.toMatchObject({ reason: 'denied' })
    await expect(denied.list(scope)).rejects.toBeInstanceOf(JournalError)
    await expect(denied.delete(entry())).rejects.toBeInstanceOf(JournalError)
    await expect(denied.clear(scope)).rejects.toBeInstanceOf(JournalError)
  })
})

/* ───────────── Legacy drafts ───────────── */

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: vi.fn((k: string) => data.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
    removeItem: vi.fn((k: string) => void data.delete(k)),
  }
}

describe('legacy draft import edge cases', () => {
  const docBody = JSON.stringify(fixtures.doc.existing)
  const opts = { scope, item: 'i1', kind: 'doc', device: 'Test', now: 9 }

  test('nothing to import when storage is empty or unreadable', async () => {
    const empty = storage()
    expect(await importLegacyDraft({ ...opts, journal: Journal.memory(), storage: empty })).toEqual({
      status: 'none',
    })
    const throwing = storage()
    throwing.getItem.mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(await importLegacyDraft({ ...opts, journal: Journal.memory(), storage: throwing })).toEqual({
      status: 'none',
    })
  })

  test('drafts from a newer format are preserved with a specific reason', async () => {
    const raw = JSON.stringify({ base: 1, body: future('doc') })
    const s = storage({ [legacyKey('u1', 'i1')]: raw })
    const r = await importLegacyDraft({ ...opts, journal: Journal.memory(), storage: s })
    expect(r).toEqual({
      status: 'preserved',
      recoveryKey: recoveryKeyPrefix('u1', 'i1') + 9,
      reason: 'Draft from a newer version of DevDrive',
    })
  })

  test('a negative or missing base is unreadable', async () => {
    const s = storage({ [legacyKey('u1', 'i1')]: JSON.stringify({ base: -1, body: docBody }) })
    expect(await importLegacyDraft({ ...opts, journal: Journal.memory(), storage: s })).toMatchObject({
      status: 'preserved',
      reason: 'Unreadable draft',
    })
    const n = storage({ [legacyKey('u1', 'i1')]: 'null' })
    expect(await importLegacyDraft({ ...opts, journal: Journal.memory(), storage: n })).toMatchObject({
      reason: 'Unreadable draft',
    })
  })

  test('keeps the original when the recovery copy does not read back', async () => {
    const s = storage({ [legacyKey('u1', 'i1')]: 'garbage' })
    s.setItem.mockImplementation(() => {})
    const r = await importLegacyDraft({ ...opts, journal: Journal.memory(), storage: s })
    expect(r).toEqual({ status: 'kept', reason: 'Unreadable draft' })
    expect(s.data.get(legacyKey('u1', 'i1'))).toBe('garbage')
  })

  test('keeps the original when the journal reads back something else', async () => {
    const s = storage({ [legacyKey('u1', 'i1')]: JSON.stringify({ base: 4, body: docBody }) })
    const journal = Journal.memory()
    vi.spyOn(journal, 'read').mockResolvedValue(undefined)
    expect(await importLegacyDraft({ ...opts, journal, storage: s })).toEqual({
      status: 'kept',
      reason: 'Read-back mismatch',
    })
    vi.spyOn(journal, 'read').mockResolvedValue({ ...entry(), body: docBody, base: 3 })
    expect((await importLegacyDraft({ ...opts, journal, storage: s })).status).toBe('kept')
    vi.spyOn(journal, 'read').mockResolvedValue({ ...entry(), body: 'other', base: 4 })
    expect((await importLegacyDraft({ ...opts, journal, storage: s })).status).toBe('kept')
    expect(s.removeItem).not.toHaveBeenCalled()
  })

  test('imports even when the original cannot be removed afterwards', async () => {
    const s = storage({ [legacyKey('u1', 'i1')]: JSON.stringify({ base: 4, body: docBody }) })
    s.removeItem.mockImplementation(() => {
      throw new Error('locked')
    })
    const journal = Journal.memory()
    const r = await importLegacyDraft({ ...opts, journal, storage: s })
    expect(r.status).toBe('imported')
    expect((await journal.entries({ ...scope, item: 'i1' })).entries).toHaveLength(1)
  })
})

/* ───────────── Channels and presence ───────────── */

describe('openChannel', () => {
  test('returns null without BroadcastChannel or when construction fails', () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    expect(openChannel()).toBeNull()
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new Error('not allowed')
        }
      },
    )
    expect(openChannel()).toBeNull()
    const made: string[] = []
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor(public name: string) {
          made.push(name)
        }
      },
    )
    expect(openChannel('custom')).not.toBeNull()
    expect(openChannel()).not.toBeNull()
    expect(made).toEqual(['custom', 'devdrive-editing'])
  })
})

describe('tab presence edge cases', () => {
  const me = { ...scope, item: 'i1', session: 'me' }

  test('without a channel start and stop are no-ops', () => {
    const p = new TabPresence(null, me, () => {
      throw new Error('never')
    })
    p.start()
    p.stop()
    expect(p.sessions).toEqual([])
  })

  test('ignores foreign, malformed and own messages; answers hellos; reports only changes', () => {
    const posted: unknown[] = []
    const channel: ChannelLike = {
      onmessage: null,
      postMessage: (m) => void posted.push(m),
      close: vi.fn(),
    }
    const changes: string[][] = []
    const p = new TabPresence(channel, me, (o) => changes.push(o))
    p.start()
    expect(posted).toEqual([{ type: 'hello', ...me }])
    const send = (data: unknown) => channel.onmessage!({ data })
    send(null)
    send({ type: 'hello', ...me, origin: 'https://evil.test', session: 'x' })
    send({ type: 'hello', ...me, account: 'u2', session: 'x' })
    send({ type: 'hello', ...me, item: 'i2', session: 'x' })
    send({ type: 'hello', ...me })
    expect(changes).toEqual([])
    send({ type: 'here', ...me, session: 'other' })
    expect(changes).toEqual([['other']])
    expect(posted).toHaveLength(1) // 'here' is not answered
    send({ type: 'hello', ...me, session: 'other' })
    expect(changes).toHaveLength(1) // already known
    expect(posted.at(-1)).toMatchObject({ type: 'here', session: 'me' })
    send({ type: 'bye', ...me, session: 'unknown' })
    expect(changes).toHaveLength(1)
    p.stop()
    expect(channel.onmessage).toBeNull()
    expect(channel.close).toHaveBeenCalled()
    expect(posted.at(-1)).toMatchObject({ type: 'bye' })
  })

  test('posting on a closed channel is ignored', () => {
    const channel: ChannelLike = {
      onmessage: null,
      postMessage: () => {
        throw new DOMException('closed', 'InvalidStateError')
      },
      close: () => {},
    }
    const p = new TabPresence(channel, me, () => {})
    expect(() => p.start()).not.toThrow()
    expect(() => p.stop()).not.toThrow()
  })
})

describe('describeDevice', () => {
  test.each([
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/120 Safari/537 Edg/120', 'Edge on Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Electron/30 Chrome/120', 'DevDrive Desktop on macOS'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:120) Gecko Firefox/120', 'Firefox on Linux'],
    ['Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537', 'Chrome on Android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17 Safari/604', 'Safari on iOS'],
    ['curl/8.0', 'Browser'],
    ['', 'Browser'],
  ])('%s → %s', (ua, expected) => {
    expect(describeDevice(ua)).toBe(expected)
  })

  test('defaults to the navigator user agent, or nothing without a navigator', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17) Safari/604' })
    expect(describeDevice()).toBe('Safari on iOS')
    vi.stubGlobal('navigator', undefined)
    expect(describeDevice()).toBe('Browser')
  })
})
