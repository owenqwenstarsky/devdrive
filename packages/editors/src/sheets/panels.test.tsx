// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { applyOps } from '../model/ops'
import { blankTab } from '../model/defaults'
import { inspect } from '../model/validate'
import type { ChartSpec, Filter, SheetFile } from '../model/v2'
import { cellKey, toRangeRef } from './addresses'
import type { SheetEngine } from './calc/graph'
import { parseLiteral, type Scalar } from './calc/values'
import { ChartTable, ChartView, niceTicks } from './Chart'
import { newChartSpec } from './ChartEditor'
import { SheetCtx, type SheetContext } from './context'
import { NamedRangesPanel } from './NamedRanges'
import { newPivotOps } from './Pivot'
import { tabListOps } from './operations'
import { single } from './selection'
import { FilterMenu, commitFilter } from './SortFilter'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

let root: Root | null = null
let host: HTMLElement | null = null
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})
function render(node: React.ReactNode) {
  host = document.createElement('div')
  host.className = 'editor-root'
  host.dataset.kind = 'sheet'
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(node))
  return host
}

/** A small budget table: Category / Amount with three records. */
function sampleFile(): SheetFile {
  const tab = blankTab('Budget', 20, 5)
  tab.id = 'tab1'
  const put = (r: number, c: number, v: string) => (tab.cells[cellKey(tab.rows[r], tab.cols[c])] = { v })
  put(0, 0, 'Category')
  put(0, 1, 'Amount')
  put(1, 0, 'Travel')
  put(1, 1, '1200')
  put(2, 0, 'Hardware')
  put(2, 1, '3400')
  put(3, 0, 'Travel')
  put(3, 1, '50')
  return {
    version: 2,
    kind: 'sheet',
    tabs: [tab],
    names: [],
    styles: [],
    settings: { locale: 'en-US', iterative: false },
  }
}

/** Literal-only engine stand-in (no formulas needed by these tests). */
function fakeEngine(file: SheetFile): SheetEngine {
  const value = (tabId: string, rowId: string, colId: string): Scalar => {
    const tab = file.tabs.find((t) => t.id === tabId)!
    return parseLiteral(tab.cells[cellKey(rowId, colId)]?.v).value
  }
  return {
    file,
    generation: 1,
    update: () => {},
    recalcAll: () => {},
    value,
    valueAt: (tabId, r, c) => {
      const tab = file.tabs.find((t) => t.id === tabId)!
      return value(tabId, tab.rows[r], tab.cols[c])
    },
    info: () => ({}),
    evaluate: () => null,
    precedents: () => [],
    dependents: () => [],
    virtualCells: () => new Map(),
    pivot: () => undefined,
    stats: { evaluated: 0, lastMs: 0 },
  }
}

function makeContext(file: SheetFile, patch: Partial<SheetContext> = {}): SheetContext {
  const tab = file.tabs[0]
  return {
    file,
    tab,
    engine: fakeEngine(file),
    selection: single(1, 1),
    user: 'u1',
    owner: false,
    readOnly: false,
    canComment: true,
    apply: vi.fn(() => true),
    select: vi.fn(),
    notify: vi.fn(),
    openPanel: vi.fn(),
    activeFilter: undefined,
    filterView: null,
    setFilterView: vi.fn(),
    localFilter: undefined,
    setLocalFilter: vi.fn(),
    chart: null,
    setChart: vi.fn(),
    pivot: null,
    setPivot: vi.fn(),
    drilldown: null,
    setDrilldown: vi.fn(),
    geometry: {
      rowTop: (r) => r * 24,
      colLeft: (c) => c * 100,
      rowHeight: () => 24,
      colWidth: () => 100,
      zoom: 1,
    },
    ...patch,
  }
}

const chartSpec = (type: ChartSpec['type']): ChartSpec => ({
  id: 'ch1',
  type,
  source: { range: { r0: 'a', c0: 'b', r1: 'c', c1: 'd' }, headers: true, series: 'columns' },
  title: 'Spend by quarter',
  colors: [],
  legend: 'bottom',
  position: { row: 'a', col: 'b', dx: 0, dy: 0, w: 400, h: 240 },
})
const data = {
  labels: ['Q1', 'Q2', 'Q3'],
  series: [
    { name: 'Travel', values: [1, 2, null] },
    { name: 'Hardware', values: [3, -1, 4] },
  ],
}

describe('ChartView', () => {
  test('renders an accessible svg with title, description and one bar per value', () => {
    const el = render(<ChartView spec={chartSpec('column')} data={data} width={400} height={240} />)
    const svg = el.querySelector('svg[role="img"]')!
    expect(svg).toBeTruthy()
    const title = el.querySelector('svg > title')!
    expect(title.textContent).toBe('Spend by quarter')
    expect(svg.getAttribute('aria-labelledby')).toBe(title.id)
    expect(el.querySelector('svg > desc')!.textContent).toMatch(
      /Column chart with 2 series .* 3 categories/,
    )
    expect(el.querySelectorAll('.sp-chart-marks rect')).toHaveLength(5)
  })
  test.each(['line', 'area', 'bar', 'pie', 'scatter'] as const)('renders %s', (type) => {
    const el = render(
      <ChartView
        spec={{ ...chartSpec(type), stacked: type === 'area' }}
        data={data}
        width={300}
        height={200}
      />,
    )
    expect(el.querySelector('svg[role="img"]')).toBeTruthy()
    const marks = el.querySelectorAll('polyline, rect, path, circle').length
    expect(marks).toBeGreaterThan(0)
  })
  test('nice ticks cover the extent', () => {
    const t = niceTicks(-3, 17)
    expect(t[0]).toBeLessThanOrEqual(-3)
    expect(t[t.length - 1]).toBeGreaterThanOrEqual(17)
    expect(niceTicks(0, 0)).toEqual([0, 1])
  })
})

describe('ChartTable', () => {
  test('lists one row per label and one column per series', () => {
    const el = render(<ChartTable spec={chartSpec('line')} data={data} />)
    expect(el.querySelector('caption')!.textContent).toBe('Spend by quarter data')
    const rows = el.querySelectorAll('tbody tr')
    expect(rows).toHaveLength(3)
    expect([...rows[1].children].map((c) => c.textContent)).toEqual(['Q2', '2', '-1'])
    expect(rows[2].children[1].textContent).toBe('')
    expect(el.querySelectorAll('thead th')).toHaveLength(3)
  })
})

describe('spec helpers', () => {
  test('newChartSpec pins the source range and validates', () => {
    const file = sampleFile()
    const tab = file.tabs[0]
    const spec = newChartSpec(tab, { r0: 0, c0: 0, r1: 3, c1: 1 }, 'column')
    expect(spec.source.headers).toBe(true)
    expect(spec.source.range).toEqual(toRangeRef(tab, { r0: 0, c0: 0, r1: 3, c1: 1 }))
    expect(spec.position.col).toBe(tab.cols[3])
    const next = applyOps(file, tabListOps(file, tab.id, 'charts', spec.id, spec)).root
    expect(inspect(next, 'sheet').status).toBe('ok')
    expect(next.tabs[0].charts).toHaveLength(1)
  })
  test('newPivotOps creates a pivot tab whose target is A1', () => {
    const file = sampleFile()
    const made = newPivotOps(file, 'tab1', { r0: 0, c0: 0, r1: 3, c1: 1 })
    const next = applyOps(file, made.ops)
    expect(next.skipped).toEqual([])
    expect(inspect(next.root, 'sheet').status).toBe('ok')
    const tab = next.root.tabs.find((t) => t.id === made.tabId)!
    expect(tab.name).toBe('Pivot table 1')
    expect(next.root.tabs.map((t) => t.id)).toEqual(['tab1', made.tabId])
    const pivot = tab.pivots[0]
    expect(pivot.id).toBe(made.pivotId)
    expect(pivot.target).toEqual({ row: tab.rows[0], col: tab.cols[0] })
    expect(pivot.source.tab).toBe('tab1')
    // Undo removes the tab again.
    expect(applyOps(next.root, next.inverse).root).toEqual(file)
  })
})

describe('filters', () => {
  const sharedFilter = (file: SheetFile): Filter => ({
    range: toRangeRef(file.tabs[0], { r0: 0, c0: 0, r1: 3, c1: 1 }),
    criteria: {},
  })

  test('a viewer filters locally without editing the file', () => {
    const file = sampleFile()
    const filter = sharedFilter(file)
    const ctx = makeContext(file, { readOnly: true, readOnlyReason: 'View only', activeFilter: filter })
    const onClose = vi.fn()
    const el = render(
      <SheetCtx.Provider value={ctx}>
        <FilterMenu col={0} onClose={onClose} />
      </SheetCtx.Provider>,
    )
    const boxes = [
      ...el.querySelectorAll<HTMLInputElement>('[aria-label="Values"] input[type=checkbox]'),
    ]
    const labels = boxes.map((b) => b.closest('label')!.textContent)
    expect(labels.some((l) => l?.startsWith('Travel'))).toBe(true)
    const travel = boxes[labels.findIndex((l) => l?.startsWith('Travel'))]
    act(() => travel.click())
    // Sorting would change data, so it is disabled for viewers.
    const sort = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Sort A → Z')!
    expect(sort.disabled).toBe(true)
    const applyBtn = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Apply')!
    act(() => applyBtn.click())
    expect(ctx.apply).not.toHaveBeenCalled()
    expect(ctx.setLocalFilter).toHaveBeenCalledTimes(1)
    const local = (ctx.setLocalFilter as ReturnType<typeof vi.fn>).mock.calls[0][0] as Filter
    expect(local.criteria[file.tabs[0].cols[0]].hidden).toEqual(['Travel'])
    expect(onClose).toHaveBeenCalled()
  })

  test('an editor applying a personal view updates only that view', () => {
    const file = sampleFile()
    const filter = sharedFilter(file)
    file.tabs[0].filterViews = [{ ...filter, id: 'fv1', name: 'Mine', owner: 'u1' }]
    const ctx = makeContext(file, { activeFilter: filter, filterView: 'fv1' })
    const next = { ...filter, criteria: { [file.tabs[0].cols[0]]: { hidden: ['Hardware'] } } }
    expect(commitFilter(ctx, next, 'Filter')).toBe(true)
    const [ops] = (ctx.apply as ReturnType<typeof vi.fn>).mock.calls[0]
    const after = applyOps(file, ops).root
    expect(after.tabs[0].filter).toBeUndefined()
    expect(after.tabs[0].filterViews[0].criteria).toEqual(next.criteria)
  })
})

describe('named ranges panel', () => {
  test('adds a name for the selection through ctx.apply', () => {
    const file = sampleFile()
    const ctx = makeContext(file)
    const el = render(
      <SheetCtx.Provider value={ctx}>
        <NamedRangesPanel />
      </SheetCtx.Provider>,
    )
    const input = el.querySelector<HTMLInputElement>('form input')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'TaxRate')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => el.querySelector<HTMLButtonElement>('form button[type=submit]')!.click())
    expect(ctx.apply).toHaveBeenCalledTimes(1)
    const [ops, label] = (ctx.apply as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(label).toBe('Add named range')
    const after = applyOps(file, ops).root
    expect(after.names[0].name).toBe('TaxRate')
    expect(inspect(after, 'sheet').status).toBe('ok')
  })
  test('viewers see the list without editing controls', () => {
    const file = sampleFile()
    const ctx = makeContext(file, { readOnly: true, readOnlyReason: 'View only' })
    const el = render(
      <SheetCtx.Provider value={ctx}>
        <NamedRangesPanel />
      </SheetCtx.Provider>,
    )
    expect(el.querySelector('form')).toBeNull()
    expect(el.textContent).toContain('View only')
  })
})

/* The app stylesheet (packages/ui/src/tokens.css) styles bare elements globally; tests have no layout,
   so these checks pin the resets that keep those rules off sheet markup. */
describe('sheet styles vs the app’s global element rules', () => {
  const css = (file: string) =>
    readFileSync(new URL(file, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ')
  /** Declarations of the rule whose selector list is exactly `selector`. */
  const rule = (src: string, selector: string) => {
    const at = src.indexOf(selector + ' {')
    expect(at, selector).toBeGreaterThanOrEqual(0)
    return src.slice(at + selector.length + 2, src.indexOf('}', at))
  }
  const sheets = css('./sheets.css')
  const panels = css('./panels.css')
  const S = ".editor-root[data-kind='sheet']"

  test('the name box form is neither a stacked flex column nor offset by form margins', () => {
    const r = rule(sheets, S + ' .sg-namebox')
    expect(r).toContain('display: block;')
    expect(r).toContain('margin: 0;')
    // Fixed-height fields opt out of the app's 36px control minimum.
    expect(rule(sheets, S + ' .sg-namebox input')).toContain('min-height: 0;')
    expect(rule(sheets, S + ' .sg-tab-rename input')).toContain('min-height: 0;')
  })

  test('panel sections, forms, rows and labelled controls reset the app’s form layout', () => {
    expect(rule(panels, S + ' .sp')).toContain('margin: 0;')
    expect(rule(panels, S + ' :is(.sp, .sp-popover-body) form')).toContain('margin: 0;')
    // Some .sp-row elements are <form>s, which the app makes columns.
    expect(rule(panels, S + ' .sp-row')).toContain('flex-direction: row;')
    expect(rule(panels, S + ' label :is(input, select, textarea)')).toContain('margin-top: 0;')
    expect(rule(panels, S + ' .sp-table :is(th, td)')).toContain('border: 0;')
  })

  test('labels and their controls follow the panel’s type scale, not the app’s 13px/14px fields', () => {
    // tokens.css: `label { font-size: 13px; font-weight: 500; color: … }` and
    // `label input:not([type='checkbox'], [type='radio']), label select, label textarea { font-size: 14px; … }`.
    const fields = rule(
      panels,
      S +
        ' :where(.sp, .sp-popover-body) label, ' +
        S +
        ' :where(.sp, .sp-popover-body) label :is(input, select, textarea)',
    )
    for (const d of ['color: inherit;', 'font-size: inherit;', 'font-weight: inherit;'])
      expect(fields).toContain(d)
    // :where() keeps the reset (0,2,1)/(0,2,2) above the app's (0,0,1)/(0,1,2) but below the panels'
    // own label and control rules, which set their size and color.
    expect(rule(sheets, S + ' .sg-field')).toContain('font-size: 12px;')
    expect(rule(panels, S + ' .sp-field > span')).toContain('font-size: 12px;')
  })

  test('cell popups are fixed at client coordinates, outside the clipped grid panes', () => {
    expect(rule(sheets, S + ' .sg-editor-popup')).toContain('position: fixed;')
    expect(rule(sheets, S + ' .sg-editor-popup > *')).toContain('overflow-y: auto;')
    expect(rule(sheets, S + ' .sg-popover, ' + S + ' .sg-context')).toContain('position: fixed;')
  })

  test('print rules only hide the page while a sheet prints and reset the app’s cell styles', () => {
    expect(panels).not.toContain('body > *:not(.sheet-print)')
    expect(rule(panels, 'body:has(> .sheet-print) > :not(.sheet-print)')).toContain(
      'display: none !important;',
    )
    const cells = rule(panels, '.sheet-print :is(th, td)')
    expect(cells).toContain('border: 0;')
    expect(cells).toContain('background: none;')
    expect(rule(panels, '.sheet-print-page')).toContain('margin: 0;')
  })
})
