// Test helpers: build sheet files from A1 maps with deterministic IDs, and edit them immutably the way
// session ops would (new `cells` object for the edited tab only). Not used by production code.
import type { SheetFile, SheetTab } from '../../model/v2'
import { parseCell } from '../addresses'

export type SheetSpec = Record<string, Record<string, string>>

/** Deterministic row/column IDs: `${tabId}r${i}` / `${tabId}c${j}`. */
export function makeTab(
  id: string,
  name: string,
  cells: Record<string, string>,
  rows = 100,
  cols = 26,
): SheetTab {
  let maxR = rows,
    maxC = cols
  for (const a1 of Object.keys(cells)) {
    const p = parseCell(a1)
    if (!p) throw new Error('Bad address ' + a1)
    maxR = Math.max(maxR, p.r + 1)
    maxC = Math.max(maxC, p.c + 1)
  }
  const rowIds = Array.from({ length: maxR }, (_, i) => id + 'r' + i)
  const colIds = Array.from({ length: maxC }, (_, j) => id + 'c' + j)
  const out: SheetTab['cells'] = {}
  for (const [a1, v] of Object.entries(cells)) {
    const p = parseCell(a1)!
    out[rowIds[p.r] + ':' + colIds[p.c]] = { v }
  }
  return {
    id,
    name,
    rows: rowIds,
    cols: colIds,
    rowProps: {},
    colProps: {},
    cells: out,
    frozen: { rows: 0, cols: 0 },
    merges: [],
    filterViews: [],
    validations: [],
    conditional: [],
    protected: [],
    charts: [],
    pivots: [],
  }
}

/** sheetFrom({ Budget: { A1: '1', B2: '=A1*2' }, Notes: {} }) — tab IDs t0, t1, ... */
export function sheetFrom(spec: SheetSpec, opts: { rows?: number; cols?: number } = {}): SheetFile {
  return {
    version: 2,
    kind: 'sheet',
    tabs: Object.entries(spec).map(([name, cells], i) =>
      makeTab('t' + i, name, cells, opts.rows, opts.cols),
    ),
    names: [],
    styles: [],
    settings: { locale: 'en-US', iterative: false },
  }
}

export function tabNamed(file: SheetFile, name: string) {
  const t = file.tabs.find((x) => x.name === name)
  if (!t) throw new Error('No tab ' + name)
  return t
}

/** Key of an A1 address on a tab. */
export function keyOf(tab: SheetTab, a1: string) {
  const p = parseCell(a1)
  if (!p) throw new Error('Bad address ' + a1)
  return tab.rows[p.r] + ':' + tab.cols[p.c]
}

/** Set raw input of a cell ('' clears it), returning a new file with structural sharing. */
export function setCell(file: SheetFile, tabName: string, a1: string, raw: string): SheetFile {
  return {
    ...file,
    tabs: file.tabs.map((t) => {
      if (t.name !== tabName) return t
      const key = keyOf(t, a1)
      const cells = { ...t.cells }
      if (raw === '') delete cells[key]
      else cells[key] = { ...cells[key], v: raw }
      return { ...t, cells }
    }),
  }
}

/** "Tab!A1" or "A1" (first tab) → [tabId, rowId, colId]. */
export function addr(file: SheetFile, ref: string): [string, string, string] {
  const bang = ref.lastIndexOf('!')
  const tab = bang < 0 ? file.tabs[0] : tabNamed(file, ref.slice(0, bang))
  const p = parseCell(ref.slice(bang + 1))!
  return [tab.id, tab.rows[p.r], tab.cols[p.c]]
}
