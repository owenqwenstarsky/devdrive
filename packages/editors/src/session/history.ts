// Local undo/redo as bounded reversible transactions.
//
// Each step holds the operations that were applied and their inverses (from applyOps), with the
// location before and after so undo and redo return the person to where the change happened (tab,
// slide, selection, scroll). Consecutive transactions with the same `group` inside the merge window
// become one step (typing, dragging, filling, pasting). Navigation and remote changes are never
// recorded. Because operations address elements by stable ID, an inverse still applies after
// interleaved remote changes and touches only what the local edit touched.
import { applyOps, type Op, type Skipped } from '../model/ops'
import type { Location } from './types'

export type Step = {
  label: string
  group?: string
  ops: Op[]
  inverse: Op[]
  before?: Location
  after?: Location
  /** Clock time of the most recent change merged into this step. */
  at: number
  /** No further transactions merge into this step. */
  sealed: boolean
}

export type HistoryOptions = { limit?: number; mergeWindow?: number; now?: () => number }

export type Replay<T> = { model: T; location?: Location; label: string; ops: Op[]; skipped: Skipped[] }

export class History {
  private undoStack: Step[] = []
  private redoStack: Step[] = []
  readonly limit: number
  readonly mergeWindow: number
  private readonly now: () => number

  constructor(options: HistoryOptions = {}) {
    this.limit = options.limit ?? 200
    this.mergeWindow = options.mergeWindow ?? 1000
    this.now = options.now ?? (() => Date.now())
  }

  get canUndo() {
    return this.undoStack.length > 0
  }
  get canRedo() {
    return this.redoStack.length > 0
  }
  get undoLabel() {
    return this.undoStack.at(-1)?.label
  }
  get redoLabel() {
    return this.redoStack.at(-1)?.label
  }
  get size() {
    return { undo: this.undoStack.length, redo: this.redoStack.length }
  }

  /** Record a local edit. Clears redo (a new edit starts a new branch). */
  record(step: {
    label: string
    group?: string
    ops: Op[]
    inverse: Op[]
    before?: Location
    after?: Location
  }) {
    if (!step.ops.length && !step.inverse.length) return
    this.redoStack = []
    const top = this.undoStack.at(-1)
    const at = this.now()
    if (
      top &&
      !top.sealed &&
      step.group &&
      top.group === step.group &&
      at - top.at <= this.mergeWindow
    ) {
      top.ops = [...top.ops, ...step.ops]
      top.inverse = [...step.inverse, ...top.inverse]
      top.after = step.after ?? top.after
      top.at = at
      return
    }
    this.undoStack.push({ ...step, at, sealed: false })
    if (this.undoStack.length > this.limit) this.undoStack.splice(0, this.undoStack.length - this.limit)
  }

  /** Stop merging into the current step (call on blur, selection jumps or explicit saves). */
  seal() {
    const top = this.undoStack.at(-1)
    if (top) top.sealed = true
  }

  /** Undo the newest step against `model`. Returns the new model and the location to restore. */
  undo<T>(model: T): Replay<T> | null {
    const step = this.undoStack.pop()
    if (!step) return null
    step.sealed = true
    const r = applyOps(model, step.inverse)
    // Redo replays the forward operations (their inverse is recomputed when redone).
    this.redoStack.push(step)
    return {
      model: r.root,
      location: step.before,
      label: step.label,
      ops: step.inverse,
      skipped: r.skipped,
    }
  }

  redo<T>(model: T): Replay<T> | null {
    const step = this.redoStack.pop()
    if (!step) return null
    const r = applyOps(model, step.ops)
    this.undoStack.push({ ...step, inverse: r.inverse, sealed: true })
    return { model: r.root, location: step.after, label: step.label, ops: step.ops, skipped: r.skipped }
  }

  clear() {
    this.undoStack = []
    this.redoStack = []
  }
}
