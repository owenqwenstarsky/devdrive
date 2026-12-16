// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { FRAGMENT_MIME, serializeFragment } from '../interop/fragments'
import { blockTypesWithId } from '../model/blocks'
import { parseMarkdown } from './Markdown'
import { DocPaste, looksLikeMarkdown, normalizeForeignHtml, type PasteOptions } from './Paste'
import { doc, makeEditor, p } from './testing'

// jsdom has no ClipboardEvent (ProseMirror's pasteText creates one).
;(globalThis as { ClipboardEvent?: unknown }).ClipboardEvent ??= class extends Event {
  clipboardData = null
}

/** Dispatch a paste event with the given clipboard contents. */
function paste(editor: Editor, data: Record<string, string>) {
  const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
    clipboardData: unknown
  }
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => data[type] ?? '', files: [], types: Object.keys(data) },
  })
  editor.view.dom.dispatchEvent(event)
}

function setup(extra: Partial<PasteOptions> = {}) {
  const notify = vi.fn()
  let editor: Editor | null = null
  editor = makeEditor(doc(p('Hello world', 'a')), [
    DocPaste.configure({
      item: 'file-1',
      name: 'Notes',
      notify,
      images: () => {},
      markdown: (text) => parseMarkdown(editor!, text),
      ...extra,
    }),
  ])
  editor.commands.setTextSelection(12)
  return { editor, notify }
}

function ids(editor: Editor) {
  const out: string[] = []
  editor.state.doc.descendants((n) => {
    if (blockTypesWithId.has(n.type.name)) out.push(n.attrs.id)
  })
  return out
}

describe('paste helpers', () => {
  it('detects Markdown from several signals', () => {
    expect(looksLikeMarkdown('# Title\nSome text')).toBe(true)
    expect(looksLikeMarkdown('- one\n- two\n\n**bold**')).toBe(true)
    expect(looksLikeMarkdown('Just a sentence with a - dash.')).toBe(false)
    expect(looksLikeMarkdown('1) a single numbered line')).toBe(false)
  })

  it('normalizes foreign HTML to the document look', () => {
    const html =
      '<b style="font-weight:normal"><span style="color:#000000;font-family:Weird Font;font-size:11pt;margin-left:20px">plain</span></b>' +
      '<span style="color:#c2410c;background-color:#ffff00">kept</span>'
    const out = normalizeForeignHtml(html)
    expect(out).not.toContain('<b')
    expect(out).not.toContain('Weird Font')
    expect(out).not.toContain('margin')
    expect(out).not.toMatch(/color:\s*(#000000|rgb\(0, 0, 0\))/)
    expect(out).toMatch(/color:\s*(#c2410c|rgb\(194, 65, 12\))/i)
    expect(out).toMatch(/background-color:\s*(#ffff00|rgb\(255, 255, 0\))/i)
  })
})

describe('pasting into a document', () => {
  it('formats pasted Markdown and offers plain text instead', () => {
    const { editor, notify } = setup()
    paste(editor, { 'text/plain': '# Agenda\n\n- first\n- second' })
    const json = editor.getJSON()
    expect(json.content?.some((n) => n.type === 'heading')).toBe(true)
    expect(json.content?.some((n) => n.type === 'bulletList')).toBe(true)
    expect(notify).toHaveBeenCalledWith(
      'Formatted pasted Markdown',
      expect.objectContaining({ label: 'Paste as plain text' }),
    )
    // Undo-and-replace keeps the raw text.
    const action = notify.mock.calls[0][1] as { run: () => void }
    action.run()
    expect(editor.getJSON().content?.some((n) => n.type === 'heading')).toBe(false)
    expect(editor.state.doc.textContent).toContain('# Agenda')
  })

  it('inserts fragments from another file with fresh, unique block IDs and no suggestions', () => {
    const { editor, notify } = setup()
    const fragment = serializeFragment({
      v: 1,
      source: { item: 'file-2', kind: 'doc', name: 'Other' },
      doc: [
        { type: 'paragraph', attrs: { id: 'a' }, content: [{ type: 'text', text: 'Copied ' }] },
        {
          type: 'paragraph',
          attrs: { id: 'x' },
          content: [
            { type: 'text', text: 'kept' },
            {
              type: 'text',
              text: 'gone',
              marks: [{ type: 'deletion', attrs: { id: 's1', author: 'u2' } }],
            },
          ],
        },
      ],
    })
    paste(editor, { [FRAGMENT_MIME]: fragment, 'text/plain': 'Copied kept' })
    expect(notify).toHaveBeenCalledWith('Pasted from Other')
    expect(editor.state.doc.textContent).toContain('kept')
    expect(editor.state.doc.textContent).not.toContain('gone')
    const list = ids(editor)
    expect(new Set(list).size).toBe(list.length)
    expect(list.every(Boolean)).toBe(true)
  })

  it('pastes plain text without Markdown signals as text', () => {
    const { editor, notify } = setup()
    paste(editor, { 'text/plain': ' and more' })
    expect(editor.state.doc.textContent).toBe('Hello world and more')
    expect(notify).not.toHaveBeenCalled()
  })
})
