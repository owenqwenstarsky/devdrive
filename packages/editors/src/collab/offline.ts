// Native editor offline cache in the desktop app. The main process stores editor drafts and pending
// live operations in an app-managed directory under userData, scoped to the signed-in instance and
// account and kept apart from synced folders. The renderer only sees this narrow, validated API.
import {
  Journal,
  JournalError,
  type JournalEntry,
  type JournalKey,
  type JournalScope,
  type JournalStore,
} from '../session/journal'

/** One cached record: any JSON object with its editor session ID (at most 8 MB serialized). */
export type CacheRecord = { session: string; updated: number; [key: string]: unknown }
export type CacheSummary = { item: string; sessions: string[]; updated: number; bytes: number }

export type DesktopEditorCache = {
  /** Every cached record for an item (one per editor session). */
  get: (account: string, item: string) => Promise<CacheRecord[]>
  /** Insert or replace the record for entry.session. Rejects when the cache is full. */
  put: (account: string, item: string, entry: CacheRecord) => Promise<void>
  /** Remove one session's record, or every record for the item. */
  delete: (account: string, item: string, session?: string) => Promise<void>
  /** Items with cached records for an account. */
  list: (account: string) => Promise<CacheSummary[]>
  /** Remove everything cached for an account. */
  clear: (account: string) => Promise<void>
}

declare global {
  interface Window {
    desktopEditorCache?: DesktopEditorCache
  }
}

/** Limits enforced by the main process (mirrored here so the renderer can explain failures). */
export const CACHE_LIMITS = { entry: 8_000_000, sessions: 16, account: 200_000_000 }

export const desktopCache = (): DesktopEditorCache | null =>
  (typeof window !== 'undefined' && window.desktopEditorCache) || null

function mapError(e: unknown): JournalError {
  const message = (e as Error)?.message ?? ''
  if (/full|too large/i.test(message))
    return new JournalError('quota', 'The offline cache on this computer is full')
  return new JournalError('unavailable', 'The offline cache is unavailable')
}

async function guard<T>(run: () => Promise<T>) {
  try {
    return await run()
  } catch (e) {
    throw e instanceof JournalError ? e : mapError(e)
  }
}

/**
 * JournalStore backed by the desktop cache, for the session journal (use instead of IndexedDB when
 * running in the desktop app so drafts and pending operations survive restarts and stay
 * account-scoped). The main process scopes by the signed-in instance; `origin` is ignored.
 */
export function desktopJournal(cache: DesktopEditorCache | null = desktopCache()): JournalStore | null {
  if (!cache) return null
  const records = async (account: string, item: string) =>
    (await cache.get(account, item)).filter((r) => r && typeof r === 'object')
  return {
    put: (entry: JournalEntry) =>
      guard(() => cache.put(entry.account, entry.item, entry as unknown as CacheRecord)),
    get: (key: JournalKey) =>
      guard(async () => (await records(key.account, key.item)).find((r) => r.session === key.session)),
    list: (scope: JournalScope & { item?: string }) =>
      guard(async () => {
        if (scope.item) return records(scope.account, scope.item)
        const out: unknown[] = []
        for (const s of await cache.list(scope.account))
          out.push(...(await records(scope.account, s.item)))
        return out
      }),
    delete: (key: JournalKey) => guard(() => cache.delete(key.account, key.item, key.session)),
    clear: (scope: JournalScope) => guard(() => cache.clear(scope.account)),
  }
}

/**
 * The editor session's local journal: the desktop app's offline cache when running there (so unsaved
 * work survives a crash or quit in the account-scoped `editor-cache` folder), otherwise IndexedDB.
 */
export function openDeviceJournal(cache: DesktopEditorCache | null = desktopCache()): Promise<Journal> {
  const store = desktopJournal(cache)
  return store ? Promise.resolve(new Journal(store, 'ok')) : Journal.open()
}

/* ───────────────────────── Validation (shared with the desktop main process) ───────────────────────── */

export const ACCOUNT_PATTERN = /^[A-Za-z0-9_-]{1,100}$/
export const ITEM_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const SESSION_PATTERN = /^[A-Za-z0-9_.:-]{1,100}$/

/** Validate a record from the renderer. Throws an Error with a readable message. */
export function checkCacheRecord(entry: unknown): { record: CacheRecord; bytes: number } {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid cache entry')
  const r = entry as Record<string, unknown>
  if (typeof r.session !== 'string' || !SESSION_PATTERN.test(r.session))
    throw new Error('Invalid editor session')
  if (typeof r.updated !== 'number' || !Number.isFinite(r.updated))
    throw new Error('Invalid cache entry time')
  let json: string
  try {
    json = JSON.stringify(entry)
  } catch {
    throw new Error('Invalid cache entry')
  }
  const bytes = new TextEncoder().encode(json).length
  if (bytes > CACHE_LIMITS.entry) throw new Error('Cache entry too large')
  // Round-trip so only plain JSON is stored (no prototypes, functions or undefined holes).
  return { record: JSON.parse(json) as CacheRecord, bytes }
}

/** Replace the record for `next.session`. Throws when an item would exceed the session limit. */
export function mergeRecords(existing: readonly CacheRecord[], next: CacheRecord): CacheRecord[] {
  const rest = existing.filter((r) => r && r.session !== next.session)
  if (rest.length >= CACHE_LIMITS.sessions) throw new Error('Offline cache is full for this file')
  return [...rest, next]
}
