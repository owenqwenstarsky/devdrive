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
  /** Mount id for items stored in a mounted host folder; null for My Drive. */
  mount?: string | null
  /** When a mounted trash entry is permanently deleted; My Drive trash uses instance retention. */
  expires?: string | null
}
/** A mounted folder the current user can open. Level: Viewer 1, Editor 2, Administrator 3. */
export type MountSummary = {
  id: string
  item: string
  name: string
  writable: boolean
  available: boolean
  seen: string
  level: number
  error: string | null
}
/** One page of a mounted folder, read from the host filesystem. */
export type Listing = {
  items: Item[]
  next: string | null
  total: number
  folder: string
  mount: MountSummary
}
export type Conflict = 'keep' | 'replace' | 'skip'
export type MountMember = { user: string; edit: boolean; email?: string; name?: string; handle?: string }
export type MountRow = {
  id: string
  name: string
  root: string
  path: string
  item: string
  writable: boolean
  hidden: boolean
  watch: boolean
  retention: number
  disabled: boolean
  available: boolean
  error: string | null
  seen: string
  checked: string
  scanned: string | null
  trashBytes: number
  members: MountMember[]
  scan: {
    started: string
    finished: string | null
    directories: number
    entries: number
    error: string | null
  } | null
  capacity: { total: number; free: number } | null
  indexed: number
  trashCount: number
  failed: number
  trashWarning: boolean
}
export type MountAdmin = {
  roots: string[]
  mounts: MountRow[]
  filesystems: { total: number; free: number; mounts: string[] }[]
}
export type Root = { name: string; available: boolean; writable: boolean; total?: number; free?: number }
export type Directory = {
  root: string
  path: string
  name: string
  writable: boolean
  total?: number
  free?: number
  mount: string | null
  blocked: string | null
  directories: { name: string; path: string; mount: string | null; blocked: string | null }[]
}
export type Account = { id: string; name: string; email: string; handle: string; admin: boolean }
export type State = {
  me: { handle: string; email: string; id: string; admin: boolean }
  items: Item[]
  mounts?: MountSummary[]
  instance: { name: string; banner: string; quota: number; retention: number }
  usage: { max: number; used: number }
  cursor: number
  next: string | null
}
export type Detail = {
  body?: string
  head: number
  draft?: { body: string; base: number }
  comments: { author: string; text: string; anchor: string }[]
  grants: { email: string; edit: boolean }[]
  revisions: { number: number; created: string; size: number; digest?: string }[]
}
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
  ) {
    super(message)
  }
}
export async function request<T>(path: string, b?: object, method = b ? 'POST' : 'GET'): Promise<T> {
  const res = await fetch(api(path), {
    method,
    headers: { 'x-devdrive': '1' },
    body: b instanceof Blob ? b : b ? JSON.stringify(b) : undefined,
    cache: 'no-store',
  })
  const data = await res.json()
  if (!res.ok) throw new RequestError(data.error || 'Request failed', res.status)
  return data
}
export const action = <T = Item>(op: string, data: object = {}) => request<T>('items', { ...data, op })
export const detail = (id: string, base?: number) => action<Detail>('detail', { id, base })
export const browse = (id: string, after = '', limit?: number) =>
  request<Listing>(
    'browse/' + id + '?' + new URLSearchParams({ after, ...(limit ? { limit: String(limit) } : {}) }),
  )
export const mountAction = <T>(op: string, data: object = {}) => request<T>('mounts', { ...data, op })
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
export async function upload(
  file: File,
  parent: string | null,
  progress: (n: number) => void,
  x?: Item,
  scope = '',
  conflict: Conflict | '' = '',
) {
  const key = JSON.stringify([scope, parent, x?.id, x?.head, file.name, file.size, file.lastModified])
  let id = sessionStorage.getItem(key)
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
    sessionStorage.setItem(key, id)
  }
  const path = 'uploads/' + id
  try {
    let { offset } = await request<{ offset: number }>(path)
    while (offset < file.size) {
      const chunk = file.slice(offset, offset + 4194304)
      offset = (await request<{ offset: number }>(path + '?offset=' + offset, chunk, 'PATCH')).offset
      progress(offset / file.size)
    }
    await request(path + (conflict ? '?conflict=' + conflict : ''), {})
    sessionStorage.removeItem(key)
  } catch (e) {
    if (e instanceof RequestError && [404, 409].includes(e.status)) {
      sessionStorage.removeItem(key)
      await request(path, undefined, 'DELETE').catch(() => {})
    }
    throw e
  }
}
export function bytes(n: number) {
  const i = Math.min(4, Math.max(0, Math.floor(Math.log(n || 1) / Math.log(1024))))
  return +(n / 1024 ** i).toFixed(1) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
