// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, describe, expect, test } from 'vitest'
import type { ChartSpec, SheetFile } from '../model/v2'
import { toRangeRef } from './addresses'
import { CHART_PALETTE } from './Chart'
import { ChartEditorPanel, newChartSpec } from './ChartEditor'
import { sheetFrom } from './calc/testkit'
import { selectRect } from './selection'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  keyDown,
  mountPanel,
  queryButton,
  selectOption,
  toggle,
  typeInto,
} from './panels.test-utils'

afterEach(cleanup)

const blur = (el: Element) => act(() => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))

function withChart(patch: Partial<ChartSpec> = {}): { file: SheetFile; spec: ChartSpec } {
  const file = budgetFile({ Other: { A1: '1' } })
  const tab = file.tabs[0]
  const spec = { ...newChartSpec(tab, { r0: 0, c0: 0, r1: 3, c1: 1 }), id: 'ch1', ...patch }
  tab.charts = [spec]
  return { file, spec }
}
const chartOf = (file: SheetFile) => file.tabs[0].charts[0]

describe('newChartSpec', () => {
  test('detects headers from text in the first row and sizes the legend by series count', () => {
    const file = sheetFrom({ S: { A1: 'Label', B1: '=1+1', C1: 'Q2', A2: 'x', B2: '1', C2: '2' } })
    const tab = file.tabs[0]
    const many = newChartSpec(tab, { r0: 0, c0: 0, r1: 1, c1: 2 }, 'line')
    expect(many.type).toBe('line')
    expect(many.source.headers).toBe(true)
    expect(many.legend).toBe('bottom')
    expect(many.position.col).toBe(tab.cols[4])
    // Formulas and blanks in the first row do not count as headers; numbers do not either.
    const nums = sheetFrom({ S: { A1: '1', B1: '=A1', A2: '3', B2: '4' } }).tabs[0]
    const plain = newChartSpec(nums, { r0: 0, c0: 0, r1: 1, c1: 1 })
    expect(plain.source.headers).toBe(false)
    expect(plain.legend).toBe('none')
    // A single row never has headers; a single column is one series.
    expect(newChartSpec(tab, { r0: 0, c0: 0, r1: 0, c1: 2 }).source.headers).toBe(false)
    expect(newChartSpec(tab, { r0: 0, c0: 0, r1: 1, c1: 0 }).legend).toBe('none')
  })
  test('placement is clamped to the tab', () => {
    const tab = sheetFrom({ S: {} }, { rows: 3, cols: 3 }).tabs[0]
    const spec = newChartSpec(tab, { r0: 2, c0: 1, r1: 2, c1: 2 })
    expect(spec.position.col).toBe(tab.cols[2])
    expect(spec.position.row).toBe(tab.rows[2])
  })
})

describe('ChartEditorPanel without a chart', () => {
  test('inserts a chart from the selection and selects it', () => {
    const file = budgetFile()
    const h = mountPanel(() => <ChartEditorPanel />, file, {
      selection: selectRect({ r0: 0, c0: 0, r1: 3, c1: 1 }),
    })
    expect(h.el.textContent).toContain('or insert one from the selected data.')
    click(button(h.el, 'Insert chart from selection'))
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Insert chart')
    const spec = chartOf(h.file())
    expect(spec.source.range).toEqual(toRangeRef(file.tabs[0], { r0: 0, c0: 0, r1: 3, c1: 1 }))
    expect(h.ctx().setChart).toHaveBeenCalledWith(spec.id)
  })
  test('a blocked insert does not select anything', () => {
    const h = mountPanel(() => <ChartEditorPanel />, budgetFile(), {}, { applyResult: false })
    click(button(h.el, 'Insert chart from selection'))
    expect(h.ctx().setChart).not.toHaveBeenCalled()
  })
  test('viewers only get the hint', () => {
    const h = mountPanel(() => <ChartEditorPanel />, budgetFile(), {
      readOnly: true,
      readOnlyReason: 'Commenter',
    })
    expect(h.el.textContent).toContain('Commenter. You can look')
    expect(h.el.textContent).toContain('Select a chart on the grid to edit it.')
    expect(queryButton(h.el, 'Insert chart from selection')).toBeUndefined()
  })
})

describe('ChartEditorPanel editing a chart', () => {
  const mount = (patch: Partial<ChartSpec> = {}, opts: { applyResult?: boolean } = {}) => {
    const { file } = withChart(patch)
    return mountPanel(() => <ChartEditorPanel />, file, { chart: 'ch1' }, opts)
  }

  test('type, headers, series orientation and legend apply immediately', () => {
    const h = mount()
    selectOption(field(h.el, 'Chart type'), 'bar')
    expect(h.apply).toHaveBeenLastCalledWith(expect.any(Array), 'Edit chart')
    expect(chartOf(h.file()).type).toBe('bar')
    toggle(field(h.el, 'Use first row'))
    expect(chartOf(h.file()).source.headers).toBe(false)
    selectOption(field(h.el, 'Series from'), 'rows')
    expect(chartOf(h.file()).source.series).toBe('rows')
    selectOption(field(h.el, 'Legend'), 'right')
    expect(chartOf(h.file()).legend).toBe('right')
  })

  test('the data range commits on Enter, validates, and Escape reverts the draft', () => {
    const h = mount()
    const input = field(h.el, 'Data range')
    expect(input.value).toBe('A1:B4')
    // Enter without a change does nothing.
    keyDown(input, 'Enter')
    expect(h.apply).not.toHaveBeenCalled()
    typeInto(input, 'A1:B3')
    keyDown(input, 'Enter')
    expect(h.apply).toHaveBeenLastCalledWith(expect.any(Array), 'Change chart data')
    expect(chartOf(h.file()).source.range).toEqual(
      toRangeRef(h.file().tabs[0], { r0: 0, c0: 0, r1: 2, c1: 1 }),
    )
    expect(field(h.el, 'Data range').value).toBe('A1:B3')

    typeInto(input, 'nonsense!!')
    blur(input)
    expect(h.el.querySelector('[role="alert"]')!.textContent).toContain('Enter a range like')
    typeInto(input, 'Other!A1:A2')
    keyDown(input, 'Enter')
    expect(h.el.querySelector('[role="alert"]')!.textContent).toBe(
      'Charts read data from their own tab.',
    )
    expect(h.apply).toHaveBeenCalledTimes(1)

    keyDown(input, 'Escape')
    expect(input.value).toBe('A1:B3')
    keyDown(input, 'a')
    blur(input)
    expect(h.apply).toHaveBeenCalledTimes(1)

    typeInto(input, 'A1:B4')
    blur(input)
    expect(h.el.querySelector('[role="alert"]')).toBeNull()
    expect(h.apply).toHaveBeenCalledTimes(2)
  })

  test('a data range that no longer resolves shows #REF!', () => {
    const h = mount({
      source: { range: { r0: 'x', c0: 'y', r1: 'x', c1: 'y' }, headers: true, series: 'columns' },
    })
    expect(field(h.el, 'Data range').value).toBe('#REF!')
    expect(h.el.querySelector('fieldset')).toBeNull()
  })

  test('title, axis titles and stacking', () => {
    const h = mount()
    const title = field(h.el, 'Title')
    typeInto(title, 'Spend')
    blur(title)
    expect(chartOf(h.file()).title).toBe('Spend')
    const x = field(h.el, 'Horizontal axis title')
    typeInto(x, 'Category')
    keyDown(x, 'Enter')
    const y = field(h.el, 'Vertical axis title')
    typeInto(y, 'USD')
    blur(y)
    expect(chartOf(h.file()).axisTitles).toEqual({ x: 'Category', y: 'USD' })

    const stacked = field(h.el, 'Stacked')
    expect(stacked.checked).toBe(false)
    toggle(stacked)
    expect(chartOf(h.file()).stacked).toBe(true)
    toggle(field(h.el, 'Stacked'))
    expect(chartOf(h.file()).stacked).toBeFalsy()
  })

  test('series colors fill in palette defaults and change one series', () => {
    const file = sheetFrom({ S: { A1: 'L', B1: 'One', C1: 'Two', A2: 'a', B2: '1', C2: '2' } })
    file.tabs[0].charts = [{ ...newChartSpec(file.tabs[0], { r0: 0, c0: 0, r1: 1, c1: 2 }), id: 'ch1' }]
    const h = mountPanel(() => <ChartEditorPanel />, file, { chart: 'ch1' })
    expect(h.el.querySelector('legend')!.textContent).toBe('Series colors')
    const inputs = [...h.el.querySelectorAll<HTMLInputElement>('input[type=color]')]
    expect(inputs.map((i) => i.closest('label')!.textContent)).toEqual(['One', 'Two'])
    typeInto(inputs[1], '#123456')
    expect(h.apply).toHaveBeenLastCalledWith(expect.any(Array), 'Change chart color')
    expect(chartOf(h.file()).colors).toEqual([CHART_PALETTE[0], '#123456'])
  })

  test('pie charts color slices and hide axis and stacking controls', () => {
    const file = sheetFrom({ S: { A1: 'L', B1: 'V', A2: 'a', B2: '1', B3: '2' } })
    file.tabs[0].charts = [
      { ...newChartSpec(file.tabs[0], { r0: 0, c0: 0, r1: 2, c1: 1 }, 'pie'), id: 'ch1' },
    ]
    const h = mountPanel(() => <ChartEditorPanel />, file, { chart: 'ch1' })
    expect(h.el.querySelector('legend')!.textContent).toBe('Slice colors')
    const rows = [...h.el.querySelectorAll('.sp-color-row')].map((l) => l.textContent)
    expect(rows).toEqual(['a', 'Series 2'])
    expect(() => field(h.el, 'Horizontal axis title')).toThrow()
    expect(() => field(h.el, 'Stacked')).toThrow()
  })

  test('scatter charts keep axis titles but cannot stack', () => {
    const h = mount({ type: 'scatter' })
    expect(field(h.el, 'Vertical axis title')).toBeTruthy()
    expect(() => field(h.el, 'Stacked')).toThrow()
  })

  test('deleting a chart clears the selection unless blocked', () => {
    const h = mount()
    click(button(h.el, 'Delete chart'))
    expect(h.apply).toHaveBeenCalledWith(
      [{ t: 'del', p: ['tabs', 't0', 'charts'], id: 'ch1' }],
      'Delete chart',
    )
    expect(h.ctx().setChart).toHaveBeenCalledWith(null)
    expect(h.file().tabs[0].charts).toEqual([])

    cleanup()
    const blocked = mount({}, { applyResult: false })
    click(button(blocked.el, 'Delete chart'))
    expect(blocked.ctx().setChart).not.toHaveBeenCalled()
  })

  test('viewers see disabled controls and no delete', () => {
    const { file } = withChart()
    const h = mountPanel(() => <ChartEditorPanel />, file, { chart: 'ch1', readOnly: true })
    for (const c of h.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select'))
      expect(c.disabled).toBe(true)
    expect(queryButton(h.el, 'Delete chart')).toBeUndefined()
  })
})
