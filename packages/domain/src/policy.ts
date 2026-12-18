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
/** Mounted items carry a reserved owner so no account receives implicit owner rights. */
export const mountOwner = (id: string) => 'mount:' + id
export const isMountOwner = (owner: string) => owner.startsWith('mount:')
export type MountPolicy = {
  writable: boolean
  disabled: boolean
  capacityBytes: bigint | number | null
}
/** Writes need a writable mount with a capacity, which administrators must set. */
export const mountWrites = (m: MountPolicy) => m.writable && m.capacityBytes !== null
export const NO_CAPACITY =
  'An administrator needs to set a capacity for this mounted folder before files in it can change'
/** Why files in a mount can't change, or null when they can. */
export const mountWriteBlock = (m: MountPolicy) =>
  !m.writable ? 'This mounted folder is read-only' : m.capacityBytes === null ? NO_CAPACITY : null
/** Refuses a write to a read-only mount, or to one without a capacity. */
export function checkMountWrites(m: MountPolicy, readOnly = 'This mounted folder is read-only') {
  check(m.writable, readOnly, 409)
  check(m.capacityBytes !== null, NO_CAPACITY, 409)
}
/**
 * Effective mounted-folder level: Viewer 1, Editor 2, Administrator 3. Every administrator
 * has access. A read-only mount, or one without a capacity, blocks filesystem writes for
 * everyone, and a disabled mount is hidden from everyone until an administrator enables it again.
 */
export function mountLevel(
  m: MountPolicy | null | undefined,
  grant: { edit: boolean } | null | undefined,
  admin: boolean,
) {
  if (!m || m.disabled) return 0
  const level = admin ? 3 : grant ? (grant.edit ? 2 : 1) : 0
  return mountWrites(m) ? level : Math.min(level, 1)
}
/** Applies trash visibility to a mounted path: only the trashed top-level entry is reachable. */
export function mountedAccess(path: { trashed: unknown }[], level: number, trash = false) {
  if (!path.length) return 0
  if (path.slice(1).some((x) => x.trashed)) return 0
  if (path[0].trashed && !trash) return 0
  return level
}
/**
 * Capabilities on a mounted item. Every member can view and comment (comments live in DevDrive,
 * never on the host). Editing needs Editor on a writable mount. Mount membership is managed by
 * administrators, so nobody can grant access to a mounted item and nobody owns it.
 */
export function mountedCapabilities(level: number): Capabilities {
  return {
    level,
    view: level >= 1,
    comment: level >= 1,
    // Suggestions are stored inside the document, so they need write access to the host file.
    suggest: level >= 2,
    edit: level >= 2,
    accept: level >= 2,
    share: false,
    owner: false,
    copy: level >= 1,
    download: level >= 1,
    present: level >= 1,
  }
}
/** Host file extensions of DevDrive Docs, Sheets and Slides stored in mounted folders. */
export const NATIVE_EXTENSIONS = { doc: '.devdoc', sheet: '.devsheet', slides: '.devslides' } as const
export type NativeKind = keyof typeof NATIVE_EXTENSIONS
/** Editor kind of a mounted host file, decided by its extension; null for every other file. */
export function nativeKind(name: string): NativeKind | null {
  const lower = name.toLowerCase()
  for (const [kind, ext] of Object.entries(NATIVE_EXTENSIONS))
    if (lower.endsWith(ext) && lower.length > ext.length) return kind as NativeKind
  return null
}
export const isNativeKind = (kind: string): kind is NativeKind => kind in NATIVE_EXTENSIONS
export const nativeExtension = (kind: string) =>
  (NATIVE_EXTENSIONS as Record<string, string>)[kind] ?? null
/** Kind of a mounted entry: folder, a native editor kind by extension, or a plain file. */
export const mountedKind = (name: string, dir: boolean) =>
  dir ? 'folder' : (nativeKind(name) ?? 'file')
/**
 * Name for a native file in a mounted folder. The extension always matches the kind, so a rename
 * can't turn a document into a plain file by accident; a missing extension is added.
 */
export function nativeName(wanted: string, kind: string) {
  const ext = nativeExtension(kind)
  if (!ext) return wanted
  return nativeKind(wanted) === kind ? wanted : wanted + ext
}
/** File names whose content is extracted for full-text search: text, code and ZIP listings. */
export const indexable = (name: string) =>
  /\.(ts|tsx|rs|json|txt|md|js|css|html|py|go|csv|yaml|toml|zip)$/i.test(name)
