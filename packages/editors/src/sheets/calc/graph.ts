// The workbook calculation engine: parses formulas, keeps a dependency graph and recalculates only
// dependents of changed cells.
//
// Model
// • Formula cells (and pivot tables) are graph nodes identified by display position. Positions are stable
//   between structural edits; any structural change (tabs, row/column ID arrays, names, pivots) rebuilds.
// • Each node registers the cells and ranges it reads in a reverse index (single cells by position,
//   ranges in per-column buckets, very wide ranges in a separate list), so "who reads (tab, r, c)?" is cheap.
// • An update diffs `cells` per tab, then walks dependents breadth-first from the changed positions,
//   recording edges. Kahn's algorithm orders the dirty nodes; whatever remains is in or behind a cycle:
//   Tarjan's algorithm finds the strongly connected components, which become #CYCLE! with the path.
//   Evaluation is iterative (no recursion between cells), so 10,000-long chains are fine.
// • Array results spill into empty neighbors as virtual cells; when a spill area grows, a further
//   round re-evaluates readers of the newly covered cells.
import {
  axisIndex,
  cellKey,
  quoteSheet,
  rangeLabel,
  rect,
  resolveRange,
  splitKey,
  type Rect,
} from '../addresses'
import type { PivotSpec, SheetFile, SheetTab } from '../../model/v2'
import { computePivot, type PivotResult } from '../pivotTable'
import { evaluateFormula, inferHint, isVolatile, staticDeps, type Hint } from './evaluate'
import { parseFormula, type Node } from './parser'
import { CalcAbort, RefValue, toMatrix, type EvalContext } from './runtime'
import {
  CalcError,
  err,
  isError,
  isFormula,
  isMatrix,
  parseLiteral,
  type Matrix,
  type Scalar,
  type Value,
} from './values'

export type CellInfo = {
  /** Raw formula text when the cell holds a formula. */
  formula?: string
  /** The error value with an actionable explanation (detail), when the result is an error. */
  error?: CalcError
  /** A1 labels of a reference cycle this cell belongs to, e.g. ['B1', 'C1', 'B1'] (or 'Tab!A1' across tabs). */
  cycle?: string[]
  /** Set when this (empty) cell displays part of another cell's spilled array or a pivot table. */
  spilledFrom?: { row: string; col: string }
  /** Area an anchor spills into (zero-based display positions, inclusive). */
  spill?: Rect
  /** Display hint inferred from the formula (date functions, date arithmetic) when no format is set. */
  hint?: 'date' | 'datetime' | 'time' | 'percent'
}

export type EngineOptions = {
  /** Clock for TODAY/NOW (tests inject a fixed date). */
  now?: () => Date
  /** Maximum cells a single range may expand to (default 2,000,000); larger → #NUM! with explanation. */
  maxRangeCells?: number
  /** Time budget for one recalculation pass in ms (default 10,000); remaining cells → #NUM! "stopped". */
  timeBudgetMs?: number
}

export interface SheetEngine {
  /** The file the current values were computed from. */
  readonly file: SheetFile
  /** Increments on every update/recalculation. */
  readonly generation: number
  /** Bring values up to date with `file`. Recomputes only changed cells and their dependents when the
   *  tab structure (tabs, row/column ID arrays, names) is unchanged; otherwise rebuilds. */
  update(file: SheetFile): void
  /** Discard all cached results and recalculate everything. */
  recalcAll(): void
  /** Computed value of a cell (formula result, spilled/pivot value, or literal). null = blank. */
  value(tab: string, rowId: string, colId: string): Scalar
  /** Same as value() by display position. */
  valueAt(tab: string, r: number, c: number): Scalar
  info(tab: string, rowId: string, colId: string): CellInfo
  /** Evaluate a formula (with or without '=') as if entered at display position `at` of `tab`. Not cached. */
  evaluate(tab: string, formula: string, at?: { r: number; c: number }): Value
  /** Formula auditing: ranges a formula cell reads, with labels like "Budget!B2:B9". */
  precedents(tab: string, rowId: string, colId: string): { tab: string; rect: Rect; label: string }[]
  /** Formula auditing: formula cells that read this cell directly. */
  dependents(
    tab: string,
    rowId: string,
    colId: string,
  ): { tab: string; row: string; col: string; label: string }[]
  /** Virtual (spilled or pivot) values on a tab keyed `${rowId}:${colId}`. Anchor cells are not included. */
  virtualCells(tab: string): ReadonlyMap<string, Scalar>
  /** Last computed pivot output (for drilldown and the pivot panel). */
  pivot(tab: string, pivotId: string): PivotResult | undefined
  /** Counters from the last update: cells evaluated and elapsed milliseconds. */
  readonly stats: { evaluated: number; lastMs: number }
}

const W = 32768
const pack = (r: number, c: number) => r * W + c
const rowOf = (p: number) => Math.floor(p / W)
const colOf = (p: number) => p % W
const BUCKET_WIDTH = 32

type TabState = {
  id: string
  name: string
  tab: SheetTab
  rows: number
  cols: number
  rowIdx: Map<string, number>
  colIdx: Map<string, number>
  lit: Map<string, Scalar>
  populated: Set<number>
  nodes: Map<number, FNode>
  virt: Map<number, { value: Scalar; owner: FNode }>
  points: Map<number, Set<FNode>>
  buckets: Map<number, Set<RangeDep>>
  wide: Set<RangeDep>
}
type RangeDep = { node: FNode; r0: number; c0: number; r1: number; c1: number }
type Dep = { tab: TabState; rect: Rect }
type FNode = {
  seq: number
  tab: TabState
  r: number
  c: number
  kind: 'formula' | 'pivot'
  raw?: string
  ast?: Node
  parseError?: CalcError
  pivot?: PivotSpec
  pivotResult?: PivotResult
  deps: Dep[]
  regs: { ts: TabState; point?: number; range?: RangeDep }[]
  value: Scalar
  matrix?: Matrix
  area?: Rect
  blocked?: Rect
  cycle?: string[]
  hint?: Hint
  volatile: boolean
}

export function createEngine(file: SheetFile, options: EngineOptions = {}): SheetEngine {
  return new Engine(file, options)
}

class Engine implements SheetEngine {
  file: SheetFile
  generation = 0
  stats = { evaluated: 0, lastMs: 0 }
  private tabs = new Map<string, TabState>()
  private byName = new Map<string, TabState>()
  private names = new Map<string, { ts: TabState; rect: Rect }>()
  private textStyles = new Set<string>()
  private blocked = new Set<FNode>()
  private volatile = new Set<FNode>()
  private pivots = new Map<string, FNode>()
  private seq = 0
  private now: () => Date
  private maxCells: number
  private budget: number
  private deadline = Infinity
  private steps = 0
  private aborted = false
  private virtCache = new Map<string, Map<string, Scalar>>()

  constructor(file: SheetFile, options: EngineOptions) {
    this.file = file
    this.now = options.now ?? (() => new Date())
    this.maxCells = options.maxRangeCells ?? 2_000_000
    this.budget = options.timeBudgetMs ?? 10_000
    this.rebuild()
  }

  /* ───────────── Structure ───────────── */

  private computeTextStyles(file: SheetFile) {
    const s = new Set<string>()
    for (const st of file.styles) if (st.format?.type === 'text') s.add(st.id)
    return s
  }

  private rebuild() {
    const start = performance.now()
    const file = this.file
    this.tabs.clear()
    this.byName.clear()
    this.names.clear()
    this.blocked.clear()
    this.volatile.clear()
    this.pivots.clear()
    this.textStyles = this.computeTextStyles(file)
    for (const tab of file.tabs) {
      const { row, col } = axisIndex(tab)
      const ts: TabState = {
        id: tab.id,
        name: tab.name,
        tab,
        rows: tab.rows.length,
        cols: tab.cols.length,
        rowIdx: row,
        colIdx: col,
        lit: new Map(),
        populated: new Set(),
        nodes: new Map(),
        virt: new Map(),
        points: new Map(),
        buckets: new Map(),
        wide: new Set(),
      }
      this.tabs.set(tab.id, ts)
      this.byName.set(tab.name.toLowerCase(), ts)
    }
    for (const n of file.names) {
      const ts = this.tabs.get(n.tab)
      if (!ts) continue
      const r = resolveRange(ts.tab, n.range)
      if (r) this.names.set(n.name.toLowerCase(), { ts, rect: r })
    }
    const all = new Set<FNode>()
    for (const ts of this.tabs.values()) {
      for (const key in ts.tab.cells) {
        const v = ts.tab.cells[key]?.v
        if (!v) continue
        const pos = this.posOf(ts, key)
        if (pos === undefined) continue
        ts.populated.add(pos)
        if (isFormula(v)) all.add(this.createNode(ts, pos, v))
      }
    }
    for (const ts of this.tabs.values())
      for (const p of ts.tab.pivots) {
        const n = this.createPivot(ts, p)
        if (n) all.add(n)
      }
    for (const n of all) this.register(n)
    this.recalc(all, [])
    this.stats.lastMs = performance.now() - start
  }

  private posOf(ts: TabState, key: string) {
    const [rowId, colId] = splitKey(key)
    const r = ts.rowIdx.get(rowId),
      c = ts.colIdx.get(colId)
    return r === undefined || c === undefined ? undefined : pack(r, c)
  }

  private createNode(ts: TabState, pos: number, raw: string): FNode {
    const n: FNode = {
      seq: this.seq++,
      tab: ts,
      r: rowOf(pos),
      c: colOf(pos),
      kind: 'formula',
      raw,
      deps: [],
      regs: [],
      value: null,
      volatile: false,
    }
    const parsed = parseFormula(raw.slice(1))
    if (parsed.ok) {
      n.ast = parsed.ast
      n.volatile = isVolatile(parsed.ast)
    } else n.parseError = parsed.error
    ts.nodes.set(pos, n)
    if (n.volatile) this.volatile.add(n)
    return n
  }

  private createPivot(ts: TabState, spec: PivotSpec): FNode | undefined {
    const r = ts.rowIdx.get(spec.target.row),
      c = ts.colIdx.get(spec.target.col)
    if (r === undefined || c === undefined) return undefined
    const n: FNode = {
      seq: this.seq++,
      tab: ts,
      r,
      c,
      kind: 'pivot',
      pivot: spec,
      deps: [],
      regs: [],
      value: null,
      volatile: false,
    }
    this.pivots.set(ts.id + ':' + spec.id, n)
    return n
  }

  /** Resolve static dependencies and add them to the reverse index. */
  private register(n: FNode) {
    n.deps = []
    if (n.kind === 'pivot') {
      const src = this.tabs.get(n.pivot!.source.tab)
      const r = src && resolveRange(src.tab, n.pivot!.source.range)
      if (src && r) n.deps.push({ tab: src, rect: r })
    } else if (n.ast) {
      for (const d of staticDeps(n.ast)) {
        if (d.kind === 'name') {
          const nm = this.names.get(d.name.toLowerCase())
          if (nm) n.deps.push({ tab: nm.ts, rect: nm.rect })
          continue
        }
        const p = d.node.ref
        const ts = p.sheet === undefined ? n.tab : this.byName.get(p.sheet.toLowerCase())
        if (!ts) continue
        let x: Rect
        if (p.kind === 'cols') x = rect(0, p.a.c, Math.max(0, ts.rows - 1), p.b.c)
        else if (p.kind === 'rows') x = rect(p.a.r, 0, p.b.r, Math.max(0, ts.cols - 1))
        else x = rect(p.a.r, p.a.c, p.b.r, p.b.c)
        n.deps.push({ tab: ts, rect: x })
      }
    }
    for (const d of n.deps) {
      const x = d.rect,
        ts = d.tab
      if (x.r0 === x.r1 && x.c0 === x.c1) {
        const p = pack(x.r0, x.c0)
        let set = ts.points.get(p)
        if (!set) ts.points.set(p, (set = new Set()))
        set.add(n)
        n.regs.push({ ts, point: p })
      } else {
        const rd: RangeDep = { node: n, ...x }
        if (x.c1 - x.c0 + 1 > BUCKET_WIDTH) ts.wide.add(rd)
        else
          for (let c = x.c0; c <= x.c1; c++) {
            let set = ts.buckets.get(c)
            if (!set) ts.buckets.set(c, (set = new Set()))
            set.add(rd)
          }
        n.regs.push({ ts, range: rd })
      }
    }
  }

  private unregister(n: FNode) {
    for (const reg of n.regs) {
      if (reg.point !== undefined) reg.ts.points.get(reg.point)?.delete(n)
      else if (reg.range) {
        const rd = reg.range
        if (rd.c1 - rd.c0 + 1 > BUCKET_WIDTH) reg.ts.wide.delete(rd)
        else for (let c = rd.c0; c <= rd.c1; c++) reg.ts.buckets.get(c)?.delete(rd)
      }
    }
    n.regs = []
  }

  private dependentsAt(ts: TabState, pos: number, out: (n: FNode) => void) {
    const pts = ts.points.get(pos)
    if (pts) for (const n of pts) out(n)
    const r = rowOf(pos),
      c = colOf(pos)
    const b = ts.buckets.get(c)
    if (b) for (const rd of b) if (r >= rd.r0 && r <= rd.r1) out(rd.node)
    for (const rd of ts.wide) if (r >= rd.r0 && r <= rd.r1 && c >= rd.c0 && c <= rd.c1) out(rd.node)
  }

  /* ───────────── Values ───────────── */

  private isText(styleId: string | undefined) {
    return styleId !== undefined && this.textStyles.has(styleId)
  }

  private literal(ts: TabState, r: number, c: number): Scalar {
    if (r >= ts.rows || c >= ts.cols || r < 0 || c < 0) return null
    const key = ts.tab.rows[r] + ':' + ts.tab.cols[c]
    const hit = ts.lit.get(key)
    if (hit !== undefined) return hit
    const cell = ts.tab.cells[key]
    const v = cell?.v ? parseLiteral(cell.v, this.isText(cell.s)).value : null
    ts.lit.set(key, v)
    return v
  }

  private cellValue(ts: TabState, r: number, c: number): Scalar {
    const pos = pack(r, c)
    const n = ts.nodes.get(pos)
    if (n) return n.value
    const v = ts.virt.get(pos)
    if (v) return v.value
    return this.literal(ts, r, c)
  }

  private each(ref: RefValue, fn: (v: Scalar, r: number, c: number) => void) {
    const ts = this.tabs.get(ref.tab)
    if (!ts) return
    const r1 = Math.min(ref.r1, ts.rows - 1),
      c1 = Math.min(ref.c1, ts.cols - 1)
    if (r1 < ref.r0 || c1 < ref.c0) return
    const area = (r1 - ref.r0 + 1) * (c1 - ref.c0 + 1)
    const filled = ts.populated.size + ts.virt.size
    if (area <= filled * 2 + 64) {
      this.tick(area >> 3)
      for (let r = ref.r0; r <= r1; r++)
        for (let c = ref.c0; c <= c1; c++) {
          const v = this.cellValue(ts, r, c)
          if (v !== null) fn(v, r, c)
        }
      return
    }
    this.tick(filled >> 3)
    const hits: number[] = []
    const take = (p: number) => {
      const r = rowOf(p),
        c = colOf(p)
      if (r >= ref.r0 && r <= r1 && c >= ref.c0 && c <= c1) hits.push(p)
    }
    for (const p of ts.populated) take(p)
    for (const p of ts.virt.keys()) take(p)
    hits.sort((a, b) => a - b)
    let last = -1
    for (const p of hits) {
      if (p === last) continue
      last = p
      const r = rowOf(p),
        c = colOf(p)
      const v = this.cellValue(ts, r, c)
      if (v !== null) fn(v, r, c)
    }
  }

  private tick = (n = 1) => {
    this.steps += n
    if (this.steps > 16384) {
      this.steps = 0
      if (performance.now() > this.deadline) throw new CalcAbort('time')
    }
  }

  private label(ts: TabState, r: number, c: number, from?: TabState) {
    return rangeLabel(from && from !== ts ? ts.name : undefined, rect(r, c))
  }

  private context(ts: TabState, r: number, c: number): EvalContext {
    return {
      tab: ts.id,
      r,
      c,
      sheet: (name) => this.byName.get(name.toLowerCase())?.id,
      name: (name) => {
        const nm = this.names.get(name.toLowerCase())
        return nm ? new RefValue(nm.ts.id, nm.rect.r0, nm.rect.c0, nm.rect.r1, nm.rect.c1) : undefined
      },
      cell: (tab, rr, cc) => {
        const t = this.tabs.get(tab)
        return t ? this.cellValue(t, rr, cc) : null
      },
      bounds: (tab) => {
        const t = this.tabs.get(tab)
        return t ? { rows: t.rows, cols: t.cols } : { rows: 1, cols: 1 }
      },
      each: (ref, fn) => this.each(ref, fn),
      label: (tab, rr, cc) => {
        const t = this.tabs.get(tab)
        return t ? this.label(t, rr, cc, ts) : '?'
      },
      maxCells: this.maxCells,
      now: this.now,
      tick: this.tick,
    }
  }

  /* ───────────── Recalculation ───────────── */

  private outputs(n: FNode, fn: (pos: number) => void) {
    if (n.kind === 'formula') fn(pack(n.r, n.c))
    const a = n.area
    if (a)
      for (let r = a.r0; r <= a.r1; r++)
        for (let c = a.c0; c <= a.c1; c++)
          if (n.kind === 'pivot' || r !== n.r || c !== n.c) fn(pack(r, c))
  }

  private recalc(seed: Set<FNode>, changed: [TabState, number][]) {
    this.generation++
    this.virtCache.clear()
    this.deadline = performance.now() + this.budget
    this.aborted = false
    this.steps = 0
    let evaluated = 0
    let pendingSeed = seed,
      pendingChanged = changed
    for (let round = 0; round < 8 && (pendingSeed.size || pendingChanged.length); round++) {
      const grown: [TabState, number][] = []
      evaluated += this.round(pendingSeed, pendingChanged, grown)
      pendingSeed = new Set()
      pendingChanged = grown
    }
    this.stats.evaluated = evaluated
  }

  /** One pass: collect dirty nodes, order them, evaluate. Returns the number evaluated. */
  private round(seed: Set<FNode>, changed: [TabState, number][], grown: [TabState, number][]) {
    const dirty = new Set<FNode>(seed)
    const queue: FNode[] = [...seed]
    const add = (d: FNode) => {
      if (!dirty.has(d)) {
        dirty.add(d)
        queue.push(d)
      }
    }
    for (const [ts, pos] of changed) this.dependentsAt(ts, pos, add)
    const edges = new Map<FNode, FNode[]>()
    for (let i = 0; i < queue.length; i++) {
      const n = queue[i]
      const list: FNode[] = []
      this.outputs(n, (pos) =>
        this.dependentsAt(n.tab, pos, (d) => {
          list.push(d)
          add(d)
        }),
      )
      edges.set(n, list)
    }
    const indeg = new Map<FNode, number>()
    for (const n of dirty) indeg.set(n, 0)
    for (const list of edges.values()) for (const d of list) indeg.set(d, indeg.get(d)! + 1)
    const done = new Set<FNode>()
    const run = (ready: FNode[], degree: Map<FNode, number>, skip?: Set<FNode>) => {
      for (let i = 0; i < ready.length; i++) {
        const n = ready[i]
        this.evaluateNode(n, grown)
        done.add(n)
        for (const d of edges.get(n) ?? []) {
          if (skip?.has(d) || done.has(d)) continue
          const k = degree.get(d)! - 1
          degree.set(d, k)
          if (k === 0) ready.push(d)
        }
      }
    }
    run(
      [...dirty].filter((n) => indeg.get(n) === 0),
      indeg,
    )
    if (done.size < dirty.size) {
      const remaining = [...dirty].filter((n) => !done.has(n))
      const cyclic = this.markCycles(remaining, edges)
      for (const n of cyclic) done.add(n)
      const rest = remaining.filter((n) => !cyclic.has(n))
      const restSet = new Set(rest)
      const degree = new Map<FNode, number>()
      for (const n of rest) degree.set(n, 0)
      for (const n of rest)
        for (const d of edges.get(n) ?? []) if (restSet.has(d)) degree.set(d, degree.get(d)! + 1)
      run(
        rest.filter((n) => degree.get(n) === 0),
        degree,
        cyclic,
      )
      // Anything still unevaluated sits behind a cycle that kept it waiting.
      for (const n of rest)
        if (!done.has(n)) {
          this.setValue(n, err('#CYCLE!', 'This formula depends on a circular reference.'), grown)
          done.add(n)
        }
    }
    return done.size
  }

  /** Find cycles among `nodes` (Tarjan), set #CYCLE! with the path. Returns the cyclic nodes. */
  private markCycles(nodes: FNode[], edges: Map<FNode, FNode[]>) {
    const inSet = new Set(nodes)
    const index = new Map<FNode, number>(),
      low = new Map<FNode, number>(),
      onStack = new Set<FNode>()
    const stack: FNode[] = []
    const sccs: FNode[][] = []
    let next = 0
    for (const root of nodes) {
      if (index.has(root)) continue
      const call: { n: FNode; i: number }[] = [{ n: root, i: 0 }]
      index.set(root, next)
      low.set(root, next++)
      stack.push(root)
      onStack.add(root)
      while (call.length) {
        const frame = call[call.length - 1]
        const out = (edges.get(frame.n) ?? []).filter((d) => inSet.has(d))
        if (frame.i < out.length) {
          const w = out[frame.i++]
          if (!index.has(w)) {
            index.set(w, next)
            low.set(w, next++)
            stack.push(w)
            onStack.add(w)
            call.push({ n: w, i: 0 })
          } else if (onStack.has(w)) low.set(frame.n, Math.min(low.get(frame.n)!, index.get(w)!))
          continue
        }
        call.pop()
        if (call.length) {
          const parent = call[call.length - 1].n
          low.set(parent, Math.min(low.get(parent)!, low.get(frame.n)!))
        }
        if (low.get(frame.n) === index.get(frame.n)) {
          const comp: FNode[] = []
          let w: FNode
          do {
            w = stack.pop()!
            onStack.delete(w)
            comp.push(w)
          } while (w !== frame.n)
          sccs.push(comp)
        }
      }
    }
    const cyclic = new Set<FNode>()
    for (const comp of sccs) {
      const selfLoop = comp.length === 1 && (edges.get(comp[0]) ?? []).includes(comp[0])
      if (comp.length < 2 && !selfLoop) continue
      const members = new Set(comp)
      comp.sort((a, b) => a.seq - b.seq)
      comp.forEach((n, i) => {
        const path = i < 50 ? this.cyclePath(n, members, edges) : undefined
        const labels = path ?? [this.label(n.tab, n.r, n.c), '…', this.label(n.tab, n.r, n.c)]
        n.cycle = labels
        this.clearSpill(n)
        n.value = err(
          '#CYCLE!',
          'Circular reference: ' +
            labels.join(' → ') +
            '. Remove one of these references to break the loop.',
        )
        n.matrix = undefined
        cyclic.add(n)
      })
    }
    return cyclic
  }

  /** Shortest path start → … → start within a strongly connected component, as labels. */
  private cyclePath(start: FNode, members: Set<FNode>, edges: Map<FNode, FNode[]>) {
    const prev = new Map<FNode, FNode>()
    const queue = [start]
    let found = false
    for (let i = 0; i < queue.length && !found; i++) {
      const n = queue[i]
      for (const d of edges.get(n) ?? []) {
        if (!members.has(d)) continue
        if (d === start) {
          prev.set(start, n)
          found = true
          break
        }
        if (!prev.has(d)) {
          prev.set(d, n)
          queue.push(d)
        }
      }
    }
    if (!found) return undefined
    // Walk back from start's predecessor. Edges point precedent → dependent, so the reversed walk lists
    // each cell followed by the cell it reads.
    const chain: FNode[] = [start]
    let cur = prev.get(start)!
    while (cur !== start && chain.length <= members.size) {
      chain.push(cur)
      cur = prev.get(cur)!
    }
    chain.push(start)
    return chain.map((n) => this.label(n.tab, n.r, n.c, start.tab))
  }

  private clearSpill(n: FNode) {
    const a = n.area
    if (a)
      for (let r = a.r0; r <= a.r1; r++)
        for (let c = a.c0; c <= a.c1; c++) {
          const p = pack(r, c)
          if (n.tab.virt.get(p)?.owner === n) n.tab.virt.delete(p)
        }
    n.area = undefined
    this.blocked.delete(n)
    n.blocked = undefined
  }

  private setValue(n: FNode, v: Value, grown: [TabState, number][]) {
    const old = n.area
    this.clearSpill(n)
    if (isMatrix(v) && (n.kind === 'pivot' || v.length > 1 || v[0].length > 1)) this.spill(n, v)
    else {
      n.value = isMatrix(v) ? v[0][0] : v
      n.matrix = undefined
    }
    const a = n.area
    if (a)
      for (let r = a.r0; r <= a.r1; r++)
        for (let c = a.c0; c <= a.c1; c++)
          if (!old || r < old.r0 || r > old.r1 || c < old.c0 || c > old.c1)
            grown.push([n.tab, pack(r, c)])
  }

  private spill(n: FNode, m: Matrix) {
    const ts = n.tab
    const rows = m.length,
      cols = m[0]?.length ?? 0
    if (!rows || !cols) {
      n.value = null
      return
    }
    const area = rect(n.r, n.c, n.r + rows - 1, n.c + cols - 1)
    const fail = (detail: string) => {
      n.value = err('#SPILL!', detail)
      n.matrix = m
      n.blocked = area
      this.blocked.add(n)
    }
    if (area.r1 >= ts.rows || area.c1 >= ts.cols)
      return fail(
        'The result needs ' +
          rows +
          ' × ' +
          cols +
          ' cells and reaches past the edge of the sheet. Add rows or columns.',
      )
    for (let r = area.r0; r <= area.r1; r++)
      for (let c = area.c0; c <= area.c1; c++) {
        if (n.kind === 'formula' && r === n.r && c === n.c) continue
        const p = pack(r, c)
        const owner = ts.virt.get(p)?.owner
        if (ts.populated.has(p) || (owner && owner !== n))
          return fail(
            'Cell ' +
              this.label(ts, r, c) +
              ' is in the way of the ' +
              (n.kind === 'pivot' ? 'pivot table' : 'spilled result') +
              ' (' +
              rows +
              ' × ' +
              cols +
              '). Clear it to show every value.',
          )
      }
    for (let r = area.r0; r <= area.r1; r++)
      for (let c = area.c0; c <= area.c1; c++) {
        if (n.kind === 'formula' && r === n.r && c === n.c) continue
        ts.virt.set(pack(r, c), { value: m[r - n.r][c - n.c], owner: n })
      }
    n.area = area
    n.matrix = m
    n.value = m[0][0]
  }

  private evaluateNode(n: FNode, grown: [TabState, number][]) {
    n.cycle = undefined
    if (this.aborted) {
      this.setValue(
        n,
        err(
          '#NUM!',
          'Calculation stopped: the workbook took longer than ' +
            this.budget / 1000 +
            ' s to calculate.',
        ),
        grown,
      )
      return
    }
    try {
      if (n.kind === 'pivot') {
        this.evaluatePivot(n, grown)
        return
      }
      if (!n.ast) {
        this.setValue(n, n.parseError ?? err('#ERROR!'), grown)
        return
      }
      const ctx = this.context(n.tab, n.r, n.c)
      this.setValue(n, evaluateFormula(n.ast, ctx), grown)
      n.hint = isError(n.value) ? undefined : inferHint(n.ast, (node) => this.refHint(n.tab, node))
    } catch (e) {
      if (e instanceof CalcError) {
        this.setValue(n, e, grown)
        return
      }
      if (!(e instanceof CalcAbort)) throw e
      this.aborted = true
      this.setValue(
        n,
        err(
          '#NUM!',
          'Calculation stopped: the workbook took longer than ' +
            this.budget / 1000 +
            ' s to calculate.',
        ),
        grown,
      )
    }
  }

  private refHint(ts: TabState, node: Extract<Node, { k: 'ref' }>): Hint {
    const p = node.ref
    const t = p.sheet === undefined ? ts : this.byName.get(p.sheet.toLowerCase())
    if (!t) return undefined
    const pos = pack(p.a.r, p.a.c)
    const other = t.nodes.get(pos)
    if (other) return other.hint
    if (p.a.r >= t.rows || p.a.c >= t.cols) return undefined
    const cell = t.tab.cells[t.tab.rows[p.a.r] + ':' + t.tab.cols[p.a.c]]
    if (!cell?.v) return undefined
    const kind = parseLiteral(cell.v, this.isText(cell.s)).kind
    return kind === 'date' || kind === 'datetime' || kind === 'time' || kind === 'percent'
      ? kind
      : undefined
  }

  private evaluatePivot(n: FNode, grown: [TabState, number][]) {
    const dep = n.deps[0]
    const spec = n.pivot!
    if (!dep) {
      n.pivotResult = { cells: [], records: [], error: 'The pivot source range no longer exists.' }
      this.setValue(n, err('#REF!', n.pivotResult.error), grown)
      return
    }
    const ctx = this.context(n.tab, n.r, n.c)
    const x = dep.rect
    const m = toMatrix(new RefValue(dep.tab.id, x.r0, x.c0, x.r1, x.c1), ctx)
    const table = {
      cols: dep.tab.tab.cols.slice(x.c0, x.c1 + 1),
      header: m[0] ?? [],
      rows: m.slice(1),
    }
    let result: PivotResult
    try {
      result = computePivot(spec, table)
    } catch (e) {
      result = {
        cells: [],
        records: [],
        error: e instanceof Error ? e.message : 'The pivot table could not be calculated.',
      }
    }
    n.pivotResult = result
    if (result.error || !result.cells.length) {
      this.setValue(n, err('#REF!', result.error ?? 'The pivot table is empty.'), grown)
      return
    }
    this.setValue(n, result.cells, grown)
    if (isError(n.value) && n.value.code === '#SPILL!')
      n.pivotResult = { ...result, error: n.value.detail }
  }

  /* ───────────── Incremental update ───────────── */

  update(file: SheetFile) {
    const prev = this.file
    if (file === prev) return
    const start = performance.now()
    this.file = file
    if (this.structureChanged(prev, file)) {
      this.rebuild()
      return
    }
    if (prev.styles !== file.styles) {
      const next = this.computeTextStyles(file)
      if (next.size !== this.textStyles.size || [...next].some((s) => !this.textStyles.has(s))) {
        this.rebuild()
        return
      }
    }
    const seed = new Set<FNode>(this.volatile)
    const changed: [TabState, number][] = []
    file.tabs.forEach((tab, i) => {
      const ts = this.tabs.get(tab.id)!
      const before = prev.tabs[i]
      ts.tab = tab
      if (before.cells === tab.cells) return
      const seen = new Set<string>()
      for (const key in tab.cells) {
        seen.add(key)
        const a = before.cells[key],
          b = tab.cells[key]
        if (a === b) continue
        if ((a?.v ?? '') === (b?.v ?? '') && this.isText(a?.s) === this.isText(b?.s)) continue
        this.cellChanged(ts, key, b?.v, seed, changed)
      }
      for (const key in before.cells) {
        if (seen.has(key)) continue
        if (!before.cells[key]?.v) continue
        this.cellChanged(ts, key, undefined, seed, changed)
      }
    })
    this.recalc(seed, changed)
    this.stats.lastMs = performance.now() - start
  }

  private structureChanged(a: SheetFile, b: SheetFile) {
    if (a.tabs.length !== b.tabs.length || a.names !== b.names) return true
    for (let i = 0; i < a.tabs.length; i++) {
      const x = a.tabs[i],
        y = b.tabs[i]
      if (
        x.id !== y.id ||
        x.name !== y.name ||
        x.rows !== y.rows ||
        x.cols !== y.cols ||
        x.pivots !== y.pivots
      )
        return true
    }
    return false
  }

  private cellChanged(
    ts: TabState,
    key: string,
    raw: string | undefined,
    seed: Set<FNode>,
    changed: [TabState, number][],
  ) {
    const pos = this.posOf(ts, key)
    if (pos === undefined) return
    ts.lit.delete(key)
    const old = ts.nodes.get(pos)
    if (old) {
      seed.delete(old)
      this.unregister(old)
      const a = old.area
      if (a)
        for (let r = a.r0; r <= a.r1; r++)
          for (let c = a.c0; c <= a.c1; c++)
            if (r !== old.r || c !== old.c) changed.push([ts, pack(r, c)])
      this.clearSpill(old)
      this.volatile.delete(old)
      ts.nodes.delete(pos)
    }
    if (raw) ts.populated.add(pos)
    else ts.populated.delete(pos)
    if (isFormula(raw)) {
      const n = this.createNode(ts, pos, raw)
      this.register(n)
      seed.add(n)
    }
    changed.push([ts, pos])
    const owner = ts.virt.get(pos)?.owner
    if (owner && owner !== old) seed.add(owner)
    const r = rowOf(pos),
      c = colOf(pos)
    for (const b of this.blocked)
      if (
        b !== old &&
        b.blocked &&
        r >= b.blocked.r0 &&
        r <= b.blocked.r1 &&
        c >= b.blocked.c0 &&
        c <= b.blocked.c1
      )
        seed.add(b)
  }

  recalcAll() {
    const start = performance.now()
    this.rebuild()
    this.stats.lastMs = performance.now() - start
  }

  /* ───────────── Queries ───────────── */

  private at(tab: string, rowId: string, colId: string) {
    const ts = this.tabs.get(tab)
    if (!ts) return undefined
    const r = ts.rowIdx.get(rowId),
      c = ts.colIdx.get(colId)
    return r === undefined || c === undefined ? undefined : { ts, r, c }
  }

  value(tab: string, rowId: string, colId: string): Scalar {
    const p = this.at(tab, rowId, colId)
    return p ? this.cellValue(p.ts, p.r, p.c) : null
  }

  valueAt(tab: string, r: number, c: number): Scalar {
    const ts = this.tabs.get(tab)
    return ts ? this.cellValue(ts, r, c) : null
  }

  info(tab: string, rowId: string, colId: string): CellInfo {
    const p = this.at(tab, rowId, colId)
    if (!p) return {}
    const pos = pack(p.r, p.c)
    const n = p.ts.nodes.get(pos)
    if (n) {
      const out: CellInfo = { formula: n.raw }
      if (isError(n.value)) out.error = n.value
      if (n.cycle) out.cycle = n.cycle
      if (n.area) out.spill = n.area
      if (n.hint) out.hint = n.hint
      return out
    }
    const v = p.ts.virt.get(pos)
    if (v) {
      const o = v.owner
      const out: CellInfo = { spilledFrom: { row: o.tab.tab.rows[o.r], col: o.tab.tab.cols[o.c] } }
      if (isError(v.value)) out.error = v.value
      return out
    }
    const lit = this.literal(p.ts, p.r, p.c)
    return isError(lit) ? { error: lit } : {}
  }

  evaluate(tab: string, formula: string, at: { r: number; c: number } = { r: 0, c: 0 }): Value {
    const ts = this.tabs.get(tab)
    if (!ts) return err('#REF!', 'The tab does not exist.')
    const text = formula.startsWith('=') ? formula.slice(1) : formula
    const parsed = parseFormula(text)
    if (!parsed.ok) return parsed.error
    const deadline = this.deadline
    this.deadline = performance.now() + this.budget
    try {
      return evaluateFormula(parsed.ast, this.context(ts, at.r, at.c))
    } catch (e) {
      if (e instanceof CalcAbort) return err('#NUM!', 'Calculation stopped: the formula took too long.')
      throw e
    } finally {
      this.deadline = deadline
    }
  }

  precedents(tab: string, rowId: string, colId: string) {
    const p = this.at(tab, rowId, colId)
    const n = p && p.ts.nodes.get(pack(p.r, p.c))
    if (!n) return []
    return n.deps.map((d) => ({ tab: d.tab.id, rect: d.rect, label: rangeLabel(d.tab.name, d.rect) }))
  }

  dependents(tab: string, rowId: string, colId: string) {
    const p = this.at(tab, rowId, colId)
    if (!p) return []
    const seen = new Set<FNode>()
    this.dependentsAt(p.ts, pack(p.r, p.c), (n) => seen.add(n))
    return [...seen]
      .sort((a, b) => a.seq - b.seq)
      .map((n) => ({
        tab: n.tab.id,
        row: n.tab.tab.rows[n.r],
        col: n.tab.tab.cols[n.c],
        label: quoteSheet(n.tab.name) + '!' + rangeLabel(undefined, rect(n.r, n.c)),
      }))
  }

  virtualCells(tab: string): ReadonlyMap<string, Scalar> {
    let m = this.virtCache.get(tab)
    if (m) return m
    m = new Map()
    const ts = this.tabs.get(tab)
    if (ts)
      for (const [p, v] of ts.virt) {
        const r = rowOf(p),
          c = colOf(p)
        if (r < ts.rows && c < ts.cols) m.set(cellKey(ts.tab.rows[r], ts.tab.cols[c]), v.value)
      }
    this.virtCache.set(tab, m)
    return m
  }

  pivot(tab: string, pivotId: string) {
    return this.pivots.get(tab + ':' + pivotId)?.pivotResult
  }
}
