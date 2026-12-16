// @vitest-environment jsdom
// Renders the Workbook against an in-memory session (ops applied with model/ops, plain undo stack), a real
// command registry and recording shell slots. Covers the keyboard edit loop, read-only and protection
// guards, commands and the anchor adapter.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item, State } from '../../../contracts/src/client'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import { applyOps, type Op } from '../model/ops'
import type { SheetFile } from '../model/v2'
import type { AnchorAdapter, EditorHost, EditorSession, Transaction } from '../session/types'
import { SlotsContext, type FindAdapter, type PanelSpec, type ShellSlots } from '../shell/slots'
import { keyOf, sheetFrom } from './calc/testkit'
import { cellDomId } from './Grid'
import { keepInViewport, pastesInternalCopy, placePopup, sameClipText, Workbook } from './Workbook'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const me = { id: 'u1', handle: 'ann', email: 'ann@example.com', admin: false }
const item: Item = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Budget',
  parent: null,
  kind: 'sheet',
  owner: 'u1',
  level: 3,
  head: 1,
  size: 0,
  updated: '2026-12-01',
  trashed: null,
  star: false,
  tags: [],
}
const host: EditorHost = {
  item,
  state: {
    me,
    items: [],
    instance: { name: 'x', banner: '', quota: 0, retention: 0 },
    usage: { max: 0, used: 0 },
    cursor: 0,
    next: null,
  } as State,
  go: () => {},
  run: async (fn) => void (await fn()),
  refresh: async () => {},
  share: () => {},
}
const caps = (edit: boolean, owner = true) => ({
  level: edit ? 3 : 1,
  view: true,
  comment: true,
  suggest: edit,
  edit,
  accept: edit,
  share: owner,
  owner,
  copy: true,
  download: true,
  present: true,
})

type Recorder = {
  model: () => SheetFile
  txs: Transaction[]
  notes: string[]
  panels: Map<string, PanelSpec>
  status: Map<string, unknown>
  find: FindAdapter | null
  anchors: AnchorAdapter | null
  registry: CommandRegistry
}

let container: HTMLDivElement
let root: Root
let rec: Recorder

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function mount(initial: SheetFile, opts: { readOnly?: boolean; owner?: boolean } = {}) {
  const registry = new CommandRegistry()
  if (opts.readOnly) registry.can = (r) => r === 'view' || r === 'comment'
  rec = {
    model: () => initial,
    txs: [],
    notes: [],
    panels: new Map(),
    status: new Map(),
    find: null,
    anchors: null,
    registry,
  }
  const slots: ShellSlots = {
    setStatus: (owner, content) => void rec.status.set(owner, content),
    registerPanel: (p) => {
      rec.panels.set(p.id, p)
      return () => void rec.panels.delete(p.id)
    },
    openPanel: () => {},
    activePanel: null,
    setFind: (f) => void (rec.find = f),
    openFind: () => {},
    notify: (m) => void rec.notes.push(m),
  }

  function Harness() {
    const [state, setState] = useState({ model: initial, undo: [] as Op[][], redo: [] as Op[][] })
    rec.model = () => state.model
    const session: EditorSession<SheetFile> = {
      model: state.model,
      apply: (tx) => {
        rec.txs.push(tx)
        setState((s) => {
          const r = applyOps(s.model, tx.ops)
          return { model: r.root, undo: [...s.undo, r.inverse], redo: [] }
        })
      },
      undo: () => {
        setState((s) => {
          const last = s.undo.at(-1)
          if (!last) return s
          const r = applyOps(s.model, last)
          return { model: r.root, undo: s.undo.slice(0, -1), redo: [...s.redo, r.inverse] }
        })
        return undefined
      },
      redo: () => undefined,
      canUndo: state.undo.length > 0,
      canRedo: false,
      caps: caps(!opts.readOnly, opts.owner ?? true),
      readOnly: !!opts.readOnly,
      readOnlyReason: opts.readOnly ? 'View only' : undefined,
      save: { kind: 'idle' },
      sessionId: 's1',
      onRemote: () => () => {},
    }
    return (
      <RegistryContext.Provider value={registry}>
        <SlotsContext.Provider value={slots}>
          <div className="editor-root" data-kind="sheet" data-editor-root>
            <Workbook host={host} session={session} setAnchors={(a) => void (rec.anchors = a)} />
          </div>
        </SlotsContext.Provider>
      </RegistryContext.Provider>
    )
  }
  act(() => root.render(<Harness />))
}

const editor = () => container.querySelector<HTMLTextAreaElement>('textarea.sg-editor')!
const raw = (a1: string, tab = rec.model().tabs[0]) => tab.cells[keyOf(tab, a1)]?.v
const cellText = (r: number, c: number) =>
  container.querySelector('#' + cellDomId(rec.model().tabs[0].id, r, c))?.textContent ?? ''

async function flush() {
  // requestAnimationFrame callbacks (focus restore) and effects.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}
function key(k: string, init: KeyboardEventInit = {}) {
  act(() => {
    editor().dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    )
  })
}
function type(text: string) {
  act(() => {
    const ta = editor()
    ta.focus()
    ta.value = text
    ta.setSelectionRange(text.length, text.length)
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('Workbook', () => {
  test('renders an accessible grid with computed values', () => {
    mount(sheetFrom({ Budget: { A1: '2', A2: '=A1*21', B1: 'Label' } }, { rows: 50, cols: 10 }))
    const grid = container.querySelector('[role=grid]')!
    expect(grid.getAttribute('aria-rowcount')).toBe('51')
    expect(grid.getAttribute('aria-colcount')).toBe('11')
    expect(cellText(1, 0)).toBe('42')
    expect(cellText(0, 1)).toBe('Label')
    expect(container.querySelector('[role=gridcell][aria-selected=true]')).not.toBeNull()
    // Tabs and formula bar.
    expect(container.querySelector('.sg-tab.active')?.textContent).toContain('Budget')
    expect(container.querySelector('.sg-namebox input')).not.toBeNull()
  })

  test('typing then Enter commits one ID-addressed op and moves down', async () => {
    mount(sheetFrom({ Budget: { A1: '1' } }, { rows: 20, cols: 5 }))
    type('42')
    expect(editor().classList.contains('editing')).toBe(true)
    key('Enter')
    expect(rec.txs).toHaveLength(1)
    const ops = rec.txs[0].ops
    expect(ops.every((o) => o.t !== 'set' || !o.p.some((s) => /^\d+$/.test(s)))).toBe(true)
    expect(raw('A1')).toBe('42')
    await flush()
    expect(editor().classList.contains('editing')).toBe(false)
    // Active cell moved to A2: typing there writes A2.
    type('=A1+1')
    key('Enter')
    expect(raw('A2')).toBe('=A1+1')
    expect(cellText(1, 0)).toBe('43')
  })

  test('Escape cancels an edit without applying', async () => {
    mount(sheetFrom({ Budget: { A1: 'keep' } }, { rows: 10, cols: 5 }))
    type('changed')
    key('Escape')
    await flush()
    expect(rec.txs).toHaveLength(0)
    expect(raw('A1')).toBe('keep')
    expect(editor().classList.contains('editing')).toBe(false)
  })

  test('formula completion: unclosed parentheses are closed on commit', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2' } }, { rows: 10, cols: 5 }))
    key('ArrowDown')
    key('ArrowDown')
    type('=SU')
    // Function suggestions while typing a name; Tab accepts and opens the parenthesis.
    expect(container.querySelector('.sg-completions')?.textContent).toContain('SUM')
    expect(container.querySelector('.sg-completions [aria-selected=true] strong')?.textContent).toBe(
      'SUM',
    )
    key('Tab')
    expect(editor().value).toBe('=SUM(')
    type('=SUM(A1:A2')
    expect(container.querySelector('.sg-completions')).toBeNull()
    key('Enter')
    expect(raw('A3')).toBe('=SUM(A1:A2)')
    expect(cellText(2, 0)).toBe('3')
  })

  test('Delete clears the selection and Mod+Z undoes it', () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 10, cols: 5 }))
    key('Delete')
    expect(raw('A1')).toBeUndefined()
    key('z', { ctrlKey: true, metaKey: true })
    expect(raw('A1')).toBe('x')
  })

  test('read-only: typing does not edit and explains why', () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 10, cols: 5 }), { readOnly: true })
    type('y')
    key('Enter')
    key('Delete')
    expect(rec.txs).toHaveLength(0)
    expect(raw('A1')).toBe('x')
    expect(rec.notes.some((n) => n.includes('View only'))).toBe(true)
    expect(rec.registry.state(rec.registry.get('format.bold')!)).not.toBe(true)
    expect(rec.registry.state(rec.registry.get('edit.copy')!)).toBe(true)
  })

  test('protected ranges block editors who are not allowed', () => {
    const file = sheetFrom({ Budget: { A1: 'locked' } }, { rows: 10, cols: 5 })
    const t = file.tabs[0]
    t.protected = [
      {
        id: 'p1',
        range: { r0: t.rows[0], c0: t.cols[0], r1: t.rows[0], c1: t.cols[0] },
        editors: [],
        warningOnly: false,
        description: 'Totals',
      },
    ]
    mount(file, { owner: false })
    type('nope')
    key('Enter')
    expect(rec.txs).toHaveLength(0)
    expect(rec.notes.some((n) => n.includes('protected'))).toBe(true)
  })

  test('commands apply through the session (bold, insert row)', () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'b' } }, { rows: 10, cols: 5 }))
    act(() => void rec.registry.run('format.bold'))
    const t = rec.model().tabs[0]
    const s = t.cells[keyOf(t, 'A1')]?.s
    expect(s).toBeDefined()
    expect(rec.model().styles.some((x) => (x as { bold?: boolean }).bold)).toBe(true)
    act(() => void rec.registry.run('sheet.insertRowsAbove'))
    expect(rec.model().tabs[0].rows).toHaveLength(11)
    expect(raw('A2')).toBe('a')
    expect(rec.txs.map((x) => x.label).length).toBe(2)
  })

  test('anchor adapter captures the selection by ID and resolves after inserts', () => {
    mount(sheetFrom({ Budget: { B2: 'v' } }, { rows: 10, cols: 5 }))
    key('ArrowDown')
    key('ArrowRight')
    const target = rec.anchors!.capture()!
    expect(target).toMatchObject({ kind: 'sheet', tab: 't0' })
    expect(rec.anchors!.resolve(target)).toEqual({ placed: true, label: 'Budget!B2' })
    act(() => void rec.registry.run('sheet.insertRowsAbove'))
    expect(rec.anchors!.resolve(target).label).toBe('Budget!B3')
  })

  test('status totals and find adapter are registered', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '2', A3: 'apple' } }, { rows: 10, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    expect(rec.status.get('sheet-totals')).toBeTruthy()
    expect(rec.find).not.toBeNull()
    let n = 0
    act(() => void (n = rec.find!.search('apple', { caseSensitive: false, wholeWord: false })))
    expect(n).toBe(1)
    act(() => void rec.find!.replaceAll!('pear'))
    expect(raw('A3')).toBe('pear')
  })

  test('registers sheet panels', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 5 }))
    for (const id of [
      'sheet-chart',
      'sheet-pivot',
      'sheet-validation',
      'sheet-names',
      'sheet-protected',
    ])
      expect(rec.panels.has(id)).toBe(true)
  })

  test('print tables keep their planned width instead of the app-wide table { width: 100% }', () => {
    mount(sheetFrom({ Budget: { A1: 'a', C3: 'c' } }, { rows: 5, cols: 5 }))
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    act(() => void rec.registry.run('file.print'))
    expect(print).toHaveBeenCalled()
    const tables = [...document.querySelectorAll<HTMLTableElement>('.sheet-print table')]
    expect(tables.length).toBeGreaterThan(0)
    for (const t of tables) {
      const cols = [...t.querySelectorAll('col')].map((c) => parseFloat(c.style.width))
      expect(parseFloat(t.style.width)).toBeCloseTo(
        cols.reduce((a, b) => a + b, 0),
        6,
      )
    }
    act(() => void window.dispatchEvent(new Event('afterprint')))
    expect(document.querySelector('.sheet-print')).toBeNull()
    print.mockRestore()
  })

  test('menus opened near the window edge move back inside it', () => {
    const at = (left: number, top: number, width: number, height: number) => () =>
      ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
      }) as DOMRect
    const anchor = document.createElement('div')
    const menu = anchor.appendChild(document.createElement('div'))
    const { innerWidth: w, innerHeight: h } = window
    // Opened at the pointer, 40px from the bottom-right corner: a 240×300 menu would be clipped.
    menu.getBoundingClientRect = at(w - 40, h - 40, 240, 300)
    keepInViewport(anchor)
    expect(anchor.style.translate).toBe(`${-(240 - 40 + 8)}px ${-(300 - 40 + 8)}px`)
    // Taller than the window: keep the top on screen.
    const tall = document.createElement('div')
    tall.appendChild(document.createElement('div')).getBoundingClientRect = at(10, 100, 200, h + 50)
    keepInViewport(tall)
    expect(tall.style.translate).toBe(`0px ${8 - 100}px`)
    // Room to spare: untouched.
    const fits = document.createElement('div')
    fits.appendChild(document.createElement('div')).getBoundingClientRect = at(100, 100, 200, 200)
    keepInViewport(fits)
    expect(fits.style.translate || '').toBe('')
  })
})

test('mounting does not log React errors', () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  mount(sheetFrom({ Budget: { A1: '=1/0' } }, { rows: 5, cols: 5 }))
  expect(cellText(0, 0)).toBe('#DIV/0!')
  expect(spy).not.toHaveBeenCalled()
  spy.mockRestore()
})

describe('menu clipboard where the browser refuses access', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete (document as { execCommand?: unknown }).execCommand
  })
  const refuse = () => {
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')),
        read: () => Promise.reject(new DOMException('Read permission denied.', 'NotAllowedError')),
      },
    })
  }

  test('Paste from the menu explains the shortcut when reading is refused', async () => {
    refuse()
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 5 }))
    await act(async () => void (await rec.registry.run('edit.paste')))
    expect(rec.notes.some((n) => /to paste\. This browser does not allow/.test(n))).toBe(true)
    expect(rec.txs).toHaveLength(0)
  })

  test('Copy from the menu still copies within the sheet and says how to copy elsewhere', async () => {
    refuse()
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 5 }))
    await act(async () => void (await rec.registry.run('edit.copy')))
    await flush()
    expect(rec.notes.some((n) => n.startsWith('Copied for pasting in this spreadsheet'))).toBe(true)
    key('ArrowRight')
    await act(async () => void (await rec.registry.run('edit.paste')))
    expect(raw('B1')).toBe('x')
  })
})

/** A DOMRect-like box in client coordinates. */
const box = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect
/** jsdom does no layout: give chosen elements a client rectangle (others stay empty). */
function stubRects(rects: (el: Element) => DOMRect | undefined) {
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return rects(this) ?? box(0, 0, 0, 0)
  })
}

describe('popups at the cell', () => {
  afterEach(() => vi.restoreAllMocks())
  const view = { width: 1000, height: 700 }

  test('placePopup opens below and left-aligned, flips above without room, stays in the window', () => {
    const cell = { left: 100, top: 200, right: 180, bottom: 224 }
    // Room below: directly under the cell, at its left edge.
    expect(placePopup(cell, { width: 240, height: 150 }, view)).toEqual({
      left: 100,
      top: 226,
      maxHeight: 700 - 8 - 226,
      above: false,
    })
    // Near the bottom: above the cell.
    const low = { left: 100, top: 640, right: 180, bottom: 664 }
    expect(placePopup(low, { width: 240, height: 150 }, view)).toMatchObject({
      top: 640 - 2 - 150,
      above: true,
    })
    // Near the right edge: shifted left to stay inside the window.
    const right = { left: 900, top: 200, right: 980, bottom: 224 }
    expect(placePopup(right, { width: 240, height: 150 }, view).left).toBe(1000 - 8 - 240)
    // Taller than the room on either side: the larger side, with its height limited.
    const mid = { left: 100, top: 400, right: 180, bottom: 424 }
    const p = placePopup(mid, { width: 240, height: 600 }, view)
    expect(p).toMatchObject({ above: true, maxHeight: 400 - 2 - 8, top: 8 })
    // Scrolled partly past the left edge: kept on screen.
    expect(placePopup({ ...cell, left: -30 }, { width: 240, height: 150 }, view).left).toBe(8)
  })

  test('function suggestions render outside the clipped grid panes, also for a frozen row', () => {
    const file = sheetFrom({ Budget: { A2: '1' } }, { rows: 20, cols: 5 })
    file.tabs[0].frozen = { rows: 1, cols: 0 }
    mount(file)
    let cell = box(60, 100, 100, 24)
    stubRects((el) =>
      el.matches('textarea.sg-editor')
        ? cell
        : el.matches('.sg-editor-popup')
          ? box(0, 0, 260, 180)
          : undefined,
    )
    // Editing A1, in the frozen row.
    type('=SU')
    const list = container.querySelector<HTMLElement>('.sg-completions')!
    expect(list).not.toBeNull()
    expect(list.closest('.sg-viewport, .sg-pane, .sg-scroller')).toBeNull()
    const popup = list.closest<HTMLElement>('.sg-editor-popup')!
    expect(popup.parentElement?.classList.contains('sheet-workbook')).toBe(true)
    expect([popup.style.left, popup.style.top, popup.dataset.placement]).toEqual([
      '60px',
      '126px',
      'below',
    ])
    // Near the bottom-right corner of the window: above the cell, moved left into the window.
    const { innerWidth: w, innerHeight: h } = window
    cell = box(w - 120, h - 40, 100, 24)
    type('=SUM')
    expect(popup.dataset.placement).toBe('above')
    expect(popup.style.top).toBe(h - 40 - 2 - 180 + 'px')
    expect(popup.style.left).toBe(w - 8 - 260 + 'px')

    // Keyboard navigation and the listbox ids still connect the editor and the list.
    type('=SU')
    const ta = editor()
    expect(ta.getAttribute('aria-controls')).toBe('sg-completions')
    expect(ta.getAttribute('aria-activedescendant')).toBe('sg-completions-0')
    key('ArrowDown')
    const selected = container.querySelector('.sg-completions [aria-selected=true]')!
    expect(selected.id).toBe('sg-completions-1')
    expect(ta.getAttribute('aria-activedescendant')).toBe('sg-completions-1')
    expect(document.getElementById('sg-completions')).toBe(list)
    // Clicking an option inserts it.
    const name = selected.querySelector('strong')!.textContent
    act(() => {
      selected.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    })
    expect(editor().value).toBe('=' + name + '(')
    // The argument hint that follows uses the same popup.
    expect(container.querySelector('.sg-editor-popup .sg-arghint')).not.toBeNull()
  })

  function listFile() {
    const file = sheetFrom({ Budget: { A1: 'Status' } }, { rows: 20, cols: 5 })
    const t = file.tabs[0]
    t.validations = [
      {
        id: 'v1',
        range: { r0: t.rows[0], c0: t.cols[1], r1: t.rows[0], c1: t.cols[1] },
        rule: { type: 'list', values: ['Yes', 'No'] },
        strict: true,
      },
    ]
    return file
  }

  test('a dropdown list opens under its cell, left-aligned and at least as wide', () => {
    mount(listFile())
    const id = cellDomId('t0', 0, 1)
    stubRects((el) =>
      el.id === id
        ? box(200, 120, 140, 24)
        : el.matches('[data-cell-button]')
          ? box(320, 123, 18, 18)
          : el.matches('.sg-popover')
            ? box(0, 0, 160, 80)
            : undefined,
    )
    // Opened from the arrow button the active cell shows.
    key('ArrowRight')
    const button = container.querySelector('#' + id + ' [data-cell-button=list]')!
    act(() => {
      button.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    })
    const pop = container.querySelector<HTMLElement>('.sg-popover')!
    expect(pop.querySelector('[role=listbox]')).not.toBeNull()
    expect([pop.style.left, pop.style.top, pop.style.minWidth, pop.dataset.placement]).toEqual([
      '200px',
      '146px',
      '140px',
      'below',
    ])
  })

  test('a dropdown list near the bottom of the window opens above its cell', () => {
    mount(listFile())
    const id = cellDomId('t0', 0, 1)
    const { innerHeight: h } = window
    stubRects((el) =>
      el.id === id
        ? box(200, h - 30, 140, 24)
        : el.matches('.sg-popover')
          ? box(0, 0, 160, 80)
          : undefined,
    )
    key('ArrowRight')
    key('ArrowDown', { altKey: true })
    const pop = container.querySelector<HTMLElement>('.sg-popover')!
    expect(pop.dataset.placement).toBe('above')
    expect([pop.style.left, pop.style.top]).toEqual(['200px', h - 30 - 2 - 80 + 'px'])
  })
})

describe('menu paste chooses between the copy made here and the system clipboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete (document as { execCommand?: unknown }).execCommand
  })

  test('the copy made here is used only while the clipboard is unreadable or still holds its text', () => {
    expect(pastesInternalCopy(null, '1\t2')).toBe(true)
    expect(pastesInternalCopy({ 'text/plain': '1\t2' }, '1\t2')).toBe(true)
    expect(pastesInternalCopy({ 'text/plain': '1\t2\r\n3\r\n' }, '1\t2\n3')).toBe(true)
    expect(pastesInternalCopy({ 'text/plain': 'copied elsewhere' }, '1\t2')).toBe(false)
    expect(pastesInternalCopy({ 'text/html': '<b>x</b>' }, '1\t2')).toBe(false)
    expect(pastesInternalCopy({}, '1\t2')).toBe(false)
    expect(sameClipText('a\r\nb', 'a\nb')).toBe(true)
    expect(sameClipText('a', 'b')).toBe(false)
  })

  /** A readable clipboard: menu Copy writes its text, `system` replaces it as another app would. */
  function clipboardStub() {
    const system: Record<string, string> = {}
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          for (const k of Object.keys(system)) delete system[k]
          system['text/plain'] = t
        },
        read: async () => [
          {
            types: Object.keys(system),
            getType: async (t: string) => ({ text: async () => system[t] }),
          },
        ],
      },
    })
    return system
  }
  async function menu(id: string) {
    await act(async () => void (await rec.registry.run(id)))
  }

  test('pastes what was copied in another app after a copy here', async () => {
    const system = clipboardStub()
    mount(sheetFrom({ Budget: { A1: '1', A2: '=A1*2' } }, { rows: 10, cols: 5 }))
    key('ArrowDown')
    await menu('edit.copy')
    await flush()
    expect(system['text/plain']).toBe('2')
    // Copied elsewhere since: rich HTML when there is some.
    for (const k of Object.keys(system)) delete system[k]
    system['text/plain'] = 'p\tq'
    system['text/html'] = '<table><tr><td>p</td><td>q</td></tr></table>'
    key('ArrowRight')
    await menu('edit.paste')
    expect([raw('B2'), raw('C2')]).toEqual(['p', 'q'])
    // Plain text only.
    for (const k of Object.keys(system)) delete system[k]
    system['text/plain'] = 'plain'
    key('ArrowDown')
    await menu('sheet.paste.values')
    expect(raw('B3')).toBe('plain')
  })

  test('keeps the copy made here (formulas and all) while the clipboard still holds it', async () => {
    const system = clipboardStub()
    mount(sheetFrom({ Budget: { A1: '1', A2: '=A1*2' } }, { rows: 10, cols: 5 }))
    key('ArrowDown', { shiftKey: true })
    await menu('edit.copy')
    await flush()
    // Read back with Windows line endings.
    system['text/plain'] = system['text/plain'].replace(/\n/g, '\r\n') + '\r\n'
    key('ArrowRight')
    await menu('edit.paste')
    expect([raw('B1'), raw('B2')]).toEqual(['1', '=B1*2'])
  })

  test('an empty or non-text clipboard says so instead of pasting the older copy', async () => {
    const system = clipboardStub()
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 5, cols: 5 }))
    await menu('edit.copy')
    await flush()
    for (const k of Object.keys(system)) delete system[k]
    key('ArrowRight')
    await menu('edit.paste')
    expect(raw('B1')).toBeUndefined()
    expect(rec.notes).toContain('The clipboard has nothing that can be pasted into cells.')
  })
})
