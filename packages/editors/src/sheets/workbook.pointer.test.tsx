// @vitest-environment jsdom
// Pointer behaviour of the grid inside the Workbook: clicking, extending and adding selections, header
// selection and resizing, the fill handle, formula reference picking, in-cell buttons (filter, list,
// checkbox, group, unhide), context menus, double-click actions and autoscroll while dragging.
// jsdom does no layout, so the scroller sits at the client origin and cells use the default sizes.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { SheetFile } from '../model/v2'
import { cellDomId } from './Grid'
import { sheetFrom } from './calc/testkit'
import { HEAD_H, HEAD_W, at, dblclick, pointer, refOf, setupWorkbook } from './workbook.test-utils'

const h = setupWorkbook()
const { mount, raw, editor, type, key, flush } = h
const id = (r: number, c: number, tab = 't0') => cellDomId(tab, r, c)
const scroller = () => h.container.querySelector<HTMLElement>('.sg-scroller')!

/** Pointer down (and optionally up) at cell (r, c), dispatched on the cell element when rendered. */
function click(r: number, c: number, init: PointerEventInit = {}, up = true) {
  const target = h.cellEl(r, c) ?? scroller()
  pointer(target, 'pointerdown', { ...at(r, c), ...init })
  if (up) pointer(scroller(), 'pointerup', at(r, c))
}
const move = (r: number, c: number) => pointer(scroller(), 'pointermove', at(r, c))
const up = () => pointer(scroller(), 'pointerup')
const colEdge = (c: number) => ({ clientX: HEAD_W + (c + 1) * 100, clientY: 10 })
const rowEdge = (r: number) => ({ clientX: 10, clientY: HEAD_H + (r + 1) * 24 })
const colHead = (c: number) => ({ clientX: HEAD_W + c * 100 + 50, clientY: 10 })
const rowHead = (r: number) => ({ clientX: 10, clientY: HEAD_H + r * 24 + 12 })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('selecting with the pointer', () => {
  test('click selects; Shift-click extends; Ctrl-click adds a range; drag extends', () => {
    mount(sheetFrom({ Budget: { A1: '1', B2: '2', C3: '3' } }, { rows: 10, cols: 5 }))
    click(1, 1)
    expect(h.active()).toBe(id(1, 1))
    click(2, 2, { shiftKey: true })
    expect(h.nameBox().value).toBe('B2:C3')
    click(0, 4, { ctrlKey: true })
    expect(h.selected()).toContain(id(0, 4))
    expect(h.selected()).toContain(id(1, 1))
    expect(h.container.querySelectorAll('.sg-mark-range')).toHaveLength(2)
    // Drag from A1 to B3.
    click(0, 0, {}, false)
    move(2, 1)
    up()
    expect(h.nameBox().value).toBe('A1:B3')
    expect(h.active()).toBe(id(0, 0))
    // Ctrl-drag adds a second dragged range.
    click(4, 3, { ctrlKey: true }, false)
    move(5, 4)
    up()
    expect(h.selected()).toContain(id(5, 4))
    expect(h.selected()).toContain(id(2, 1))
    // Shift-drag keeps extending from the anchor.
    click(0, 0)
    click(1, 1, { shiftKey: true }, false)
    move(3, 2)
    up()
    expect(h.nameBox().value).toBe('A1:C4')
  })

  test('clicking a merged cell selects the whole merge; dragging into one expands to it', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 10, cols: 5 })
    const t = file.tabs[0]
    t.merges = [{ id: 'm1', ...refOf(t, 'B2:C3') }]
    mount(file)
    click(2, 2)
    expect(h.nameBox().value).toBe('B2:C3')
    expect(h.active()).toBe(id(1, 1))
    click(0, 0, {}, false)
    move(1, 1)
    up()
    expect(h.nameBox().value).toBe('A1:C3')
  })

  test('the corner selects everything; header clicks select whole columns and rows', () => {
    mount(sheetFrom({ Budget: { A1: '5', A2: '7' } }, { rows: 10, cols: 5 }))
    pointer(scroller(), 'pointerdown', { clientX: 10, clientY: 10 })
    expect(h.nameBox().value).toBe('A1:E10')
    pointer(scroller(), 'pointerdown', colHead(1))
    up()
    expect(h.nameBox().value).toBe('B:B')
    expect(h.container.querySelector('.sg-colhead.full')?.textContent).toBe('B')
    pointer(scroller(), 'pointerdown', { ...colHead(3), shiftKey: true })
    up()
    expect(h.nameBox().value).toBe('B1:D10')
    pointer(scroller(), 'pointerdown', { ...colHead(0), ctrlKey: true })
    up()
    expect(h.selected()).toContain(id(9, 0))
    expect(h.selected()).toContain(id(9, 3))
    // Drag across column headers.
    pointer(scroller(), 'pointerdown', colHead(0))
    pointer(scroller(), 'pointermove', colHead(2))
    up()
    expect(h.nameBox().value).toBe('A1:C10')
    // Rows.
    pointer(scroller(), 'pointerdown', rowHead(1))
    up()
    expect(h.nameBox().value).toBe('2:2')
    pointer(scroller(), 'pointerdown', { ...rowHead(3), shiftKey: true })
    up()
    expect(h.nameBox().value).toBe('A2:E4')
    pointer(scroller(), 'pointerdown', { ...rowHead(6), ctrlKey: true })
    up()
    expect(h.selected()).toContain(id(6, 4))
    expect(h.selected()).toContain(id(2, 4))
    pointer(scroller(), 'pointerdown', rowHead(0))
    pointer(scroller(), 'pointermove', rowHead(1))
    up()
    expect(h.nameBox().value).toBe('A1:E2')
    expect(h.container.querySelectorAll('.sg-rowhead.full')).toHaveLength(2)
    expect(h.rec.status.get('sheet-totals')).toBeTruthy()
  })

  test('other mouse buttons and clicks on floating objects or the open editor are ignored', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    click(2, 2, { button: 1 })
    expect(h.active()).toBe(id(0, 0))
    // A floating object (chart) handles its own pointer events.
    const floating = document.createElement('div')
    floating.dataset.floating = ''
    h.container.querySelector('.sg-pane-body .sg-pane-inner')!.appendChild(floating)
    pointer(floating, 'pointerdown', at(2, 2))
    expect(h.active()).toBe(id(0, 0))
    type('x')
    pointer(editor(), 'pointerdown', at(0, 0))
    expect(editor().classList.contains('editing')).toBe(true)
  })

  test('the Add rows button appends rows', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    const btn = [...h.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Add 1,000 rows',
    )!
    act(() => btn.click())
    expect(h.rec.model().tabs[0].rows).toHaveLength(1010)
    expect(h.rec.txs.at(-1)?.label).toBe('Add rows')
  })
})

describe('context menu', () => {
  test('right-click inside the selection keeps it; outside selects first; items run commands', async () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'b', C3: 'c' } }, { rows: 10, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    click(1, 0, { button: 2 })
    expect(h.nameBox().value).toBe('A1:A2')
    const menu = h.container.querySelector('.sg-context [role=menu]')!
    expect(menu.getAttribute('aria-label')).toBe('Cell actions')
    const item = [...menu.querySelectorAll<HTMLElement>('[role=menuitem]')].find((el) =>
      el.textContent?.includes('Clear contents'),
    )!
    act(() => item.click())
    await flush()
    expect([raw('A1'), raw('A2')]).toEqual([undefined, undefined])
    expect(h.container.querySelector('.sg-context')).toBeNull()
    // Outside the selection: selects the cell, then opens the menu.
    click(2, 2, { button: 2 })
    expect(h.active()).toBe(id(2, 2))
    expect(h.container.querySelector('.sg-context')).not.toBeNull()
    act(() => {
      h.container
        .querySelector('.sg-context [role=menu]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(h.container.querySelector('.sg-context')).toBeNull()
  })

  test('right-click on headers selects the row or column unless already selected', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    pointer(scroller(), 'pointerdown', { ...colHead(2), button: 2 })
    expect(h.nameBox().value).toBe('C:C')
    expect(h.container.querySelector('.sg-context')).not.toBeNull()
    pointer(scroller(), 'pointerdown', { ...colHead(2), button: 2, clientY: 12 })
    expect(h.nameBox().value).toBe('C:C')
    pointer(scroller(), 'pointerdown', { ...rowHead(4), button: 2 })
    expect(h.nameBox().value).toBe('5:5')
    pointer(scroller(), 'pointerdown', { ...rowHead(4), button: 2, clientX: 12 })
    expect(h.nameBox().value).toBe('5:5')
    expect(h.container.querySelector('.sg-context')).not.toBeNull()
    // The browser menu is suppressed on the grid.
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    act(() => void scroller().dispatchEvent(ev))
    expect(ev.defaultPrevented).toBe(true)
  })
})

describe('resizing rows and columns', () => {
  test('dragging a column edge resizes it; hovering shows the resize cursor', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    pointer(scroller(), 'pointermove', colEdge(0))
    expect(scroller().dataset.edge).toBe('col')
    pointer(scroller(), 'pointermove', rowEdge(0))
    expect(scroller().dataset.edge).toBe('row')
    pointer(scroller(), 'pointermove', at(3, 3))
    expect(scroller().dataset.edge).toBeUndefined()
    pointer(scroller(), 'pointerdown', colEdge(0))
    pointer(scroller(), 'pointermove', { clientX: HEAD_W + 160, clientY: 10 })
    expect(h.container.querySelector('.sg-resize-guide.col')).not.toBeNull()
    up()
    expect(h.container.querySelector('.sg-resize-guide')).toBeNull()
    const t = h.rec.model().tabs[0]
    expect(t.colProps[t.cols[0]]?.size).toBe(160)
    expect(h.rec.txs.at(-1)?.label).toBe('Resize columns')
    // The edge just left of a column boundary still resizes the column on its left.
    pointer(scroller(), 'pointerdown', { clientX: HEAD_W + 160 + 100 + 3, clientY: 10 })
    pointer(scroller(), 'pointermove', { clientX: HEAD_W + 160 + 50, clientY: 10 })
    up()
    expect(h.rec.model().tabs[0].colProps[t.cols[1]]?.size).toBe(50)
  })

  test('a drag that does not change the size records nothing; sizes have a minimum', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    pointer(scroller(), 'pointerdown', colEdge(1))
    up()
    expect(h.rec.txs).toHaveLength(0)
    pointer(scroller(), 'pointerdown', rowEdge(1))
    pointer(scroller(), 'pointermove', { clientX: 10, clientY: 0 })
    expect(h.container.querySelector('.sg-resize-guide.row')).not.toBeNull()
    pointer(scroller(), 'pointercancel')
    const t = h.rec.model().tabs[0]
    expect(t.rowProps[t.rows[1]]?.size).toBe(12)
  })

  test('resizing one of several selected whole rows resizes them all', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    pointer(scroller(), 'pointerdown', rowHead(0))
    pointer(scroller(), 'pointermove', rowHead(2))
    up()
    pointer(scroller(), 'pointerdown', rowEdge(1))
    pointer(scroller(), 'pointermove', { clientX: 10, clientY: HEAD_H + 24 + 40 })
    up()
    const t = h.rec.model().tabs[0]
    expect([0, 1, 2, 3].map((r) => t.rowProps[t.rows[r]]?.size)).toEqual([40, 40, 40, undefined])
  })

  test('double-clicking a header edge fits the column or row to its contents', () => {
    const file = sheetFrom(
      { Budget: { A1: 'a fairly long piece of text', B1: 'line one\nline two\nline three' } },
      { rows: 10, cols: 5 },
    )
    mount(file)
    dblclick(scroller(), colEdge(0))
    let t = h.rec.model().tabs[0]
    expect(t.colProps[t.cols[0]]?.size).toBeGreaterThan(100)
    expect(h.rec.txs.at(-1)?.label).toBe('Fit columns to data')
    dblclick(scroller(), rowEdge(0))
    t = h.rec.model().tabs[0]
    expect(t.rowProps[t.rows[0]]?.size).toBe(3 * 18 + 6)
    expect(h.rec.txs.at(-1)?.label).toBe('Fit rows to data')
    // Away from an edge nothing happens.
    const n = h.rec.txs.length
    dblclick(scroller(), colHead(3))
    dblclick(scroller(), rowHead(5))
    dblclick(scroller(), { clientX: 10, clientY: 10 })
    expect(h.rec.txs).toHaveLength(n)
  })

  test('read-only sheets cannot be resized', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }), { readOnly: true })
    pointer(scroller(), 'pointermove', colEdge(0))
    expect(scroller().dataset.edge).toBeUndefined()
    // A press on the edge selects the column instead.
    pointer(scroller(), 'pointerdown', { clientX: HEAD_W + 98, clientY: 10 })
    up()
    expect(h.nameBox().value).toBe('A:A')
    expect(h.container.querySelector('[data-fill-handle]')).toBeNull()
    expect(h.container.querySelector('.sg-addrows')).toBeNull()
    expect(scroller().getAttribute('aria-readonly')).toBe('true')
  })
})

describe('fill handle', () => {
  const handle = () => h.container.querySelector<HTMLElement>('[data-fill-handle]')!

  test('dragging the handle down previews and fills a series', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2' } }, { rows: 10, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    pointer(handle(), 'pointerdown', at(1, 0))
    move(4, 0)
    expect(h.container.querySelector('.sg-mark-fill')).not.toBeNull()
    expect(h.container.querySelector('.sg-fill-tip')?.textContent).toBe('A5: 5')
    up()
    expect([raw('A3'), raw('A4'), raw('A5')]).toEqual(['3', '4', '5'])
    expect(h.container.querySelector('.sg-mark-fill')).toBeNull()
    expect(h.nameBox().value).toBe('A1:A5')
  })

  test('the dominant direction wins: right, left and up', () => {
    mount(sheetFrom({ Budget: { C3: 'x' } }, { rows: 10, cols: 6 }))
    click(2, 2)
    pointer(handle(), 'pointerdown', at(2, 2))
    move(3, 5)
    up()
    expect([raw('D3'), raw('E3'), raw('F3')]).toEqual(['x', 'x', 'x'])
    click(2, 2)
    pointer(handle(), 'pointerdown', at(2, 2))
    move(2, 0)
    up()
    expect([raw('A3'), raw('B3')]).toEqual(['x', 'x'])
    click(2, 2)
    pointer(handle(), 'pointerdown', at(2, 2))
    move(0, 2)
    up()
    expect([raw('C1'), raw('C2')]).toEqual(['x', 'x'])
    // Back onto the source: no preview, no fill.
    const n = h.rec.txs.length
    pointer(handle(), 'pointerdown', at(2, 2))
    move(4, 2)
    move(2, 2)
    expect(h.container.querySelector('.sg-mark-fill')).toBeNull()
    up()
    expect(h.rec.txs).toHaveLength(n)
  })

  test('double-clicking the handle fills down beside the adjacent data', () => {
    mount(
      sheetFrom({ Budget: { A1: '1', A2: '2', A3: '3', A4: '4', B1: '=A1*2' } }, { rows: 10, cols: 5 }),
    )
    click(0, 1)
    dblclick(handle(), at(0, 1))
    expect(raw('B4')).toBe('=A4*2')
    expect(h.cellText(3, 1)).toBe('8')
    // Nothing beside the data: nothing to fill.
    const n = h.rec.txs.length
    click(0, 3)
    dblclick(handle(), at(0, 3))
    expect(h.rec.txs).toHaveLength(n)
  })
})

describe('double-click on cells', () => {
  test('opens the cell for editing in edit mode', () => {
    mount(sheetFrom({ Budget: { B2: 'text' } }, { rows: 10, cols: 5 }))
    dblclick(h.cellEl(1, 1)!, at(1, 1))
    expect(h.active()).toBe(id(1, 1))
    expect(editor().classList.contains('editing')).toBe(true)
    expect(editor().value).toBe('text')
    // Inside the open editor, double-click is left to the textarea.
    dblclick(editor(), at(3, 3))
    expect(editor().value).toBe('text')
  })

  test('on a pivot value it opens the drilldown instead', () => {
    const file = sheetFrom(
      { Budget: { A1: 'Cat', B1: 'Amt', A2: 'x', B2: '1', A3: 'y', B3: '2', A4: 'x', B4: '3' } },
      { rows: 12, cols: 6 },
    )
    const t = file.tabs[0]
    t.pivots = [
      {
        id: 'pv1',
        source: { tab: 't0', range: refOf(t, 'A1:B4') },
        target: { row: t.rows[0], col: t.cols[3] },
        rows: [t.cols[0]],
        cols: [],
        values: [{ col: t.cols[1], fn: 'SUM' }],
        filters: [],
      },
    ]
    mount(file)
    expect(h.cellText(1, 4)).toBe('4')
    dblclick(h.cellEl(1, 4)!, at(1, 4))
    expect(h.rec.opened).toContain('sheet-pivot')
    expect(editor().classList.contains('editing')).toBe(false)
    // The header cell has no source rows: edit as usual.
    dblclick(h.cellEl(0, 3)!, at(0, 3))
    expect(editor().classList.contains('editing')).toBe(true)
  })
})

describe('reference picking with the pointer', () => {
  test('clicking and dragging while a formula expects a reference inserts it', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2', B1: '3', B2: '4' } }, { rows: 10, cols: 5 }))
    click(3, 3)
    type('=SUM(')
    click(0, 0, {}, false)
    expect(editor().value).toBe('=SUM(A1')
    move(1, 1)
    expect(editor().value).toBe('=SUM(A1:B2')
    up()
    // Still editing D4; Enter commits.
    key('Enter')
    expect(raw('D4')).toBe('=SUM(A1:B2)')
    expect(h.cellText(3, 3)).toBe('10')
  })

  test('clicking elsewhere while not picking commits the edit first', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    type('done')
    click(2, 2)
    expect(raw('A1')).toBe('done')
    expect(h.active()).toBe(id(2, 2))
  })

  test('a rejected commit keeps the edit open and the selection where it was', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 10, cols: 5 })
    const t = file.tabs[0]
    t.validations = [
      {
        id: 'v1',
        range: refOf(t, 'A1'),
        rule: { type: 'number' },
        strict: true,
        message: 'Numbers only',
      },
    ]
    mount(file)
    type('abc')
    click(2, 2)
    expect(h.active()).toBe(id(0, 0))
    expect(editor().classList.contains('editing')).toBe(true)
    pointer(scroller(), 'pointerdown', colHead(2))
    pointer(scroller(), 'pointerdown', rowHead(2))
    pointer(scroller(), 'pointerdown', { clientX: 10, clientY: 10 })
    expect(h.nameBox().value).toBe('A1')
    expect(h.rec.notes.filter((n) => n === 'Numbers only').length).toBeGreaterThanOrEqual(4)
  })
})

describe('in-cell buttons', () => {
  function withWidgets(): SheetFile {
    const file = sheetFrom(
      { Budget: { A1: 'Name', B1: 'Done', A2: 'x', A3: 'y' } },
      { rows: 10, cols: 5 },
    )
    const t = file.tabs[0]
    t.filter = { range: refOf(t, 'A1:B3'), criteria: {} }
    t.validations = [
      { id: 'v1', range: refOf(t, 'B2:B3'), rule: { type: 'checkbox' }, strict: true },
      { id: 'v2', range: refOf(t, 'C2'), rule: { type: 'list', values: ['Yes', 'No'] }, strict: true },
    ]
    return file
  }

  test('filter buttons open the filter menu for their column', () => {
    mount(withWidgets())
    const btn = h.cellEl(0, 1)!.querySelector('[data-cell-button=filter]')!
    expect(btn.getAttribute('aria-label')).toBe('Filter column B')
    pointer(btn, 'pointerdown', { clientX: 200, clientY: 30 })
    const dialog = h.container.querySelector('.sg-popover[role=dialog]')!
    expect(dialog.getAttribute('aria-label')).toBe('Filter column')
    // Clicking elsewhere on the grid closes it.
    click(4, 4)
    expect(h.container.querySelector('.sg-popover')).toBeNull()
  })

  test('checkbox cells toggle on click', () => {
    mount(withWidgets())
    const check = h.cellEl(1, 1)!.querySelector('[data-cell-button=check]')!
    pointer(check, 'pointerdown')
    expect(raw('B2')).toBe('TRUE')
    expect(h.active()).toBe(id(1, 1))
    expect(h.cellEl(1, 1)!.querySelector('[role=checkbox]')!.getAttribute('aria-checked')).toBe('true')
  })

  test('the list button opens the dropdown; picking a value writes it', () => {
    mount(withWidgets())
    click(1, 2)
    const btn = h.cellEl(1, 2)!.querySelector('[data-cell-button=list]')!
    pointer(btn, 'pointerdown')
    const yes = [...h.container.querySelectorAll<HTMLElement>('.sg-popover [role=option]')].find(
      (o) => o.textContent === 'Yes',
    )!
    pointer(yes, 'pointerdown')
    expect(raw('C2')).toBe('Yes')
    expect(h.rec.txs.at(-1)?.label).toBe('Choose C2')
    expect(h.container.querySelector('.sg-popover')).toBeNull()
    // Escape closes without choosing.
    pointer(h.cellEl(1, 2)!.querySelector('[data-cell-button=list]')!, 'pointerdown')
    act(() => {
      h.container
        .querySelector('.sg-popover [role=listbox]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(h.container.querySelector('.sg-popover')).toBeNull()
  })

  test('in-cell buttons wait for the edit to commit', () => {
    const file = withWidgets()
    const t = file.tabs[0]
    t.validations.push({
      id: 'v3',
      range: refOf(t, 'D1'),
      rule: { type: 'number' },
      strict: true,
      message: 'Numbers only',
    })
    mount(file)
    click(0, 3)
    type('abc')
    pointer(h.cellEl(1, 1)!.querySelector('[data-cell-button=check]')!, 'pointerdown')
    expect(raw('B2')).toBeUndefined()
    expect(h.rec.notes).toContain('Numbers only')
  })

  test('group toggles collapse and expand grouped rows; unhide buttons show hidden runs', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 10, cols: 6 })
    const t = file.tabs[0]
    for (const r of [1, 2]) t.rowProps[t.rows[r]] = { level: 1 }
    t.rowProps[t.rows[6]] = { hidden: true }
    t.colProps[t.cols[2]] = { hidden: true }
    t.colProps[t.cols[3]] = { hidden: true }
    mount(file)
    const toggle = () => h.container.querySelector<HTMLElement>('.sg-group-toggle')!
    expect(toggle().getAttribute('aria-label')).toBe('Collapse rows 2–3')
    pointer(toggle(), 'pointerdown')
    let tab = h.rec.model().tabs[0]
    expect(tab.rowProps[tab.rows[1]]?.hidden).toBe(true)
    expect(toggle().getAttribute('aria-label')).toBe('Expand rows 2–3')
    pointer(toggle(), 'pointerdown')
    tab = h.rec.model().tabs[0]
    expect(tab.rowProps[tab.rows[1]]?.hidden).toBeFalsy()

    const showCols = h.container.querySelector<HTMLElement>('[data-cell-button=unhide-col]')!
    expect(showCols.getAttribute('aria-label')).toBe('Show hidden columns C–D')
    pointer(showCols, 'pointerdown')
    tab = h.rec.model().tabs[0]
    expect(tab.colProps[tab.cols[2]]?.hidden).toBeFalsy()
    expect(tab.colProps[tab.cols[3]]?.hidden).toBeFalsy()
    const showRows = h.container.querySelector<HTMLElement>('[data-cell-button=unhide-row]')!
    expect(showRows.getAttribute('aria-label')).toBe('Show hidden rows 7–7')
    pointer(showRows, 'pointerdown')
    tab = h.rec.model().tabs[0]
    expect(tab.rowProps[tab.rows[6]]?.hidden).toBeFalsy()
    expect(h.rec.txs.map((x) => x.label)).toEqual([
      'Collapse group',
      'Expand group',
      'Show columns',
      'Show rows',
    ])
  })
})

describe('scrolling', () => {
  test('scrolling mounts the newly visible rows and keeps the scroll position per tab', async () => {
    mount(sheetFrom({ Budget: { A200: 'far' }, Other: {} }, { rows: 300, cols: 5 }))
    expect(h.cellEl(199, 0)).toBeNull()
    act(() => {
      scroller().scrollTop = 199 * 24
      scroller().dispatchEvent(new Event('scroll'))
    })
    expect(h.cellText(199, 0)).toBe('far')
    const inner = h.container.querySelector<HTMLElement>('.sg-pane-body .sg-pane-inner')!
    expect(inner.style.transform).toBe(`translate(0px, ${-199 * 24}px)`)
    // Switch away and back: the scroll position is restored.
    const tabs = [...h.container.querySelectorAll<HTMLElement>('.sg-tab')]
    act(() => tabs[1].click())
    await flush()
    act(() => [...h.container.querySelectorAll<HTMLElement>('.sg-tab')][0].click())
    await flush()
    expect(scroller().scrollTop).toBe(199 * 24)
    expect(h.cellText(199, 0)).toBe('far')
  })

  test('keyboard moves reveal the active cell', async () => {
    mount(sheetFrom({ Budget: { A60: 'end' } }, { rows: 80, cols: 30 }))
    key('ArrowDown', { ctrlKey: true })
    await flush()
    expect(scroller().scrollTop).toBeGreaterThan(0)
    expect(h.cellText(59, 0)).toBe('end')
    key('ArrowRight', { ctrlKey: true })
    await flush()
    expect(scroller().scrollLeft).toBeGreaterThan(0)
    key('Home', { ctrlKey: true })
    await flush()
    expect([scroller().scrollTop, scroller().scrollLeft]).toEqual([0, 0])
  })

  test('dragging past the bottom edge scrolls and keeps extending the selection', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 200, cols: 5 }))
    // 200 rows: three digits, so the row headers are still 46px wide.
    click(2, 0, {}, false)
    pointer(scroller(), 'pointermove', { clientX: HEAD_W + 50, clientY: 595 })
    const before = scroller().scrollTop
    act(() => void vi.advanceTimersByTime(100))
    expect(scroller().scrollTop).toBeGreaterThan(before)
    const r1 = Number(h.nameBox().value.split(':')[1].slice(1))
    expect(r1).toBeGreaterThan(25)
    // Back near the top edge: scrolls up.
    pointer(scroller(), 'pointermove', { clientX: HEAD_W + 50, clientY: HEAD_H + 2 })
    const down = scroller().scrollTop
    act(() => void vi.advanceTimersByTime(100))
    expect(scroller().scrollTop).toBeLessThan(down)
    up()
    const after = scroller().scrollTop
    act(() => void vi.advanceTimersByTime(100))
    expect(scroller().scrollTop).toBe(after)
  })

  test('dragging past the right edge scrolls horizontally', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 20, cols: 40 }))
    click(0, 1, {}, false)
    pointer(scroller(), 'pointermove', { clientX: 995, clientY: HEAD_H + 12 })
    act(() => void vi.advanceTimersByTime(50))
    expect(scroller().scrollLeft).toBeGreaterThan(0)
    pointer(scroller(), 'pointermove', { clientX: 30, clientY: HEAD_H + 12 })
    const right = scroller().scrollLeft
    act(() => void vi.advanceTimersByTime(50))
    expect(scroller().scrollLeft).toBeLessThan(right)
    up()
  })
})
