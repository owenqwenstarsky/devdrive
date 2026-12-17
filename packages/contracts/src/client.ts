export type Item = {
  id: string
  name: string
  parent: string | null
  kind: string
  owner: string
  level: number
  head: number
  size: number
  updated: string
  trashed: string | null
  star: boolean
  tags: string[]
  /** Comment capability (view + comment and suggest). Implied by level >= 2. */
  comment?: boolean
  /** Live (simultaneous) editing is on for this native file. */
  live?: boolean
}
export type State = {
  me: { handle: string; email: string; id: string; admin: boolean }
  items: Item[]
  instance: { name: string; banner: string; quota: number; retention: number }
  usage: { max: number; used: number }
  cursor: number
  next: string | null
}
/** What the current person may do with an item. Server-computed; the client mirrors it. */
export type Capabilities = {
  level: number
  view: boolean
  /** Post comments and replies. */
  comment: boolean
  /** Propose changes (suggestions) for an editor to accept. */
  suggest: boolean
  edit: boolean
  /** Accept or reject suggestions. */
  accept: boolean
  share: boolean
  owner: boolean
  copy: boolean
  download: boolean
  present: boolean
}
/** Stable position in a Docs tab: block ID plus character offset within that block's text. */
export type RelPos = { block: string; offset: number }
/** Versioned review anchor. Quote context lets a moved anchor be re-found without stealing duplicates. */
export type CommentTarget =
  | {
      v: 1
      kind: 'doc'
      tab: string
      from: RelPos
      to: RelPos
      quote: string
      prefix: string
      suffix: string
    }
  | { v: 1; kind: 'sheet'; tab: string; range: { r0: string; c0: string; r1: string; c1: string } }
  | { v: 1; kind: 'slides'; slide: string; object?: string; quote?: string }
export type CommentInfo = {
  id: string
  author: string
  authorId?: string | null
  text: string
  /** Legacy quote text, 'Document', or a Git discussion key. */
  anchor: string
  created: string
  updated?: string | null
  thread?: string | null
  resolved?: string | null
  resolvedBy?: string | null
  assignee?: string | null
  mentions: string[]
  target?: CommentTarget | null
  base?: number | null
  deleted?: string | null
}
export type DraftInfo = {
  session: string
  base: number
  body: string
  sequence: number
  format: number
  device: string
  created: string
  updated: string
}
export type RevisionInfo = {
  number: number
  created: string
  size: number
  digest?: string | null
  /** Author handle. */
  author?: string
  label?: string | null
  format?: number | null
}
/** Native format negotiation for this item's kind. */
export type FormatInfo = {
  /** Format version of the head revision (1 for legacy rows, 0 when empty). */
  head: number
  /** Version writes to this item must use: the kind's writer, never below the head's format. */
  write: number
  /** Versions this server accepts. */
  read: number[]
  /** Whether live sessions may start for this kind. */
  collab: boolean
}
export type Member = { id: string; handle: string; email?: string; level: number; comment: boolean }
export type Detail = {
  body?: string
  head: number
  /** Most recent draft for this person (legacy field kept for older callers). */
  draft?: DraftInfo
  /** Every draft this person has for the item, one per editor session. */
  drafts?: DraftInfo[]
  comments: CommentInfo[]
  grants: { email: string; edit: boolean; comment?: boolean }[]
  revisions: RevisionInfo[]
  format?: FormatInfo
  caps?: Capabilities
  live?: boolean
  /** People with access, for mentions and assignment. */
  members?: Member[]
}
/** Draft write acknowledgement. `sequence` is the durable sequence for this session. */
export type DraftAck = { session: string; sequence: number; updated: string }
/** Response to save and restoreVersion: the updated item and the revision that holds the content. */
export type SaveResult = Item & { revision: number; session?: string; sequence?: number | null }
/** A Drive item resolved by ID (for example an image inserted into a document). */
export type AssetInfo = {
  id: string
  name: string
  kind: string
  head: number
  size: number
  updated: string
}
/**
 * Request fields for draft and save (see packages/domain/src/items.ts).
 * draft:  { id, base, value, session, sequence, writer, device } -> DraftAck
 * save:   { id, base, value, session, sequence, writer, request, label? } -> SaveResult
 */
export type WriteRequest = {
  id: string
  /** Revision the body was edited from. Saves require it to be the current head. */
  base: number
  value: string
  session?: string
  sequence?: number
  /** Format version the client writes (FormatInfo.write). Omitted means 1. */
  writer?: number
  device?: string
  /** Idempotency key: retrying a save with the same key returns the same revision. */
  request?: string
  label?: string
}
/** Typed error codes returned with failures. */
export type ErrorCode =
  | 'stale_head'
  | 'stale_draft'
  | 'writer_outdated'
  | 'too_large'
  | 'quota'
  | 'storage_full'
  | 'unavailable'
  | 'forbidden'
  | 'invalid'
  | 'protected'
  | 'conflict'
  | 'generation'
export type Desktop = {
  connect: (url: string) => Promise<string>
  instance: () => Promise<string>
  logout: () => Promise<void>
  sync: (
    folders?: string[],
    paused?: boolean,
  ) => Promise<{ folders: string[]; root: string; status: string; paused: boolean; activity: string[] }>
}
declare global {
  interface Window {
    desktop?: Desktop
  }
}
export const api = (path: string) => '/api/v1/' + path
export const media = (x: Item, query = '') => api('download/' + x.id + '?v=' + x.head + query)
export class RequestError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: ErrorCode,
    public details?: Record<string, unknown>,
  ) {
    super(message)
  }
}
/** True for failures where retrying the same request later may succeed. */
export const retryable = (e: unknown) =>
  !(e instanceof RequestError) || e.status >= 500 || e.status === 408 || e.status === 429
export async function request<T>(path: string, b?: object, method = b ? 'POST' : 'GET'): Promise<T> {
  const res = await fetch(api(path), {
    method,
    headers: { 'x-devdrive': '1' },
    body: b instanceof Blob ? b : b ? JSON.stringify(b) : undefined,
    cache: 'no-store',
  })
  // Proxies and crashed servers may answer with HTML or nothing; never let parsing hide the status.
  const text = await res.text()
  let data: { error?: unknown; code?: ErrorCode; details?: Record<string, unknown> } | undefined
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    data = undefined
  }
  if (!res.ok) {
    let message = typeof data?.error === 'string' && data.error ? data.error : failure(res.status)
    // Generic validation failures name the first field that was rejected, so people know what to fix.
    const issues = data?.details?.issues
    if (
      message === 'Check the supplied fields' &&
      Array.isArray(issues) &&
      typeof issues[0] === 'string'
    )
      message += ' (' + issues[0] + ')'
    throw new RequestError(message, res.status, data?.code, data?.details)
  }
  if (data === undefined) throw new RequestError('Unexpected response from server', res.status)
  return data as T
}
/** Message for a failure without a usable JSON body. */
export function failure(status: number) {
  if (status === 401) return 'Sign in to continue'
  if (status === 413) return 'Request too large'
  if (status === 429) return 'Too many requests. Try again shortly.'
  if (status === 507) return 'Server storage is full'
  if (status >= 500) return 'Server unavailable. Try again.'
  return 'Request failed (' + status + ')'
}
export const action = <T = Item>(op: string, data: object = {}) => request<T>('items', { ...data, op })
export const detail = (id: string, base?: number) => action<Detail>('detail', { id, base })
export async function snapshot() {
  const s = await request<State>('items')
  const seen = new Set<string>()
  while (s.next) {
    if (seen.has(s.next)) throw Error('Inventory changed. Refresh to retry.')
    seen.add(s.next)
    const extra = await request<State>('items?after=' + s.next)
    s.items.push(...extra.items)
    s.next = extra.next
  }
  return s
}
/**
 * Upload IDs kept in sessionStorage so a reload resumes the upload. Storage can be disabled or full
 * (some private modes throw on access); the upload then simply starts over next time.
 */
const resumable = {
  get(key: string) {
    try {
      return globalThis.sessionStorage?.getItem(key) ?? null
    } catch {
      return null
    }
  },
  set(key: string, id: string) {
    try {
      globalThis.sessionStorage?.setItem(key, id)
    } catch {
      // Not resumable after a reload.
    }
  },
  remove(key: string) {
    try {
      globalThis.sessionStorage?.removeItem(key)
    } catch {
      // Nothing stored.
    }
  },
}
export async function upload(
  file: File,
  parent: string | null,
  progress: (n: number) => void,
  x?: Item,
  scope = '',
) {
  const key = JSON.stringify([scope, parent, x?.id, x?.head, file.name, file.size, file.lastModified])
  let id = resumable.get(key)
  if (!id) {
    id = (
      await request<{ id: string }>('uploads', {
        parent,
        name: file.name,
        size: file.size,
        id: x?.id,
        base: x?.head,
      })
    ).id
    resumable.set(key, id)
  }
  const path = 'uploads/' + id
  try {
    let { offset } = await request<{ offset: number }>(path)
    while (offset < file.size) {
      const chunk = file.slice(offset, offset + 4194304)
      offset = (await request<{ offset: number }>(path + '?offset=' + offset, chunk, 'PATCH')).offset
      progress(offset / file.size)
    }
    await request(path, {})
    resumable.remove(key)
  } catch (e) {
    if (e instanceof RequestError && [404, 409].includes(e.status)) {
      resumable.remove(key)
      await request(path, undefined, 'DELETE').catch(() => {})
    }
    throw e
  }
}
export function bytes(n: number) {
  const i = Math.min(4, Math.max(0, Math.floor(Math.log(n || 1) / Math.log(1024))))
  return +(n / 1024 ** i).toFixed(1) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
