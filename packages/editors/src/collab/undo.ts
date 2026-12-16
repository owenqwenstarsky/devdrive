// Local undo in live sessions. Every local edit records the inverse of exactly the operations it
// applied; remote updates are never recorded. Because operations address elements by ID, an inverse
// still targets the same cells, objects and properties after remote inserts, deletes and moves, so
// undo reverts only this person's change. When a remote deletion removed what the edit touched, that
// part of the undo is skipped instead of resurrecting or corrupting someone else's work.
import { applyOps, type Op, type Skipped } from '../model/ops'

export type UndoStep = {
  label: string
  /** Operations to apply to undo (already in application order). */
  undo: Op[]
  /** Operations to apply to redo. */
  redo: Op[]
}

export type Reverted<T> = {
  model: T
  /** The operations actually applied (send these to the room). */
  ops: Op[]
  /** Step that reverses this undo/redo. */
  reverse: Op[]
  skipped: Skipped[]
}

/** Apply an undo or redo list, skipping operations whose target no longer exists. */
export function revert<T>(model: T, ops: readonly Op[]): Reverted<T> {
  const r = applyOps(model, ops)
  const skipped = new Set(r.skipped.map((s) => s.op))
  return {
    model: r.root,
    ops: ops.filter((o) => !skipped.has(o)),
    reverse: r.inverse,
    skipped: r.skipped,
  }
}

/** A bounded local undo stack for live sessions (remote operations never enter it). */
export class LocalUndo<T> {
  private done: UndoStep[] = []
  private undone: UndoStep[] = []
  constructor(private readonly limit = 200) {}

  /** Record a local edit from the operations it applied and their inverse. Clears redo. */
  record(label: string, ops: Op[], inverse: Op[]) {
    if (!ops.length) return
    this.done.push({ label, undo: inverse, redo: ops })
    if (this.done.length > this.limit) this.done.shift()
    this.undone = []
  }

  get canUndo() {
    return this.done.length > 0
  }
  get canRedo() {
    return this.undone.length > 0
  }

  undo(model: T): Reverted<T> | null {
    const step = this.done.pop()
    if (!step) return null
    const r = revert(model, step.undo)
    // Redo re-applies what the undo reversed: the inverse of the operations it actually applied.
    this.undone.push({ label: step.label, undo: r.ops, redo: r.reverse })
    return r
  }

  redo(model: T): Reverted<T> | null {
    const step = this.undone.pop()
    if (!step) return null
    const r = revert(model, step.redo)
    this.done.push({ label: step.label, undo: r.reverse, redo: r.ops })
    return r
  }
}
