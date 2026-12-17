// In-memory editor session for tests: applies operations, records transactions and keeps undo/redo
// stacks with grouping, like the real session but without storage or network.
import { applyOps, type Op } from '../model/ops'
import type { SlidesFile } from '../model/v2'
import type { Capabilities, EditorSession, Location, Transaction } from '../session/types'

export const allCaps: Capabilities = {
  level: 3,
  view: true,
  comment: true,
  suggest: true,
  edit: true,
  accept: true,
  share: true,
  owner: true,
  copy: true,
  download: true,
  present: true,
}

type Step = {
  label: string
  group?: string
  undo: Op[]
  redo: Op[]
  before?: Location
  after?: Location
}

export type MockSession = EditorSession<SlidesFile> & {
  transactions: Transaction[]
  /** Undo steps recorded (grouped transactions merge into one). */
  steps: () => number
  listeners: Set<() => void>
}

/** A mutable session whose `model` updates in place after each apply/undo/redo. */
export function mockSession(
  model: SlidesFile,
  opts: { readOnly?: boolean; caps?: Partial<Capabilities> } = {},
): MockSession {
  const undo: Step[] = [],
    redo: Step[] = []
  const listeners = new Set<() => void>()
  const s: MockSession = {
    model,
    transactions: [],
    listeners,
    steps: () => undo.length,
    apply(tx) {
      s.transactions.push(tx)
      const r = applyOps(s.model, tx.ops)
      s.model = r.root
      if (tx.history !== false && r.inverse.length) {
        const last = undo[undo.length - 1]
        if (tx.group && last && last.group === tx.group) {
          last.redo.push(...tx.ops)
          last.undo = [...r.inverse, ...last.undo]
          last.after = tx.after
        } else
          undo.push({
            label: tx.label,
            group: tx.group,
            undo: r.inverse,
            redo: tx.ops,
            before: tx.before,
            after: tx.after,
          })
        redo.length = 0
      }
      refresh()
    },
    undo() {
      const step = undo.pop()
      if (!step) return undefined
      s.model = applyOps(s.model, step.undo).root
      redo.push(step)
      refresh()
      return step.before
    },
    redo() {
      const step = redo.pop()
      if (!step) return undefined
      s.model = applyOps(s.model, step.redo).root
      undo.push(step)
      refresh()
      return step.after
    },
    canUndo: false,
    canRedo: false,
    caps: { ...allCaps, ...(opts.readOnly ? { edit: false, accept: false } : {}), ...opts.caps },
    readOnly: !!opts.readOnly,
    readOnlyReason: opts.readOnly ? 'View only' : undefined,
    save: { kind: 'idle' },
    sessionId: 'test-session',
    onRemote: () => () => {},
  }
  function refresh() {
    s.canUndo = undo.length > 0
    s.canRedo = redo.length > 0
    s.undoLabel = undo[undo.length - 1]?.label
    s.redoLabel = redo[redo.length - 1]?.label
    for (const l of listeners) l()
  }
  return s
}

/** Deterministic IDs for tests: replaces crypto randomness with a counter. */
export function deterministicIds() {
  let i = 0
  const original = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
  globalThis.crypto.getRandomValues = (<T extends ArrayBufferView | null>(arr: T): T => {
    if (arr && arr instanceof Uint8Array) {
      let v = ++i
      for (let k = arr.length - 1; k >= 0; k--) {
        arr[k] = v % 36
        v = Math.floor(v / 36)
      }
    }
    return arr
  }) as typeof globalThis.crypto.getRandomValues
  return () => {
    globalThis.crypto.getRandomValues = original
  }
}

/**
 * jsdom does no layout: a ResizeObserver stand-in that tests drive. `install()` puts it on globalThis
 * and returns a restore function; `resize(el, w, h)` sets the element's client size and runs the
 * callbacks of observers watching it (wrap in act() when React state follows).
 */
export class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>()
  targets = new Set<Element>()
  constructor(private callback: ResizeObserverCallback) {}
  observe(el: Element) {
    this.targets.add(el)
    FakeResizeObserver.live.add(this)
  }
  unobserve(el: Element) {
    this.targets.delete(el)
  }
  disconnect() {
    this.targets.clear()
    FakeResizeObserver.live.delete(this)
  }
  static install() {
    const g = globalThis as { ResizeObserver?: unknown }
    const prev = g.ResizeObserver
    g.ResizeObserver = FakeResizeObserver
    return () => {
      FakeResizeObserver.live.clear()
      if (prev === undefined) delete g.ResizeObserver
      else g.ResizeObserver = prev
    }
  }
  static resize(el: HTMLElement, width: number, height: number) {
    Object.defineProperty(el, 'clientWidth', { value: width, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: height, configurable: true })
    for (const ro of [...FakeResizeObserver.live])
      if (ro.targets.has(el)) ro.callback([], ro as unknown as ResizeObserver)
  }
}
