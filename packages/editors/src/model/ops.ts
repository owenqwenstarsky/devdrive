// ID-addressed structural operations on native JSON models.
//
// Every Sheets and Slides edit (and Docs metadata outside ProseMirror) is expressed as a list of
// operations. Paths address object keys by name and list elements by their stable ID (an element's
// `id` field, or the element itself for lists of ID strings). Because list positions are never used,
// operations from different clients replay in any order without index transformation, which gives:
//   • undo/redo as inverse operations that touch only what the local edit touched,
//   • a wire format for simultaneous editing (server sequences, clients replay),
//   • last-writer-wins per property, with skipped operations reported as conflicts.
//
// Application is immutable with structural sharing: unchanged branches keep their identity.

export type Op =
  /** Set a key (or replace a list element by ID). `v` undefined deletes the key. */
  | { t: 'set'; p: string[]; v?: unknown }
  /** Insert `v` into the list at `p` after element `after` (null = at start). `before` is a fallback anchor. */
  | { t: 'ins'; p: string[]; v: unknown; after: string | null; before?: string | null }
  /** Remove the element with `id` from the list at `p`. */
  | { t: 'del'; p: string[]; id: string }
  /** Move the element with `id` within the list at `p` to follow `after` (null = start). */
  | { t: 'mov'; p: string[]; id: string; after: string | null; before?: string | null }

export type Skipped = { op: Op; reason: 'missing-path' | 'missing-element' | 'duplicate-id' | 'invalid' }
export type Applied<T> = { root: T; inverse: Op[]; skipped: Skipped[] }

type Json = unknown
type Container = Record<string, Json> | Json[]

export const elementId = (e: Json): string | undefined =>
  typeof e === 'string'
    ? e
    : e && typeof e === 'object' && !Array.isArray(e)
      ? ((e as { id?: unknown }).id as string)
      : undefined

function indexOfId(list: Json[], id: string) {
  for (let i = 0; i < list.length; i++) if (elementId(list[i]) === id) return i
  return -1
}

function child(node: Json, seg: string): Json {
  if (Array.isArray(node)) {
    const i = indexOfId(node, seg)
    return i < 0 ? undefined : node[i]
  }
  if (node && typeof node === 'object')
    return Object.prototype.hasOwnProperty.call(node, seg)
      ? (node as Record<string, Json>)[seg]
      : undefined
  return undefined
}

/** Read the value at a path, or undefined. */
export function getPath(root: Json, p: string[]): Json {
  let node = root
  for (const seg of p) {
    node = child(node, seg)
    if (node === undefined) return undefined
  }
  return node
}

function isContainer(v: Json): v is Container {
  return !!v && typeof v === 'object'
}

/**
 * Containers copied during one applyOps call. A container in this set is a private copy nobody else
 * holds yet, so later operations in the same batch may change it in place: a 5,000-cell fill copies
 * the cells record once, not 5,000 times. Inputs and inserted values are never in the set.
 */
type Owned = WeakSet<object>

function own(node: Container, owned?: Owned): Container {
  if (owned?.has(node)) return node
  const copy: Container = Array.isArray(node) ? node.slice() : { ...node }
  owned?.add(copy)
  return copy
}

/** Copy (or reuse owned copies of) every container from the root to `p`; `fn` changes the last one. */
function updateAt(
  root: Json,
  p: string[],
  fn: (target: Container) => boolean,
  owned?: Owned,
): Json | undefined {
  if (!isContainer(root)) return undefined
  // Validate the whole path before copying anything.
  let probe: Json = root
  for (const seg of p) {
    probe = child(probe, seg)
    if (!isContainer(probe)) return undefined
  }
  const top = own(root, owned)
  let node = top
  for (const seg of p) {
    const next = child(node, seg) as Container
    const copy = own(next, owned)
    if (copy !== next) {
      if (Array.isArray(node)) node[indexOfId(node, seg)] = copy
      else node[seg] = copy
    }
    node = copy
  }
  return fn(node) ? top : undefined
}

function resolveInsert(list: Json[], after: string | null, before?: string | null) {
  if (after === null) return 0
  const i = indexOfId(list, after)
  if (i >= 0) return i + 1
  if (before !== undefined && before !== null) {
    const j = indexOfId(list, before)
    if (j >= 0) return j
  }
  return list.length
}

type Result<T> = { root: T; inverse: Op } | { skipped: Skipped['reason'] }

/** Apply one operation immutably. Skipped operations report why they could not apply. */
export function applyOp<T>(root: T, op: Op): Result<T> {
  return apply(root, op)
}

function apply<T>(root: T, op: Op, owned?: Owned): Result<T> {
  const p = op.p
  if (op.t === 'set') {
    if (!p.length) return { skipped: 'invalid' }
    const key = p[p.length - 1]
    const parentPath = p.slice(0, -1)
    const parent = getPath(root, parentPath)
    if (!isContainer(parent)) return { skipped: 'missing-path' }
    let old: Json
    if (Array.isArray(parent)) {
      const i = indexOfId(parent, key)
      if (i < 0) return { skipped: 'missing-element' }
      if (op.v === undefined || elementId(op.v) !== key) return { skipped: 'invalid' }
      old = parent[i]
    } else old = Object.prototype.hasOwnProperty.call(parent, key) ? parent[key] : undefined
    const next = updateAt(
      root,
      parentPath,
      (target) => {
        if (Array.isArray(target)) target[indexOfId(target, key)] = op.v
        else if (op.v === undefined) delete target[key]
        else target[key] = op.v
        return true
      },
      owned,
    )
    if (next === undefined) return { skipped: 'missing-path' }
    return { root: next as T, inverse: { t: 'set', p, v: old } }
  }
  const list = getPath(root, p)
  if (!Array.isArray(list)) return { skipped: 'missing-path' }
  if (op.t === 'ins') {
    const vid = elementId(op.v)
    if (vid === undefined) return { skipped: 'invalid' }
    if (indexOfId(list, vid) >= 0) return { skipped: 'duplicate-id' }
    const at = resolveInsert(list, op.after, op.before)
    const next = updateAt(root, p, (t) => ((t as Json[]).splice(at, 0, op.v), true), owned)
    return { root: next as T, inverse: { t: 'del', p, id: vid } }
  }
  const i = indexOfId(list, op.id)
  if (i < 0) return { skipped: 'missing-element' }
  const prev = i > 0 ? (elementId(list[i - 1]) ?? null) : null
  const nextSibling = i < list.length - 1 ? (elementId(list[i + 1]) ?? null) : null
  if (op.t === 'del') {
    const removed = list[i]
    const next = updateAt(root, p, (t) => ((t as Json[]).splice(i, 1), true), owned)
    return {
      root: next as T,
      inverse: { t: 'ins', p, v: removed, after: prev, before: nextSibling },
    }
  }
  const next = updateAt(
    root,
    p,
    (t) => {
      const arr = t as Json[]
      const [moved] = arr.splice(i, 1)
      arr.splice(resolveInsert(arr, op.after, op.before), 0, moved)
      return true
    },
    owned,
  )
  return {
    root: next as T,
    inverse: { t: 'mov', p, id: op.id, after: prev, before: nextSibling },
  }
}

/** Apply operations in order. The inverse list undoes exactly the applied operations, in reverse. */
export function applyOps<T>(root: T, ops: readonly Op[]): Applied<T> {
  let current = root
  const owned: Owned = new WeakSet()
  const inverse: Op[] = [],
    skipped: Skipped[] = []
  for (const op of ops) {
    const r = apply(current, op, owned)
    if ('skipped' in r) skipped.push({ op, reason: r.skipped })
    else {
      current = r.root
      inverse.push(r.inverse)
    }
  }
  return { root: current, inverse: inverse.reverse(), skipped }
}

/* Convenience constructors */
export const set = (p: string[], v?: unknown): Op => ({ t: 'set', p, v })
export const ins = (p: string[], v: unknown, after: string | null, before?: string | null): Op => ({
  t: 'ins',
  p,
  v,
  after,
  before,
})
export const del = (p: string[], id: string): Op => ({ t: 'del', p, id })
export const mov = (p: string[], id: string, after: string | null, before?: string | null): Op => ({
  t: 'mov',
  p,
  id,
  after,
  before,
})

/** True when two op lists touch overlapping property paths (used to flag competing same-cell values). */
export function overlaps(a: readonly Op[], b: readonly Op[]) {
  const keys = new Set(a.map((o) => (o.t === 'set' ? o.p.join('\u0000') : '')))
  return b.some((o) => o.t === 'set' && keys.has(o.p.join('\u0000')))
}
