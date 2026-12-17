// Replaying sequenced room updates.
//
// Clients keep a confirmed model (everything the server has sequenced) and a queue of pending local
// batches. A remote update is applied to the confirmed model and the pending batches are re-applied on
// top. Operations address elements by ID, so no index transformation is needed; what can happen is
// that a pending operation now competes with a remote value at the same path (both kept, mine wins by
// server order until the person chooses) or targets something a remote update deleted (skipped, with
// the edited element preserved so it can be restored).
//
// The server and checkpoints materialize a room the same way through RoomState/applyPayload.
import type { Node as PMNode, Schema } from '@tiptap/pm/model'
import { applyOps, elementId, getPath, ins, set, type Op } from '../model/ops'
import type { DocFile, NativeFile } from '../model/v2'
import type { UpdatePayload } from './transport'
import { applySteps, parseDoc } from './text'

/* ───────────────────────── Paths ───────────────────────── */

const SEP = '\u0000'
const pathOf = (op: Op) => op.p
const join = (p: readonly string[]) => p.join(SEP)

/**
 * True when two op lists touch related paths: one path equals or contains the other. List operations
 * count as touching their whole list. Disjoint op lists commute.
 */
export function touches(a: readonly Op[], b: readonly Op[]) {
  if (!a.length || !b.length) return false
  const full = new Set<string>(),
    prefixes = new Set<string>()
  for (const op of b) {
    const p = pathOf(op)
    full.add(join(p))
    for (let i = 0; i <= p.length; i++) prefixes.add(join(p.slice(0, i)))
  }
  for (const op of a) {
    const p = pathOf(op)
    if (prefixes.has(join(p))) return true
    for (let i = 0; i < p.length; i++) if (full.has(join(p.slice(0, i)))) return true
  }
  return false
}

const isPrefix = (a: readonly string[], b: readonly string[]) =>
  a.length <= b.length && a.every((s, i) => s === b[i])

/** Structural equality for JSON values. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const y = b as unknown[]
    return a.length === y.length && a.every((v, i) => same(v, y[i]))
  }
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>
  const kx = Object.keys(x).filter((k) => x[k] !== undefined),
    ky = Object.keys(y).filter((k) => y[k] !== undefined)
  return kx.length === ky.length && kx.every((k) => same(x[k], y[k]))
}

/* ───────────────────────── Client rebase ───────────────────────── */

export type Batch = { ops: Op[]; inverse: Op[] }

/** A competing change found while replaying. `resolve` holds the operations each choice sends. */
export type ConflictDraft = {
  path: string[]
  mine: unknown
  theirs: unknown
  label: string
  resolve: { mine: Op[]; theirs: Op[] }
}

export type Rebased<T, B extends Batch> = {
  confirmed: T
  visible: T
  pending: B[]
  /** Operations that turn the previous visible model into the new one. */
  emit: Op[]
  conflicts: ConflictDraft[]
}

/** Inverse operations undoing every pending batch (latest first). */
export const undoAll = (pending: readonly Batch[]) =>
  pending
    .slice()
    .reverse()
    .flatMap((b) => b.inverse)

/**
 * Apply remote operations under pending local batches. `visible` must equal `confirmed` with every
 * pending batch applied.
 */
export function rebase<T, B extends Batch>(
  confirmed: T,
  visible: T,
  pending: readonly B[],
  remote: readonly Op[],
): Rebased<T, B> {
  const next = applyOps(confirmed, remote).root
  const local = pending.flatMap((b) => b.ops)
  if (!local.length || !touches(remote, local))
    return {
      confirmed: next,
      visible: local.length ? applyOps(visible, remote).root : next,
      pending: pending.slice(),
      emit: remote.slice(),
      conflicts: [],
    }

  const conflicts = new Map<string, ConflictDraft>()
  // Competing values: a pending set whose path a remote set also changed.
  const remoteSets = remote.filter((o) => o.t === 'set')
  for (const op of local) {
    if (op.t !== 'set') continue
    if (!remoteSets.some((r) => isPrefix(r.p, op.p) || isPrefix(op.p, r.p))) continue
    const base = getPath(confirmed, op.p),
      theirs = getPath(next, op.p)
    if (same(theirs, base) || same(theirs, op.v)) continue
    conflicts.set(join(op.p), {
      path: op.p,
      mine: op.v,
      theirs,
      label: 'You and someone else changed this',
      resolve: { mine: [], theirs: [set(op.p, theirs)] },
    })
  }

  // Re-apply pending batches; collect operations a remote deletion made impossible.
  let current = next
  const deleted = new Map<
    string,
    { path: string[]; list: string[]; mine: unknown; after: string | null; before: string | null }
  >()
  const rebased = pending.map((b) => {
    const r = applyOps(current, b.ops)
    current = r.root
    if (!r.skipped.length) return { ...b, inverse: r.inverse }
    const skipped = new Set(r.skipped.map((s) => s.op))
    for (const { op } of r.skipped) {
      const del = remote.find(
        (d): d is Extract<Op, { t: 'del' }> => d.t === 'del' && isPrefix([...d.p, d.id], targetOf(op)),
      )
      if (!del) {
        conflicts.set('skip' + SEP + join(op.p) + SEP + conflicts.size, {
          path: op.p,
          mine: op.t === 'set' ? op.v : op,
          theirs: undefined,
          label: 'Your change could not be applied',
          resolve: { mine: [], theirs: [] },
        })
        continue
      }
      const full = [...del.p, del.id],
        key = join(full)
      let entry = deleted.get(key)
      if (!entry) {
        const list = getPath(confirmed, del.p)
        const i = Array.isArray(list) ? list.findIndex((e) => elementId(e) === del.id) : -1
        entry = {
          path: full,
          list: del.p,
          mine: getPath(confirmed, full),
          after: i > 0 ? (elementId((list as unknown[])[i - 1]) ?? null) : null,
          before:
            i >= 0 && i < (list as unknown[]).length - 1
              ? (elementId((list as unknown[])[i + 1]) ?? null)
              : null,
        }
        deleted.set(key, entry)
      }
      const relative = op.p.slice(full.length)
      if (op.t === 'set' && !relative.length) entry.mine = op.v
      else entry.mine = applyOps(entry.mine, [{ ...op, p: relative }]).root
    }
    return { ...b, ops: b.ops.filter((o) => !skipped.has(o)), inverse: r.inverse }
  })
  for (const [key, d] of deleted)
    conflicts.set('del' + SEP + key, {
      path: d.path,
      mine: d.mine,
      theirs: undefined,
      label: 'You edited something someone else deleted',
      resolve: { mine: [ins(d.list, d.mine, d.after, d.before)], theirs: [] },
    })

  return {
    confirmed: next,
    visible: current,
    pending: rebased,
    emit: [...undoAll(pending), ...remote, ...rebased.flatMap((b) => b.ops)],
    conflicts: [...conflicts.values()],
  }
}

/** The path an operation changes (list operations target an element of the list). */
function targetOf(op: Op) {
  return op.t === 'set' || op.t === 'ins' ? op.p : [...op.p, op.id]
}

/**
 * Competing values between a pending batch list and a full replacement of the confirmed model (used
 * when a client was too far behind to replay individual updates).
 */
export function replaceConfirmed<T, B extends Batch>(confirmed: T, pending: readonly B[], file: T) {
  const conflicts: ConflictDraft[] = []
  for (const op of pending.flatMap((b) => b.ops)) {
    if (op.t !== 'set') continue
    const base = getPath(confirmed, op.p),
      theirs = getPath(file, op.p)
    if (!same(base, theirs) && !same(theirs, op.v))
      conflicts.push({
        path: op.p,
        mine: op.v,
        theirs,
        label: 'You and someone else changed this',
        resolve: { mine: [], theirs: [set(op.p, theirs)] },
      })
  }
  let current = file
  const kept = pending.map((b) => {
    const r = applyOps(current, b.ops)
    current = r.root
    const skipped = new Set(r.skipped.map((s) => s.op))
    for (const s of r.skipped)
      conflicts.push({
        path: s.op.p,
        mine: s.op.t === 'set' ? s.op.v : s.op,
        theirs: undefined,
        label: 'You edited something someone else deleted',
        resolve: { mine: [], theirs: [] },
      })
    return { ...b, ops: b.ops.filter((o) => !skipped.has(o)), inverse: r.inverse }
  })
  return { visible: current, pending: kept, conflicts }
}

/* ───────────────────────── Room state (server and checkpoints) ───────────────────────── */

export type RoomState = {
  model: NativeFile
  /** Parsed Docs tab documents (authoritative for tabs in `dirty`). */
  docs: ReadonlyMap<string, PMNode>
  /** Tabs whose model JSON lags the parsed document. */
  dirty: ReadonlySet<string>
  /** Room sequence of the last text change per tab. */
  lastText: ReadonlyMap<string, number>
  /** Text version floor for tabs without a known change (the snapshot sequence). */
  floor: number
}

export const roomState = (model: NativeFile, floor = 0): RoomState => ({
  model,
  docs: new Map(),
  dirty: new Set(),
  lastText: new Map(),
  floor,
})

export type PayloadResult =
  | { ok: true; state: RoomState; tab?: string }
  | { ok: false; code: 'invalid' | 'conflict' | 'stale'; message: string }

/**
 * Apply one update. Structured operations must apply without skips. Text steps must be made against
 * the latest text of their tab (unless `check` is false, for replaying already accepted updates).
 */
export function applyPayload(
  state: RoomState,
  payload: UpdatePayload,
  seq: number,
  schema: Schema,
  check = true,
): PayloadResult {
  const hasOps = Array.isArray(payload.ops),
    hasText = !!payload.text
  if (hasOps === hasText) return { ok: false, code: 'invalid', message: 'Send operations or text steps' }
  if (payload.ops) {
    if (!payload.ops.length) return { ok: false, code: 'invalid', message: 'Empty update' }
    const r = applyOps(state.model, payload.ops)
    if (r.skipped.length)
      return {
        ok: false,
        code: r.skipped.some((s) => s.reason === 'invalid') ? 'invalid' : 'conflict',
        message: 'Part of this change no longer applies',
      }
    if (state.model.kind !== 'doc') return { ok: true, state: { ...state, model: r.root } }
    // Tabs added, removed, or whose document was replaced reset the text authority for that tab.
    const before = new Map((state.model as DocFile).tabs.map((t) => [t.id, t.doc]))
    const docs = new Map(state.docs),
      dirty = new Set(state.dirty),
      lastText = new Map(state.lastText)
    const after = (r.root as DocFile).tabs
    const ids = new Set(after.map((t) => t.id))
    for (const t of after)
      if (before.get(t.id) !== t.doc) {
        docs.delete(t.id)
        dirty.delete(t.id)
        lastText.set(t.id, seq)
      }
    for (const id of before.keys())
      if (!ids.has(id)) {
        docs.delete(id)
        dirty.delete(id)
        lastText.delete(id)
      }
    return { ok: true, state: { ...state, model: r.root, docs, dirty, lastText } }
  }
  const text = payload.text!
  if (state.model.kind !== 'doc') return { ok: false, code: 'invalid', message: 'Not a document' }
  const tab = state.model.tabs.find((t) => t.id === text.tab)
  if (!tab) return { ok: false, code: 'invalid', message: 'This tab no longer exists' }
  if (check && !(text.version >= (state.lastText.get(text.tab) ?? state.floor)))
    return { ok: false, code: 'stale', message: 'Newer text is available' }
  let doc = state.docs.get(text.tab)
  if (!doc)
    try {
      doc = parseDoc(schema, tab.doc)
    } catch {
      return { ok: false, code: 'invalid', message: 'Document does not match the editor schema' }
    }
  const r = applySteps(schema, doc, text.steps)
  if (!r.ok) return { ok: false, code: 'invalid', message: r.message }
  const docs = new Map(state.docs).set(text.tab, r.doc)
  const dirty = new Set(state.dirty).add(text.tab)
  const lastText = new Map(state.lastText).set(text.tab, seq)
  return { ok: true, state: { ...state, docs, dirty, lastText }, tab: text.tab }
}

/** Write parsed documents back into the model. */
export function materialize(state: RoomState): RoomState {
  if (!state.dirty.size) return state
  const ops = [...state.dirty].map((tab) => set(['tabs', tab, 'doc'], state.docs.get(tab)!.toJSON()))
  return { ...state, model: applyOps(state.model, ops).root, dirty: new Set() }
}

/** Replay accepted updates on a snapshot (checkpoints, recovery). Throws when an update fails. */
export function replay(
  file: NativeFile,
  updates: readonly { seq: number; payload: UpdatePayload }[],
  schema: Schema,
  floor = 0,
): NativeFile {
  let state = roomState(file, floor)
  for (const u of updates) {
    const r = applyPayload(state, u.payload, u.seq, schema, false)
    if (!r.ok) throw new Error('Update ' + u.seq + ' cannot be replayed: ' + r.message)
    state = r.state
  }
  return materialize(state).model
}
