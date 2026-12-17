// @vitest-environment jsdom
// Clipboard behaviour beyond the basics: copy/cut fragments, plain-text paste, image files and drops,
// fragments from Sheets (cells, charts), sanitizer notes, foreign HTML normalization edge cases and
// stripping suggestions from pasted slices.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { TextSelection } from '@tiptap/pm/state'
import { FRAGMENT_MIME, serializeFragment, type Fragment as DevFragment } from '../interop/fragments'
import type { RichNode } from '../model/richtext'
import { parseMarkdown } from './Markdown'
import {
  DocPaste,
  fragmentNodes,
  looksLikeMarkdown,
  normalizeForeignHtml,
  pasteKey,
  stripSliceSuggestions,
  type PasteOptions,
} from './Paste'
import { doc, docSchema, makeEditor, p } from './testing'

// jsdom has no ClipboardEvent (ProseMirror's pasteText creates one).
;(globalThis as { ClipboardEvent?: unknown }).ClipboardEvent ??= class extends Event {
  clipboardData = null
}

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) {
    const e = editors.pop()!
    if (!e.isDestroyed) e.destroy()
  }
  vi.unstubAllGlobals()
})

function setup(extra: Partial<PasteOptions> = {}, content: RichNode = doc(p('Hello world', 'a'))) {
  const notify = vi.fn<PasteOptions['notify']>()
  const images = vi.fn<PasteOptions['images']>()
  let editor: Editor | null = null
  editor = makeEditor(content, [
    DocPaste.configure({
      item: 'file-1',
      name: 'Notes',
      notify,
      images,
      markdown: (text) => parseMarkdown(editor!, text),
      ...extra,
    }),
  ])
  editors.push(editor)
  editor.commands.setTextSelection(12)
  return { editor, notify, images }
}

type Data = Record<string, string>
function clipboard(data: Data, files: File[] = []) {
  const store: Data = { ...data }
  return {
    getData: (type: string) => store[type] ?? '',
    setData: (type: string, value: string) => void (store[type] = value),
    clearData: () => {
      for (const k of Object.keys(store)) delete store[k]
    },
    files,
    types: Object.keys(store),
    store,
  }
}
function fire(editor: Editor, type: 'paste' | 'copy' | 'cut', data: ReturnType<typeof clipboard>) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: data })
  editor.view.dom.dispatchEvent(event)
  return event
}
const paste = (editor: Editor, data: Data, files: File[] = []) =>
  fire(editor, 'paste', clipboard(data, files))
const plugin = (editor: Editor) => pasteKey.get(editor.state)!
type Props = {
  handlePaste: (view: EditorView, event: ClipboardEvent, slice: Slice) => boolean
  handleDrop: (view: EditorView, event: DragEvent, slice: Slice, moved: boolean) => boolean
}
const props = (editor: Editor) => plugin(editor).props as unknown as Props
const png = () => new File(['x'], 'a.png', { type: 'image/png' })

describe('copy and cut', () => {
  it('adds a DevDrive fragment next to ProseMirror’s HTML on copy and cut', () => {
    const { editor } = setup()
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 6)))
    const data = clipboard({})
    const event = fire(editor, 'copy', data)
    expect(event.defaultPrevented).toBe(true)
    expect(data.store['text/html']).toContain('Hello')
    const fragment = JSON.parse(data.store[FRAGMENT_MIME]) as DevFragment
    expect(fragment.source).toEqual({ item: 'file-1', kind: 'doc', name: 'Notes' })
    expect(JSON.stringify(fragment.doc)).toContain('Hello')

    const cutData = clipboard({})
    fire(editor, 'cut', cutData)
    expect(cutData.store[FRAGMENT_MIME]).toBeDefined()
    expect(editor.state.doc.textContent).toBe(' world')
  })

  it('adds nothing for an empty selection and stops listening when destroyed', () => {
    const { editor } = setup()
    editor.commands.setTextSelection(3)
    const data = clipboard({})
    fire(editor, 'copy', data)
    expect(data.store[FRAGMENT_MIME]).toBeUndefined()
    const dom = editor.view.dom
    const remove = vi.spyOn(dom, 'removeEventListener')
    editor.destroy()
    // The capture-phase listeners that record the selection are removed.
    expect(remove).toHaveBeenCalledWith('copy', expect.any(Function), true)
    expect(remove).toHaveBeenCalledWith('cut', expect.any(Function), true)
  })
})

describe('pasting', () => {
  it('uploads pasted image files when there is no HTML', () => {
    const { editor, images } = setup()
    const file = png()
    paste(editor, {}, [file, new File(['t'], 'a.txt', { type: 'text/plain' })])
    expect(images).toHaveBeenCalledWith([file])
    expect(editor.state.doc.textContent).toBe('Hello world')
  })

  it('pastes HTML normally even when the clipboard also carries image files', () => {
    const { editor, images } = setup()
    paste(editor, { 'text/html': '<p>!</p>', 'text/plain': '!' }, [png()])
    expect(images).not.toHaveBeenCalled()
    expect(editor.state.doc.textContent).toContain('!')
  })

  it('Mod+Shift+V pastes plain text and says so when formatting was dropped', () => {
    const { editor, notify } = setup()
    const key = (init: KeyboardEventInit) =>
      editor.view.dom.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
      )
    key({ key: 'V', metaKey: true, shiftKey: true })
    paste(editor, { 'text/html': '<p><strong>Bold</strong></p>', 'text/plain': 'Bold' })
    expect(notify).toHaveBeenCalledWith('Pasted without formatting')
    // A Markdown-looking text with plain paste is not formatted either.
    key({ key: 'v', ctrlKey: true, shiftKey: true })
    paste(editor, { 'text/plain': '# Title\n\n- a' })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(editor.getJSON().content!.some((n) => n.type === 'heading')).toBe(false)
    // An ordinary key resets plain mode.
    key({ key: 'a' })
    notify.mockClear()
    paste(editor, { 'text/plain': '# Title\n\n- a' })
    expect(notify).toHaveBeenCalledWith('Formatted pasted Markdown', expect.anything())
  })

  it('reports what the sanitizer removed from foreign HTML', () => {
    const { editor, notify } = setup()
    paste(editor, { 'text/html': '<p onclick="x()">Hi<script>bad()</script></p>', 'text/plain': 'Hi' })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toContain('Removed event handlers')
    expect(editor.state.doc.textContent).toContain('Hi')
  })

  it('trusts ProseMirror clipboard HTML as is', () => {
    const { editor, notify } = setup()
    paste(editor, {
      'text/html': '<p data-pm-slice="1 1 []"><span style="font-family: Weird">styled</span></p>',
      'text/plain': 'styled',
    })
    expect(notify).not.toHaveBeenCalled()
    expect(editor.state.doc.textContent).toContain('styled')
  })

  it('uses ProseMirror’s own path for fragments copied from the same file', () => {
    const { editor, notify } = setup()
    const fragment = serializeFragment({
      v: 1,
      source: { item: 'file-1', kind: 'doc' },
      doc: [p('from fragment')],
    })
    paste(editor, { [FRAGMENT_MIME]: fragment, 'text/plain': ' plain' })
    expect(editor.state.doc.textContent).toBe('Hello world plain')
    expect(notify).not.toHaveBeenCalled()
  })

  it('pastes cells from Sheets as a table and charts as a snapshot', () => {
    const { editor, notify } = setup()
    paste(editor, {
      [FRAGMENT_MIME]: serializeFragment({
        v: 1,
        source: { item: 'sheet-1', kind: 'sheet', name: 'Budget' },
        cells: {
          rows: [
            [{ display: 'A' }, { display: 'B' }],
            [{ display: '1' }, { display: '2' }],
          ],
        },
      }),
    })
    expect(notify).toHaveBeenLastCalledWith('Pasted cells as a table from Budget')
    expect(editor.getJSON().content!.some((n) => n.type === 'table')).toBe(true)

    const chart: DevFragment = {
      v: 1,
      source: { item: 'sheet-1', kind: 'sheet' },
      chart: {
        spec: {
          id: 'c1',
          type: 'bar',
          source: {
            range: { r0: 'r1', c0: 'c1', r1: 'r2', c1: 'c2' },
            headers: true,
            series: 'columns',
          },
          title: 'Sales',
          colors: [],
          legend: 'none',
          position: { row: 'r1', col: 'c1', dx: 0, dy: 0, w: 100, h: 100 },
        },
        data: { labels: ['Q1'], series: [{ name: 'S', values: [3] }] },
      },
    }
    paste(editor, { [FRAGMENT_MIME]: serializeFragment(chart) })
    expect(notify).toHaveBeenLastCalledWith('Pasted chart snapshot')
    expect(editor.state.doc.textContent).toContain('Sales')
  })

  it('pastes inline-only fragments into the current paragraph and keeps leading headings as blocks', () => {
    const { editor, notify } = setup()
    paste(editor, {
      [FRAGMENT_MIME]: serializeFragment({
        v: 1,
        source: { item: 'x', kind: 'doc' },
        doc: [{ type: 'text', text: '!!' }],
      }),
    })
    expect(notify).toHaveBeenLastCalledWith('Pasted')
    expect(editor.state.doc.childCount).toBe(1)
    expect(editor.state.doc.textContent).toBe('Hello world!!')
    paste(editor, {
      [FRAGMENT_MIME]: serializeFragment({
        v: 1,
        source: { item: 'x', kind: 'doc' },
        doc: [
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Head' }] },
          p('tail'),
        ],
      }),
    })
    expect(editor.getJSON().content!.some((n) => n.type === 'heading')).toBe(true)
  })

  it('falls back to the text when a fragment has nothing to insert or Markdown does not parse', () => {
    const { editor, notify } = setup({ markdown: () => null })
    paste(editor, {
      [FRAGMENT_MIME]: serializeFragment({ v: 1, source: { item: 'x', kind: 'doc' }, doc: [] }),
      'text/plain': ' a',
    })
    expect(editor.state.doc.textContent).toBe('Hello world a')
    paste(editor, { 'text/plain': '# Title\n- item' })
    expect(notify).not.toHaveBeenCalled()
    expect(editor.state.doc.textContent).toContain('# Title')
  })

  it('“Paste as plain text” does nothing once the document changed or the editor closed', () => {
    const { editor, notify } = setup()
    paste(editor, { 'text/plain': '# Agenda\n\n- first' })
    const action = notify.mock.calls[0][1]!
    editor.commands.insertContent('typed')
    const after = editor.state.doc
    action.run()
    expect(editor.state.doc).toBe(after)
    editor.destroy()
    expect(() => action.run()).not.toThrow()
  })

  it('ignores pastes without clipboard data or in a read-only view', () => {
    const { editor, images } = setup()
    const event = { clipboardData: null } as unknown as ClipboardEvent
    expect(props(editor).handlePaste(editor.view, event, Slice.empty)).toBe(false)
    editor.setEditable(false)
    const withFiles = { clipboardData: clipboard({}, [png()]) } as unknown as ClipboardEvent
    expect(props(editor).handlePaste(editor.view, withFiles, Slice.empty)).toBe(false)
    expect(images).not.toHaveBeenCalled()
  })
})

describe('dropping files', () => {
  const drop = (files: File[]) =>
    ({
      dataTransfer: { files },
      clientX: 5,
      clientY: 6,
      preventDefault: vi.fn(),
    }) as unknown as DragEvent & {
      preventDefault: ReturnType<typeof vi.fn>
    }

  it('uploads dropped images at the drop position', () => {
    const { editor, images } = setup()
    editor.view.posAtCoords = vi.fn(() => ({ pos: 3, inside: -1, affinity: 1 as const }))
    const event = drop([png()])
    expect(props(editor).handleDrop(editor.view, event, Slice.empty, false)).toBe(true)
    expect(images).toHaveBeenCalledWith([expect.any(File)], 3)
    expect(editor.view.posAtCoords).toHaveBeenCalledWith({ left: 5, top: 6 })
    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('leaves moves, non-image drops and read-only views to ProseMirror', () => {
    const { editor, images } = setup()
    editor.view.posAtCoords = () => null
    expect(props(editor).handleDrop(editor.view, drop([png()]), Slice.empty, true)).toBe(false)
    expect(
      props(editor).handleDrop(editor.view, drop([new File(['t'], 't.txt')]), Slice.empty, false),
    ).toBe(false)
    expect(
      props(editor).handleDrop(
        editor.view,
        { dataTransfer: null } as unknown as DragEvent,
        Slice.empty,
        false,
      ),
    ).toBe(false)
    // No position under the pointer: the images go to the selection.
    expect(props(editor).handleDrop(editor.view, drop([png()]), Slice.empty, false)).toBe(true)
    expect(images).toHaveBeenLastCalledWith([expect.any(File)], undefined)
    editor.setEditable(false)
    expect(props(editor).handleDrop(editor.view, drop([png()]), Slice.empty, false)).toBe(false)
  })
})

describe('defaults', () => {
  it('works unconfigured: image pastes and notes go nowhere', () => {
    const e = makeEditor(doc(p('x')), [DocPaste])
    editors.push(e)
    paste(e, {}, [png()])
    paste(e, { 'text/html': '<p onclick="x()">y</p>' })
    paste(e, { 'text/plain': '# Title\n- item' })
    expect(e.state.doc.textContent).toContain('y')
    expect(e.state.doc.textContent).toContain('# Title')
  })
})

describe('helpers', () => {
  it('does not treat huge text as Markdown', () => {
    expect(looksLikeMarkdown('# H\n' + 'x'.repeat(2_000_001))).toBe(false)
    expect(looksLikeMarkdown('> quote\n```')).toBe(true)
  })

  it('returns HTML unchanged without a DOM parser', () => {
    vi.stubGlobal('DOMParser', undefined)
    expect(normalizeForeignHtml('<b style="font-weight:400">x</b>')).toBe(
      '<b style="font-weight:400">x</b>',
    )
  })

  it('normalizes sizes, light text and page backgrounds', () => {
    const out = normalizeForeignHtml(
      '<strong style="font-weight:400">a</strong>' +
        '<span style="font-size:12pt">b</span><span style="font-size:14pt">c</span>' +
        '<span style="font-size:11pt">d</span>' +
        '<span style="color:#eeeeee">e</span><span style="color:currentcolor">f</span>' +
        '<span style="background-color:#111111">g</span><span style="background-color:transparent">h</span>' +
        '<span style="background-color:#ffeb3b;padding:4px">i</span>',
    )
    const doc = new DOMParser().parseFromString(out, 'text/html')
    const spans = [...doc.querySelectorAll('span')]
    const style = (text: string) =>
      spans.find((s) => s.textContent === text)?.getAttribute('style') ?? null
    expect(doc.querySelector('strong')).toBeNull()
    expect(style('b')).toBeNull()
    expect(style('c')).toMatch(/font-size:\s*14pt/)
    expect(style('d')).toBeNull()
    expect(style('e')).toBeNull()
    expect(style('f')).toBeNull()
    expect(style('g')).toBeNull()
    expect(style('h')).toBeNull()
    expect(style('i')).toMatch(/background-color/)
    expect(style('i')).not.toContain('padding')
  })

  it('strips suggestion marks and block suggestions from slices', () => {
    const s = docSchema()
    const ins = s.marks.insertion.create({ id: 's1' })
    const del = s.marks.deletion.create({ id: 's2' })
    const fmt = s.marks.formatChange.create({ id: 's3' })
    const bold = s.marks.bold.create()
    const para = s.nodes.paragraph.create({ id: 'p1', suggestion: { type: 'insertion', id: 's4' } }, [
      s.text('new', [ins]),
      s.text('gone', [del]),
      s.text('b', [bold, fmt]),
      s.text('plain'),
    ])
    const plain = s.nodes.paragraph.create({ id: 'p2' }, [s.text('x')])
    const out = stripSliceSuggestions(new Slice(Fragment.from([para, plain]), 1, 1))
    expect(out.openStart).toBe(1)
    expect(out.openEnd).toBe(1)
    const [a, b] = [out.content.child(0), out.content.child(1)]
    expect(a.attrs.suggestion).toBeNull()
    expect(a.textContent).toBe('newbplain')
    const marks: string[] = []
    a.forEach((n) => n.marks.forEach((m) => marks.push(m.type.name)))
    expect(marks).toEqual(['bold'])
    expect(b.toJSON()).toEqual(plain.toJSON())
  })

  it('returns no nodes for fragments that would not be valid documents', () => {
    expect(fragmentNodes({ v: 1, doc: [{ type: 'nope' } as RichNode] })).toEqual([])
    expect(
      fragmentNodes({
        v: 1,
        doc: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'x', marks: [{ type: 'insertion', attrs: { id: 's' } }] }],
          },
        ],
      }),
    ).toMatchObject([{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }])
  })
})
