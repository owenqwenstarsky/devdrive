import type { ErrorCode } from '../../contracts/src/client'
/** A user-facing failure. `code` and `details` let clients react without parsing the message. */
export class Fault extends Error {
  constructor(
    message: string,
    public status = 400,
    public code?: ErrorCode,
    public details?: Record<string, unknown>,
  ) {
    super(message)
  }
}
export function check(
  ok: unknown,
  message = 'Access denied',
  status = 403,
  code?: ErrorCode,
  details?: Record<string, unknown>,
): asserts ok {
  if (!ok) throw new Fault(message, status, code, details)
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
  grants: { user: string; edit: boolean; comment?: boolean }[]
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
/** Whether any grant on the path gives this person the comment capability (inherited through folders). */
export function canComment(path: NodeInfo[], user: string, trash = false) {
  const level = access(path, user, trash)
  if (level >= 2) return true
  if (!level) return false
  return path.some((x) => x.grants.some((g) => g.user === user && (g.edit || g.comment)))
}
export type Capabilities = {
  level: number
  view: boolean
  comment: boolean
  suggest: boolean
  edit: boolean
  accept: boolean
  share: boolean
  owner: boolean
  copy: boolean
  download: boolean
  present: boolean
}
/** Every capability derived from the numeric level plus the separate comment grant. */
export function capabilities(path: NodeInfo[], user: string, trash = false): Capabilities {
  const level = access(path, user, trash)
  const comment = canComment(path, user, trash)
  return {
    level,
    view: level >= 1,
    comment,
    suggest: comment,
    edit: level >= 2,
    accept: level >= 2,
    share: level >= 3,
    owner: level >= 3,
    copy: level >= 1,
    download: level >= 1,
    present: level >= 1,
  }
}
/**
 * Capability each item operation needs. Draft and save accept `suggest` so commenters can propose Docs
 * suggestions; the content check then limits them to their own suggestion marks. Operations not listed
 * (share, move, trash, copy, links) stay owner-only, as before.
 */
export const opNeeds: Partial<Record<string, keyof Omit<Capabilities, 'level'>>> = {
  detail: 'view',
  star: 'view',
  asset: 'view',
  discardDraft: 'view',
  comment: 'comment',
  tag: 'edit',
  rename: 'edit',
  label: 'edit',
  restoreVersion: 'edit',
  draft: 'suggest',
  save: 'suggest',
}
export function permits(op: string, caps: Capabilities) {
  const need = opNeeds[op]
  return need ? caps[need] : caps.level >= 3
}
export function reserve(used: bigint, extra: bigint, quota: bigint) {
  check(extra >= 0 && (!quota || used + extra <= quota), 'Quota exceeded', 409, 'quota')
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
  check(base === head, 'Revision changed. Save a copy or reload.', 409, 'stale_head', { head, base })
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
