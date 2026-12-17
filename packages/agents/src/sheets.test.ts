import { describe, expect, test } from 'vitest'
import { blankSheet, blankTab } from '../../editors/src/model/defaults'
import type { SheetFile, SheetTab } from '../../editors/src/model/v2'
import {
  CELL_LIMIT,
  COLUMN_LIMIT,
  engineFor,
  readSheet,
  sheetSummary,
  tabsOf,
  toCsv,
  usedArea,
} from './sheets'

/** Puts raw input into cells by A1 address (single letters only). */
function put(tab: SheetTab, cells: Record<string, string>) {
  for (const [a1, v] of Object.entries(cells)) {
    const c = a1.charCodeAt(0) - 65,
      r = Number(a1.slice(1)) - 1
    tab.cells[tab.rows[r] + ':' + tab.cols[c]] = { v }
  }
}
function budget(): SheetFile {
  const file = blankSheet()
  file.tabs[0].name = 'Budget'
  put(file.tabs[0], {
    A1: 'Item',
    B1: 'Cost',
    A2: 'Rent',
    B2: '1200',
    A3: 'Food',
    B3: '300.5',
    B4: '=SUM(B2:B3)',
    C4: '=1/0',
  })
  file.styles = [{ id: 'money', format: { type: 'currency', decimals: 2, symbol: '$' } } as never]
  file.tabs[0].cells[file.tabs[0].rows[1] + ':' + file.tabs[0].cols[1]].s = 'money'
  const hidden = blankTab('Secret', 5, 5)
  hidden.hidden = true
  put(hidden, { A1: 'x' })
  file.tabs.push(hidden, blankTab('Empty', 5, 5))
  return file
}

describe('readSheet', () => {
  test('reads the used area of the first visible tab as computed values', () => {
    expect(readSheet(budget(), { mode: 'values' })).toEqual({
      tab: 'Budget',
      range: 'Budget!A1:C4',
      rows: [
        ['Item', 'Cost', null],
        ['Rent', 1200, null],
        ['Food', 300.5, null],
        [null, 1500.5, '#DIV/0!'],
      ],
      next_range: null,
    })
  })
  test('formulas mode returns input as typed; display mode returns what the grid shows', () => {
    const file = budget()
    expect(readSheet(file, { mode: 'formulas', range: 'B2:C4' }).rows).toEqual([
      ['1200', null],
      ['300.5', null],
      ['=SUM(B2:B3)', '=1/0'],
    ])
    expect(readSheet(file, { mode: 'display', range: 'B2:B4' }).rows).toEqual([
      ['$1,200.00'],
      ['300.5'],
      ['1500.5'],
    ])
  })
  test('a tab can be named directly or in the range, ignoring case', () => {
    const file = budget()
    expect(readSheet(file, { tab: 'secret', mode: 'values' })).toMatchObject({
      tab: 'Secret',
      range: 'Secret!A1',
    })
    expect(readSheet(file, { range: "'Secret'!A1:B1", mode: 'values' }).rows).toEqual([['x', null]])
    expect(readSheet(file, { tab: 'Empty', mode: 'values' })).toEqual({
      tab: 'Empty',
      range: null,
      rows: [],
      next_range: null,
    })
  })
  test('unknown tabs and bad ranges are refused with what exists', () => {
    const file = budget()
    expect(() => readSheet(file, { tab: 'Nope', mode: 'values' })).toThrow('No tab is named "Nope"')
    expect(() => readSheet(file, { range: 'Nope!A1', mode: 'values' })).toThrow('No tab is named "Nope"')
    expect(() => readSheet(file, { range: 'A1:ZZZ9', mode: 'values' })).toThrow('Use an A1 range')
    expect(() => readSheet(file, { range: 'hello', mode: 'values' })).toThrow('Use an A1 range')
  })
  test('large ranges come back in pages of whole rows', () => {
    const file = blankSheet()
    file.tabs[0] = blankTab('Big', 20_000, COLUMN_LIMIT + 1)
    const first = readSheet(file, { range: 'A1:J20000', mode: 'values' })
    expect(first.rows).toHaveLength(CELL_LIMIT / 10)
    expect(first.range).toBe('Big!A1:J1000')
    expect(first.next_range).toBe('Big!A1001:J20000')
    expect(readSheet(file, { range: first.next_range!, mode: 'values' }).range).toBe('Big!A1001:J2000')
    expect(() => readSheet(file, { range: '1:1', mode: 'values' })).toThrow('at most 500 columns')
  })
  test('the first tab is used when every tab is hidden', () => {
    const file = blankSheet()
    file.tabs[0].hidden = true
    put(file.tabs[0], { A1: 'only' })
    expect(readSheet(file, { mode: 'values' }).rows).toEqual([['only']])
  })
})

test('used areas include spilled results and start at A1', () => {
  const file = blankSheet()
  put(file.tabs[0], { C3: '=SEQUENCE(3)' })
  const engine = engineFor(file)
  expect(usedArea(file.tabs[0], engine)).toEqual({ r0: 0, c0: 0, r1: 4, c1: 2 })
  expect(readSheet(file, { mode: 'values' }, engine).rows.at(-1)).toEqual([null, null, 3])
  const spillOnly = blankSheet()
  expect(usedArea(spillOnly.tabs[0], engineFor(spillOnly))).toBeNull()
})

test('tabs list their size and used range', () => {
  const file = budget()
  expect(tabsOf(file, engineFor(file))).toEqual([
    { id: file.tabs[0].id, name: 'Budget', hidden: false, rows: 1000, columns: 26, used: 'A1:C4' },
    { id: file.tabs[1].id, name: 'Secret', hidden: true, rows: 5, columns: 5, used: 'A1' },
    { id: file.tabs[2].id, name: 'Empty', hidden: false, rows: 5, columns: 5, used: null },
  ])
})

test('CSV quotes what needs it and leaves blanks empty', () => {
  expect(toCsv([['a,b', null, true, 2]])).toBe('"a,b",,true,2')
})

test('the summary shows the start of each tab and points at read_sheet', () => {
  const file = budget()
  const wide = blankTab('Wide', 30, 20)
  put(wide, { A1: 'a' })
  wide.cells[wide.rows[25] + ':' + wide.cols[15]] = { v: 'far' }
  file.tabs.push(wide)
  const summary = sheetSummary(file)
  expect(summary).toContain('Use read_sheet')
  expect(summary).toContain('## Budget: used range A1:C4\nItem,Cost,\nRent,"$1,200.00",')
  expect(summary).toContain('## Secret (hidden): used range A1\nx')
  expect(summary).toContain('## Empty: empty')
  expect(summary).toMatch(/## Wide: used range A1:P26\na,,,,,,,,,,,\n[\s\S]*\n…$/)
})
