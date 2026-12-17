// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest'
import type { PrintSetup, SheetFile } from '../model/v2'
import { toRangeRef } from './addresses'
import { createEngine } from './calc/graph'
import { sheetFrom } from './calc/testkit'
import { DEFAULT_PRINT, PrintPanel, printSheet } from './PrintSetup'
import { selectRect, single } from './selection'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  mountPanel,
  queryButton,
  selectOption,
  toggle,
  typeInto,
} from './panels.test-utils'

let print: Mock<() => void>
beforeEach(() => {
  print = vi.fn<() => void>()
  vi.spyOn(window, 'print').mockImplementation(print)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.querySelectorAll('.sheet-print, style[data-sheet-print]').forEach((n) => n.remove())
})

const ctxFor = (file: SheetFile, patch = {}) => mountPanel(() => null, file, patch).ctx()
const pages = () => [...document.querySelectorAll('.sheet-print .sheet-print-page')]

describe('printSheet', () => {
  test('renders print pages with repeated headers, widths and @page size, then prints', () => {
    const rows: Record<string, string> = { A1: 'Head', B1: 'Amt' }
    for (let i = 2; i <= 60; i++) rows['A' + i] = 'r' + i
    const file = sheetFrom({ S: rows }, { rows: 60, cols: 2 })
    const ctx = ctxFor(file, { selection: selectRect({ r0: 0, c0: 0, r1: 59, c1: 1 }) })
    const setup: PrintSetup = { ...DEFAULT_PRINT, repeatRows: 1, size: 'a4', orientation: 'landscape' }
    const n = printSheet(ctx, setup)
    expect(print).toHaveBeenCalledTimes(1)
    expect(n).toBeGreaterThan(1)
    expect(pages()).toHaveLength(n)
    const [first, second] = pages()
    expect(first.querySelector('thead')).toBeNull()
    expect(first.querySelector('tbody tr td')!.textContent).toBe('Head')
    expect(second.querySelector('thead th')!.textContent).toBe('Head')
    const table = first.querySelector('table')!
    expect(table.className).toBe('sheet-print-grid')
    expect(table.style.width).toBe('200px')
    expect([...table.querySelectorAll('col')].map((c) => c.style.width)).toEqual(['100px', '100px'])
    expect(document.querySelector('.sheet-print')!.getAttribute('aria-hidden')).toBe('true')
    expect(document.querySelector('style[data-sheet-print]')!.textContent).toBe(
      '@page { size: a4 landscape; margin: 0.5in; }',
    )
    // afterprint removes the pages and the style.
    act(() => void window.dispatchEvent(new Event('afterprint')))
    expect(document.querySelector('.sheet-print')).toBeNull()
    expect(document.querySelector('style[data-sheet-print]')).toBeNull()
  })

  test('uses the tab setup by default, drops gridlines when off, and replaces earlier pages', () => {
    const file = budgetFile()
    file.tabs[0].print = { ...DEFAULT_PRINT, gridlines: false }
    const ctx = ctxFor(file, { geometry: { ...ctxFor(file).geometry, zoom: 0 } })
    vi.useFakeTimers()
    expect(printSheet(ctx)).toBe(1)
    expect(printSheet(ctx)).toBe(1)
    expect(document.querySelectorAll('.sheet-print')).toHaveLength(1)
    expect(document.querySelectorAll('style[data-sheet-print]')).toHaveLength(1)
    expect(document.querySelector('.sheet-print table')!.className).toBe('')
    // Without afterprint the fallback cleans up after a minute.
    vi.advanceTimersByTime(59_999)
    expect(document.querySelector('.sheet-print')).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(document.querySelector('.sheet-print')).toBeNull()
  })

  test('falls back to DEFAULT_PRINT and cleans up at once when print() throws', () => {
    print.mockImplementation(() => {
      throw new Error('blocked')
    })
    const ctx = ctxFor(budgetFile())
    expect(printSheet(ctx)).toBe(1)
    expect(document.querySelector('.sheet-print')).toBeNull()
    expect(document.querySelector('style[data-sheet-print]')).toBeNull()
  })

  test('cell text falls back to the raw value, then to the raw input, when formatting fails', () => {
    const file = sheetFrom({ S: { A1: '=1+1', B1: '=2+2' } }, { rows: 2, cols: 2 })
    const engine = createEngine(file)
    engine.info = () => {
      throw new Error('no info')
    }
    const value = engine.value.bind(engine)
    engine.value = (t, r, c) => {
      if (c === file.tabs[0].cols[1]) throw new Error('no value')
      return value(t, r, c)
    }
    const ctx = ctxFor(file, { engine, selection: selectRect({ r0: 0, c0: 0, r1: 0, c1: 1 }) })
    printSheet(ctx)
    expect([...document.querySelectorAll('.sheet-print td')].map((td) => td.textContent)).toEqual([
      '2',
      '=2+2',
    ])
  })

  test('without a document there is nothing to print', () => {
    const ctx = ctxFor(budgetFile())
    vi.stubGlobal('document', undefined)
    try {
      expect(printSheet(ctx)).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
    expect(print).not.toHaveBeenCalled()
  })
})

describe('PrintPanel', () => {
  const printOf = (h: { file: () => SheetFile }) => h.file().tabs[0].print!
  const radio = (el: HTMLElement, text: string) =>
    [...el.querySelectorAll<HTMLInputElement>('input[type=radio]')].find((r) =>
      r.closest('label')!.textContent!.startsWith(text),
    )!

  test('print area: used cells, the selection, re-pinning the selection and the whole tab', () => {
    const file = budgetFile()
    const sel = selectRect({ r0: 1, c0: 0, r1: 2, c1: 1 })
    const h = mountPanel(() => <PrintPanel />, file, { selection: sel })
    expect(radio(h.el, 'Cells with data').checked).toBe(true)
    expect(radio(h.el, 'Selected cells A2:B3')).toBeTruthy()
    toggle(radio(h.el, 'Selected cells'))
    expect(h.apply).toHaveBeenLastCalledWith(expect.any(Array), 'Print setup')
    expect(printOf(h).range).toEqual(toRangeRef(file.tabs[0], { r0: 1, c0: 0, r1: 2, c1: 1 }))
    expect(radio(h.el, 'Range A2:B3').checked).toBe(true)

    h.update({ selection: single(4, 2) })
    click(button(h.el, 'Use current selection C5'))
    expect(printOf(h).range).toEqual(toRangeRef(file.tabs[0], { r0: 4, c0: 2, r1: 4, c1: 2 }))

    toggle(radio(h.el, 'Whole tab'))
    expect(printOf(h).range).toEqual(toRangeRef(file.tabs[0], { r0: 0, c0: 0, r1: 19, c1: 5 }))
    expect(radio(h.el, 'Whole tab').checked).toBe(true)
    expect(queryButton(h.el, /Use current selection/)).toBeUndefined()

    // Other changes keep the area.
    toggle(field(h.el, 'Print gridlines'))
    expect(printOf(h).gridlines).toBe(false)
    expect(printOf(h).range).toBeDefined()

    toggle(radio(h.el, 'Cells with data'))
    expect(printOf(h)).not.toHaveProperty('range')
    expect(radio(h.el, 'Cells with data').checked).toBe(true)
  })

  test('repeat rows and custom scale are clamped', () => {
    const h = mountPanel(() => <PrintPanel />, budgetFile())
    const repeat = field(h.el, 'Repeat header rows')
    typeInto(repeat, '3')
    expect(printOf(h).repeatRows).toBe(3)
    typeInto(repeat, '500')
    expect(printOf(h).repeatRows).toBe(100)
    typeInto(repeat, '-4')
    expect(printOf(h).repeatRows).toBe(0)

    expect(() => field(h.el, 'Percent')).toThrow()
    selectOption(field<HTMLSelectElement>(h.el, 'Scale'), 'custom')
    expect(printOf(h).scale).toBe(100)
    const pct = field(h.el, 'Percent')
    typeInto(pct, '5')
    expect(printOf(h).scale).toBe(10)
    typeInto(pct, '1000')
    expect(printOf(h).scale).toBe(400)
    typeInto(pct, '')
    expect(printOf(h).scale).toBe(100)
    typeInto(pct, '50')
    expect(field<HTMLSelectElement>(h.el, 'Scale').value).toBe('custom')
    expect(h.el.querySelector('[aria-live]')!.textContent).toBe('1 page at 50%')

    selectOption(field<HTMLSelectElement>(h.el, 'Scale'), 'fit-page')
    expect(printOf(h).scale).toBe('fit-page')
    selectOption(field<HTMLSelectElement>(h.el, 'Paper size'), 'tabloid')
    selectOption(field<HTMLSelectElement>(h.el, 'Orientation'), 'landscape')
    expect(printOf(h)).toMatchObject({ size: 'tabloid', orientation: 'landscape' })
  })

  test('page breaks above the active row toggle and clear', () => {
    const rows: Record<string, string> = {}
    for (let i = 1; i <= 6; i++) rows['A' + i] = String(i)
    const file = sheetFrom({ S: rows }, { rows: 10, cols: 2 })
    const h = mountPanel(() => <PrintPanel />, file, {
      selection: selectRect({ r0: 0, c0: 0, r1: 5, c1: 0 }),
    })
    h.update({ selection: { ...selectRect({ r0: 0, c0: 0, r1: 5, c1: 0 }), active: { r: 3, c: 0 } } })
    expect(h.el.querySelector('[aria-live]')!.textContent).toBe('1 page at 100%')
    expect(queryButton(h.el, 'Clear page breaks')).toBeUndefined()
    click(button(h.el, 'Insert page break above row 4'))
    expect(printOf(h).breaks).toEqual([file.tabs[0].rows[3]])
    expect(h.el.querySelector('[aria-live]')!.textContent).toBe('2 pages at 100%')
    click(button(h.el, 'Remove page break above row 4'))
    expect(printOf(h).breaks).toEqual([])
    click(button(h.el, 'Insert page break above row 4'))
    click(button(h.el, 'Clear page breaks'))
    expect(printOf(h).breaks).toEqual([])
  })

  test('nothing to print when the selection is outside the tab', () => {
    const h = mountPanel(() => <PrintPanel />, budgetFile(), { selection: single(40, 0) })
    expect(h.el.querySelector('[aria-live]')!.textContent).toBe('Nothing to print')
    expect(button(h.el, /Insert page break/).disabled).toBe(true)
    expect(button(h.el, 'Print').disabled).toBe(true)
  })

  test('page count unavailable when layout fails', () => {
    const file = budgetFile()
    const geometry = {
      ...ctxFor(file).geometry,
      rowHeight: () => {
        throw new Error('no layout')
      },
    }
    const h = mountPanel(() => <PrintPanel />, file, { geometry })
    expect(h.el.querySelector('[aria-live]')!.textContent).toBe('Page count unavailable')
    expect(button(h.el, 'Print').disabled).toBe(true)
  })

  test('Print prints with the current setup', () => {
    const file = budgetFile()
    file.tabs[0].print = { ...DEFAULT_PRINT, orientation: 'landscape' }
    const h = mountPanel(() => <PrintPanel />, file)
    expect(field<HTMLSelectElement>(h.el, 'Orientation').value).toBe('landscape')
    click(button(h.el, 'Print'))
    expect(print).toHaveBeenCalledTimes(1)
    expect(document.querySelector('style[data-sheet-print]')!.textContent).toContain('letter landscape')
  })

  test('viewers change settings for this session only', () => {
    const h = mountPanel(() => <PrintPanel />, budgetFile(), { readOnly: true })
    expect(h.el.textContent).toContain('Print settings you change here are not saved to the file.')
    toggle(field(h.el, 'Print gridlines'))
    selectOption(field<HTMLSelectElement>(h.el, 'Paper size'), 'a5')
    expect(h.apply).not.toHaveBeenCalled()
    expect(field(h.el, 'Print gridlines').checked).toBe(false)
    expect(field<HTMLSelectElement>(h.el, 'Paper size').value).toBe('a5')
    click(button(h.el, 'Print'))
    expect(document.querySelector('style[data-sheet-print]')!.textContent).toContain('a5 portrait')
  })
})
