// @vitest-environment jsdom
// Keyboard behaviour of the Workbook: navigation keys on the grid (arrows, jumps, selection shortcuts,
// Home/End, paging, undo/redo) and editing keys in the cell editor (commit and move, fill selection,
// completions, F2/F4, reference picking with arrows, validation on commit).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cellDomId } from './Grid'
import { sheetFrom } from './calc/testkit'
import { clipEvent, refOf, setupWorkbook } from './workbook.test-utils'

const h = setupWorkbook()
const { mount, key, type, raw, cellText, editor, flush } = h
const id = (r: number, c: number, tab = 't0') => cellDomId(tab, r, c)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('navigation keys', () => {
  test('arrows move the active cell and stop at the sheet edge', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 3 }))
    key('ArrowUp')
    key('ArrowLeft')
    expect(h.active()).toBe(id(0, 0))
    key('ArrowDown')
    key('ArrowRight')
    expect(h.active()).toBe(id(1, 1))
    expect(h.nameBox().value).toBe('B2')
    for (let i = 0; i < 5; i++) key('ArrowRight')
    expect(h.active()).toBe(id(1, 2))
  })

  test('Shift+arrows extend from the anchor; Ctrl+Shift+arrow extends to the data edge', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2', A3: '3', A4: '4' } }, { rows: 10, cols: 4 }))
    key('ArrowDown', { shiftKey: true })
    key('ArrowRight', { shiftKey: true })
    expect(h.nameBox().value).toBe('A1:B2')
    expect(h.selected()).toEqual([id(0, 0), id(0, 1), id(1, 0), id(1, 1)].sort())
    // Shrink back.
    key('ArrowLeft', { shiftKey: true })
    expect(h.nameBox().value).toBe('A1:A2')
    key('ArrowDown', { shiftKey: true, ctrlKey: true })
    expect(h.nameBox().value).toBe('A1:A4')
    // The active cell stays at the anchor.
    expect(h.active()).toBe(id(0, 0))
  })

  test('Ctrl+arrow jumps to the end of the data block, then to the next block or the edge', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2', A3: '3', A7: 'x' } }, { rows: 10, cols: 4 }))
    key('ArrowDown', { ctrlKey: true })
    expect(h.active()).toBe(id(2, 0))
    key('ArrowDown', { ctrlKey: true })
    expect(h.active()).toBe(id(6, 0))
    key('ArrowDown', { ctrlKey: true })
    expect(h.active()).toBe(id(9, 0))
    key('ArrowRight', { ctrlKey: true })
    expect(h.active()).toBe(id(9, 3))
  })

  test('Cmd is the modifier on a Mac', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    mount(sheetFrom({ Budget: { A1: '1', A2: '2', A3: '3' } }, { rows: 10, cols: 4 }))
    key('ArrowDown', { ctrlKey: true })
    expect(h.active()).toBe(id(1, 0))
    key('ArrowDown', { metaKey: true })
    expect(h.active()).toBe(id(2, 0))
  })

  test('arrows step over merged cells and select the whole merge', () => {
    const file = sheetFrom({ Budget: { B1: 'merged' } }, { rows: 6, cols: 5 })
    const t = file.tabs[0]
    t.merges = [{ id: 'm1', ...refOf(t, 'B1:C2') }]
    mount(file)
    key('ArrowRight')
    // The merge is selected as a whole, anchored at its top-left cell.
    expect(h.active()).toBe(id(0, 1))
    expect(h.cellEl(0, 1)?.getAttribute('aria-colspan')).toBe('2')
    expect(h.cellEl(0, 1)?.getAttribute('aria-rowspan')).toBe('2')
    key('ArrowRight')
    expect(h.active()).toBe(id(0, 3))
    key('ArrowLeft')
    expect(h.active()).toBe(id(0, 1))
    key('ArrowDown')
    expect(h.active()).toBe(id(2, 1))
    key('ArrowUp')
    expect(h.active()).toBe(id(0, 1))
    // Shift-extending into a merge covers all of it.
    key('ArrowLeft')
    key('ArrowRight', { shiftKey: true })
    expect(h.nameBox().value).toBe('A1:C2')
  })

  test('arrows skip hidden rows and columns', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 6, cols: 5 })
    const t = file.tabs[0]
    t.rowProps[t.rows[1]] = { hidden: true }
    t.colProps[t.cols[1]] = { hidden: true }
    mount(file)
    key('ArrowDown')
    expect(h.active()).toBe(id(2, 0))
    key('ArrowRight')
    expect(h.active()).toBe(id(2, 2))
  })

  test('Ctrl+A selects everything; Shift+Space whole rows; Ctrl+Space whole columns', () => {
    mount(sheetFrom({ Budget: { A1: '1', B2: '2' } }, { rows: 4, cols: 3 }))
    key('ArrowDown')
    key('a', { ctrlKey: true })
    expect(h.nameBox().value).toBe('A1:C4')
    expect(h.container.querySelectorAll('.sg-colhead.full')).toHaveLength(3)
    key('ArrowRight')
    key(' ', { shiftKey: true })
    expect(h.nameBox().value).toBe('2:2')
    expect(h.container.querySelector('.sg-rowhead.full')?.textContent).toBe('2')
    key('ArrowRight')
    key(' ', { ctrlKey: true })
    expect(h.nameBox().value).toBe('C:C')
    // Whole-column selection totals the column.
    expect(h.rec.status.get('sheet-totals')).toBeTruthy()
  })

  test('Space toggles a checkbox cell; plain Space elsewhere starts typing', () => {
    const file = sheetFrom({ Budget: { A1: 'FALSE' } }, { rows: 4, cols: 3 })
    const t = file.tabs[0]
    t.validations = [{ id: 'v1', range: refOf(t, 'A1:A2'), rule: { type: 'checkbox' }, strict: true }]
    mount(file)
    const box = () => h.cellEl(0, 0)!.querySelector('[role=checkbox]')!
    expect(box().getAttribute('aria-checked')).toBe('false')
    key(' ')
    expect(raw('A1')).toBe('TRUE')
    expect(box().getAttribute('aria-checked')).toBe('true')
    expect(h.rec.txs.at(-1)?.label).toBe('Check')
    key(' ')
    expect(raw('A1')).toBe('FALSE')
    expect(h.rec.txs.at(-1)?.label).toBe('Uncheck')
    key('ArrowRight')
    const before = h.rec.txs.length
    key(' ')
    expect(h.rec.txs).toHaveLength(before)
  })

  test('Enter and F2 open the cell for editing with the caret at the end; Ctrl+Enter does nothing', async () => {
    mount(sheetFrom({ Budget: { A1: 'hello' } }, { rows: 4, cols: 3 }))
    key('Enter', { ctrlKey: true })
    expect(editor().classList.contains('editing')).toBe(false)
    key('Enter')
    expect(editor().classList.contains('editing')).toBe(true)
    expect(editor().value).toBe('hello')
    // Edit mode: arrows move the caret instead of committing.
    key('ArrowLeft')
    expect(editor().classList.contains('editing')).toBe(true)
    key('Escape')
    await flush()
    expect(editor().classList.contains('editing')).toBe(false)
    key('F2')
    expect(editor().classList.contains('editing')).toBe(true)
    expect(document.activeElement).toBe(editor())
  })

  test('Tab moves right, Shift+Tab left; inside a range they cycle through it', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 4, cols: 4 }))
    key('Tab')
    expect(h.active()).toBe(id(0, 1))
    key('Tab', { shiftKey: true })
    expect(h.active()).toBe(id(0, 0))
    key('ArrowRight', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    key('Tab')
    key('Tab')
    expect(h.active()).toBe(id(1, 0))
    expect(h.nameBox().value).toBe('A1:B2')
    key('Tab', { shiftKey: true })
    key('Tab', { shiftKey: true })
    key('Tab', { shiftKey: true })
    expect(h.active()).toBe(id(1, 1))
  })

  test('Backspace clears the selection; Escape removes the copy marker', () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'b' } }, { rows: 4, cols: 3 }))
    key('ArrowDown', { shiftKey: true })
    key('Backspace')
    expect([raw('A1'), raw('A2')]).toEqual([undefined, undefined])
    expect(h.rec.txs.at(-1)?.label).toBe('Clear')
    // Copy (marker shown), then Escape.
    clipEvent(editor(), 'copy')
    expect(h.container.querySelector('.sg-mark-copy')).not.toBeNull()
    key('Escape')
    expect(h.container.querySelector('.sg-mark-copy')).toBeNull()
  })

  test('Home, End and Ctrl+Home/End move to row start, last data cell and used-range corners', () => {
    mount(sheetFrom({ Budget: { A2: 'a', B2: 'b', C2: 'c', D5: 'x' } }, { rows: 8, cols: 6 }))
    key('ArrowDown')
    key('End')
    expect(h.active()).toBe(id(1, 2))
    key('Home')
    expect(h.active()).toBe(id(1, 0))
    key('End', { shiftKey: true })
    expect(h.nameBox().value).toBe('A2:C2')
    key('Home', { shiftKey: true })
    expect(h.nameBox().value).toBe('A2')
    key('End', { ctrlKey: true })
    expect(h.active()).toBe(id(4, 3))
    key('Home', { ctrlKey: true })
    expect(h.active()).toBe(id(0, 0))
  })

  test('Ctrl+End on an empty sheet stays at A1', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 8, cols: 6 }))
    key('ArrowDown')
    key('End', { ctrlKey: true })
    expect(h.active()).toBe(id(0, 0))
  })

  test('PageDown and PageUp move by a screen; with Alt or Ctrl+Shift they are left alone', () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    mount(sheetFrom({ Budget: {} }, { rows: 80, cols: 3 }))
    // 600px default viewport / 24px rows - 2 = 23 rows per page.
    key('PageDown')
    expect(h.active()).toBe(id(23, 0))
    key('PageUp')
    expect(h.active()).toBe(id(0, 0))
    const alt = key('PageDown', { altKey: true })
    expect(alt.defaultPrevented).toBe(false)
    const tabSwitch = key('PageDown', { ctrlKey: true, shiftKey: true })
    expect(tabSwitch.defaultPrevented).toBe(false)
    expect(h.active()).toBe(id(0, 0))
  })

  test('Ctrl+` shows formulas instead of values', () => {
    mount(sheetFrom({ Budget: { A1: '2', A2: '=A1*3' } }, { rows: 4, cols: 3 }))
    expect(cellText(1, 0)).toBe('6')
    key('`', { ctrlKey: true })
    expect(cellText(1, 0)).toBe('=A1*3')
    expect(h.cellEl(1, 0)?.dataset.align).toBe('left')
    expect(h.rec.registry.get('sheet.showFormulas')?.checked?.()).toBe(true)
    key('`', { ctrlKey: true })
    expect(cellText(1, 0)).toBe('6')
  })

  test('Ctrl+Z undoes and restores the selection; Ctrl+Y and Ctrl+Shift+Z redo', async () => {
    mount(sheetFrom({ Budget: { A1: 'x', C3: 'y' } }, { rows: 5, cols: 5 }))
    key('Delete')
    key('ArrowDown')
    key('ArrowDown')
    key('ArrowRight')
    key('ArrowRight')
    key('Delete')
    expect([raw('A1'), raw('C3')]).toEqual([undefined, undefined])
    key('ArrowLeft')
    key('z', { ctrlKey: true })
    await flush()
    expect(raw('C3')).toBe('y')
    expect(h.active()).toBe(id(2, 2))
    key('Z', { ctrlKey: true })
    expect(raw('A1')).toBe('x')
    key('y', { ctrlKey: true })
    expect(raw('A1')).toBeUndefined()
    key('z', { ctrlKey: true, shiftKey: true })
    expect(raw('C3')).toBeUndefined()
    // Nothing left to redo.
    key('y', { ctrlKey: true })
    expect(raw('C3')).toBeUndefined()
  })

  test('keys during IME composition are ignored', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 4, cols: 3 }))
    key('ArrowDown', { isComposing: true })
    key('ArrowDown', { keyCode: 229 })
    expect(h.active()).toBe(id(0, 0))
  })

  test('Alt+ArrowDown opens the dropdown only on list cells', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 4, cols: 3 })
    const t = file.tabs[0]
    t.validations = [
      { id: 'v1', range: refOf(t, 'B1'), rule: { type: 'list', values: ['Yes', 'No'] }, strict: true },
    ]
    mount(file)
    key('ArrowDown', { altKey: true })
    expect(h.container.querySelector('.sg-popover')).toBeNull()
    expect(h.active()).toBe(id(0, 0))
    key('ArrowRight')
    key('ArrowDown', { altKey: true })
    expect(h.container.querySelector('.sg-popover [role=listbox]')).not.toBeNull()
    // Escape on the grid closes popovers.
    key('Escape')
    expect(h.container.querySelector('.sg-popover')).toBeNull()
  })
})

describe('editing keys', () => {
  test('typing starts an edit; arrows commit and move in enter mode', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 4 }))
    type('a')
    key('ArrowRight')
    expect(raw('A1')).toBe('a')
    expect(h.active()).toBe(id(0, 1))
    type('b')
    key('ArrowDown')
    expect(raw('B1')).toBe('b')
    expect(h.active()).toBe(id(1, 1))
    type('c')
    key('ArrowLeft')
    type('d')
    key('ArrowUp')
    expect([raw('B2'), raw('A2')]).toEqual(['c', 'd'])
    expect(h.active()).toBe(id(0, 0))
  })

  test('Shift+Enter commits and moves up; Tab and Shift+Tab commit sideways', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 4 }))
    key('ArrowDown')
    key('ArrowDown')
    type('up')
    key('Enter', { shiftKey: true })
    expect(raw('A3')).toBe('up')
    expect(h.active()).toBe(id(1, 0))
    type('right')
    key('Tab')
    expect(raw('A2')).toBe('right')
    expect(h.active()).toBe(id(1, 1))
    type('left')
    key('Tab', { shiftKey: true })
    expect(raw('B2')).toBe('left')
    expect(h.active()).toBe(id(1, 0))
  })

  test('Ctrl+Enter fills the selection, shifting relative references', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2', A3: '3' } }, { rows: 5, cols: 4 }))
    key('ArrowRight')
    key('ArrowDown', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    type('=A1*10')
    key('Enter', { ctrlKey: true })
    expect([raw('B1'), raw('B2'), raw('B3')]).toEqual(['=A1*10', '=A2*10', '=A3*10'])
    expect(h.rec.txs.at(-1)?.label).toBe('Fill selection')
    expect(cellText(2, 1)).toBe('30')
    // Plain values are copied as typed.
    type('k')
    key('Enter', { ctrlKey: true })
    expect([raw('B1'), raw('B2'), raw('B3')]).toEqual(['k', 'k', 'k'])
  })

  test('Alt+Enter inserts a line break at the caret and switches to edit mode', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 4 }))
    type('ab')
    type('ab', 1)
    key('Enter', { altKey: true })
    expect(editor().value).toBe('a\nb')
    // Now in edit mode: arrows do not commit.
    key('ArrowDown')
    expect(editor().classList.contains('editing')).toBe(true)
    key('Enter')
    expect(raw('A1')).toBe('a\nb')
  })

  test('F2 toggles between enter mode (arrows commit) and edit mode (arrows move the caret)', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 4 }))
    type('x')
    key('F2')
    key('ArrowRight')
    expect(editor().classList.contains('editing')).toBe(true)
    key('F2')
    key('ArrowRight')
    expect(raw('A1')).toBe('x')
    expect(h.active()).toBe(id(0, 1))
  })

  test('F4 cycles the reference at the caret through absolute and mixed forms', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 4 }))
    type('=B2')
    const forms: string[] = []
    for (let i = 0; i < 4; i++) {
      key('F4')
      forms.push(editor().value)
    }
    expect(forms).toEqual(['=$B$2', '=B$2', '=$B2', '=B2'])
    // Not after a reference: unchanged.
    type('=SUM(')
    key('F4')
    expect(editor().value).toBe('=SUM(')
    // Not a formula: F4 is left to the browser.
    type('plain')
    expect(key('F4').defaultPrevented).toBe(false)
  })

  test('Ctrl+Z inside the editor stays native and does not undo sheet edits', () => {
    mount(sheetFrom({ Budget: { A1: 'keep' } }, { rows: 5, cols: 4 }))
    key('ArrowDown')
    type('new')
    const ev = key('z', { ctrlKey: true })
    expect(ev.defaultPrevented).toBe(false)
    expect(editor().classList.contains('editing')).toBe(true)
    expect(raw('A1')).toBe('keep')
  })

  test('completion list: arrows choose, Enter inserts, Escape dismisses then cancels', async () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 4 }))
    type('=SU')
    const options = () => [...h.container.querySelectorAll('.sg-completions [role=option]')]
    const n = options().length
    expect(n).toBeGreaterThan(1)
    key('ArrowUp')
    expect(options()[n - 1].getAttribute('aria-selected')).toBe('true')
    key('ArrowDown')
    key('ArrowDown')
    const chosen = options()[1].querySelector('strong')!.textContent
    key('Enter')
    expect(editor().value).toBe('=' + chosen + '(')
    // The argument hint replaces the list.
    expect(h.container.querySelector('.sg-arghint strong')?.textContent).toBe(chosen)
    type('=SU')
    key('Escape')
    expect(h.container.querySelector('.sg-completions')).toBeNull()
    expect(editor().classList.contains('editing')).toBe(true)
    // Dismissed: Enter commits instead of inserting.
    key('Escape')
    await flush()
    expect(editor().classList.contains('editing')).toBe(false)
    expect(h.rec.txs).toHaveLength(0)
  })

  test('arrows while a formula expects a reference insert and extend it', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2', B1: '3' } }, { rows: 6, cols: 4 }))
    key('ArrowDown')
    key('ArrowDown')
    key('ArrowRight')
    type('=SUM(')
    key('ArrowUp')
    expect(editor().value).toBe('=SUM(B2')
    key('ArrowLeft')
    expect(editor().value).toBe('=SUM(A2')
    key('ArrowUp', { shiftKey: true })
    expect(editor().value).toBe('=SUM(A1:A2')
    key('ArrowRight', { shiftKey: true })
    expect(editor().value).toBe('=SUM(A1:B2')
    // Highlighted references on the grid while editing.
    expect(h.container.querySelectorAll('.sg-mark-ref').length).toBeGreaterThan(0)
    key('Enter')
    expect(raw('B3')).toBe('=SUM(A1:B2)')
    expect(cellText(2, 1)).toBe('6')
  })

  test('strict validation keeps the edit open; a warning-only rule commits with a note', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 5, cols: 4 })
    const t = file.tabs[0]
    t.validations = [
      {
        id: 'v1',
        range: refOf(t, 'A1'),
        rule: { type: 'number', op: 'gt', values: ['0'] },
        strict: true,
        message: 'Enter a positive number',
      },
      { id: 'v2', range: refOf(t, 'B1'), rule: { type: 'number' }, strict: false },
    ]
    mount(file)
    type('-1')
    key('Enter')
    expect(raw('A1')).toBeUndefined()
    expect(h.rec.notes).toContain('Enter a positive number')
    expect(editor().classList.contains('editing')).toBe(true)
    type('5')
    key('Enter')
    expect(raw('A1')).toBe('5')
    key('ArrowUp')
    key('ArrowRight')
    type('abc')
    key('Enter')
    expect(raw('B1')).toBe('abc')
    expect(h.rec.notes.some((n) => n.startsWith('Enter a valid value'))).toBe(true)
  })

  test('committing the unchanged value applies nothing; unbalanced strings and parentheses are closed', () => {
    mount(sheetFrom({ Budget: { A1: 'same' } }, { rows: 5, cols: 4 }))
    key('F2')
    key('Enter')
    expect(h.rec.txs).toHaveLength(0)
    type('=CONCAT("a')
    key('Enter')
    expect(raw('A2')).toBe('=CONCAT("a")')
    type('=ROUND((1.25,1')
    key('Enter')
    expect(raw('A3')).toBe('=ROUND((1.25,1))')
    // Extra closing parentheses are left for the formula to report.
    type('=(1))')
    key('Enter')
    expect(raw('A4')).toBe('=(1))')
  })

  test('warning-only protection lets the edit through with a caution', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 5, cols: 4 })
    const t = file.tabs[0]
    t.protected = [{ id: 'p1', range: refOf(t, 'A1'), editors: [], warningOnly: true, description: '' }]
    mount(file, { owner: false })
    type('ok')
    key('Enter')
    expect(raw('A1')).toBe('ok')
    expect(h.rec.notes).toContain('Careful: this range is marked as protected.')
  })

  test('protection without a description explains how to get access', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 5, cols: 4 })
    const t = file.tabs[0]
    t.protected = [{ id: 'p1', editors: [], warningOnly: false, description: '' }]
    mount(file, { owner: false })
    type('no')
    expect(h.rec.notes).toContain('This range is protected. Ask the owner for edit access.')
    expect(editor().classList.contains('editing')).toBe(false)
    // Clearing is not blocked by the per-cell check but by the protected-range check on apply.
    key('Delete')
    expect(h.rec.txs).toHaveLength(0)
  })

  test('read-only: checkboxes and dropdowns do not change', () => {
    const file = sheetFrom({ Budget: { A1: 'FALSE' } }, { rows: 4, cols: 3 })
    const t = file.tabs[0]
    t.validations = [
      { id: 'v1', range: refOf(t, 'A1'), rule: { type: 'checkbox' }, strict: true },
      { id: 'v2', range: refOf(t, 'B1'), rule: { type: 'list', values: ['Yes'] }, strict: true },
    ]
    mount(file, { readOnly: true })
    key(' ')
    expect(raw('A1')).toBe('FALSE')
    key('ArrowRight')
    // No dropdown button for viewers, and Alt+ArrowDown does not open the list.
    expect(h.cellEl(0, 1)!.querySelector('[data-cell-button=list]')).toBeNull()
    key('ArrowDown', { altKey: true })
    expect(h.container.querySelector('.sg-popover')).toBeNull()
    expect(h.rec.txs).toHaveLength(0)
  })

  test('read-only explains once per few seconds', () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 4 }), { readOnly: true })
    type('a')
    type('b')
    expect(h.rec.notes.filter((n) => n.includes('you can select, copy'))).toHaveLength(1)
    vi.advanceTimersByTime(5000)
    type('c')
    expect(h.rec.notes.filter((n) => n.includes('you can select, copy'))).toHaveLength(2)
    // The editor returns to its navigation placeholder.
    expect(editor().value).toBe(' ')
    expect(editor().getAttribute('aria-label')).toContain('(view only)')
  })
})
