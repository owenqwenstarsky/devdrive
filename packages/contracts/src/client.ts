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
}
export type State = {
  me: { handle: string; email: string; id: string; admin: boolean }
  items: Item[]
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
    await request(path, {})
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
