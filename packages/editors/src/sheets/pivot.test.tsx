// @vitest-environment jsdom
// PivotPanel: create from selection, field lists (rows/columns/values/filters), filter values, delete,
// drilldown listing and the read-only / missing-source states.
import { afterEach, describe, expect, test } from 'vitest'
import type { PivotSpec, SheetFile } from '../model/v2'
import { toRangeRef } from './addresses'
import { sheetFrom } from './calc/testkit'
import { newPivotOps, PivotPanel } from './Pivot'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  mountPanel,
  queryButton,
  selectOption,
} from './panels.test-utils'
import { selectRect } from './selection'

afterEach(cleanup)

const CAT = 't0c0'
const AMT = 't0c1'

/** Budget data on t0 and a "Pivot" tab t1 holding one pivot over Budget!A1:B4. */
function pivotFile(patch: Partial<PivotSpec> = {}, file: SheetFile = budgetFile({ Pivot: {} })) {
  const spec: PivotSpec = {
    id: 'pv1',
    source: { tab: 't0', range: toRangeRef(file.tabs[0], { r0: 0, c0: 0, r1: 3, c1: 1 }) },
    target: { row: 't1r0', col: 't1c0' },
    rows: [],
    cols: [],
    values: [],
    filters: [],
    ...patch,
  }
  file.tabs[1].pivots = [spec]
  return file
}
const specOf = (file: SheetFile) => file.tabs[1].pivots[0]
const fieldset = (el: HTMLElement, legend: string) =>
  [...el.querySelectorAll('fieldset')].find((f) => f.querySelector('legend')!.textContent === legend)!
const adder = (el: HTMLElement, legend: string) =>
  field<HTMLSelectElement>(fieldset(el, legend), 'Add to ' + legend.toLowerCase())

describe('PivotPanel without a pivot', () => {
  test('creates a pivot tab from the selection and jumps to it', () => {
    const h = mountPanel(() => <PivotPanel />, budgetFile(), {
      selection: selectRect({ r0: 0, c0: 0, r1: 3, c1: 1 }),
    })
    expect(h.el.textContent).toContain('then create a pivot table on a new tab.')
    click(button(h.el, 'Create pivot table from selection'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.apply.mock.calls[0][1]).toBe('Create pivot table')
    const made = h.file().tabs[1]
    expect(made.name).toBe('Pivot table 1')
    const spec = made.pivots[0]
    expect(spec.source.tab).toBe('t0')
    expect(h.ctx().setPivot).toHaveBeenCalledWith(spec.id)
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 0, c0: 0, r1: 0, c1: 0 }, made.id)
  })

  test('a blocked create neither opens the pivot nor moves the selection', () => {
    const h = mountPanel(() => <PivotPanel />, budgetFile(), {}, { applyResult: false })
    click(button(h.el, 'Create pivot table from selection'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.ctx().setPivot).not.toHaveBeenCalled()
    expect(h.ctx().select).not.toHaveBeenCalled()
  })

  test('newPivotOps rejects an unknown source tab and numbers new tabs past taken names', () => {
    expect(() => newPivotOps(budgetFile(), 'nope', { r0: 0, c0: 0, r1: 1, c1: 1 })).toThrow(
      'Unknown tab',
    )
    const file = budgetFile({ 'Pivot table 1': {}, 'PIVOT TABLE 2': {} })
    const made = newPivotOps(file, 't0', { r0: 0, c0: 0, r1: 3, c1: 1 })
    expect((made.ops[0] as { v: { name: string } }).v.name).toBe('Pivot table 3')
  })

  test('viewers get an explanation and no create button', () => {
    const h = mountPanel(() => <PivotPanel />, budgetFile(), {
      readOnly: true,
      readOnlyReason: 'Viewer',
    })
    expect(h.el.querySelector('[role=note]')!.textContent).toContain('Viewer')
    expect(h.el.textContent).toContain('Select a table with a header row.')
    expect(queryButton(h.el, 'Create pivot table from selection')).toBeUndefined()
  })

  test('an unknown pivot id on a tab without pivots shows the create view', () => {
    const h = mountPanel(() => <PivotPanel />, budgetFile(), { pivot: 'nope' })
    expect(queryButton(h.el, 'Create pivot table from selection')).toBeDefined()
  })
})

describe('PivotPanel editor', () => {
  test('finds the pivot by id on another tab and lists source fields', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile(), { pivot: 'pv1' })
    expect(h.el.textContent).toContain('Source: Budget!A1:B4')
    const opts = [...adder(h.el, 'Rows').options].map((o) => o.textContent)
    expect(opts).toEqual(['Choose a field…', 'Category', 'Amount'])
    expect(fieldset(h.el, 'Rows').textContent).toContain('None')
  })

  test('falls back to the first pivot on the current tab', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile(), { pivot: 'other' }, { tabIndex: 1 })
    expect(h.el.textContent).toContain('Source: Budget!A1:B4')
  })

  test('adds and removes row and column fields, ignoring duplicates and the placeholder', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile(), { pivot: 'pv1' })
    selectOption(adder(h.el, 'Rows'), '')
    expect(h.apply).not.toHaveBeenCalled()
    selectOption(adder(h.el, 'Rows'), CAT)
    expect(h.apply.mock.calls[0][1]).toBe('Edit pivot table')
    expect(specOf(h.file()).rows).toEqual([CAT])
    // Already a row field: nothing to do.
    selectOption(adder(h.el, 'Rows'), CAT)
    expect(h.apply).toHaveBeenCalledTimes(1)

    selectOption(adder(h.el, 'Columns'), AMT)
    expect(specOf(h.file()).cols).toEqual([AMT])
    selectOption(adder(h.el, 'Columns'), AMT)
    expect(h.apply).toHaveBeenCalledTimes(2)

    click(button(h.el, 'Remove Category from rows'))
    expect(specOf(h.file()).rows).toEqual([])
    click(button(h.el, 'Remove Amount from columns'))
    expect(specOf(h.file()).cols).toEqual([])
  })

  test('adds a value field summarized by SUM, changes the aggregate and removes it', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile({ rows: [CAT] }), { pivot: 'pv1' })
    selectOption(adder(h.el, 'Values'), AMT)
    expect(specOf(h.file()).values).toEqual([{ col: AMT, fn: 'SUM' }])
    selectOption(adder(h.el, 'Values'), CAT)
    const fns = h.el.querySelectorAll<HTMLSelectElement>('select[aria-label="Summarize by"]')
    expect(fns).toHaveLength(2)
    selectOption(fns[1], 'COUNTA')
    expect(specOf(h.file()).values).toEqual([
      { col: AMT, fn: 'SUM' },
      { col: CAT, fn: 'COUNTA' },
    ])
    // The engine output follows the spec.
    expect(h.ctx().engine.pivot('t1', 'pv1')!.cells[0]).toEqual([
      'Category',
      'SUM of Amount',
      'COUNTA of Category',
    ])
    click(button(h.el, 'Remove Amount from values'))
    expect(specOf(h.file()).values).toEqual([{ col: CAT, fn: 'COUNTA' }])
  })

  test('filters: add opens the value list, unchecking hides a value, toggling closes it', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile({ rows: [CAT] }), { pivot: 'pv1' })
    selectOption(adder(h.el, 'Filters'), CAT)
    expect(specOf(h.file()).filters).toEqual([{ col: CAT, hidden: [] }])
    const group = () => h.el.querySelector('[role=group][aria-label="Values to include"]')
    const boxes = () => [...group()!.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
    expect(boxes().map((b) => b.closest('label')!.textContent)).toEqual(['Hardware', 'Travel'])
    expect(boxes().every((b) => b.checked && !b.disabled)).toBe(true)
    click(boxes()[1])
    expect(specOf(h.file()).filters).toEqual([{ col: CAT, hidden: ['Travel'] }])
    expect(boxes()[1].checked).toBe(false)
    click(boxes()[1])
    expect(specOf(h.file()).filters).toEqual([{ col: CAT, hidden: [] }])

    const toggleBtn = button(fieldset(h.el, 'Filters'), 'Values')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')
    click(toggleBtn)
    expect(group()).toBeNull()
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
    click(toggleBtn)
    expect(group()).not.toBeNull()

    // Adding an existing filter field just reopens its values.
    click(toggleBtn)
    const calls = h.apply.mock.calls.length
    selectOption(adder(h.el, 'Filters'), CAT)
    expect(h.apply).toHaveBeenCalledTimes(calls)
    expect(group()).not.toBeNull()

    click(button(h.el, 'Remove Category from filters'))
    expect(specOf(h.file()).filters).toEqual([])
    // The open column is no longer a filter, so the list disappears.
    expect(group()).toBeNull()
  })

  test('blank filter values are labelled and headers fall back to the column letter', () => {
    const file = sheetFrom(
      { Data: { A1: 'Team', B1: '', A2: 'x', B2: '1', A3: '', B3: '2' }, Pivot: {} },
      { rows: 10, cols: 4 },
    )
    pivotFile({ filters: [{ col: CAT, hidden: [] }] }, file)
    const h = mountPanel(() => <PivotPanel />, file, { pivot: 'pv1' })
    expect([...adder(h.el, 'Rows').options].map((o) => o.textContent)).toContain('Column B')
    click(button(fieldset(h.el, 'Filters'), 'Values'))
    const labels = [...h.el.querySelectorAll('[aria-label="Values to include"] label')].map(
      (l) => l.textContent,
    )
    expect(labels).toEqual(['(Blanks)', 'x'])
  })

  test('shows the engine error for a field that left the source range', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile({ rows: ['t0c5'] }), { pivot: 'pv1' })
    expect(h.el.querySelector('[role=alert]')!.textContent).toMatch(/no longer in the source range/)
    expect(fieldset(h.el, 'Rows').textContent).toContain('Missing column')
  })

  test('a deleted source tab shows #REF! and offers no fields or filter values', () => {
    const file = pivotFile({ rows: [CAT], filters: [{ col: CAT, hidden: [] }] })
    file.tabs[1].pivots[0].source.tab = 'gone'
    const h = mountPanel(() => <PivotPanel />, file, { pivot: 'pv1' })
    expect(h.el.textContent).toContain('#REF! (source range was deleted)')
    expect(adder(h.el, 'Rows').options).toHaveLength(1)
    expect(fieldset(h.el, 'Rows').textContent).toContain('Missing column')
    click(button(fieldset(h.el, 'Filters'), 'Values'))
    expect(h.el.querySelectorAll('[aria-label="Values to include"] input')).toHaveLength(0)
  })

  test('deletes the pivot and clears the panel target', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile(), { pivot: 'pv1' })
    click(button(h.el, 'Delete pivot table'))
    expect(h.apply.mock.calls[0][1]).toBe('Delete pivot table')
    expect(h.file().tabs[1].pivots).toEqual([])
    expect(h.ctx().setPivot).toHaveBeenCalledWith(null)
  })

  test('a blocked delete keeps the panel target', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile(), { pivot: 'pv1' }, { applyResult: false })
    click(button(h.el, 'Delete pivot table'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.ctx().setPivot).not.toHaveBeenCalled()
  })

  test('viewers see fields read-only', () => {
    const file = pivotFile({
      rows: [CAT],
      values: [{ col: AMT, fn: 'SUM' }],
      filters: [{ col: CAT, hidden: ['Travel'] }],
    })
    const h = mountPanel(() => <PivotPanel />, file, { pivot: 'pv1', readOnly: true })
    expect(h.el.querySelector('[role=note]')!.textContent).toContain('View only')
    expect(queryButton(h.el, /^Remove /)).toBeUndefined()
    expect(queryButton(h.el, 'Delete pivot table')).toBeUndefined()
    expect(h.el.querySelector('select:not([aria-label])')).toBeNull()
    expect(h.el.querySelector<HTMLSelectElement>('select[aria-label="Summarize by"]')!.disabled).toBe(
      true,
    )
    click(button(fieldset(h.el, 'Filters'), 'Values'))
    const boxes = [...h.el.querySelectorAll<HTMLInputElement>('[aria-label="Values to include"] input')]
    expect(boxes.map((b) => [b.disabled, b.checked])).toEqual([
      [true, true],
      [true, false],
    ])
  })
})

describe('PivotPanel drilldown', () => {
  const spec = { rows: [CAT], values: [{ col: AMT, fn: 'SUM' as const }] }

  test('lists the source rows behind a value and selects one', () => {
    // Output: header, Hardware, Travel, Grand total. Travel (row 2) sums source records 0 and 2.
    // Drilldown is opened from the pivot's own tab (double-click on its output).
    const h = mountPanel(
      () => <PivotPanel />,
      pivotFile(spec),
      { drilldown: { pivot: 'pv1', r: 2, c: 1 } },
      { tabIndex: 1 },
    )
    expect(h.el.querySelector('h4')!.textContent).toContain('Source rows (2)')
    const head = [...h.el.querySelectorAll('thead th')].map((t) => t.textContent)
    expect(head).toEqual(['Row', 'Category', 'Amount'])
    const rows = [...h.el.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.children].map((c) => c.textContent),
    )
    expect(rows).toEqual([
      ['2', 'Travel', '1200'],
      ['4', 'Travel', '50'],
    ])
    click(button(h.el.querySelector('tbody')!, '4'))
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 3, c0: 0, r1: 3, c1: 1 }, 't0')
    click(button(h.el, 'Close'))
    expect(h.ctx().setDrilldown).toHaveBeenCalledWith(null)
    expect(h.el.textContent).not.toContain('Showing the first 500 rows.')
  })

  test('a label cell summarizes no rows', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile(spec), {
      drilldown: { pivot: 'pv1', r: 0, c: 0 },
    })
    expect(h.el.textContent).toContain('This cell does not summarize any source rows.')
    expect(h.el.querySelector('table')).toBeNull()
  })

  test('an out-of-range cell also summarizes no rows', () => {
    const h = mountPanel(() => <PivotPanel />, pivotFile(spec), {
      drilldown: { pivot: 'pv1', r: 99, c: 0 },
    })
    expect(h.el.textContent).toContain('Source rows (0)')
  })

  test('no drilldown when the source is gone', () => {
    const file = pivotFile(spec)
    file.tabs[1].pivots[0].source.tab = 'gone'
    const h = mountPanel(() => <PivotPanel />, file, { drilldown: { pivot: 'pv1', r: 1, c: 1 } })
    expect(h.el.textContent).not.toContain('Source rows')
    expect(h.el.textContent).toContain('#REF!')
  })

  test('caps the listing at 500 rows', () => {
    const cells: Record<string, string> = { A1: 'Category', B1: 'Amount' }
    for (let i = 2; i <= 602; i++) {
      cells['A' + i] = 'Same'
      cells['B' + i] = String(i)
    }
    const file = sheetFrom({ Big: cells, Pivot: {} }, { rows: 610, cols: 3 })
    file.tabs[1].pivots = [
      {
        id: 'pv1',
        source: { tab: 't0', range: toRangeRef(file.tabs[0], { r0: 0, c0: 0, r1: 601, c1: 1 }) },
        target: { row: 't1r0', col: 't1c0' },
        filters: [],
        cols: [],
        ...spec,
      },
    ]
    const h = mountPanel(
      () => <PivotPanel />,
      file,
      { drilldown: { pivot: 'pv1', r: 1, c: 1 } },
      { tabIndex: 1 },
    )
    expect(h.el.querySelector('h4')!.textContent).toContain('Source rows (601)')
    expect(h.el.querySelectorAll('tbody tr')).toHaveLength(500)
    expect(h.el.textContent).toContain('Showing the first 500 rows.')
  })
})
