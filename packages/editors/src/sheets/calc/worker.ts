// Message protocol so evaluation can run in a Web Worker, with an in-thread fallback (the default,
// because the bundlers used here may not support worker URLs). Every request carries a generation
// number; results for anything but the latest request are discarded as stale.
//
// Worker script (when a bundler supports it):
//   import { installCalcWorker } from './worker'
//   installCalcWorker(self as unknown as WorkerScope)
import type { SheetFile } from '../../model/v2'
import { createEngine, type EngineOptions, type SheetEngine } from './graph'
import { CalcError, isError, type ErrorCode, type Scalar } from './values'

/** Structured-clone friendly scalar (errors become objects). */
export type WireScalar = number | string | boolean | null | { e: ErrorCode; d?: string }
export type CalcRequest = { type: 'recalc'; generation: number; file: SheetFile }
export type CalcResponse =
  | {
      type: 'result'
      generation: number
      /** Formula results and spilled/pivot values per tab, keyed `${rowId}:${colId}`. */
      values: Record<string, Record<string, WireScalar>>
      ms: number
    }
  | { type: 'error'; generation: number; message: string }

export const toWire = (v: Scalar): WireScalar => (isError(v) ? { e: v.code, d: v.detail } : v)
export const fromWire = (v: WireScalar): Scalar =>
  v !== null && typeof v === 'object' ? new CalcError(v.e, v.d) : v

/** Values computed by formulas (and virtual cells) for every tab. */
export function snapshotValues(engine: SheetEngine): Record<string, Record<string, WireScalar>> {
  const out: Record<string, Record<string, WireScalar>> = {}
  for (const tab of engine.file.tabs) {
    const values: Record<string, WireScalar> = {}
    for (const key in tab.cells) {
      const v = tab.cells[key]?.v
      if (!v || v[0] !== '=' || v.length < 2) continue
      const i = key.indexOf(':')
      values[key] = toWire(engine.value(tab.id, key.slice(0, i), key.slice(i + 1)))
    }
    for (const [key, v] of engine.virtualCells(tab.id)) values[key] = toWire(v)
    out[tab.id] = values
  }
  return out
}

/** Handle one request against a long-lived engine (shared by the worker and the in-thread path). */
export function handleRequest(
  state: { engine?: SheetEngine; options?: EngineOptions },
  msg: CalcRequest,
): CalcResponse {
  try {
    if (!state.engine) state.engine = createEngine(msg.file, state.options)
    else state.engine.update(msg.file)
    return {
      type: 'result',
      generation: msg.generation,
      values: snapshotValues(state.engine),
      ms: state.engine.stats.lastMs,
    }
  } catch (e) {
    return {
      type: 'error',
      generation: msg.generation,
      message: e instanceof Error ? e.message : String(e),
    }
  }
}

/** Minimal surface of a worker global scope. */
export type WorkerScope = {
  onmessage: ((ev: { data: CalcRequest }) => void) | null
  postMessage: (msg: CalcResponse) => void
}
/** Install the protocol handler inside a worker script. */
export function installCalcWorker(scope: WorkerScope, options?: EngineOptions) {
  const state: { engine?: SheetEngine; options?: EngineOptions } = { options }
  scope.onmessage = (ev) => {
    if (ev.data?.type === 'recalc') scope.postMessage(handleRequest(state, ev.data))
  }
}

/** Minimal surface of a Worker instance. */
export type WorkerLike = {
  postMessage: (msg: CalcRequest) => void
  onmessage: ((ev: { data: CalcResponse }) => void) | null
  onerror?: ((ev: unknown) => void) | null
  terminate: () => void
}

export type CalcSnapshot = {
  generation: number
  values: Map<string, Map<string, Scalar>>
  ms: number
}

export type CalcClient = {
  readonly mode: 'worker' | 'inline'
  /** Latest requested generation. */
  readonly generation: number
  /** Request a recalculation. Resolves with values, or null when a newer request superseded it. */
  recalc: (file: SheetFile) => Promise<CalcSnapshot | null>
  dispose: () => void
}

function toSnapshot(res: Extract<CalcResponse, { type: 'result' }>): CalcSnapshot {
  const values = new Map<string, Map<string, Scalar>>()
  for (const [tab, cells] of Object.entries(res.values)) {
    const m = new Map<string, Scalar>()
    for (const [k, v] of Object.entries(cells)) m.set(k, fromWire(v))
    values.set(tab, m)
  }
  return { generation: res.generation, values, ms: res.ms }
}

/**
 * A calculation client. With `worker` (a factory) evaluation runs off the main thread; when the
 * factory is missing or throws, or the worker errors, it falls back to in-thread evaluation.
 */
export function createCalcClient(
  opts: { worker?: () => WorkerLike; options?: EngineOptions } = {},
): CalcClient {
  let generation = 0
  let worker: WorkerLike | null = null
  const inline: { engine?: SheetEngine; options?: EngineOptions } = { options: opts.options }
  const pending = new Map<number, (s: CalcSnapshot | null) => void>()
  const settleStale = (latest: number) => {
    for (const [g, resolve] of pending)
      if (g < latest) {
        pending.delete(g)
        resolve(null)
      }
  }
  if (opts.worker) {
    try {
      worker = opts.worker()
      worker.onmessage = (ev) => {
        const res = ev.data
        const resolve = pending.get(res.generation)
        if (!resolve) return
        pending.delete(res.generation)
        settleStale(res.generation)
        if (res.generation !== generation || res.type !== 'result') resolve(null)
        else resolve(toSnapshot(res))
      }
      worker.onerror = () => {
        // Give up on the worker; pending requests resolve as stale and later ones run inline.
        worker?.terminate()
        worker = null
        settleStale(Infinity)
      }
    } catch {
      worker = null
    }
  }
  return {
    get mode() {
      return worker ? 'worker' : 'inline'
    },
    get generation() {
      return generation
    },
    recalc(file) {
      const g = ++generation
      if (worker) {
        return new Promise((resolve) => {
          pending.set(g, resolve)
          worker!.postMessage({ type: 'recalc', generation: g, file })
        })
      }
      return Promise.resolve().then(() => {
        if (g !== generation) return null
        const res = handleRequest(inline, { type: 'recalc', generation: g, file })
        if (res.type !== 'result' || g !== generation) return null
        return toSnapshot(res)
      })
    },
    dispose() {
      worker?.terminate()
      worker = null
      settleStale(Infinity)
    },
  }
}
