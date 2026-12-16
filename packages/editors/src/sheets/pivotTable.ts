// Pure pivot table computation: group source records by row and column fields, aggregate value fields,
// add grand totals and remember which source records feed every output cell (drilldown).
import type { PivotSpec } from '../model/v2'
import { CalcError, displayScalar, sortCompare, type Scalar } from './calc/values'

/** Source table handed to computePivot: the pivot source range's computed values. */
export type PivotTable = {
  /** Column IDs of the source range, left to right. */
  cols: string[]
  /** First row of the range (field names). */
  header: Scalar[]
  /** Data rows (excluding the header), each aligned with `cols`. */
  rows: Scalar[][]
}
export type PivotResult = {
  /** Output block written at the pivot target (header rows/columns, values, totals). */
  cells: Scalar[][]
  /** Source data row offsets (into PivotTable.rows) aggregated by output cell [r][c]; empty for labels. */
  records: number[][][]
  /** Explanation when the spec cannot be computed (missing fields, blocked output). */
  error?: string
}

const MAX_ROW_GROUPS = 50_000
const MAX_COL_GROUPS = 1_000

type Fn = PivotSpec['values'][number]['fn']

export function aggregate(fn: Fn, values: Scalar[]): Scalar {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  switch (fn) {
    case 'SUM':
      return nums.reduce((a, b) => a + b, 0)
    case 'COUNT':
      return nums.length
    case 'COUNTA':
      return values.filter((v) => v !== null && v !== '').length
    case 'AVERAGE':
      return nums.length
        ? nums.reduce((a, b) => a + b, 0) / nums.length
        : new CalcError('#DIV/0!', 'No numbers to average in this group.')
    case 'MIN':
      return nums.length ? Math.min(...nums) : 0
    case 'MAX':
      return nums.length ? Math.max(...nums) : 0
  }
}

const keyText = (v: Scalar) => displayScalar(v)

type Group = { key: string; values: Scalar[]; rows: number[] }

/** Distinct groups of records by fields, sorted level by level (blanks last). */
function groups(table: PivotTable, recs: number[], idx: number[]): Group[] {
  const map = new Map<string, Group>()
  for (const r of recs) {
    const values = idx.map((i) => table.rows[r][i] ?? null)
    const key = values.map(keyText).join('\u0000')
    let g = map.get(key)
    if (!g) map.set(key, (g = { key, values, rows: [] }))
    g.rows.push(r)
  }
  return [...map.values()].sort((a, b) => {
    for (let i = 0; i < idx.length; i++) {
      const c = sortCompare(a.values[i], b.values[i])
      if (c) return c
    }
    return 0
  })
}

export function computePivot(spec: PivotSpec, table: PivotTable): PivotResult {
  const pos = new Map(table.cols.map((id, i) => [id, i]))
  const name = (id: string) => {
    const i = pos.get(id)
    const h = i === undefined ? null : table.header[i]
    return h === null || h === undefined || h === '' ? 'Column ' + ((i ?? 0) + 1) : displayScalar(h)
  }
  const fields = [
    ...spec.rows,
    ...spec.cols,
    ...spec.values.map((v) => v.col),
    ...spec.filters.map((f) => f.col),
  ]
  const missing = fields.filter((id) => !pos.has(id))
  if (missing.length)
    return {
      cells: [],
      records: [],
      error: 'A pivot field is no longer in the source range. Edit the pivot table to remove it.',
    }
  // Filters.
  const recs: number[] = []
  const filters = spec.filters.map((f) => ({ i: pos.get(f.col)!, hidden: new Set(f.hidden) }))
  table.rows.forEach((row, r) => {
    if (row.every((v) => v === null || v === '')) return
    if (filters.some((f) => f.hidden.has(keyText(row[f.i] ?? null)))) return
    recs.push(r)
  })
  const rowIdx = spec.rows.map((id) => pos.get(id)!)
  const colIdx = spec.cols.map((id) => pos.get(id)!)
  const rowGroups = rowIdx.length ? groups(table, recs, rowIdx) : [{ key: '', values: [], rows: recs }]
  const colGroups = colIdx.length ? groups(table, recs, colIdx) : [{ key: '', values: [], rows: recs }]
  if (rowGroups.length > MAX_ROW_GROUPS || colGroups.length > MAX_COL_GROUPS)
    return {
      cells: [],
      records: [],
      error: 'The pivot table would be too large. Add filters or use fewer fields.',
    }
  const values = spec.values
  const valueLabel = (v: (typeof values)[number]) => `${v.fn} of ${name(v.col)}`
  const labelCols = Math.max(1, rowIdx.length)
  const cells: Scalar[][] = []
  const records: number[][][] = []
  const push = (row: Scalar[], rec: number[][]) => {
    cells.push(row)
    records.push(rec)
  }
  // Header row.
  const header: Scalar[] = rowIdx.length ? spec.rows.map(name) : ['']
  const multiCols = colIdx.length > 0
  const colLabel = (g: Group) =>
    g.values
      .map(keyText)
      .map((t) => t || '(blank)')
      .join(' · ')
  const valueCols: { col?: Group; set?: Set<number>; value?: (typeof values)[number] }[] = []
  if (values.length) {
    for (const g of multiCols ? colGroups : [undefined])
      for (const v of values) {
        valueCols.push({ col: g, set: g ? new Set(g.rows) : undefined, value: v })
        header.push(
          g ? (values.length > 1 ? colLabel(g) + ' · ' + valueLabel(v) : colLabel(g)) : valueLabel(v),
        )
      }
    if (multiCols)
      for (const v of values) {
        valueCols.push({ value: v })
        header.push(values.length > 1 ? 'Total ' + valueLabel(v) : 'Grand total')
      }
  }
  push(
    header,
    header.map(() => []),
  )
  const intersect = (a: number[], set: Set<number> | undefined) =>
    set ? a.filter((r) => set.has(r)) : a
  const line = (labels: Scalar[], rows: number[]) => {
    const out: Scalar[] = [...labels]
    const rec: number[][] = labels.map(() => [])
    for (const vc of valueCols) {
      const sub = intersect(rows, vc.set)
      const vi = pos.get(vc.value!.col)!
      out.push(
        aggregate(
          vc.value!.fn,
          sub.map((r) => table.rows[r][vi] ?? null),
        ),
      )
      rec.push(sub)
    }
    push(out, rec)
  }
  for (const g of rowGroups) {
    const labels: Scalar[] = rowIdx.length
      ? g.values.map((v) => (v === null || v === '' ? '(blank)' : v))
      : ['Total']
    line(labels, g.rows)
  }
  if (rowIdx.length) {
    const labels: Scalar[] = ['Grand total', ...Array(labelCols - 1).fill(null)]
    if (values.length) line(labels, recs)
  }
  return { cells, records }
}
