import { isAbsolute, join, normalize, relative, sep } from 'node:path'
import { check, Fault, name } from '../../domain/src/policy'

/** Directory reserved inside every mount for DevDrive staging, trash and identity markers. */
export const RESERVED = '.devdrive'
export type Root = { name: string; path: string }

/**
 * Parses MOUNT_ROOTS, a comma-separated list of name=absolute-path pairs, for example
 * `media=/mounts/media,storage=/mounts/storage`. Mounts store the root name and a relative
 * path, so moving a root only requires updating this setting.
 */
export function parseRoots(value = process.env.MOUNT_ROOTS || ''): Root[] {
  const roots: Root[] = []
  for (const part of value.split(',').map((s) => s.trim())) {
    if (!part) continue
    const at = part.indexOf('=')
    const key = part.slice(0, at).trim(),
      path = normalize(part.slice(at + 1).trim()).replace(/(.)[\\/]+$/, '$1')
    check(at > 0 && /^[a-z0-9][a-z0-9-]{0,31}$/.test(key), 'Invalid MOUNT_ROOTS name ' + key, 500)
    check(isAbsolute(path) && path !== sep, 'MOUNT_ROOTS paths must be absolute directories', 500)
    check(!roots.some((r) => r.name === key), 'Duplicate MOUNT_ROOTS name ' + key, 500)
    check(!roots.some((r) => overlaps(r.path, path)), 'MOUNT_ROOTS entries must not overlap', 500)
    roots.push({ name: key, path })
  }
  return roots
}
export function root(key: string, value?: string) {
  return parseRoots(value).find((r) => r.name === key)
}
/** Managed storage that must never be exposed through a mount. */
export const internal = () => [
  process.env.BLOB_ROOT || '/data/files',
  process.env.REPO_ROOT || '/data/git',
]

/** Validates one path segment from a user or the host filesystem. */
export function segment(value: string) {
  const n = name(value)
  check(n.toLowerCase() !== RESERVED, 'This name is reserved', 400)
  check(Buffer.byteLength(n) <= 255, 'Invalid file name', 400)
  return n
}
/** Validates a relative path inside a root or mount. Empty means the root itself. */
export function segments(rel: string) {
  if (!rel) return []
  check(!rel.startsWith('/') && !rel.includes('\\'), 'Invalid path', 400)
  return rel.split('/').map(segment)
}
export const joinRel = (...parts: string[]) => parts.filter(Boolean).join('/')
export const parentRel = (rel: string) => rel.split('/').slice(0, -1).join('/')
export const baseRel = (rel: string) => rel.split('/').at(-1) || ''

/** True when target is base or inside it. Both must be normalized absolute paths. */
export function inside(base: string, target: string) {
  const r = relative(base, target)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}
export const overlaps = (a: string, b: string) => inside(a, b) || inside(b, a)
/** Resolves a validated relative path beneath an absolute directory. */
export function under(base: string, rel: string) {
  const target = join(base, ...segments(rel))
  if (!inside(base, target)) throw new Fault('Invalid path', 400)
  return target
}
export const hidden = (n: string) => n.startsWith('.')

/** Chooses a free "name (n).ext" variant for the Keep both conflict policy. */
export function keepBoth(original: string, taken: (n: string) => boolean) {
  if (!taken(original)) return original
  const dot = original.lastIndexOf('.')
  const stem = dot > 0 ? original.slice(0, dot) : original,
    ext = dot > 0 ? original.slice(dot) : ''
  for (let i = 1; i < 10000; i++) {
    const n = stem + ' (' + i + ')' + ext
    if (!taken(n)) return segment(n)
  }
  throw new Fault('Too many items with this name', 409)
}
export type Conflict = 'keep' | 'replace' | 'skip'
export const conflictMode = (value: unknown): Conflict =>
  value === 'replace' || value === 'skip' ? value : 'keep'
