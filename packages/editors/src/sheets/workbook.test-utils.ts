// Shared harness for Workbook DOM tests: renders the Workbook against an in-memory session (ops applied
// with model/ops, an undo/redo stack that returns the recorded locations), a real command registry and
// recording shell slots. Written without JSX so coverage excludes it (`*.test-utils.ts`).
import { act, createElement, useReducer } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, vi } from 'vitest'
import type { Item, State } from '../../../contracts/src/client'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import { applyOps, type Op } from '../model/ops'
import type { RangeRef, SheetFile, SheetTab } from '../model/v2'
import type { AnchorAdapter, EditorHost, EditorSession, Transaction } from '../session/types'
import { SlotsContext, type FindAdapter, type PanelSpec, type ShellSlots } from '../shell/slots'
import { parseRange, toRangeRef } from './addresses'
import { keyOf } from './calc/testkit'
import { cellDomId } from './Grid'
import { Workbook } from './Workbook'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export const me = { id: 'u1', handle: 'ann', email: 'ann@example.com', admin: false }
export const item: Item = {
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
export const host: EditorHost = {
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
export const caps = (edit: boolean, owner = true) => ({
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

export type Recorder = {
  model: () => SheetFile
  txs: Transaction[]
  notes: string[]
  /** Actions offered with notifications, by message. */
  noteActions: Map<string, { label: string; run: () => void }>
  panels: Map<string, PanelSpec>
  opened: (string | null)[]
  status: Map<string, unknown>
  find: FindAdapter | null
  anchors: AnchorAdapter | null
  registry: CommandRegistry
}

export type MountOptions = { readOnly?: boolean; owner?: boolean; readOnlyReason?: string }

/**
 * Registers per-test DOM setup/teardown and returns helpers bound to the current mount. Call at the top
 * level of a test file.
 */
export function setupWorkbook() {
  let container!: HTMLDivElement
  let root!: Root
  let rec!: Recorder

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function mount(initial: SheetFile, opts: MountOptions = {}) {
    const registry = new CommandRegistry()
    if (opts.readOnly) registry.can = (r) => r === 'view' || r === 'comment'
    const store = {
      model: initial,
      undo: [] as { inverse: Op[]; tx: Transaction }[],
      redo: [] as { inverse: Op[]; tx: Transaction }[],
    }
    rec = {
      model: () => store.model,
      txs: [],
      notes: [],
      noteActions: new Map(),
      panels: new Map(),
      opened: [],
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
      openPanel: (id) => void rec.opened.push(id),
      activePanel: null,
      setFind: (f) => void (rec.find = f),
      openFind: () => {},
      notify: (m, action) => {
        rec.notes.push(m)
        if (action) rec.noteActions.set(m, action)
      },
    }
    let force: () => void = () => {}

    function Harness() {
      const [, bump] = useReducer((x: number) => x + 1, 0)
      force = bump
      const session: EditorSession<SheetFile> = {
        model: store.model,
        apply: (tx) => {
          rec.txs.push(tx)
          const r = applyOps(store.model, tx.ops)
          store.model = r.root
          store.undo.push({ inverse: r.inverse, tx })
          store.redo = []
          force()
        },
        undo: () => {
          const u = store.undo.pop()
          if (!u) return undefined
          const r = applyOps(store.model, u.inverse)
          store.model = r.root
          store.redo.push({ inverse: r.inverse, tx: u.tx })
          force()
          return u.tx.before
        },
        redo: () => {
          const u = store.redo.pop()
          if (!u) return undefined
          const r = applyOps(store.model, u.inverse)
          store.model = r.root
          store.undo.push({ inverse: r.inverse, tx: u.tx })
          force()
          return u.tx.after
        },
        canUndo: store.undo.length > 0,
        canRedo: store.redo.length > 0,
        caps: caps(!opts.readOnly, opts.owner ?? true),
        readOnly: !!opts.readOnly,
        readOnlyReason: opts.readOnly ? (opts.readOnlyReason ?? 'View only') : undefined,
        save: { kind: 'idle' },
        sessionId: 's1',
        onRemote: () => () => {},
      }
      return createElement(
        RegistryContext.Provider,
        { value: registry },
        createElement(
          SlotsContext.Provider,
          { value: slots },
          createElement(
            'div',
            { className: 'editor-root', 'data-kind': 'sheet', 'data-editor-root': true },
            createElement(Workbook, {
              host,
              session,
              setAnchors: (a: AnchorAdapter | null) => void (rec.anchors = a),
            }),
          ),
        ),
      )
    }
    act(() => root.render(createElement(Harness)))
    return rec
  }

  const editor = () => container.querySelector<HTMLTextAreaElement>('textarea.sg-editor')!
  const bar = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Cell contents"]')!
  const nameBox = () => container.querySelector<HTMLInputElement>('.sg-namebox input')!
  const tabOf = (tab: number | string = 0) =>
    typeof tab === 'number' ? rec.model().tabs[tab] : rec.model().tabs.find((t) => t.id === tab)!
  const cellOf = (a1: string, tab: number | string = 0) => {
    const t = tabOf(tab)
    return t.cells[keyOf(t, a1)]
  }
  const raw = (a1: string, tab: number | string = 0) => cellOf(a1, tab)?.v
  const cellEl = (r: number, c: number, tab: number | string = 0) =>
    container.querySelector<HTMLElement>('#' + cellDomId(tabOf(tab).id, r, c))
  const cellText = (r: number, c: number, tab: number | string = 0) =>
    cellEl(r, c, tab)?.textContent ?? ''
  const active = () => container.querySelector('[role=gridcell].active')?.id ?? null
  const selected = () =>
    [...container.querySelectorAll('[role=gridcell][aria-selected=true]')].map((e) => e.id).sort()

  /** Runs pending animation frames, timers and effects (fake timers when enabled, a short wait otherwise). */
  async function flush() {
    if (vi.isFakeTimers()) {
      act(() => void vi.advanceTimersByTime(200))
      await act(async () => {})
      return
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
  }
  function key(k: string, init: KeyboardEventInit = {}, target: Element = editor()) {
    let ev!: KeyboardEvent
    // Browsers report programmatic caret moves with selectionchange, which React's onSelect tracks;
    // jsdom does not, so a keydown would otherwise report a stale caret.
    act(() => void document.dispatchEvent(new Event('selectionchange')))
    act(() => {
      ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(ev)
    })
    return ev
  }
  function input(target: HTMLTextAreaElement, text: string, caret = text.length, caretEnd = caret) {
    act(() => {
      target.focus()
      target.value = text
      target.setSelectionRange(caret, caretEnd)
      target.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const type = (text: string, caret?: number) => input(editor(), text, caret)
  async function run(id: string, arg?: string) {
    let ok: boolean | undefined
    await act(async () => void (ok = await rec.registry.run(id, arg)))
    return ok
  }

  return {
    mount,
    get rec() {
      return rec
    },
    get container() {
      return container
    },
    editor,
    bar,
    nameBox,
    tabOf,
    cellOf,
    raw,
    cellEl,
    cellText,
    active,
    selected,
    flush,
    key,
    input,
    type,
    run,
  }
}

/** Stable range reference for an A1 range on `tab` ("B2" or "A1:C3"). */
export function refOf(tab: SheetTab, a1: string): RangeRef {
  const p = parseRange(a1, { rows: tab.rows.length, cols: tab.cols.length })
  if (!p) throw new Error('Bad range ' + a1)
  return toRangeRef(tab, p.rect)
}

/** A DOMRect-like box in client coordinates. */
export const box = (left: number, top: number, width: number, height: number) =>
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
export function stubRects(rects: (el: Element) => DOMRect | undefined) {
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return rects(this) ?? box(0, 0, 0, 0)
  })
}

/** Grid geometry at zoom 1 with fewer than 100 rows: 46px row headers, 24px column headers. */
export const HEAD_W = 46
export const HEAD_H = 24
/** Client point at the centre of cell (r, c) (default 24px rows and 100px columns, no scroll). */
export const at = (r: number, c: number, headW = HEAD_W) => ({
  clientX: headW + c * 100 + 50,
  clientY: HEAD_H + r * 24 + 12,
})

/** Dispatches a pointer event on `target` (the grid scroller by default). */
export function pointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: PointerEventInit = {},
) {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, ...init }),
    )
  })
}
export function dblclick(target: Element, init: MouseEventInit = {}) {
  act(() => {
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, ...init }))
  })
}

/** Dispatches a copy/cut/paste event whose clipboardData reads from and writes to `data`. */
export function clipEvent(
  target: Element,
  type: 'copy' | 'cut' | 'paste',
  data: Record<string, string> = {},
) {
  const ev = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'clipboardData', {
    value: {
      setData: (m: string, d: string) => void (data[m] = d),
      getData: (m: string) => data[m] ?? '',
    },
  })
  act(() => void target.dispatchEvent(ev))
  return { ev, data }
}
