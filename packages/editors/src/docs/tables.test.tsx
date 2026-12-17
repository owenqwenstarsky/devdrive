// @vitest-environment jsdom
// Table controls in the real DocEditor: row and column handles select their axis and open menus,
// the bar sets cell fill and borders, and the overflow menu merges, splits and deletes.
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { CellSelection } from '@tiptap/pm/tables'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { RichNode } from '../model/richtext'
import {
  button,
  caretAt,
  click,
  docFile,
  mountDocEditor,
  setValue,
  type Mounted,
} from './editor.test-utils'
import { doc, p } from './testing'

const cell = (t: string): RichNode => ({ type: 'tableCell', content: [p(t)] })
const row = (...cells: string[]): RichNode => ({ type: 'tableRow', content: cells.map(cell) })
const table: RichNode = { type: 'table', attrs: { id: 'tb1' }, content: [row('a', 'b'), row('c', 'd')] }

let m: Mounted | null = null
let spy: { mockRestore: () => void } | null = null
afterEach(async () => {
  spy?.mockRestore()
  spy = null
  await m?.unmount()
  m = null
})

type Layout = { area?: DOMRect; table: DOMRect; cell: DOMRect }
function stubLayout(layout: Layout) {
  spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this.classList.contains('doc-scroll')) return layout.area ?? new DOMRect()
    if (this.tagName === 'TABLE') return layout.table
    if (this.tagName === 'TD' || this.tagName === 'TH') return layout.cell
    return new DOMRect()
  })
}

function tableOf(e: Editor): PMNode | null {
  let found: PMNode | null = null
  e.state.doc.descendants((n) => {
    if (!found && n.type.name === 'table') found = n
    return !found
  })
  return found
}
const shape = (e: Editor) => {
  const t = tableOf(e)
  if (!t) return null
  const rows: string[][] = []
  t.forEach((r) => {
    const cells: string[] = []
    r.forEach((c) => cells.push(c.type.name === 'tableHeader' ? 'H:' + c.textContent : c.textContent))
    rows.push(cells)
  })
  return rows
}
/** Position inside the text of the cell containing `text`. */
function cellText(e: Editor, text: string) {
  let at = -1
  e.state.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text === text) at = pos
  })
  return at
}

async function mount(
  opts: { readOnly?: boolean; caps?: Record<string, unknown>; layout?: Layout } = {},
) {
  stubLayout(
    opts.layout ?? {
      area: new DOMRect(0, 120, 1000, 600),
      table: new DOMRect(300, 300, 600, 120),
      cell: new DOMRect(300, 300, 200, 40),
    },
  )
  m = await mountDocEditor({
    file: docFile(doc(table, p('after', 'pa'))),
    readOnly: opts.readOnly,
    caps: opts.caps,
  })
  const e = m.editor()
  await act(async () => caretAt(e, cellText(e, 'a')))
  return e
}
const controls = () => m!.container.querySelector<HTMLElement>('.doc-table-controls')
const menu = () => m!.container.querySelector<HTMLElement>('[role="menu"]')
const menuItems = () => [...(menu()?.querySelectorAll<HTMLButtonElement>('button') ?? [])]

describe('TableControls', () => {
  it('row handle selects the row and inserts a row below', async () => {
    const e = await mount()
    const handle = button(controls()!, 'Row actions')!
    expect(handle.style.top).toBe('308px')
    expect(handle.style.left).toBe('274px')
    await click(handle)
    expect(e.state.selection).toBeInstanceOf(CellSelection)
    expect((e.state.selection as CellSelection).isRowSelection()).toBe(true)
    expect(handle.getAttribute('aria-expanded')).toBe('true')
    expect(menuItems().map((b) => b.textContent)).toEqual([
      'Insert row above',
      'Insert row below',
      'Delete row',
      'Header row',
    ])
    // Wide margin on the left: the row menu opens to the left of the table.
    expect(menu()!.style.left).toBe('84px')
    await click(menuItems()[1])
    expect(menu()).toBeNull()
    expect(shape(e)).toEqual([
      ['a', 'b'],
      ['', ''],
      ['c', 'd'],
    ])
  })

  it('column handle selects the column, toggles a header column and shows it checked', async () => {
    const e = await mount()
    const handle = button(controls()!, 'Column actions')!
    await click(handle)
    expect((e.state.selection as CellSelection).isColSelection()).toBe(true)
    expect(menu()!.style.top).toBe('302px')
    expect(menuItems().map((b) => b.textContent)).toEqual([
      'Insert column left',
      'Insert column right',
      'Delete column',
      'Header column',
    ])
    await click(menuItems()[3])
    expect(shape(e)).toEqual([
      ['H:a', 'b'],
      ['H:c', 'd'],
    ])
    await act(async () => caretAt(e, cellText(e, 'b')))
    await click(button(controls()!, 'Column actions'))
    expect(menuItems()[3].textContent).toBe('Header column ✓')
    // Clicking the open handle again closes its menu.
    await click(button(controls()!, 'Column actions'))
    expect(menu()).toBeNull()
  })

  it('merges a selected row from the overflow menu and splits it again', async () => {
    const e = await mount()
    await click(button(controls()!, 'More table actions'))
    let items = menuItems()
    expect(items.map((b) => b.textContent)).toEqual(['Merge cells', 'Unmerge cells', 'Delete table'])
    // A single cell cannot be merged.
    expect(items[0].disabled).toBe(true)
    expect(items[0].title).toBe('Not available for this selection')
    await click(button(controls()!, 'More table actions'))
    expect(menu()).toBeNull()
    // Select the row, then merge from the overflow menu.
    await click(button(controls()!, 'Row actions'))
    await click(button(controls()!, 'More table actions'))
    items = menuItems()
    expect(items[0].disabled).toBe(false)
    await click(items[0])
    const first = tableOf(e)!.firstChild!
    expect(first.childCount).toBe(1)
    expect(first.firstChild!.attrs.colspan).toBe(2)
    await act(async () => caretAt(e, cellText(e, 'a')))
    await click(button(controls()!, 'More table actions'))
    await click(menuItems()[1])
    expect(tableOf(e)!.firstChild!.childCount).toBe(2)
  })

  it('deletes the table', async () => {
    const e = await mount()
    await click(button(controls()!, 'More table actions'))
    await click(menuItems()[2])
    expect(tableOf(e)).toBeNull()
    expect(controls()).toBeNull()
  })

  it('sets and clears the cell fill and changes the borders', async () => {
    const e = await mount()
    const at = () => e.state.doc.resolve(cellText(e, 'a'))
    const cellAttrs = () => at().node(at().depth - 1).attrs
    await click(button(controls()!, 'Fill #fde68a'))
    expect(cellAttrs().background).toBe('#fde68a')
    expect(button(controls()!, 'Fill #fde68a')!.getAttribute('aria-pressed')).toBe('true')
    await click(button(controls()!, 'No fill'))
    expect(cellAttrs().background).toBeNull()
    const select = controls()!.querySelector<HTMLSelectElement>('select[aria-label="Table borders"]')!
    expect(select.value).toBe('all')
    expect([...select.options].map((o) => o.value)).toEqual(['all', 'outer', 'horizontal', 'none'])
    await act(async () => setValue(select, 'none'))
    expect(tableOf(e)!.attrs.borders).toBe('none')
    expect(select.value).toBe('none')
  })

  it('closes its menu on an outside mousedown or Escape, not on one inside', async () => {
    await mount()
    await click(button(controls()!, 'Row actions'))
    await act(async () => void menu()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(menu()).not.toBeNull()
    await act(
      async () => void document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })),
    )
    expect(menu()).toBeNull()
    await click(button(controls()!, 'Row actions'))
    await act(
      async () =>
        void menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })),
    )
    expect(menu()).not.toBeNull()
    await act(
      async () =>
        void menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(menu()).toBeNull()
  })

  it('keeps button mousedowns from moving the caret', async () => {
    await mount()
    const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    button(controls()!, 'Row actions')!.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    const onBar = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    controls()!.querySelector('.doc-table-bar')!.dispatchEvent(onBar)
    expect(onBar.defaultPrevented).toBe(false)
  })

  it('places controls without a known scroll area and opens the row menu inside a narrow margin', async () => {
    await mount({
      layout: { table: new DOMRect(100, 300, 600, 120), cell: new DOMRect(100, 300, 200, 40) },
    })
    const row = button(controls()!, 'Row actions')!
    expect(row.style.top).toBe('308px')
    expect(button(controls()!, 'Column actions')!.style.top).toBe('274px')
    await click(row)
    expect(menu()!.style.top).toBe('300px')
    expect(menu()!.style.left).toBe('108px')
    await click(button(controls()!, 'More table actions'))
    expect(menu()!.style.top).toBe('296px')
  })

  it('shows nothing outside a table, for viewers, or while the cell is out of view', async () => {
    let e = await mount()
    await act(async () => caretAt(e, e.state.doc.content.size - 2))
    expect(controls()).toBeNull()
    await m!.unmount()
    spy!.mockRestore()
    m = null
    e = await mount({ readOnly: true, caps: { edit: false, suggest: false } })
    expect(controls()).toBeNull()
    await m!.unmount()
    spy!.mockRestore()
    m = null
    await mount({
      layout: {
        area: new DOMRect(0, 120, 1000, 600),
        table: new DOMRect(100, -100, 600, 120),
        cell: new DOMRect(100, -100, 200, 40),
      },
    })
    expect(controls()).toBeNull()
  })

  it('hides table actions from people who can only suggest', async () => {
    await mount({ caps: { edit: false, suggest: true } })
    await click(button(controls()!, 'Row actions'))
    expect(menuItems()).toEqual([])
  })
})
