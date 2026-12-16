// @vitest-environment jsdom
// Docs journey through the real DocEditor (in memory): headings and outline, a table, a comment on
// the second of two identical phrases that survives an edit above it, a suggestion accepted, page
// setup undone through the session, and tabs with last-tab protection.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { undoDepth } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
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
  go: () => {},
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
