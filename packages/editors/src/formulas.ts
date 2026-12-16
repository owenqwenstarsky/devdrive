// Compatibility facade over the Sheets calculation engine (sheets/calc). Keeps the v1 API:
// `calculator(cells)` takes A1-keyed raw inputs and returns a lookup giving each cell's display text,
// with v1 error spellings (#VALUE, #CYCLE, #ERROR, #REF, ...). New code should use createEngine.
import { columnName, parseCell } from './sheets/addresses'
import { createEngine } from './sheets/calc/graph'
import { displayScalar, isError, type ErrorCode } from './sheets/calc/values'
import type { SheetFile } from './model/v2'

/** A1 address for zero-based column and row (multi-letter columns: 26 → AA). */
export const address = (c: number, r: number) => columnName(c) + (r + 1)

const LEGACY_ERRORS: Record<ErrorCode, string> = {
  '#DIV/0!': '#VALUE',
  '#VALUE!': '#VALUE',
  '#NUM!': '#VALUE',
  '#CYCLE!': '#CYCLE',
  '#NAME?': '#ERROR',
  '#ERROR!': '#ERROR',
  '#REF!': '#REF',
  '#N/A': '#N/A',
  '#SPILL!': '#SPILL',
}

export function calculator(cells: Record<string, string>) {
  let rows = 1,
    cols = 1
  const placed: [number, number, string][] = []
  for (const [key, v] of Object.entries(cells)) {
    const p = parseCell(key)
    if (!p || /\$/.test(key) || !v) continue
    rows = Math.max(rows, p.r + 1)
    cols = Math.max(cols, p.c + 1)
    placed.push([p.r, p.c, v])
  }
  const rowIds = Array.from({ length: rows }, (_, i) => 'r' + i)
  const colIds = Array.from({ length: cols }, (_, j) => 'c' + j)
  const file: SheetFile = {
    version: 2,
    kind: 'sheet',
    tabs: [
      {
        id: 'legacy',
        name: 'Sheet1',
        rows: rowIds,
        cols: colIds,
        rowProps: {},
        colProps: {},
        cells: Object.fromEntries(placed.map(([r, c, v]) => [rowIds[r] + ':' + colIds[c], { v }])),
        frozen: { rows: 0, cols: 0 },
        merges: [],
        filterViews: [],
        validations: [],
        conditional: [],
        protected: [],
        charts: [],
        pivots: [],
      },
    ],
    names: [],
    styles: [],
    settings: { locale: 'en-US', iterative: false },
  }
  const engine = createEngine(file)
  return (key: string) => {
    const raw = cells[key]
    if (!raw?.startsWith('=')) return raw || ''
    const p = parseCell(key)
    if (!p) return ''
    const v = engine.valueAt('legacy', p.r, p.c)
    return isError(v) ? LEGACY_ERRORS[v.code] : displayScalar(v)
  }
}
