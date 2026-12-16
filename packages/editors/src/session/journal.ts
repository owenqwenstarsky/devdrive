// Local journal of unsaved editor work, scoped to instance origin, account, item and editor session.
//
// The browser adapter uses IndexedDB; tests use the in-memory adapter. Storage problems are explicit:
// quota and denied storage surface as a status the shell shows ("Couldn’t store changes on this
// device"), and the session falls back to memory so editing continues. Nothing here depends on a
// network request at unload; beforeunload only warns when neither the journal nor the server holds
// the newest edit.
import { inspect } from '../model/validate'

export type JournalScope = { origin: string; account: string }
export type JournalKey = JournalScope & { item: string; session: string }

export type JournalEntry = JournalKey & {
  kind: string
  /** Revision the body is based on. */
  base: number
  body: string
  /** Local edit sequence included in the body. */
  sequence: number
  /** Highest sequence the server had acknowledged when this entry was written. */
  acked: number
  /** Native format version of the body. */
  format: number
  /** Short device description ("Chrome on macOS"). */
  device: string
  /** Clock time of the last write (ms). */
  updated: number
  name?: string
}

export type JournalFailure = 'quota' | 'denied' | 'unavailable'
export class JournalError extends Error {
  constructor(
    public reason: JournalFailure,
    message: string = reason,
  ) {
    super(message)
    this.name = 'JournalError'
  }
}

/** Raw storage adapter. Implementations throw JournalError. */
export interface JournalStore {
  put(entry: JournalEntry): Promise<void>
  get(key: JournalKey): Promise<unknown>
  /** Every record in scope (optionally for one item). Records are returned as stored, unchecked. */
  list(scope: JournalScope & { item?: string }): Promise<unknown[]>
  delete(key: JournalKey): Promise<void>
  /** Remove everything for an account (logout). */
  clear(scope: JournalScope): Promise<void>
}

const sep = '\u0000'
export const keyId = (k: JournalKey) => [k.origin, k.account, k.item, k.session].join(sep)
const itemScope = (s: JournalScope & { item: string }) => [s.origin, s.account, s.item].join(sep)
const accountScope = (s: JournalScope) => [s.origin, s.account].join(sep)

/** In-memory adapter (tests, and the fallback when IndexedDB is unavailable or denied). */
export class MemoryJournal implements JournalStore {
  readonly records = new Map<string, unknown>()
  /** Optional byte budget to simulate quota failures. */
  constructor(private readonly options: { quota?: number; deny?: boolean } = {}) {}
  private check() {
    if (this.options.deny) throw new JournalError('denied', 'Storage is not allowed')
  }
  private size() {
    let n = 0
    for (const v of this.records.values()) n += JSON.stringify(v).length
    return n
  }
  async put(entry: JournalEntry) {
    this.check()
    const id = keyId(entry)
    if (this.options.quota !== undefined) {
      const prev = this.records.get(id)
      const next = this.size() - (prev ? JSON.stringify(prev).length : 0) + JSON.stringify(entry).length
      if (next > this.options.quota) throw new JournalError('quota', 'Local storage is full')
    }
    this.records.set(id, structuredClone(entry))
  }
  async get(key: JournalKey) {
    this.check()
    const v = this.records.get(keyId(key))
    return v === undefined ? undefined : structuredClone(v)
  }
  async list(scope: JournalScope & { item?: string }) {
    this.check()
    const prefix = scope.item
      ? itemScope({ ...scope, item: scope.item }) + sep
      : accountScope(scope) + sep
    return [...this.records.entries()]
      .filter(([id]) => id.startsWith(prefix))
      .map(([, v]) => structuredClone(v))
  }
  async delete(key: JournalKey) {
    this.check()
    this.records.delete(keyId(key))
  }
  async clear(scope: JournalScope) {
    this.check()
    const prefix = accountScope(scope) + sep
    for (const id of [...this.records.keys()]) if (id.startsWith(prefix)) this.records.delete(id)
  }
}

function mapIdbError(e: unknown): JournalError {
  const name = (e as { name?: string })?.name
  if (name === 'QuotaExceededError') return new JournalError('quota', 'Local storage is full')
  if (name === 'SecurityError' || name === 'InvalidAccessError' || name === 'NotAllowedError')
    return new JournalError('denied', 'Storage is not allowed in this browser window')
  return new JournalError('unavailable', (e as Error)?.message || 'Local storage is unavailable')
}

const STORE = 'entries'

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(mapIdbError(req.error))
  })
}

/** IndexedDB adapter. Records carry their key and scope strings for index lookups. */
export class IndexedDBJournal implements JournalStore {
  private constructor(private readonly db: IDBDatabase) {}

  static open(
    factory: IDBFactory | undefined = globalThis.indexedDB,
    name = 'devdrive-editor-journal',
    timeout = 5000,
  ) {
    return new Promise<IndexedDBJournal>((resolve, reject) => {
      if (!factory) return reject(new JournalError('denied', 'IndexedDB is unavailable'))
      let req: IDBOpenDBRequest
      try {
        req = factory.open(name, 1)
      } catch (e) {
        return reject(mapIdbError(e))
      }
      // Some browsers never answer an open request (seen in Safari). Give up so the editor still
      // loads, using the memory journal; a late success is closed rather than leaked.
      let settled = false
      const timer = setTimeout(() => {
        settled = true
        reject(new JournalError('unavailable', 'Local storage did not respond'))
      }, timeout)
      const settle = (fn: () => void) => {
        clearTimeout(timer)
        if (settled) return
        settled = true
        fn()
      }
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: 'id' })
        store.createIndex('item', 'itemScope')
        store.createIndex('account', 'accountScope')
      }
      req.onsuccess = () => {
        if (settled) return req.result.close()
        settle(() => resolve(new IndexedDBJournal(req.result)))
      }
      req.onerror = () => settle(() => reject(mapIdbError(req.error)))
      req.onblocked = () =>
        settle(() => reject(new JournalError('unavailable', 'Local storage is busy in another tab')))
    })
  }

  private tx(mode: IDBTransactionMode) {
    try {
      return this.db.transaction(STORE, mode).objectStore(STORE)
    } catch (e) {
      throw mapIdbError(e)
    }
  }

  async put(entry: JournalEntry) {
    const store = this.tx('readwrite')
    await wrap(
      store.put({
        ...entry,
        id: keyId(entry),
        itemScope: itemScope(entry),
        accountScope: accountScope(entry),
      }),
    )
    await new Promise<void>((resolve, reject) => {
      store.transaction.oncomplete = () => resolve()
      store.transaction.onerror = () => reject(mapIdbError(store.transaction.error))
      store.transaction.onabort = () => reject(mapIdbError(store.transaction.error))
    })
  }
  async get(key: JournalKey) {
    return strip(await wrap(this.tx('readonly').get(keyId(key))))
  }
  async list(scope: JournalScope & { item?: string }) {
    const store = this.tx('readonly')
    const rows = scope.item
      ? await wrap(store.index('item').getAll(itemScope({ ...scope, item: scope.item })))
      : await wrap(store.index('account').getAll(accountScope(scope)))
    return rows.map(strip)
  }
  async delete(key: JournalKey) {
    await wrap(this.tx('readwrite').delete(keyId(key)))
  }
  async clear(scope: JournalScope) {
    const store = this.tx('readwrite')
    const keys = await wrap(store.index('account').getAllKeys(accountScope(scope)))
    for (const k of keys) await wrap(store.delete(k))
  }
}

function strip(v: unknown) {
  if (!v || typeof v !== 'object') return v
  const { id: _id, itemScope: _i, accountScope: _a, ...rest } = v as Record<string, unknown>
  return rest
}

/** True when a stored record has every field a journal entry needs. */
export function isEntry(v: unknown): v is JournalEntry {
  if (!v || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  return (
    ['origin', 'account', 'item', 'session', 'kind', 'body', 'device'].every(
      (k) => typeof e[k] === 'string',
    ) && ['base', 'sequence', 'acked', 'format', 'updated'].every((k) => typeof e[k] === 'number')
  )
}

export type JournalStatus = 'ok' | 'memory' | 'denied' | 'quota' | 'unavailable'

/** Journal facade with status reporting and memory fallback. */
export class Journal {
  private listeners = new Set<(s: JournalStatus) => void>()
  private fallback: MemoryJournal | null = null

  constructor(
    private store: JournalStore,
    private current: JournalStatus = 'ok',
  ) {}

  /** Open IndexedDB, falling back to memory (status 'denied' or 'memory') when it is unavailable. */
  static async open(factory?: IDBFactory | null): Promise<Journal> {
    try {
      const db = await IndexedDBJournal.open(
        factory === null ? undefined : (factory ?? globalThis.indexedDB),
      )
      return new Journal(db, 'ok')
    } catch (e) {
      const reason = e instanceof JournalError ? e.reason : 'unavailable'
      return new Journal(new MemoryJournal(), reason === 'denied' ? 'denied' : 'memory')
    }
  }

  static memory() {
    return new Journal(new MemoryJournal(), 'ok')
  }

  /** 'ok' while changes are durable on this device. */
  get status() {
    return this.current
  }
  /** True when writes reach durable local storage. */
  get durable() {
    return this.current === 'ok'
  }

  onStatus(fn: (s: JournalStatus) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private set(s: JournalStatus) {
    if (s === this.current) return
    this.current = s
    for (const l of this.listeners) l(s)
  }

  /** Store an entry. On quota or denied storage keeps it in memory and reports the status. */
  async write(entry: JournalEntry): Promise<JournalStatus> {
    try {
      await this.store.put(entry)
      if (this.current === 'quota' || this.current === 'unavailable') this.set('ok')
      return this.current
    } catch (e) {
      const reason = e instanceof JournalError ? e.reason : 'unavailable'
      this.fallback ??= new MemoryJournal()
      await this.fallback.put(entry)
      this.set(reason)
      return reason
    }
  }

  /** Read an entry back (durable store first, then the memory fallback). */
  async read(key: JournalKey): Promise<JournalEntry | undefined> {
    try {
      const v = await this.store.get(key)
      if (isEntry(v)) return v
    } catch {
      // fall through to memory
    }
    const m = await this.fallback?.get(key)
    return isEntry(m) ? m : undefined
  }

  /** Entries for an item. Records that are not valid entries are returned separately, never deleted. */
  async entries(
    scope: JournalScope & { item: string },
  ): Promise<{ entries: JournalEntry[]; broken: unknown[] }> {
    let rows: unknown[] = []
    try {
      rows = await this.store.list(scope)
    } catch {
      // storage unavailable: memory fallback only
    }
    if (this.fallback) {
      const seen = new Set(rows.filter(isEntry).map(keyId))
      for (const r of await this.fallback.list(scope))
        if (!isEntry(r) || !seen.has(keyId(r))) rows.push(r)
    }
    return { entries: rows.filter(isEntry), broken: rows.filter((r) => !isEntry(r)) }
  }

  async remove(key: JournalKey) {
    await this.fallback?.delete(key)
    try {
      await this.store.delete(key)
    } catch {
      // Nothing to remove when storage is unavailable.
    }
  }

  /** Sign-out: remove every entry for the account on this origin. */
  async logout(scope: JournalScope) {
    await this.fallback?.clear(scope)
    try {
      await this.store.clear(scope)
    } catch {
      // ignore
    }
  }
}

/* ───────────────────────── Legacy localStorage drafts ───────────────────────── */

type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export const legacyKey = (account: string, item: string) => 'draft:' + account + ':' + item
export const recoveryKeyPrefix = (account: string, item: string) =>
  'devdrive-recovery:' + account + ':' + item + ':'

export type LegacyImport =
  | { status: 'none' }
  | { status: 'imported'; entry: JournalEntry }
  /** Malformed data moved to a recovery key (never deleted). */
  | { status: 'preserved'; recoveryKey: string; reason: string }
  /** Left in place because the journal or the recovery key could not be written. */
  | { status: 'kept'; reason: string }

export const LEGACY_SESSION = 'legacy-local'

/**
 * Move an old `draft:<userId>:<itemId>` localStorage draft ({ base, body }) into the journal. The
 * original is removed only after the body validates and reads back identically from the journal.
 * Malformed data is copied to a recovery key first and kept if that copy fails.
 */
export async function importLegacyDraft(options: {
  storage: KeyValue
  journal: Journal
  scope: JournalScope
  item: string
  kind: string
  device: string
  now: number
}): Promise<LegacyImport> {
  const { storage, journal, scope, item, kind, now } = options
  const key = legacyKey(scope.account, item)
  let raw: string | null
  try {
    raw = storage.getItem(key)
  } catch {
    return { status: 'none' }
  }
  if (raw === null) return { status: 'none' }
  let parsed: { base?: unknown; body?: unknown } | null = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = null
  }
  const body = parsed && typeof parsed.body === 'string' ? parsed.body : null
  const base = parsed && typeof parsed.base === 'number' && parsed.base >= 0 ? parsed.base : null
  const check = body !== null ? inspect(body, kind) : null
  if (body === null || base === null || !check || check.status !== 'ok') {
    const reason =
      body === null || base === null
        ? 'Unreadable draft'
        : check?.status === 'future'
          ? 'Draft from a newer version of DevDrive'
          : 'Draft failed validation'
    const recoveryKey = recoveryKeyPrefix(scope.account, item) + now
    try {
      storage.setItem(recoveryKey, raw)
      if (storage.getItem(recoveryKey) !== raw) throw Error('read-back mismatch')
      storage.removeItem(key)
      return { status: 'preserved', recoveryKey, reason }
    } catch {
      return { status: 'kept', reason }
    }
  }
  const entry: JournalEntry = {
    ...scope,
    item,
    session: LEGACY_SESSION,
    kind,
    base,
    body,
    sequence: 1,
    acked: 0,
    format: check.version,
    device: options.device,
    updated: now,
  }
  const status = await journal.write(entry)
  if (status !== 'ok') return { status: 'kept', reason: 'Couldn’t store the draft on this device' }
  const back = await journal.read(entry)
  if (!back || back.body !== body || back.base !== base)
    return { status: 'kept', reason: 'Read-back mismatch' }
  try {
    storage.removeItem(key)
  } catch {
    // Leaving the original in place is harmless: the next import sees identical content.
  }
  return { status: 'imported', entry }
}

/* ───────────────────────── Multiple tabs ───────────────────────── */

export type ChannelLike = {
  postMessage: (m: unknown) => void
  close: () => void
  onmessage: ((e: { data: unknown }) => void) | null
}

export function openChannel(name = 'devdrive-editing'): ChannelLike | null {
  if (typeof BroadcastChannel === 'undefined') return null
  try {
    return new BroadcastChannel(name) as unknown as ChannelLike
  } catch {
    return null
  }
}

type PresenceMessage = {
  type: 'hello' | 'here' | 'bye'
  origin: string
  account: string
  item: string
  session: string
}

/**
 * Detect other tabs editing the same file. Each tab announces itself, answers announcements and
 * says goodbye on close; `onChange` receives the other sessions currently open.
 */
export class TabPresence {
  private others = new Set<string>()
  constructor(
    private readonly channel: ChannelLike | null,
    private readonly me: JournalKey,
    private readonly onChange: (others: string[]) => void,
  ) {}

  start() {
    if (!this.channel) return
    this.channel.onmessage = (e) => this.receive(e.data as PresenceMessage)
    this.post('hello')
  }

  stop() {
    if (!this.channel) return
    this.post('bye')
    this.channel.onmessage = null
    this.channel.close()
  }

  get sessions() {
    return [...this.others]
  }

  private post(type: PresenceMessage['type']) {
    const { origin, account, item, session } = this.me
    try {
      this.channel?.postMessage({ type, origin, account, item, session } satisfies PresenceMessage)
    } catch {
      // A closed channel cannot post; nothing to do.
    }
  }

  private receive(m: PresenceMessage) {
    if (!m || m.item !== this.me.item || m.account !== this.me.account || m.origin !== this.me.origin)
      return
    if (m.session === this.me.session) return
    const before = this.others.size
    if (m.type === 'bye') this.others.delete(m.session)
    else this.others.add(m.session)
    if (m.type === 'hello') this.post('here')
    if (this.others.size !== before) this.onChange(this.sessions)
  }
}

/* ───────────────────────── Leaving the page ───────────────────────── */

/** True when the newest edit is held by neither the local journal nor the server. */
export const unprotected = (s: { sequence: number; journaled: number; acked: number }) =>
  s.sequence > Math.max(s.journaled, s.acked)

/** Warn before unload only while edits are unprotected. Returns a cleanup function. */
export function guardUnload(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  unsafe: () => boolean,
) {
  const handler = (e: BeforeUnloadEvent) => {
    if (!unsafe()) return
    e.preventDefault()
    e.returnValue = ''
  }
  target.addEventListener('beforeunload', handler)
  return () => target.removeEventListener('beforeunload', handler)
}

/** Short device description for recovery comparisons. */
export function describeDevice(ua = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Electron\//.test(ua)
      ? 'DevDrive Desktop'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser'
  const os = /Mac OS X|Macintosh/.test(ua)
    ? 'macOS'
    : /Windows/.test(ua)
      ? 'Windows'
      : /iPhone|iPad/.test(ua)
        ? 'iOS'
        : /Android/.test(ua)
          ? 'Android'
          : /Linux/.test(ua)
            ? 'Linux'
            : ''
  return os ? browser + ' on ' + os : browser
}
