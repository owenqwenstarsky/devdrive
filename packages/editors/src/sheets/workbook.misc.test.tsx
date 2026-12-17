// @vitest-environment jsdom
// Workbook features outside the grid itself: the name box and formula bar, sheet tabs, find and
// replace, review anchors and location restore, panels rendered by the shell (including the custom
// number format panel), selection totals and the floating suggestion popup.
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { CommentTarget } from '../../../contracts/src/client'
import { LOCATION_EVENT } from '../shell/EditorShell'
import { cellDomId } from './Grid'
import { keyOf, sheetFrom } from './calc/testkit'
import { at, box, pointer, refOf, setupWorkbook, stubRects } from './workbook.test-utils'

const h = setupWorkbook()
const { mount, key, raw, editor, bar, nameBox, type, input, run, flush } = h
const id = (r: number, c: number, tab = 't0') => cellDomId(tab, r, c)
const activeTab = () => h.container.querySelector('.sg-tab.active')?.textContent ?? ''

function setValue(el: HTMLInputElement, v: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function submitNameBox(text: string) {
  act(() => nameBox().focus())
  setValue(nameBox(), text)
  act(() => {
    nameBox().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  return h.container.querySelector('.sg-namebox-error')?.textContent ?? null
}
const clickEl = (el: Element) => act(() => (el as HTMLElement).click())
const button = (text: string, root: ParentNode = h.container) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!

/** Renders a node (a panel or status content) into its own root; returns the container. */
const extra: (() => void)[] = []
function renderNode(node: ReactNode) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  act(() => root.render(node))
  extra.push(() => {
    act(() => root.unmount())
    el.remove()
  })
  return el
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  while (extra.length) extra.pop()!()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('name box', () => {
  test('jumps to cells, ranges and cells on other sheets', async () => {
    mount(sheetFrom({ Budget: {}, 'Q1 data': { B2: 'q' } }, { rows: 10, cols: 5 }))
    expect(submitNameBox('C3')).toBeNull()
    expect(h.active()).toBe(id(2, 2))
    expect(submitNameBox(' A1:B2 ')).toBeNull()
    expect(nameBox().value).toBe('A1:B2')
    expect(submitNameBox("'Q1 data'!B2")).toBeNull()
    expect(activeTab()).toContain('Q1 data')
    expect(h.active()).toBe(id(1, 1, 't1'))
    // Empty input does nothing.
    expect(submitNameBox('  ')).toBeNull()
  })

  test('explains unknown sheets, cells outside the sheet and unusable names', () => {
    const file = sheetFrom({ Budget: {}, Small: {} }, { rows: 10, cols: 5 })
    file.tabs[1].rows.length = 3
    mount(file)
    expect(submitNameBox('Nope!A1')).toBe('No sheet named “Nope”.')
    expect(nameBox().getAttribute('aria-invalid')).toBe('true')
    expect(submitNameBox('Small!A9')).toBe('A9 is outside this sheet.')
    // Beyond this sheet's size it is neither a cell nor a usable name.
    expect(submitNameBox('Z99')).toBe('“Z99” looks like a cell reference. Choose another name.')
    expect(submitNameBox('two words')).toBe(
      'Enter a cell (B4), a range (A1:C9), a sheet reference (Budget!A1) or a named range.',
    )
    // Escape restores the current cell and clears the error.
    act(() => {
      nameBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(nameBox().value).toBe('A1')
    expect(h.container.querySelector('.sg-namebox-error')).toBeNull()
    // Blur does the same.
    act(() => nameBox().focus())
    setValue(nameBox(), 'junk')
    act(() => nameBox().blur())
    expect(nameBox().value).toBe('A1')
  })

  test('while typing in the name box, selection changes do not overwrite it', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    act(() => nameBox().focus())
    setValue(nameBox(), 'C')
    act(() => {
      nameBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    })
    key('ArrowDown')
    expect(nameBox().value).toBe('C')
    act(() => nameBox().blur())
    expect(nameBox().value).toBe('A2')
  })

  test('a new name defines a named range for the selection, then jumps to it', () => {
    mount(sheetFrom({ Budget: {}, Other: {} }, { rows: 10, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    expect(submitNameBox('Totals')).toBeNull()
    expect(h.rec.model().names.map((n) => n.name)).toEqual(['Totals'])
    expect(h.rec.notes.at(-1)).toBe('Named range “Totals” now refers to Budget!A1:A2.')
    // The name box shows the name while that range is selected.
    expect(nameBox().value).toBe('Totals')
    // Jump to it from another sheet.
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    expect(activeTab()).toContain('Other')
    expect(submitNameBox('totals')).toBeNull()
    expect(activeTab()).toContain('Budget')
    expect(nameBox().value).toBe('Totals')
    // A name that cannot be defined reports why.
    key('ArrowRight')
    expect(submitNameBox('Totals2')).toBeNull()
    expect(submitNameBox('TRUE')).not.toBeNull()
  })

  test('a named range whose cells were deleted says so', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 10, cols: 5 })
    file.names = [{ id: 'n1', name: 'Gone', tab: 't0', range: { r0: 'x', c0: 'y', r1: 'x', c1: 'y' } }]
    mount(file)
    expect(submitNameBox('Gone')).toBe('The named range “Gone” no longer points to cells.')
  })

  test('read-only: a new name is not defined', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }), { readOnly: true })
    expect(submitNameBox('Totals')).toMatch(/^Enter a cell/)
    expect(h.rec.model().names).toEqual([])
  })
})

describe('formula bar', () => {
  test('focusing it edits the active cell there; Enter commits', async () => {
    mount(sheetFrom({ Budget: { A1: 'abc' } }, { rows: 10, cols: 5 }))
    expect(bar().value).toBe('abc')
    act(() => bar().focus())
    // Editing: the active-cell marker gives way to the editor.
    expect(h.container.querySelector('.sg-mark-active')).toBeNull()
    input(bar(), '=1+2')
    // The in-cell editor shows the draft but does not own it.
    expect(editor().classList.contains('editing')).toBe(false)
    expect(bar().value).toBe('=1+2')
    // Arrows move the caret in the bar instead of committing.
    const ev = key('ArrowLeft', {}, bar())
    expect(ev.defaultPrevented).toBe(false)
    expect(h.rec.txs).toHaveLength(0)
    // Focusing the bar again while it owns the draft keeps the draft.
    act(() => editor().focus())
    act(() => bar().focus())
    expect(bar().value).toBe('=1+2')
    key('Enter', {}, bar())
    expect(raw('A1')).toBe('=1+2')
    expect(h.cellText(0, 0)).toBe('3')
    expect(h.active()).toBe(id(1, 0))
    await flush()
    expect(document.activeElement).toBe(editor())
  })

  test('the caret is shared: selecting in the bar moves the draft caret; focusing it mid-edit takes over', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    type('hello')
    act(() => bar().focus())
    expect(bar().value).toBe('hello')
    act(() => {
      bar().setSelectionRange(1, 3)
      bar().dispatchEvent(new Event('select', { bubbles: true }))
    })
    input(bar(), 'hXo', 2)
    key('Escape', {}, bar())
    expect(raw('A1')).toBeUndefined()
    // Keys in the bar while not editing are ignored.
    key('Enter', {}, bar())
    key('a', { isComposing: true }, bar())
    expect(h.rec.txs).toHaveLength(0)
  })

  test('suggestions show under the bar and arrows pick references while a formula expects one', () => {
    mount(sheetFrom({ Budget: { A1: '4' } }, { rows: 10, cols: 5 }))
    key('ArrowDown')
    act(() => bar().focus())
    input(bar(), '=SU')
    expect(h.container.querySelector('.sg-formula .sg-completions')).not.toBeNull()
    input(bar(), '=SUM(')
    expect(h.container.querySelector('.sg-formula .sg-arghint')).not.toBeNull()
    // Started with F2-style editing in the bar, arrows move the caret.
    key('ArrowUp', {}, bar())
    expect(bar().value).toBe('=SUM(')
    key('Escape', {}, bar())
    // Started by typing in the cell, arrows in the bar pick references.
    type('=SUM(')
    act(() => bar().focus())
    key('ArrowUp', {}, bar())
    expect(bar().value).toBe('=SUM(A1')
    key('Enter', {}, bar())
    expect(raw('A2')).toBe('=SUM(A1)')
  })

  test('read-only: the bar shows contents but does not edit', () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 10, cols: 5 }), { readOnly: true })
    act(() => bar().focus())
    expect(bar().readOnly).toBe(true)
    expect(bar().placeholder).toBe('')
    expect(editor().classList.contains('editing')).toBe(false)
  })

  test('explains spilled results and circular references', () => {
    mount(sheetFrom({ Budget: { A1: '=SEQUENCE(3)', C1: '=C2', C2: '=C1' } }, { rows: 10, cols: 5 }))
    key('ArrowDown')
    expect(h.container.querySelector('.sg-formula-info.note')?.textContent).toBe(
      'Part of the result calculated in A1.',
    )
    key('ArrowRight')
    key('ArrowRight')
    expect(h.container.querySelector('.sg-formula-info.error')?.textContent).toMatch(/^#CYCLE! /)
  })

  test('multi-line contents grow the bar up to six lines', () => {
    mount(sheetFrom({ Budget: { A1: 'a\nb\nc', A2: '1\n2\n3\n4\n5\n6\n7\n8' } }, { rows: 10, cols: 5 }))
    expect(bar().rows).toBe(3)
    key('ArrowDown')
    expect(bar().rows).toBe(6)
  })
})

describe('editing across sheets', () => {
  test('a formula can pick a reference on another sheet, and commit returns to its cell', async () => {
    mount(sheetFrom({ Budget: {}, Rates: { B2: '7' } }, { rows: 10, cols: 5 }))
    type('=')
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    expect(activeTab()).toContain('Rates')
    // The draft continues in the formula bar.
    expect(bar().value).toBe('=')
    pointer(h.cellEl(1, 1, 't1')!, 'pointerdown', at(1, 1))
    pointer(h.cellEl(1, 1, 't1')!, 'pointerup')
    expect(bar().value).toBe('=Rates!B2')
    key('Enter', {}, bar())
    await flush()
    expect(activeTab()).toContain('Budget')
    expect(raw('A1')).toBe('=Rates!B2')
    expect(h.cellText(0, 0)).toBe('7')
  })

  test('Escape during a cross-sheet pick goes back to the edited cell', async () => {
    mount(sheetFrom({ Budget: {}, Rates: {} }, { rows: 10, cols: 5 }))
    type('=')
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    key('Escape', {}, bar())
    await flush()
    expect(activeTab()).toContain('Budget')
    expect(h.rec.txs).toHaveLength(0)
  })

  test('switching sheets commits a plain edit, unless validation rejects it', () => {
    const file = sheetFrom({ Budget: {}, Other: {} }, { rows: 10, cols: 5 })
    const t = file.tabs[0]
    t.validations = [
      { id: 'v1', range: refOf(t, 'B1'), rule: { type: 'number' }, strict: true, message: 'Numbers' },
    ]
    mount(file)
    type('text')
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    expect(raw('A1')).toBe('text')
    expect(activeTab()).toContain('Other')
    clickEl(h.container.querySelectorAll('.sg-tab')[0])
    key('ArrowRight')
    type('nope')
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    expect(activeTab()).toContain('Budget')
    expect(h.rec.notes).toContain('Numbers')
  })
})

describe('sheet tabs', () => {
  const openMenu = (name: string) =>
    clickEl(h.container.querySelector(`[aria-label="Options for ${name}"]`)!)

  test('rename, with errors shown inline', () => {
    mount(sheetFrom({ Budget: {}, Other: {} }, { rows: 5, cols: 5 }))
    act(() => {
      h.container.querySelector('.sg-tab')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    const field = h.container.querySelector<HTMLInputElement>('input[aria-label="Sheet name"]')!
    setValue(field, 'Other')
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(h.container.querySelector('.sg-tab-error')?.textContent).toBeTruthy()
    setValue(field, 'Plan')
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(h.rec.model().tabs[0].name).toBe('Plan')
    expect(h.rec.txs.at(-1)?.label).toBe('Rename sheet')
  })

  test('duplicate, move, color, hide and delete with undo', () => {
    mount(sheetFrom({ Budget: { A1: 'x' }, Other: {} }, { rows: 5, cols: 5 }))
    openMenu('Budget')
    clickEl(button('Duplicate'))
    expect(h.rec.model().tabs).toHaveLength(3)
    expect(activeTab()).not.toBe('Budget')
    const copyName = activeTab()
    openMenu(copyName)
    clickEl(button('Move right'))
    expect(
      h.rec
        .model()
        .tabs.map((t) => t.name)
        .at(-1),
    ).toBe(copyName)
    openMenu(copyName)
    clickEl(h.container.querySelector('[role=menuitemradio][aria-label^="Color "]')!)
    expect(h.rec.model().tabs.at(-1)?.color).toBeTruthy()
    // Hiding the active sheet moves to another.
    openMenu(copyName)
    clickEl(button('Hide sheet'))
    expect(h.rec.model().tabs.at(-1)?.hidden).toBe(true)
    expect(activeTab()).toBe('Budget')
    // Delete the active sheet; Undo brings it back.
    openMenu('Budget')
    clickEl(button('Delete'))
    expect(h.rec.model().tabs.map((t) => t.name)).not.toContain('Budget')
    expect(activeTab()).toBe('Other')
    const msg = h.rec.notes.at(-1)!
    expect(msg).toBe('Deleted “Budget”.')
    act(() => h.rec.noteActions.get(msg)!.run())
    expect(h.rec.model().tabs.map((t) => t.name)).toContain('Budget')
    // Deleting a sheet that is not active keeps the current one.
    clickEl(h.container.querySelectorAll('.sg-tab')[0])
    expect(activeTab()).toBe('Budget')
    act(() => {
      h.container
        .querySelectorAll('.sg-tab')[1]
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    clickEl(button('Delete'))
    expect(h.rec.model().tabs.map((t) => t.name)).not.toContain('Other')
  })

  test('the selection is kept per sheet', () => {
    mount(sheetFrom({ Budget: {}, Other: {} }, { rows: 5, cols: 5 }))
    key('ArrowDown')
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    expect(h.active()).toBe(id(0, 0, 't1'))
    key('ArrowRight')
    clickEl(h.container.querySelectorAll('.sg-tab')[0])
    expect(h.active()).toBe(id(1, 0))
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    expect(h.active()).toBe(id(0, 1, 't1'))
  })
})

describe('find and replace', () => {
  test('search across sheets, step through matches, replace one and all', () => {
    mount(
      sheetFrom(
        { Budget: { A1: 'apple pie', B2: 'Apple', C3: '=UPPER("x")' }, Other: { A1: 'apple' } },
        { rows: 5, cols: 5 },
      ),
    )
    const f = () => h.rec.find!
    let n = 0
    act(() => void (n = f().search('apple', { caseSensitive: false, wholeWord: false })))
    expect(n).toBe(3)
    expect(f().current()).toBe(0)
    expect(h.container.querySelector('.sg-mark-find')).not.toBeNull()
    act(() => f().next())
    expect(h.active()).toBe(id(1, 1))
    act(() => f().next())
    expect(activeTab()).toContain('Other')
    act(() => f().next())
    expect(f().current()).toBe(0)
    act(() => f().previous())
    expect(f().current()).toBe(2)
    // Case sensitive, whole word.
    act(() => void (n = f().search('Apple', { caseSensitive: true, wholeWord: true })))
    expect(n).toBe(1)
    act(() => f().replace!('Pear'))
    expect(raw('B2')).toBe('Pear')
    // Formulas are searched by their text too.
    act(() => void (n = f().search('upper', { caseSensitive: false, wholeWord: false })))
    expect(n).toBe(1)
    // Regex and invalid regex.
    act(() => void (n = f().search('^app', { caseSensitive: false, wholeWord: false, regex: true })))
    expect(n).toBe(2)
    act(() => void (n = f().search('(', { caseSensitive: false, wholeWord: false, regex: true })))
    expect(n).toBe(0)
    act(() => void (n = f().search('apple', { caseSensitive: false, wholeWord: false })))
    let count = 0
    act(() => void (count = f().replaceAll!('plum')))
    expect(count).toBe(2)
    expect([raw('A1'), raw('A1', 1)]).toEqual(['plum pie', 'plum'])
    expect(h.rec.txs.at(-1)?.label).toBe('Replace all')
    // Nothing left: replace all does nothing, replace has no current match.
    act(() => void (count = f().replaceAll!('x')))
    expect(count).toBe(0)
    act(() => f().replace!('x'))
    act(() => f().next())
    act(() => f().previous())
    expect(f().current()).toBe(-1)
    act(() => void (n = f().search('nothing here', { caseSensitive: false, wholeWord: false })))
    expect(n).toBe(0)
    expect(h.container.querySelector('.sg-mark-find')).toBeNull()
    act(() => void f().search('plum', { caseSensitive: false, wholeWord: false }))
    act(() => f().clear())
    expect(h.container.querySelector('.sg-mark-find')).toBeNull()
    expect(f().current()).toBe(-1)
  })

  test('replacing a match searches again and keeps a current match', () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'a', A3: 'a' } }, { rows: 5, cols: 5 }))
    const f = h.rec.find!
    act(() => void f.search('a', { caseSensitive: false, wholeWord: false }))
    act(() => f.previous())
    act(() => f.replace!('b'))
    expect(raw('A3')).toBe('b')
    expect(h.rec.txs.at(-1)?.label).toBe('Replace')
    // Two matches remain and one of them is current.
    expect(f.current()).toBeGreaterThanOrEqual(0)
    expect(h.container.querySelector('.sg-mark-find')).not.toBeNull()
  })

  test('read-only: replace all reports nothing replaced', () => {
    mount(sheetFrom({ Budget: { A1: 'a' } }, { rows: 5, cols: 5 }), { readOnly: true })
    const f = h.rec.find!
    act(() => void f.search('a', { caseSensitive: false, wholeWord: false }))
    let count = -1
    act(() => void (count = f.replaceAll!('b')))
    expect(count).toBe(0)
    expect(raw('A1')).toBe('a')
  })
})

describe('review anchors and locations', () => {
  test('resolve labels, reveal targets on other sheets and highlight comments', () => {
    const file = sheetFrom({ Budget: {}, Other: {} }, { rows: 6, cols: 5 })
    mount(file)
    const a = h.rec.anchors!
    const other = file.tabs[1]
    const target: CommentTarget = { v: 1, kind: 'sheet', tab: 't1', range: refOf(other, 'B2:C3') }
    expect(a.resolve(target)).toEqual({ placed: true, label: 'Other!B2:C3' })
    expect(a.resolve({ ...target, tab: 'gone' })).toEqual({ placed: false, label: 'Deleted sheet' })
    expect(a.resolve({ ...target, range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' } })).toEqual({
      placed: false,
      label: 'Other · deleted cells',
    })
    const docTarget = { v: 1, kind: 'slides', slide: 's1' } as CommentTarget
    expect(a.resolve(docTarget)).toEqual({ placed: false, label: 'Not in this sheet' })
    act(() => a.reveal(docTarget))
    act(() => a.reveal({ ...target, tab: 'gone' }))
    expect(activeTab()).toContain('Budget')
    act(() => a.reveal(target))
    expect(activeTab()).toContain('Other')
    expect(nameBox().value).toBe('B2:C3')
    act(() =>
      a.highlight!([
        { id: 'c1', target, active: true },
        { id: 'c2', target: { ...target, range: refOf(other, 'A1') }, active: false },
        { id: 'c3', target: { ...target, tab: 't0' }, active: false },
        { id: 'c4', target: docTarget, active: false },
        {
          id: 'c5',
          target: { ...target, range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' } },
          active: false,
        },
      ]),
    )
    expect(h.container.querySelectorAll('.sg-mark-comment')).toHaveLength(2)
    expect(h.container.querySelectorAll('.sg-mark-comment.current')).toHaveLength(1)
  })

  test('location events from the shell restore the sheet and selection', () => {
    mount(sheetFrom({ Budget: {}, Other: {} }, { rows: 6, cols: 5 }))
    const root = h.container.querySelector('[data-editor-root]')!
    const send = (detail: unknown) =>
      act(() => void root.dispatchEvent(new CustomEvent(LOCATION_EVENT, { detail })))
    send({
      tab: 't1',
      selection: {
        anchor: { r: 2, c: 2 },
        active: { r: 2, c: 2 },
        ranges: [{ r0: 2, c0: 2, r1: 2, c1: 2 }],
      },
    })
    expect(activeTab()).toContain('Other')
    expect(h.active()).toBe(id(2, 2, 't1'))
    // A location without a usable selection only switches the sheet.
    send({ tab: 't0', selection: { nope: true } })
    expect(activeTab()).toContain('Budget')
    send(undefined)
    expect(activeTab()).toContain('Budget')
  })

  test('a selection outside the sheet after rows are deleted is clamped', async () => {
    mount(sheetFrom({ Budget: { A5: 'x' } }, { rows: 5, cols: 5 }))
    key('ArrowDown', { ctrlKey: true })
    expect(h.active()).toBe(id(4, 0))
    await run('sheet.deleteRows')
    expect(h.rec.model().tabs[0].rows).toHaveLength(4)
    expect(h.active()).toBe(id(3, 0))
    expect(nameBox().value).toBe('A4')
  })
})

describe('panels and status', () => {
  test('every registered panel renders with the live sheet context', () => {
    mount(sheetFrom({ Budget: { A1: '1' } }, { rows: 6, cols: 5 }))
    for (const [pid, p] of h.rec.panels) {
      const el = renderNode(<>{p.render()}</>)
      expect(el.textContent, pid).not.toBe('')
    }
  })

  test('custom number format: live preview, examples and apply', () => {
    mount(sheetFrom({ Budget: { A1: '1234.5', B1: 'TRUE' } }, { rows: 6, cols: 5 }))
    const el = renderNode(<>{h.rec.panels.get('sheet-format')!.render()}</>)
    const preview = () => el.querySelector('#sg-format-preview strong')!.textContent
    expect(preview()).toBe('1,234.50')
    clickEl(button('0.0%', el))
    expect(preview()).toBe('123450.0%')
    setValue(el.querySelector('input')!, '0')
    expect(preview()).toBe('1235')
    clickEl(button('Apply to selection', el))
    expect(h.cellOf('A1')?.s).toBeDefined()
    expect(h.cellText(0, 0)).toBe('1235')
    expect(h.rec.txs.at(-1)?.label).toBe('Custom number format')
    // A non-numeric value previews as itself.
    key('ArrowRight')
    expect(preview()).toBe('TRUE')
  })

  test('custom number format is disabled when read-only', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 6, cols: 5 }), { readOnly: true })
    const el = renderNode(<>{h.rec.panels.get('sheet-format')!.render()}</>)
    expect(button('Apply to selection', el).disabled).toBe(true)
    expect(el.querySelector('#sg-format-preview strong')!.textContent).toBe('—')
  })

  test('selection totals: sum, average and count; huge selections scan only filled cells', () => {
    const file = sheetFrom(
      { Budget: { A1: '1', A2: '2', A3: 'x', A4: '=A1+A2' } },
      { rows: 200, cols: 120 },
    )
    const t = file.tabs[0]
    t.rowProps[t.rows[1]] = { hidden: true }
    mount(file)
    const totals = () => renderNode(<>{h.rec.status.get('sheet-totals') as ReactNode}</>).textContent
    expect(h.rec.status.get('sheet-totals')).toBeNull()
    key('ArrowDown', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    // Row 2 is hidden: 1, x and 3.
    expect(totals()).toBe('Sum 4Average 2Count 3')
    key('a', { ctrlKey: true })
    expect(totals()).toBe('Sum 4Average 2Count 3')
    key('ArrowRight')
    key('ArrowRight', { shiftKey: true })
    expect(totals()).toBe('Count 0')
  })
})

describe('suggestion popup placement', () => {
  test('follows the editor on scroll and hides while the cell is scrolled out of view', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 5 }))
    let cell = box(60, 100, 100, 24)
    stubRects((el) =>
      el.matches('textarea.sg-editor')
        ? cell
        : el.matches('.sg-viewport')
          ? box(0, 0, 800, 500)
          : el.matches('.sg-editor-popup')
            ? box(0, 0, 200, 100)
            : undefined,
    )
    type('=SU')
    const popup = h.container.querySelector<HTMLElement>('.sg-editor-popup')!
    expect(popup.style.visibility).toBe('')
    cell = box(60, 600, 100, 24)
    act(() => void window.dispatchEvent(new Event('scroll')))
    act(() => void vi.advanceTimersByTime(50))
    expect(popup.style.visibility).toBe('hidden')
    cell = box(60, 120, 100, 24)
    act(() => void window.dispatchEvent(new Event('resize')))
    act(() => void vi.advanceTimersByTime(50))
    expect(popup.style.visibility).toBe('')
    expect(popup.style.top).toBe('146px')
  })
})

describe('mounting', () => {
  test('the grid measures itself with ResizeObserver when available', () => {
    const observed: Element[] = []
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(readonly cb: () => void) {}
        observe(el: Element) {
          observed.push(el)
        }
        disconnect = disconnect
      },
    )
    mount(sheetFrom({ Budget: {}, Other: {} }, { rows: 10, cols: 5 }))
    expect(observed).toHaveLength(1)
    expect(observed[0].classList.contains('sg-scroller')).toBe(true)
    // Switching tabs remounts the grid and disconnects the old observer.
    clickEl(h.container.querySelectorAll('.sg-tab')[1])
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(observed).toHaveLength(2)
    vi.unstubAllGlobals()
  })

  test('a hidden first sheet is skipped; cells with notes are marked', () => {
    const file = sheetFrom({ Hidden: {}, Shown: { A1: 'x' } }, { rows: 5, cols: 5 })
    file.tabs[0].hidden = true
    file.tabs[1].cells[keyOf(file.tabs[1], 'A1')].note = 'remember'
    mount(file)
    expect(activeTab()).toContain('Shown')
    const cell = h.cellEl(0, 0, 't1')!
    expect(cell.classList.contains('has-note')).toBe(true)
    expect(cell.title).toBe('remember')
  })

  test('error cells explain the error in their tooltip', () => {
    mount(sheetFrom({ Budget: { A1: '=1/0' } }, { rows: 5, cols: 5 }))
    const cell = h.cellEl(0, 0)!
    expect(cell.classList.contains('error')).toBe(true)
    expect(cell.title).toMatch(/^#DIV\/0! — /)
  })
})
