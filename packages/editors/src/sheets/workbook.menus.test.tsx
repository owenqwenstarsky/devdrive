// @vitest-environment jsdom
// Menu and toolbar commands registered by the Workbook, run through the command registry: structure
// edits, freezing, view options, insert, formatting (and how the grid renders it), data tools and the
// panels they open, plus enabled/checked state.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { styleById } from './format'
import { cellDomId } from './Grid'
import { keyOf, sheetFrom } from './calc/testkit'
import { refOf, setupWorkbook } from './workbook.test-utils'

const download = vi.hoisted(() => vi.fn(() => true))
vi.mock('../../../ui/src/platform', async (orig) => ({
  ...(await orig<typeof import('../../../ui/src/platform')>()),
  downloadBlob: download,
}))

const h = setupWorkbook()
const { mount, key, raw, run, flush } = h
const id = (r: number, c: number, tab = 't0') => cellDomId(tab, r, c)
const cmd = (name: string) => h.rec.registry.get(name)!
const enabled = (name: string) => h.rec.registry.state(cmd(name))
const label = () => h.rec.txs.at(-1)?.label
const styleAt = (a1: string) => styleById(h.rec.model(), h.cellOf(a1)?.s)
const textStyle = (r: number, c: number) => h.cellEl(r, c)!.querySelector<HTMLElement>('.sg-text')!.style

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('rows and columns', () => {
  test('insert rows below and columns left or right of the selection', async () => {
    mount(sheetFrom({ Budget: { A1: 'a', B1: 'b' } }, { rows: 5, cols: 4 }))
    key('ArrowDown', { shiftKey: true })
    await run('sheet.insertRowsBelow')
    expect(h.rec.model().tabs[0].rows).toHaveLength(7)
    expect(label()).toBe('Insert rows')
    await run('sheet.insertColsLeft')
    expect(raw('B1')).toBe('a')
    expect(label()).toBe('Insert columns')
    await run('sheet.insertColsRight')
    expect(h.rec.model().tabs[0].cols).toHaveLength(6)
    expect([raw('A1'), raw('B1'), raw('C1'), raw('D1')]).toEqual([undefined, undefined, 'a', 'b'])
  })

  test('delete rows and columns, but never all of them', async () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'b', B2: 'c' } }, { rows: 3, cols: 3 }))
    await run('sheet.deleteRows')
    expect(raw('A1')).toBe('b')
    expect(label()).toBe('Delete rows')
    await run('sheet.deleteCols')
    expect(raw('A1')).toBe('c')
    key('a', { ctrlKey: true })
    await run('sheet.deleteRows')
    await run('sheet.deleteCols')
    expect(h.rec.notes).toEqual([
      'A sheet needs at least one row.',
      'A sheet needs at least one column.',
    ])
  })

  test('move rows and columns, stopping at the edges', async () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'b', B1: 'c' } }, { rows: 3, cols: 3 }))
    await run('sheet.moveRowsUp')
    await run('sheet.moveColsLeft')
    expect(h.rec.txs).toHaveLength(0)
    await run('sheet.moveRowsDown')
    expect([raw('A1'), raw('A2')]).toEqual(['b', 'a'])
    expect(h.active()).toBe(id(1, 0))
    await run('sheet.moveColsRight')
    expect([raw('B2'), raw('B1'), raw('A2')]).toEqual(['a', 'b', 'c'])
    expect(h.active()).toBe(id(1, 1))
    await run('sheet.moveRowsUp')
    await run('sheet.moveColsLeft')
    expect([raw('A1'), raw('B1')]).toEqual(['a', 'c'])
    key('End', { ctrlKey: true })
    key('ArrowDown')
    key('ArrowRight')
    expect(h.active()).toBe(id(2, 2))
    const n = h.rec.txs.length
    await run('sheet.moveRowsDown')
    await run('sheet.moveColsRight')
    expect(h.rec.txs).toHaveLength(n)
  })

  test('hide, show, fit and group rows and columns', async () => {
    mount(sheetFrom({ Budget: { A1: 'a much longer header text', A2: 'x' } }, { rows: 6, cols: 3 }))
    key('ArrowDown', { shiftKey: true })
    await run('sheet.hideRows')
    let t = h.rec.model().tabs[0]
    expect([t.rowProps[t.rows[0]]?.hidden, t.rowProps[t.rows[1]]?.hidden]).toEqual([true, true])
    expect(h.cellEl(0, 0)).toBeNull()
    await run('sheet.unhide')
    t = h.rec.model().tabs[0]
    expect(t.rowProps[t.rows[0]]?.hidden).toBeFalsy()
    await run('sheet.hideCols')
    t = h.rec.model().tabs[0]
    expect(t.colProps[t.cols[0]]?.hidden).toBe(true)
    await run('sheet.unhide')
    await run('sheet.resizeFit')
    t = h.rec.model().tabs[0]
    expect(t.colProps[t.cols[0]]?.size).toBeGreaterThan(100)
    await run('sheet.groupRows')
    t = h.rec.model().tabs[0]
    expect(t.rowProps[t.rows[1]]?.level).toBe(1)
    expect(h.container.querySelector('.sg-rowhead.grouped')).not.toBeNull()
    await run('sheet.collapse')
    t = h.rec.model().tabs[0]
    expect(t.rowProps[t.rows[1]]?.hidden).toBe(true)
    await run('sheet.expand')
    await run('sheet.ungroupRows')
    t = h.rec.model().tabs[0]
    expect(t.rowProps[t.rows[1]]?.level ?? 0).toBe(0)
    expect(h.rec.txs.map((x) => x.label).slice(-4)).toEqual([
      'Group rows',
      'Collapse group',
      'Expand group',
      'Ungroup rows',
    ])
    // Hiding everything is refused.
    key('a', { ctrlKey: true })
    await run('sheet.hideRows')
    await run('sheet.hideCols')
    expect(h.rec.notes).toEqual([
      'At least one row must stay visible.',
      'At least one column must stay visible.',
    ])
  })
})

describe('view', () => {
  test('freeze rows and columns at the selection; unfreeze is enabled only when something is frozen', async () => {
    mount(sheetFrom({ Budget: { A1: 'h', B2: 'v' } }, { rows: 10, cols: 5 }))
    expect(enabled('sheet.unfreeze')).toBe('Nothing is frozen')
    key('ArrowDown')
    key('ArrowRight')
    await run('sheet.freezeRows')
    await run('sheet.freezeCols')
    expect(h.rec.model().tabs[0].frozen).toEqual({ rows: 2, cols: 2 })
    // Four panes and both freeze lines.
    for (const p of ['body', 'top', 'left', 'corner'])
      expect(h.container.querySelector('.sg-pane-' + p)).not.toBeNull()
    expect(h.container.querySelectorAll('.sg-freeze-line')).toHaveLength(2)
    // The active cell (B2) is drawn in the frozen corner pane.
    expect(h.container.querySelector('.sg-pane-corner #' + id(1, 1))).not.toBeNull()
    expect(cmd('sheet.freeze1').checked?.()).toBe(false)
    await run('sheet.freeze1')
    await run('sheet.freezeCol1')
    expect(cmd('sheet.freeze1').checked?.()).toBe(true)
    expect(cmd('sheet.freezeCol1').checked?.()).toBe(true)
    expect(enabled('sheet.unfreeze')).toBe(true)
    await run('sheet.unfreeze')
    expect(h.rec.model().tabs[0].frozen).toEqual({ rows: 0, cols: 0 })
    expect(h.container.querySelector('.sg-freeze-line')).toBeNull()
  })

  test('gridlines toggle', async () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 5 }))
    const wb = h.container.querySelector<HTMLElement>('.sheet-workbook')!
    expect(cmd('sheet.gridlines').checked?.()).toBe(true)
    await run('sheet.gridlines')
    expect(wb.dataset.gridlines).toBe('off')
    expect(cmd('sheet.gridlines').checked?.()).toBe(false)
    await run('sheet.gridlines')
    expect(wb.dataset.gridlines).toBeUndefined()
  })

  test('zoom select and zoom in/out scale the grid', async () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 5 }))
    const corner = () => h.container.querySelector<HTMLElement>('.sg-corner')!.style.width
    expect(cmd('view.zoom').value?.()).toBe('100')
    expect(
      cmd('view.zoom')
        .options?.()
        .map((o) => o.label),
    ).toContain('150%')
    await run('view.zoom', '200')
    expect(cmd('view.zoom').value?.()).toBe('200')
    expect(corner()).toBe('92px')
    expect(enabled('view.zoomIn')).toBe('Already at the largest zoom')
    await run('view.zoomOut')
    expect(cmd('view.zoom').value?.()).toBe('150')
    await run('view.zoom', '50')
    expect(enabled('view.zoomOut')).toBe('Already at the smallest zoom')
    await run('view.zoomIn')
    expect(cmd('view.zoom').value?.()).toBe('75')
    // An empty choice is ignored.
    await run('view.zoom', '')
    expect(cmd('view.zoom').value?.()).toBe('75')
  })

  test('next and previous sheet wrap around visible tabs', async () => {
    const file = sheetFrom({ One: {}, Hidden: {}, Three: {} }, { rows: 5, cols: 5 })
    file.tabs[1].hidden = true
    mount(file)
    const activeTab = () => h.container.querySelector('.sg-tab.active')?.textContent
    await run('sheet.nextTab')
    expect(activeTab()).toContain('Three')
    await run('sheet.nextTab')
    expect(activeTab()).toContain('One')
    await run('sheet.prevTab')
    expect(activeTab()).toContain('Three')
  })

  test('detailed announcements add the column header, row label, note and errors', async () => {
    const file = sheetFrom(
      { Budget: { A1: 'Item', B1: 'Cost', A2: 'Rent', B2: '=1/0', B3: '=A2' } },
      { rows: 5, cols: 5 },
    )
    const t = file.tabs[0]
    t.cells[keyOf(t, 'B2')].note = 'check this'
    mount(file)
    const announce = () => h.container.querySelector('#sg-announce')!.textContent
    key('ArrowDown')
    key('ArrowRight')
    await flush()
    expect(announce()).toBe('B2, #DIV/0!, formula =1/0')
    expect(cmd('sheet.readingMode').checked?.()).toBe(false)
    await run('sheet.readingMode')
    await flush()
    expect(announce()).toMatch(
      /^Row Rent\. Column Cost\. B2, #DIV\/0!, formula =1\/0\. Note: check this\. #DIV\/0! /,
    )
    key('ArrowDown', { shiftKey: true })
    await flush()
    expect(announce()).toContain('Selected B2:B3, 2 cells')
    // Errors are explained under the formula bar.
    expect(h.container.querySelector('.sg-formula-info.error')?.getAttribute('role')).toBe('status')
  })
})

describe('insert', () => {
  test('new sheet switches to it', async () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 5 }))
    await run('sheet.insertTab')
    expect(h.rec.model().tabs).toHaveLength(2)
    expect(h.container.querySelector('.sg-tab.active')?.textContent).not.toContain('Budget')
    expect(label()).toBe('Add sheet')
  })

  test('chart from the data around the active cell opens the chart editor', async () => {
    mount(
      sheetFrom(
        { Budget: { A1: 'k', B1: 'v', A2: 'a', B2: '1', A3: 'b', B3: '2' } },
        { rows: 8, cols: 5 },
      ),
    )
    await run('sheet.insertChart')
    const t = h.rec.model().tabs[0]
    expect(t.charts).toHaveLength(1)
    expect(h.rec.opened).toContain('sheet-chart')
    expect(h.container.querySelector('.sg-pane-body .sp-chart')).not.toBeNull()
    // Delete removes the selected chart rather than cells.
    key('Delete')
    expect(h.rec.model().tabs[0].charts).toHaveLength(0)
    expect(raw('A1')).toBe('k')
    expect(label()).toBe('Delete chart')
  })

  test('pivot table goes on a new sheet and opens its panel', async () => {
    mount(sheetFrom({ Budget: { A1: 'k', B1: 'v', A2: 'a', B2: '1' } }, { rows: 8, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    key('ArrowRight', { shiftKey: true })
    await run('sheet.insertPivot')
    expect(h.rec.model().tabs).toHaveLength(2)
    expect(h.rec.model().tabs[1].pivots).toHaveLength(1)
    expect(h.rec.opened).toContain('sheet-pivot')
    expect(h.container.querySelector('.sg-tab.active')?.textContent).not.toContain('Budget')
  })

  test('checkboxes fill empty cells with FALSE and keep values', async () => {
    mount(sheetFrom({ Budget: { A2: 'TRUE' } }, { rows: 8, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    await run('sheet.insertCheckbox')
    expect([raw('A1'), raw('A2'), raw('A3')]).toEqual(['FALSE', 'TRUE', 'FALSE'])
    expect(h.container.querySelectorAll('[role=checkbox]')).toHaveLength(3)
    await run('sheet.insertDropdown')
    expect(h.rec.opened).toEqual(['sheet-validation'])
  })
})

describe('format', () => {
  test('text styles toggle and render on the cell', async () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 5 }))
    for (const c of ['format.bold', 'format.italic', 'format.underline', 'format.strike']) await run(c)
    expect(styleAt('A1')).toMatchObject({ bold: true, italic: true, underline: true, strike: true })
    for (const c of ['format.bold', 'format.italic', 'format.underline', 'format.strike'])
      expect(cmd(c).checked?.()).toBe(true)
    const s = textStyle(0, 0)
    expect([s.fontWeight, s.fontStyle, s.textDecoration]).toEqual([
      '700',
      'italic',
      'underline line-through',
    ])
    for (const c of ['format.bold', 'format.italic', 'format.underline', 'format.strike']) await run(c)
    expect(styleAt('A1')?.bold).toBeFalsy()
    expect(textStyle(0, 0).fontWeight).toBe('')
  })

  test('number formats: presets, custom, shortcuts and decimal steps', async () => {
    mount(sheetFrom({ Budget: { A1: '1234.5' } }, { rows: 5, cols: 5 }))
    expect(cmd('format.numberFormat').value?.()).toBe('auto')
    expect(cmd('format.numberFormat').options?.().at(-1)).toEqual({ value: 'custom', label: 'Custom…' })
    await run('format.numberFormat', 'number')
    expect(cmd('format.numberFormat').value?.()).toBe('number')
    expect(h.cellText(0, 0)).toBe('1,234.50')
    await run('format.decimalsMore')
    expect(h.cellText(0, 0)).toBe('1,234.500')
    expect(cmd('format.numberFormat').value?.()).toBe('')
    await run('format.decimalsLess')
    await run('format.decimalsLess')
    expect(h.cellText(0, 0)).toBe('1,234.5')
    await run('format.numberFormat', 'auto')
    expect(styleAt('A1')?.format).toBeUndefined()
    // From automatic, stepping decimals starts at two.
    await run('format.decimalsLess')
    expect(styleAt('A1')?.format).toMatchObject({ type: 'number', decimals: 1 })
    await run('format.currency')
    expect(styleAt('A1')?.format).toMatchObject({ type: 'currency' })
    await run('format.percent')
    expect(h.cellText(0, 0)).toBe('123450%')
    await run('format.date')
    expect(styleAt('A1')?.format).toEqual({ type: 'date' })
    await run('format.numberFormat', 'nonsense')
    expect(styleAt('A1')?.format).toEqual({ type: 'date' })
    await run('format.numberFormat', 'custom')
    await run('format.customNumber')
    expect(h.rec.opened).toEqual(['sheet-format', 'sheet-format'])
  })

  test('a custom pattern shows as custom in the number format control', async () => {
    const file = sheetFrom({ Budget: { A1: '1' } }, { rows: 5, cols: 5 })
    file.styles = [{ id: 's1', format: { type: 'custom', pattern: '0.0' } }]
    file.tabs[0].cells[keyOf(file.tabs[0], 'A1')].s = 's1'
    mount(file)
    expect(cmd('format.numberFormat').value?.()).toBe('custom')
    expect(h.cellText(0, 0)).toBe('1.0')
  })

  test('font size, colors, fill and alignment', async () => {
    mount(sheetFrom({ Budget: { A1: 'x', B1: '5' } }, { rows: 5, cols: 5 }))
    expect(cmd('format.fontSize').value?.()).toBe('13')
    await run('format.fontSize', '18')
    expect(cmd('format.fontSize').value?.()).toBe('18')
    expect(textStyle(0, 0).fontSize).toContain('18px')
    await run('format.fontSize', '1000')
    await run('format.fontSize', 'big')
    expect(styleAt('A1')?.size).toBe(18)
    await run('format.fontSize', '13')
    expect(styleAt('A1')?.size).toBeUndefined()
    await run('format.textColor', '#ff0000')
    await run('format.fill', '#00ff00')
    expect(cmd('format.textColor').value?.()).toBe('#ff0000')
    expect(cmd('format.fill').value?.()).toBe('#00ff00')
    expect(textStyle(0, 0).color).toBe('rgb(255, 0, 0)')
    expect(h.cellEl(0, 0)!.style.background).toContain('rgb(0, 255, 0)')
    await run('format.textColor', '')
    await run('format.fill', '')
    expect(styleAt('A1')?.color).toBeUndefined()
    expect(styleAt('A1')?.fill).toBeUndefined()
    for (const [c, a] of [
      ['format.alignCenter', 'center'],
      ['format.alignRight', 'right'],
      ['format.alignLeft', 'left'],
    ] as const) {
      await run(c)
      expect(cmd(c).checked?.()).toBe(true)
      expect(h.cellEl(0, 0)!.dataset.align).toBe(a)
    }
    for (const [c, a] of [
      ['format.valignTop', 'top'],
      ['format.valignMiddle', 'middle'],
      ['format.valignBottom', 'bottom'],
    ] as const) {
      await run(c)
      expect(cmd(c).checked?.()).toBe(true)
      expect(h.cellEl(0, 0)!.dataset.valign).toBe(a)
    }
    // Numbers align right by default.
    expect(h.cellEl(0, 1)!.dataset.align).toBe('right')
  })

  test('wrapping modes and how long text overflows', async () => {
    mount(
      sheetFrom(
        { Budget: { A1: 'long text that overflows', A2: 'next to C2', B2: 'x' } },
        { rows: 5, cols: 5 },
      ),
    )
    // Text overflows into an empty neighbour, but is clipped next to a filled one.
    expect(h.cellEl(0, 0)!.classList.contains('clip')).toBe(false)
    expect(h.cellEl(1, 0)!.classList.contains('clip')).toBe(true)
    expect(cmd('format.overflow').checked?.()).toBe(true)
    await run('format.wrap')
    expect(h.cellEl(0, 0)!.classList.contains('wrap')).toBe(true)
    expect(cmd('format.wrap').checked?.()).toBe(true)
    await run('format.wrap')
    expect(h.cellEl(0, 0)!.classList.contains('wrap')).toBe(false)
    await run('format.clip')
    expect(cmd('format.clip').checked?.()).toBe(true)
    expect(h.cellEl(0, 0)!.classList.contains('clip')).toBe(true)
    await run('format.overflow')
    expect(styleAt('A1')?.wrap).toBeUndefined()
  })

  test('borders: each mode, rendered per side and style', async () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    key('ArrowRight', { shiftKey: true })
    expect(cmd('format.border.all').label).toBe('All borders')
    expect(cmd('format.border.outer').label).toBe('Outer borders')
    expect(cmd('format.border.top').label).toBe('Top border')
    expect(cmd('format.border.none').label).toBe('Clear borders')
    await run('format.border.all')
    const b = h.cellEl(0, 0)!.querySelector<HTMLElement>('.sg-borders')!
    expect(b.style.borderTop).toContain('1px solid')
    for (const m of ['outer', 'inner', 'top', 'bottom', 'left', 'right']) await run('format.border.' + m)
    await run('format.border.none')
    expect(h.cellEl(0, 0)!.querySelector('.sg-borders')).toBeNull()
  })

  test('border styles from the file render with their widths', () => {
    const file = sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 5 })
    file.styles = [
      {
        id: 's1',
        borders: {
          top: { style: 'medium', color: '#111111' },
          right: { style: 'thick', color: '#222222' },
          bottom: { style: 'double', color: '#333333' },
          left: { style: 'dashed', color: '#444444' },
        },
        font: 'Georgia',
        indent: 2,
      },
    ]
    file.tabs[0].cells[keyOf(file.tabs[0], 'A1')].s = 's1'
    mount(file)
    const b = h.cellEl(0, 0)!.querySelector<HTMLElement>('.sg-borders')!.style
    expect(b.borderTop).toMatch(/^2px solid/)
    expect(b.borderRight).toMatch(/^3px solid/)
    expect(b.borderBottom).toMatch(/^3px double/)
    expect(b.borderLeft).toMatch(/^1px dashed/)
    expect(textStyle(0, 0).fontFamily).toBe('Georgia')
    expect(textStyle(0, 0).paddingLeft).toContain('24px')
  })

  test('merge and unmerge; merging over data asks first', async () => {
    mount(sheetFrom({ Budget: { A1: 'a', B1: 'b' } }, { rows: 5, cols: 5 }))
    expect(enabled('format.merge')).toBe('Select more than one cell')
    expect(enabled('format.unmerge')).toBe('No merged cells selected')
    key('ArrowRight', { shiftKey: true })
    expect(enabled('format.merge')).toBe(true)
    await run('format.merge')
    expect(h.rec.model().tabs[0].merges).toHaveLength(0)
    const [warning] = h.rec.notes
    const action = h.rec.noteActions.get(warning)!
    expect(action.label).toBe('Merge anyway')
    act(() => action.run())
    expect(h.rec.model().tabs[0].merges).toHaveLength(1)
    expect(h.cellEl(0, 0)!.classList.contains('merged')).toBe(true)
    expect(enabled('format.unmerge')).toBe(true)
    await run('format.unmerge')
    expect(h.rec.model().tabs[0].merges).toHaveLength(0)
    // Empty cells merge directly.
    key('ArrowDown')
    key('ArrowDown', { shiftKey: true })
    await run('format.merge')
    expect(h.rec.model().tabs[0].merges).toHaveLength(1)
    expect(label()).toBe('Merge cells')
  })

  test('clear formatting keeps values', async () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 5 }))
    await run('format.bold')
    await run('format.clear')
    expect(raw('A1')).toBe('x')
    expect(styleAt('A1')).toBeUndefined()
    expect(label()).toBe('Clear formatting')
  })

  test('conditional formatting colors cells on the grid', async () => {
    const file = sheetFrom({ Budget: { A1: '5', A2: '50' } }, { rows: 5, cols: 5 })
    const t = file.tabs[0]
    t.conditional = [
      {
        id: 'c1',
        range: refOf(t, 'A1:A2'),
        rule: { type: 'gt', values: ['10'] },
        style: { fill: '#ff0000', color: '#ffffff', bold: true },
      },
    ]
    mount(file)
    expect(h.cellEl(1, 0)!.style.background).toContain('rgb(255, 0, 0)')
    expect(textStyle(1, 0).fontWeight).toBe('700')
    expect(h.cellEl(0, 0)!.style.background).toBe('')
    await run('format.conditional')
    expect(h.rec.opened).toEqual(['sheet-conditional'])
  })
})

describe('data', () => {
  test('quick sort keeps the header row and whole records', async () => {
    mount(
      sheetFrom(
        { Budget: { A1: 'Name', B1: 'Qty', A2: 'b', B2: '2', A3: 'a', B3: '1', A4: 'c', B4: '3' } },
        { rows: 8, cols: 4 },
      ),
    )
    key('ArrowDown')
    await run('sheet.sortAsc')
    expect([raw('A2'), raw('A3'), raw('A4')]).toEqual(['a', 'b', 'c'])
    expect(raw('B2')).toBe('1')
    expect(h.rec.notes.at(-1)).toBe('Sorted A1:B4 by column A, keeping the header row (whole records).')
    // A single-column selection sorts the surrounding records.
    key('ArrowRight')
    key('ArrowDown', { shiftKey: true })
    await run('sheet.sortDesc')
    expect([raw('B2'), raw('B3'), raw('B4')]).toEqual(['3', '2', '1'])
    expect(raw('A2')).toBe('c')
    // An explicit multi-column selection is sorted as is.
    key('ArrowLeft')
    key('ArrowRight', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    await run('sheet.sortAsc')
    expect(label()).toBe('Sort range')
  })

  test('create and remove a filter; filtered rows are hidden', async () => {
    const file = sheetFrom({ Budget: { A1: 'Cat', A2: 'x', A3: 'y' } }, { rows: 6, cols: 3 })
    mount(file)
    expect(cmd('sheet.filter').label).toBe('Create a filter')
    await run('sheet.filter')
    expect(h.rec.model().tabs[0].filter).toBeDefined()
    expect(cmd('sheet.filter').checked?.()).toBe(true)
    expect(cmd('sheet.filter').label).toBe('Remove filter')
    expect(h.cellEl(0, 0)!.querySelector('[data-cell-button=filter]')).not.toBeNull()
    await run('sheet.filter')
    expect(h.rec.model().tabs[0].filter).toBeUndefined()
    // A multi-cell selection becomes the filter range.
    key('ArrowDown', { shiftKey: true })
    await run('sheet.filter')
    const t = h.rec.model().tabs[0]
    expect(t.filter?.range).toEqual(refOf(t, 'A1:A2'))
  })

  test('a filter with criteria hides rows and marks the column', () => {
    const file = sheetFrom({ Budget: { A1: 'Cat', A2: 'x', A3: 'y' } }, { rows: 6, cols: 3 })
    const t = file.tabs[0]
    t.filter = { range: refOf(t, 'A1:A3'), criteria: { [t.cols[0]]: { hidden: ['y'] } } }
    mount(file)
    expect(h.cellEl(2, 0)).toBeNull()
    const btn = h.cellEl(0, 0)!.querySelector('[data-cell-button=filter]')!
    expect(btn.classList.contains('active')).toBe(true)
    expect(btn.getAttribute('aria-label')).toBe('Filter column A (filtered)')
  })

  test('remove duplicates reports what it did', async () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'a', A3: 'b' } }, { rows: 6, cols: 3 }))
    await run('sheet.dedupe')
    expect(h.rec.notes.at(-1)).toMatch(/^Removed 1 duplicate row from A1:A3\.$/)
    await run('sheet.dedupe')
    expect(h.rec.notes.at(-1)).toMatch(/^No duplicate rows found in A1:A2\.$/)
  })

  test('remove duplicates of several rows uses the plural', async () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'a', A3: 'a' } }, { rows: 6, cols: 3 }))
    key('ArrowDown', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    await run('sheet.dedupe')
    expect(h.rec.notes.at(-1)).toBe('Removed 2 duplicate rows from A1:A3.')
  })

  test('panel commands open their panels', async () => {
    mount(sheetFrom({ Budget: {} }, { rows: 6, cols: 3 }))
    const ids = [
      'sheet.sortRange',
      'sheet.filterViews',
      'sheet.validation',
      'sheet.names',
      'sheet.protect',
      'sheet.audit',
      'sheet.importCsv',
      'sheet.printSetup',
    ]
    for (const c of ids) await run(c)
    expect(h.rec.opened).toEqual([
      'sheet-sort',
      'sheet-filter-views',
      'sheet-validation',
      'sheet-names',
      'sheet-protected',
      'sheet-audit',
      'sheet-csv',
      'sheet-print',
    ])
  })

  test('export downloads the active sheet as CSV', async () => {
    mount(sheetFrom({ 'Q1/Q2': { A1: 'a', B1: '1' } }, { rows: 6, cols: 3 }))
    await run('sheet.exportCsv')
    expect(download).toHaveBeenCalledTimes(1)
    const [blob, name] = download.mock.calls[0] as unknown as [Blob, string]
    expect(name).toBe('Q1 Q2.csv')
    expect(blob.type).toContain('text/csv')
  })
})

describe('read-only', () => {
  test('edit commands are disabled with the reason; view commands still work', async () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 6, cols: 3 }), {
      readOnly: true,
      readOnlyReason: 'Locked',
    })
    h.rec.registry.readOnlyReason = 'Locked'
    expect(enabled('format.bold')).toBe('Locked')
    expect(enabled('sheet.insertRowsAbove')).toBe('Locked')
    expect(enabled('view.zoomIn')).toBe(true)
    // The command's own guard also explains.
    act(() => void cmd('format.merge').run())
    act(() => void cmd('format.bold').run())
    expect(h.rec.notes).toContain('Locked')
    expect(h.rec.txs).toHaveLength(0)
    await run('sheet.showFormulas')
    expect(cmd('sheet.showFormulas').checked?.()).toBe(true)
  })
})
