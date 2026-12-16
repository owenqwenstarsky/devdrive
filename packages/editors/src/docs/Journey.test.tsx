// @vitest-environment jsdom
// Docs journey through the real DocEditor (in memory): headings and outline, a table, a comment on
// the second of two identical phrases that survives an edit above it, a suggestion accepted, page
// setup undone through the session, and tabs with last-tab protection.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { undoDepth } from '@tiptap/pm/history'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import type { Item, State } from '../../../contracts/src/client'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import { blankDoc } from '../model/defaults'
import { applyOps, type Op } from '../model/ops'
import type { DocFile } from '../model/v2'
import type {
  AnchorAdapter,
  CommentTarget,
  EditorHost,
  EditorSession,
  Transaction,
} from '../session/types'
import { SlotsContext, type PanelSpec, type ShellSlots } from '../shell/slots'
import { trackedAnchors } from './Anchors'
import { DocEditor } from './Editor'
import { deriveOutline } from './Outline'
import { findSuggestions } from './Suggestions'
import { doc, p } from './testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const caps = {
  level: 2,
  view: true,
  comment: true,
  suggest: true,
  edit: true,
  accept: true,
  share: false,
  owner: false,
  copy: true,
  download: true,
  present: true,
}
const item: Item = {
  id: '00000000-0000-4000-8000-00000000d0c1',
  name: 'Notes',
  parent: null,
  kind: 'doc',
  owner: 'u1',
  level: 2,
  head: 1,
  size: 0,
  updated: '2026-12-01',
  trashed: null,
  star: false,
  tags: [],
}
const state: State = {
  me: { handle: 'ann', email: 'ann@example.com', id: 'u1', admin: false },
  items: [],
  instance: { name: 'DevDrive', banner: '', quota: 0, retention: 0 },
  usage: { max: 0, used: 0 },
  cursor: 0,
  next: null,
}
const host: EditorHost = {
  item,
  state,
  go: vi.fn<(url: string) => void>(),
  run: async (fn) => void (await fn()),
  refresh: async () => {},
  share: () => {},
}

const PHRASE = 'the quick fox plan'
function initial(): DocFile {
  const f = blankDoc()
  f.page = { ...f.page, mode: 'pageless' }
  f.tabs = [
    {
      id: 'tab1',
      title: 'Notes',
      doc: doc(
        p('Meeting notes', 'b1'),
        p('Agenda', 'b2'),
        p(`First we discussed ${PHRASE}.`, 'b3'),
        p('Budget', 'b4'),
        p(`Then ${PHRASE} was revised.`, 'b5'),
        p('Decisions', 'b6'),
      ),
    },
  ]
  return f
}

type Harness = {
  registry: CommandRegistry
  model: () => DocFile
  applied: Transaction[]
  anchors: () => AnchorAdapter | null
  undo: () => void
}

/** A session over in-memory JSON with undo of operation transactions. */
function Host({ registry, out }: { registry: CommandRegistry; out: Harness }) {
  const [model, setModel] = useState(initial)
  const [stack, setStack] = useState<{ undo: Op[][] }>({ undo: [] })
  out.model = () => model
  const session: EditorSession<DocFile> = {
    model,
    apply: (tx) => {
      out.applied.push(tx)
      setModel((m) => {
        const r = applyOps(m, tx.ops)
        if (tx.history !== false) setStack((s) => ({ undo: [...s.undo, r.inverse] }))
        return r.root
      })
    },
    undo: () => {
      out.undo()
      const last = stack.undo[stack.undo.length - 1]
      if (!last) return undefined
      setModel((m) => applyOps(m, last).root)
      setStack((s) => ({ undo: s.undo.slice(0, -1) }))
      return { tab: 'tab1' }
    },
    redo: () => undefined,
    canUndo: stack.undo.length > 0,
    canRedo: false,
    caps,
    readOnly: false,
    save: { kind: 'idle' },
    sessionId: 's1',
    onRemote: () => () => {},
  }
  return <DocEditor host={host} session={session} setAnchors={(a) => (adapter = a)} />
}
let adapter: AnchorAdapter | null = null

const panels = new Map<string, PanelSpec>()
const slots: ShellSlots = {
  setStatus: () => {},
  registerPanel: (panel) => {
    panels.set(panel.id, panel)
    return () => panels.delete(panel.id)
  },
  openPanel: () => {},
  activePanel: null,
  setFind: () => {},
  openFind: () => {},
  notify: () => {},
}

let root: Root
let container: HTMLDivElement
let h: Harness
let undoSpy: ReturnType<typeof vi.fn<() => void>>

beforeEach(async () => {
  // jsdom has no layout: give ranges empty rectangles.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  container = document.createElement('div')
  container.setAttribute('data-editor-root', '')
  document.body.appendChild(container)
  const registry = new CommandRegistry()
  undoSpy = vi.fn<() => void>()
  h = { registry, model: () => initial(), applied: [], anchors: () => adapter, undo: undoSpy }
  vi.mocked(host.go).mockClear()
  root = createRoot(container)
  await act(async () => {
    root.render(
      <RegistryContext.Provider value={registry}>
        <SlotsContext.Provider value={slots}>
          <Host registry={registry} out={h} />
        </SlotsContext.Provider>
      </RegistryContext.Provider>,
    )
  })
  await act(async () => new Promise((r) => setTimeout(r, 20)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  adapter = null
})

const editorOf = () =>
  (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor
function occurrences(e: Editor, text: string) {
  const found: number[] = []
  e.state.doc.descendants((n, pos) => {
    if (!n.isText) return
    for (let i = n.text!.indexOf(text); i >= 0; i = n.text!.indexOf(text, i + 1)) found.push(pos + i)
  })
  return found
}
function selectText(e: Editor, text: string, nth = 0) {
  const from = occurrences(e, text)[nth]
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, from + text.length)))
}
const run = (id: string, arg?: string) => act(async () => void (await h.registry.run(id, arg)))
const tick = () => act(async () => new Promise((r) => setTimeout(r, 0)))

describe('Docs journey', () => {
  it('headings, outline, table, comment anchoring, suggestions, page setup undo and tabs', async () => {
    const e = editorOf()
    expect(e).toBeTruthy()

    // Three lines become headings; the outline follows and the session gets the text.
    for (const [text, style] of [
      ['Agenda', 'h1'],
      ['Budget', 'h2'],
      ['Decisions', 'h2'],
    ] as const) {
      selectText(e, text)
      await run('format.style.' + style)
    }
    const outline = deriveOutline(e.state.doc)
    expect(outline.map((x) => x.text)).toEqual(['Agenda'])
    expect(outline[0].children.map((x) => x.text)).toEqual(['Budget', 'Decisions'])
    const textTx = h.applied.filter((t) => t.history === false)
    expect(textTx.length).toBeGreaterThan(0)
    expect(textTx.at(-1)!.ops[0]).toMatchObject({ t: 'set', p: ['tabs', 'tab1', 'doc'] })
    expect(h.model().tabs[0].doc.content?.filter((n) => n.type === 'heading').length).toBe(3)
    // Block IDs survive the style change.
    expect(h.model().tabs[0].doc.content?.[1].attrs?.id).toBe('b2')

    // Insert a table through the command (3x2 argument skips the dialog).
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    await run('insert.table', '3x2')
    expect(h.model().tabs[0].doc.content?.some((n) => n.type === 'table')).toBe(true)

    // Comment on the second identical phrase, then edit above it.
    selectText(e, PHRASE, 1)
    const target = adapter!.capture() as Extract<CommentTarget, { kind: 'doc' }>
    expect(target).toMatchObject({ kind: 'doc', tab: 'tab1', quote: PHRASE, from: { block: 'b5' } })
    await act(async () => adapter!.highlight!([{ id: 'th1', target, active: true }]))
    await act(async () => {
      e.commands.insertContentAt(1, `Also ${PHRASE} again. `)
    })
    const tracked = trackedAnchors(e.state)[0]
    expect(e.state.doc.textBetween(tracked.from, tracked.to)).toBe(PHRASE)
    expect(tracked.from).toBe(occurrences(e, PHRASE)[2])
    expect(adapter!.resolve(target).placed).toBe(true)
    await act(async () => adapter!.reveal(target))
    expect(e.state.selection.from).toBe(occurrences(e, PHRASE)[2])

    // Suggest an insertion and accept it.
    await run('tools.suggest')
    await act(async () => {
      e.commands.insertContentAt(e.state.doc.child(0).nodeSize - 1, ' (draft)')
    })
    expect(findSuggestions(e.state.doc).length).toBe(1)
    await run('tools.acceptAll')
    expect(findSuggestions(e.state.doc).length).toBe(0)
    expect(e.state.doc.child(0).textContent).toContain('(draft)')
    await run('tools.suggest')

    // Page setup goes through the session; undo from outside the text reverts it.
    await run('view.paged')
    expect(h.model().page.mode).toBe('paged')
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    await run('edit.undo')
    expect(undoSpy).toHaveBeenCalled()
    expect(h.model().page.mode).toBe('pageless')
    expect(e.state.doc.child(0).textContent).toContain('(draft)')

    // Tabs: add one, then the last remaining tab cannot be deleted.
    await run('insert.tab')
    await tick()
    expect(h.model().tabs.length).toBe(2)
    const added = h.model().tabs[1]
    expect(added.title).toBe('Tab 2')
    expect(editorOf().state.doc.textContent).toBe('')
    // Back to the first tab: its text (and highlights) come back.
    const first = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (b) => b.textContent === 'Notes',
    )!
    await act(async () => first.click())
    await act(async () => new Promise((r) => setTimeout(r, 40)))
    expect(editorOf().state.doc.textContent).toContain('Meeting notes (draft)')
    expect(trackedAnchors(editorOf().state)[0]?.lost).toBe(false)
    // The tab's text undo history was kept across the switch.
    expect(undoDepth(editorOf().state)).toBeGreaterThan(0)
    // The tab menu is a fixed popover placed under its tab, not an absolute popup that the
    // horizontally scrolling tab strip would clip in a browser.
    const options = container.querySelector<HTMLButtonElement>('[aria-label="Options for Notes"]')!
    await act(async () => options.click())
    const popup = container.querySelector<HTMLElement>('.doc-tab-popup')!
    expect(popup.classList.contains('doc-popover')).toBe(true)
    expect(popup.style.top).toMatch(/px$/)
    expect(popup.style.left).toMatch(/px$/)
    await act(async () => options.click())
    expect(container.querySelector('.doc-tab-popup')).toBeNull()
    // Deleting the only tab is refused by the operations helper (covered in PageSetup.test.ts).
  })
})

/** Insert `text` with a link to `href` at the end of the first paragraph. */
function addLink(e: Editor, text: string, href: string) {
  const at = e.state.doc.child(0).nodeSize - 1
  e.view.dispatch(e.state.tr.insert(at, e.schema.text(text, [e.schema.marks.link.create({ href })])))
  return at
}
const caretIn = (e: Editor, pos: number) =>
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, pos)))

describe('Docs links', () => {
  it('navigates DevDrive links in the app and confirms external links in a neutral prompt', async () => {
    const e = editorOf()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await act(async () => void addLink(e, ' Spec', '/files/abc'))
    const internal = container.querySelector<HTMLAnchorElement>('.doc-prose a[href="/files/abc"]')!
    // A plain click while editing does not follow the link.
    await act(
      async () =>
        void internal.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    )
    expect(host.go).not.toHaveBeenCalled()
    // Ctrl/Cmd+click navigates in the app through the host: no reload, no new window.
    await act(
      async () =>
        void internal.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }),
        ),
    )
    expect(host.go).toHaveBeenLastCalledWith('/files/abc')
    // The popover's open button does the same.
    const at = occurrences(e, 'Spec')[0]
    await act(async () => caretIn(e, at + 2))
    const openButton = container.querySelector<HTMLButtonElement>('[aria-label="Open link"]')!
    await act(async () => openButton.click())
    expect(host.go).toHaveBeenCalledTimes(2)
    expect(container.querySelector('.doc-link-confirm')).toBeNull()

    // External: Mod+click asks first, in a labelled group (not an alert) with focus on Open.
    await act(async () => void addLink(e, ' Site', 'https://example.org/page'))
    const site = occurrences(e, 'Site')[0]
    await act(async () => caretIn(e, site + 2))
    const external = container.querySelector<HTMLAnchorElement>(
      '.doc-prose a[href="https://example.org/page"]',
    )!
    await act(
      async () =>
        void external.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }),
        ),
    )
    const prompt = container.querySelector<HTMLElement>('.doc-link-confirm')!
    expect(prompt.getAttribute('role')).toBe('group')
    expect(container.querySelector('.doc-link-view [role="alert"]')).toBeNull()
    expect(document.getElementById(prompt.getAttribute('aria-labelledby')!)?.textContent).toBe(
      'Open example.org? This link leaves DevDrive.',
    )
    expect(document.activeElement?.textContent).toBe('Open')
    await act(async () => (document.activeElement as HTMLButtonElement).click())
    expect(open).toHaveBeenCalledWith('https://example.org/page', '_blank', 'noopener,noreferrer')
    expect(host.go).toHaveBeenCalledTimes(2)
    expect(container.querySelector('.doc-link-confirm')).toBeNull()
    open.mockRestore()
  })
})

describe('Docs floating controls', () => {
  it('follow the scroll area: hidden while the anchor is out of view, never over the toolbar', async () => {
    const e = editorOf()
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    await run('insert.table', '3x2')
    const cellPos = (() => {
      let found = -1
      e.state.doc.descendants((n, pos) => {
        if (found < 0 && n.type.name === 'tableCell') found = pos + 2
      })
      return found
    })()
    await act(async () => caretIn(e, cellPos))
    // Stubbed layout: the scroll area starts at y=120 under the shell's toolbar.
    let table = new DOMRect(100, 300, 600, 120)
    let cell = new DOMRect(100, 300, 200, 40)
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('doc-scroll')) return new DOMRect(0, 120, 1000, 600)
      if (this.tagName === 'TABLE') return table
      if (this.tagName === 'TD' || this.tagName === 'TH') return cell
      return new DOMRect()
    })
    const scroller = container.querySelector<HTMLElement>('.doc-scroll')!
    const scroll = () => act(async () => void scroller.dispatchEvent(new Event('scroll')))
    const top = (sel: string) => container.querySelector<HTMLElement>(sel)?.style.top
    try {
      await scroll()
      // In view: the bar and column handle sit above the table, the row handle beside the cell.
      expect(top('.doc-table-bar')).toBe('266px')
      expect(top('.doc-table-handle.is-col')).toBe('274px')
      expect(top('.doc-table-handle.is-row')).toBe('308px')

      // Scrolled so the table's top is under the toolbar but the cell is still visible: the bar
      // and column handle stay inside the scroll area.
      table = new DOMRect(100, 100, 600, 120)
      cell = new DOMRect(100, 140, 200, 40)
      await scroll()
      expect(top('.doc-table-bar')).toBe('124px')
      expect(top('.doc-table-handle.is-col')).toBe('132px')
      expect(top('.doc-table-handle.is-row')).toBe('148px')

      // Scrolled further: the cell is out of view and the controls hide.
      table = new DOMRect(100, -20, 600, 120)
      cell = new DOMRect(100, 20, 200, 40)
      await scroll()
      expect(container.querySelector('.doc-table-bar')).toBeNull()
      expect(container.querySelector('.doc-table-handle')).toBeNull()

      // Back in view.
      table = new DOMRect(100, 300, 600, 120)
      cell = new DOMRect(100, 300, 200, 40)
      await scroll()
      expect(top('.doc-table-bar')).toBe('266px')
    } finally {
      spy.mockRestore()
    }
  })

  it('hides the format bar while the selection is scrolled out of view', async () => {
    const e = editorOf()
    let sel = new DOMRect(200, 400, 80, 20)
    const rangeRects = Range.prototype.getClientRects
    const rangeBox = Range.prototype.getBoundingClientRect
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList
    Range.prototype.getBoundingClientRect = () => sel
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this.classList.contains('doc-scroll') ? new DOMRect(0, 120, 1000, 600) : sel
    })
    const scroller = container.querySelector<HTMLElement>('.doc-scroll')!
    const scroll = () => act(async () => void scroller.dispatchEvent(new Event('scroll')))
    try {
      await act(async () => {
        e.view.focus()
        selectText(e, 'Agenda')
      })
      await scroll()
      const bar = () => container.querySelector<HTMLElement>('.doc-format-bar')
      expect(bar()?.style.top).toBe('356px')
      // Near the top of the scroll area: below the selection instead of over the toolbar.
      sel = new DOMRect(200, 130, 80, 20)
      await scroll()
      expect(bar()?.style.top).toBe('158px')
      // Out of view (under the toolbar): hidden.
      sel = new DOMRect(200, 60, 80, 20)
      await scroll()
      expect(bar()).toBeNull()
    } finally {
      spy.mockRestore()
      Range.prototype.getClientRects = rangeRects
      Range.prototype.getBoundingClientRect = rangeBox
    }
  })

  it('hides the image toolbar while the image is out of view and keeps it under the toolbar', async () => {
    const e = editorOf()
    await act(async () => {
      e.view.dispatch(
        e.state.tr.insert(0, e.schema.nodes.image.create({ src: 'https://example.com/a.png' })),
      )
      e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, 0)))
    })
    let img = new DOMRect(100, 400, 300, 200)
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('doc-scroll')) return new DOMRect(0, 120, 1000, 600)
      return this.tagName === 'IMG' ? img : new DOMRect()
    })
    const scroller = container.querySelector<HTMLElement>('.doc-scroll')!
    const scroll = () => act(async () => void scroller.dispatchEvent(new Event('scroll')))
    const bar = () => container.querySelector<HTMLElement>('.doc-image-bar')
    try {
      await scroll()
      expect(bar()?.style.top).toBe('356px')
      // Top of the image under the toolbar, the rest visible: the bar stays in the scroll area.
      img = new DOMRect(100, 60, 300, 200)
      await scroll()
      expect(bar()?.style.top).toBe('124px')
      // Entirely above the scroll area: hidden.
      img = new DOMRect(100, -150, 300, 200)
      await scroll()
      expect(bar()).toBeNull()
    } finally {
      spy.mockRestore()
    }
  })
})
