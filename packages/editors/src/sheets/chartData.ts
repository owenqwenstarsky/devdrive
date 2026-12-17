// Chart data from a chart's persisted source range. The selection never affects a chart's source.
import type { ChartSpec, SheetFile } from '../model/v2'
import { findTab, resolveRange } from './addresses'
import { createEngine, type SheetEngine } from './calc/graph'
import type { Scalar } from './calc/values'
import { filteredRows } from './filter'
import { displayText } from './format'

export type ChartData = { labels: string[]; series: { name: string; values: (number | null)[] }[] }

type Point = { value: Scalar; text: string }

/** Data for a chart from its persisted source range (never from the selection). Hidden/filtered rows skipped.
 *  Columns orientation: the first column holds labels when there are at least two columns, each other
 *  column is a series; with `headers` the first row names the series. 'rows' orientation transposes. */
export function chartData(
  file: SheetFile,
  tabId: string,
  spec: ChartSpec,
  engine?: SheetEngine,
): ChartData {
  const empty: ChartData = { labels: [], series: [] }
  const tab = findTab(file, tabId)
  if (!tab) return empty
  const x = resolveRange(tab, spec.source.range)
  if (!x) return empty
  const eng = engine ?? createEngine(file)
  const hiddenRows = filteredRows(file, eng, tabId, tab.filter)
  const rows: number[] = [],
    cols: number[] = []
  for (let r = x.r0; r <= Math.min(x.r1, tab.rows.length - 1); r++)
    if (!tab.rowProps[tab.rows[r]]?.hidden && !hiddenRows.has(r)) rows.push(r)
  for (let c = x.c0; c <= Math.min(x.c1, tab.cols.length - 1); c++)
    if (!tab.colProps[tab.cols[c]]?.hidden) cols.push(c)
  let grid: Point[][] = rows.map((r) =>
    cols.map((c) => ({
      value: eng.valueAt(tabId, r, c),
      text: displayText(file, eng, tabId, tab.rows[r], tab.cols[c]),
    })),
  )
  if (!grid.length || !grid[0].length) return empty
  if (spec.source.series === 'rows') grid = grid[0].map((_, j) => grid.map((row) => row[j]))
  const header = spec.source.headers ? grid[0] : null
  const data = spec.source.headers ? grid.slice(1) : grid
  const width = grid[0].length
  const hasLabels = width >= 2
  const first = hasLabels ? 1 : 0
  const labels = data.map((row, i) => (hasLabels ? row[0].text : String(i + 1)))
  const series: ChartData['series'] = []
  for (let j = first; j < width; j++) {
    const name = header?.[j]?.text || `Series ${j - first + 1}`
    series.push({
      name,
      values: data.map((row) => {
        const v = row[j].value
        return typeof v === 'number' && Number.isFinite(v) ? v : null
      }),
    })
  }
  return { labels, series }
}
