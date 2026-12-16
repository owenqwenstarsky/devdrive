export class Fault extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message)
  }
}
export function check(ok: unknown, message = 'Access denied', status = 403): asserts ok {
  if (!ok) throw new Fault(message, status)
}
export function name(value: string) {
  const n = value.normalize('NFC').trim()
  check(
    n.length && n.length <= 180 && !/[\\/\x00-\x1f]/.test(n) && n !== '.' && n !== '..',
    'Invalid file name',
    400,
  )
  return n
}
export type NodeInfo = {
  id: string
  parent: string | null
  owner: string
  trashed: unknown
  grants: { user: string; edit: boolean }[]
}
export function chain<T extends NodeInfo>(map: Map<string, T>, id: string) {
  const list: T[] = [],
    seen = new Set<string>()
  for (let key: string | null = id; key;) {
    const node = map.get(key)
    check(node && !seen.has(key), 'Unknown item', 404)
    seen.add(key)
    list.push(node)
    key = node.parent
  }
  return list
}
export function access(path: NodeInfo[], user: string, trash = false) {
  if (!path.length || (!trash && path.some((x) => x.trashed))) return 0
  if (path[0].owner === user) return 3
  if (path.some((x) => x.trashed)) return 0
  return path.reduce(
    (level, x) =>
      Math.max(level, ...x.grants.filter((g) => g.user === user).map((g) => (g.edit ? 2 : 1))),
    0,
  )
}
export function reserve(used: bigint, extra: bigint, quota: bigint) {
  check(extra >= 0 && (!quota || used + extra <= quota), 'Quota exceeded', 409)
}
export function nextOffset(offset: number, start: number, count: number, size: number) {
  check(
    start === offset && count > 0 && count <= 4194304 && start + count <= size,
    'Resume from current offset',
    409,
  )
  return start + count
}
export function fresh(base: number, head: number) {
  check(base === head, 'Revision changed. Save a copy or reload.', 409)
}
export function archiveSafe(s: string) {
  return !/(^|[\\/])\.\.([\\/]|$)|^[\\/]|:|\x00/.test(s)
}
export function page<T extends { id: string }>(rows: T[], after: string, limit = 100) {
  const i = after ? rows.findIndex((x) => x.id === after) + 1 : 0
  return {
    items: rows.slice(i, i + limit),
    next: i + limit < rows.length ? rows[i + limit - 1].id : null,
  }
}
/** Mounted items carry a reserved owner so no account receives implicit owner rights. */
export const mountOwner = (id: string) => 'mount:' + id
export const isMountOwner = (owner: string) => owner.startsWith('mount:')
export type MountPolicy = { writable: boolean; disabled: boolean }
/**
 * Effective mounted-folder level: Viewer 1, Editor 2, Administrator 3. Every administrator
 * has access. A read-only mount blocks filesystem writes for everyone, and a disabled mount
 * is hidden from everyone until an administrator enables it again.
 */
export function mountLevel(
  m: MountPolicy | null | undefined,
  grant: { edit: boolean } | null | undefined,
  admin: boolean,
) {
  if (!m || m.disabled) return 0
  const level = admin ? 3 : grant ? (grant.edit ? 2 : 1) : 0
  return m.writable ? level : Math.min(level, 1)
}
/** Applies trash visibility to a mounted path: only the trashed top-level entry is reachable. */
export function mountedAccess(path: { trashed: unknown }[], level: number, trash = false) {
  if (!path.length) return 0
  if (path.slice(1).some((x) => x.trashed)) return 0
  if (path[0].trashed && !trash) return 0
  return level
}
