// Helpers for the Docs command tests: a real headless editor plus a fake command context.
// Not a test file and excluded from coverage.
import { vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import type { Command } from '../commands/registry'
import { blankDoc } from '../model/defaults'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import { docCommands, type DocCommandContext } from './commands'
import { makeEditor } from './testing'

export function fakeContext(editor: Editor, over: Partial<DocCommandContext> = {}): DocCommandContext {
  const model: DocFile = blankDoc()
  model.tabs = [{ id: 'tab1', title: 'Tab 1', doc: editor.getJSON() as RichNode }]
  return {
    editor,
    model,
    tab: 'tab1',
    editable: true,
    canEdit: true,
    canAccept: true,
    forced: false,
    suggesting: false,
    setSuggesting: vi.fn(),
    decideAll: vi.fn(),
    apply: vi.fn(),
    open: vi.fn(),
    openPanel: vi.fn(),
    ruler: false,
    setRuler: vi.fn(),
    painting: false,
    startPaint: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: () => true,
    canRedo: () => false,
    tabs: { add: vi.fn(), duplicate: vi.fn(), remove: vi.fn(), move: vi.fn() },
    print: vi.fn(),
    insertComment: vi.fn(),
    ...over,
  }
}

/** A real editor over `content` and its commands with a fake context. */
export function setup(content: RichNode, over: Partial<DocCommandContext> = {}) {
  const editor = makeEditor(content)
  const ctx = fakeContext(editor, over)
  const list = docCommands(ctx)
  const cmd = (id: string): Command => {
    const c = list.find((x) => x.id === id)
    if (!c) throw new Error('no command ' + id)
    return c
  }
  return { editor, ctx, list, cmd }
}

export function select(e: Editor, from: number, to = from) {
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to)))
}
export function selectNode(e: Editor, pos: number) {
  e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, pos)))
}
export function selectCells(e: Editor, anchor: number, head: number) {
  e.view.dispatch(e.state.tr.setSelection(CellSelection.create(e.state.doc, anchor, head)))
}

/** Positions of the cells of the first table (cell node positions, row by row). */
export function cellPositions(e: Editor): number[] {
  const out: number[] = []
  e.state.doc.descendants((n, pos) => {
    if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') out.push(pos)
    return true
  })
  return out
}

/** Position of the start of `text` (first occurrence). */
export function posOf(e: Editor, text: string): number {
  let found = -1
  e.state.doc.descendants((n, pos) => {
    if (found >= 0 || !n.isText) return found < 0
    const i = n.text!.indexOf(text)
    if (i >= 0) found = pos + i
    return false
  })
  if (found < 0) throw new Error('not found: ' + text)
  return found
}

/** Select the first occurrence of `text`. */
export function selectText(e: Editor, text: string) {
  const from = posOf(e, text)
  select(e, from, from + text.length)
}

/** Mark names on the text node containing `text`. */
export function marksOn(e: Editor, text: string) {
  const at = posOf(e, text)
  const $p = e.state.doc.resolve(at + 1)
  return $p.marks().map((m) => ({ type: m.type.name, attrs: m.attrs }))
}

export const img = (attrs: Record<string, unknown> = {}): RichNode => ({
  type: 'image',
  attrs: { src: 'https://example.com/a.png', ...attrs },
})

export const table = (rows: string[][], header = false): RichNode => ({
  type: 'table',
  content: rows.map((r, i) => ({
    type: 'tableRow',
    content: r.map((text) => ({
      type: header && i === 0 ? 'tableHeader' : 'tableCell',
      content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : undefined }],
    })),
  })),
})
