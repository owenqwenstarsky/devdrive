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

/** Copy containers along `p`, apply `fn` to the copied parent of the last segment. */
function update(root: Json, p: string[], fn: (parent: Container) => boolean): Json | undefined {
  if (!p.length) return undefined
  const stack: { node: Container; seg: string }[] = []
  let node = root
  for (let i = 0; i < p.length - 1; i++) {
    if (!isContainer(node)) return undefined
    const next = child(node, p[i])
    if (next === undefined) return undefined
    stack.push({ node, seg: p[i] })
    node = next
  }
  if (!isContainer(node)) return undefined
  let copy: Container = Array.isArray(node) ? node.slice() : { ...node }
  if (!fn(copy)) return undefined
  for (let i = stack.length - 1; i >= 0; i--) {
    const { node: parent, seg } = stack[i]
    const next: Container = Array.isArray(parent) ? parent.slice() : { ...parent }
    if (Array.isArray(next)) next[indexOfId(next, seg)] = copy
    else next[seg] = copy
    copy = next
  }
  return copy
}

function resolveInsert(list: Json[], after: string | null, before?: string | null) {
  if (after === null) return 0
  const i = indexOfId(list, after)
  if (i >= 0) return i + 1
  if (before !== undefined && before !== null) {
    const j = indexOfId(list, before)
    if (j >= 0) return j
  }
  if (before === null) return list.length
  return list.length
}

/** Apply one operation. Returns undefined when it cannot apply (reported as skipped by applyOps). */
export function applyOp<T>(root: T, op: Op): { root: T; inverse: Op } | { skipped: Skipped['reason'] } {
  const p = op.p
  if (op.t === 'set') {
    const key = p[p.length - 1]
    let old: Json
    let reason: Skipped['reason'] = 'missing-path'
    const next = update(root, p, (parent) => {
      if (Array.isArray(parent)) {
        const i = indexOfId(parent, key)
        if (i < 0 || op.v === undefined || elementId(op.v) !== key) {
          reason = i < 0 ? 'missing-element' : 'invalid'
          return false
        }
        old = parent[i]
        parent[i] = op.v
        return true
      }
      old = parent[key]
      if (op.v === undefined) delete parent[key]
      else parent[key] = op.v
      return true
    })
    if (next === undefined) return { skipped: reason }
    return { root: next as T, inverse: { t: 'set', p, v: old } }
  }
  const list = getPath(root, p)
  if (!Array.isArray(list)) return { skipped: 'missing-path' }
  if (op.t === 'ins') {
    const vid = elementId(op.v)
    if (vid === undefined) return { skipped: 'invalid' }
    if (indexOfId(list, vid) >= 0) return { skipped: 'duplicate-id' }
    const at = resolveInsert(list, op.after, op.before)
    const next = list.slice()
    next.splice(at, 0, op.v)
    return { root: replace(root, p, next) as T, inverse: { t: 'del', p, id: vid } }
  }
  const i = indexOfId(list, op.id)
  if (i < 0) return { skipped: 'missing-element' }
  const prev = i > 0 ? (elementId(list[i - 1]) ?? null) : null
  const nextSibling = i < list.length - 1 ? (elementId(list[i + 1]) ?? null) : null
  if (op.t === 'del') {
    const next = list.slice()
    const [removed] = next.splice(i, 1)
    return {
      root: replace(root, p, next) as T,
      inverse: { t: 'ins', p, v: removed, after: prev, before: nextSibling },
    }
  }
  const next = list.slice()
  const [moved] = next.splice(i, 1)
  next.splice(resolveInsert(next, op.after, op.before), 0, moved)
  return {
    root: replace(root, p, next) as T,
    inverse: { t: 'mov', p, id: op.id, after: prev, before: nextSibling },
  }
}

function replace(root: Json, p: string[], value: Json): Json {
  if (!p.length) return value
  return update(root, p, (parent) => {
    const key = p[p.length - 1]
    if (Array.isArray(parent)) parent[indexOfId(parent, key)] = value
    else parent[key] = value
    return true
  })
}

/** Apply operations in order. The inverse list undoes exactly the applied operations, in reverse. */
export function applyOps<T>(root: T, ops: readonly Op[]): Applied<T> {
  let current = root
  const inverse: Op[] = [],
    skipped: Skipped[] = []
  for (const op of ops) {
    const r = applyOp(current, op)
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
