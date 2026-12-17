// @vitest-environment jsdom
// Markdown import/export, table size and tab rename dialogs driven through their controls.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'

const downloads = vi.hoisted(() => [] as { blob: Blob; name: string }[])
vi.mock('../../../ui/src/platform', async (orig) => ({
  ...(await orig<typeof import('../../../ui/src/platform')>()),
  downloadBlob: (blob: Blob, name: string) => {
    downloads.push({ blob, name })
    return true
  },
}))

import { MarkdownExportDialog, MarkdownImportDialog, TableDialog, TabRenameDialog } from './Dialogs'
import { button, click, setValue } from './editor.test-utils'
import { render, type Rendered } from './page.test-utils'
import { doc, makeEditor, p } from './testing'

let r: Rendered | null = null
let e: Editor | null = null
beforeEach(() => {
  downloads.length = 0
})
afterEach(async () => {
  await r?.unmount()
  r = null
  e?.destroy()
  e = null
})

/** Choose a file in the dialog's file input. */
async function choose(container: HTMLElement, file: File | null) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { value: file ? [file] : [], configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  // f.text() resolves asynchronously.
  await act(async () => new Promise((res) => setTimeout(res, 0)))
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!

describe('Markdown import dialog', () => {
  it('inserts the parsed Markdown at the cursor with a summary', async () => {
    e = makeEditor(doc(p('Before', 'a')))
    e.commands.setTextSelection(7) // end of "Before"
    const onClose = vi.fn()
    r = await render(<MarkdownImportDialog editor={e} anchored={0} canReplace onClose={onClose} />)
    // Nothing chosen yet: the action is disabled.
    expect(button(dialog(), 'Insert')!.disabled).toBe(true)
    expect(dialog().textContent).toContain('Choose a .md file')
    // An empty choice does nothing.
    await choose(dialog(), null)
    expect(dialog().textContent).toContain('Choose a .md file')

    await choose(
      dialog(),
      new File(['# Title\n\nSome [link](https://x.org) text\n\n- one\n- two'], 'n.md'),
    )
    expect(dialog().textContent).toContain('n.md')
    const note = dialog().querySelector('.ed-note')!.textContent
    expect(note).toContain('1 headings')
    expect(note).toContain('1 lists')
    expect(note).toContain('1 links')
    // No losses for clean Markdown in insert mode.
    expect(dialog().querySelector('.doc-losses')).toBeNull()
    await click(button(dialog(), 'Insert'))
    expect(onClose).toHaveBeenCalled()
    const json = e.getJSON()
    expect(e.state.doc.child(0).textContent).toBe('Before')
    expect(json.content!.some((n) => n.type === 'heading')).toBe(true)
    expect(json.content!.some((n) => n.type === 'bulletList')).toBe(true)
  })

  it('replaces the tab and lists what is lost, including comments and suggestions', async () => {
    e = makeEditor(
      doc(p('Old text', 'a'), {
        type: 'paragraph',
        attrs: { id: 'b' },
        content: [
          {
            type: 'text',
            text: 'new',
            marks: [{ type: 'insertion', attrs: { id: 's1', author: 'u1', name: 'Ann', at: 1 } }],
          },
        ],
      }),
    )
    const onClose = vi.fn()
    r = await render(<MarkdownImportDialog editor={e} anchored={2} canReplace onClose={onClose} />)
    await choose(dialog(), new File(['Footnote[^1]'], 'f.md'))
    const losses = () => [...dialog().querySelectorAll('.doc-losses li')].map((li) => li.textContent)
    expect(losses()).toContain('Markdown footnotes become plain text')
    expect(losses().some((l) => l?.includes('comment'))).toBe(false)
    const radios = dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]')
    await click(radios[1])
    expect(losses()).toContain('2 comments lose their place in the text')
    expect(losses()).toContain('1 suggestion is discarded')
    // Back to inserting: replacement losses go away; then replace after all.
    await click(radios[0])
    expect(losses()).toEqual(['Markdown footnotes become plain text'])
    expect(button(dialog(), 'Insert')).not.toBeNull()
    await click(radios[1])
    await click(button(dialog(), 'Replace content'))
    expect(onClose).toHaveBeenCalled()
    expect(e.state.doc.textContent).not.toContain('Old text')
    expect(e.state.doc.textContent).toContain('Footnote')
  })

  it('switches back to insert mode and keeps replace disabled when not allowed', async () => {
    e = makeEditor(doc(p('Keep', 'a')))
    r = await render(
      <MarkdownImportDialog editor={e} anchored={0} canReplace={false} onClose={() => {}} />,
    )
    await choose(dialog(), new File(['plain'], 'p.md'))
    const radios = dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]')
    expect(radios[1].disabled).toBe(true)
    expect(radios[0].checked).toBe(true)
    await click(radios[0])
    expect(button(dialog(), 'Insert')!.disabled).toBe(false)
  })

  it('refuses files over 3 MB and unreadable Markdown', async () => {
    e = makeEditor(doc(p('Keep', 'a')))
    const onClose = vi.fn()
    r = await render(<MarkdownImportDialog editor={e} anchored={0} canReplace onClose={onClose} />)
    const big = new File(['x'], 'big.md')
    Object.defineProperty(big, 'size', { value: 3_000_001 })
    await choose(dialog(), big)
    expect(dialog().textContent).toContain('This file is too large to import (3 MB maximum)')
    expect(button(dialog(), 'Insert')!.disabled).toBe(true)
    // No summary for a file without a parsed document.
    expect(dialog().querySelector('.ed-note')).toBeNull()

    // A parser failure is reported and nothing can be inserted.
    const parse = vi.spyOn(e.markdown!, 'parse').mockImplementation(() => {
      throw new Error('bad')
    })
    await choose(dialog(), new File(['# x'], 'bad.md'))
    expect(dialog().textContent).toContain('The file couldn’t be read as Markdown')
    expect(button(dialog(), 'Insert')!.disabled).toBe(true)
    parse.mockRestore()
    await click(button(dialog(), 'Cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(e.state.doc.textContent).toBe('Keep')
  })
})

describe('Markdown export dialog', () => {
  it('lists what Markdown drops and downloads the Markdown with a .md name', async () => {
    e = makeEditor(
      doc(
        { type: 'heading', attrs: { level: 1, id: 'h' }, content: [{ type: 'text', text: 'Plan' }] },
        p('Some ', 'a'),
        {
          type: 'paragraph',
          attrs: { id: 'c', textAlign: 'center' },
          content: [{ type: 'text', text: 'big', marks: [{ type: 'underline' }] }],
        },
      ),
    )
    const onClose = vi.fn()
    r = await render(<MarkdownExportDialog editor={e} name="Plan.docx" onClose={onClose} />)
    const items = [...dialog().querySelectorAll('.doc-losses li')].map((li) => li.textContent)
    expect(items).toEqual(['Underline', 'Alignment, spacing and indents', 'Comments are not included'])
    await click(button(dialog(), /Download/))
    expect(onClose).toHaveBeenCalled()
    expect(downloads).toHaveLength(1)
    expect(downloads[0].name).toBe('Plan.md')
    expect(downloads[0].blob.type).toBe('text/markdown;charset=utf-8')
    expect(await downloads[0].blob.text()).toContain('# Plan')
  })

  it('cancels without downloading', async () => {
    e = makeEditor(doc(p('x', 'a')))
    const onClose = vi.fn()
    r = await render(<MarkdownExportDialog editor={e} name="Untitled" onClose={onClose} />)
    await click(button(dialog(), 'Cancel'))
    expect(onClose).toHaveBeenCalled()
    expect(downloads).toHaveLength(0)
  })
})

describe('table dialog', () => {
  it('previews the hovered size and inserts from the grid or the number fields', async () => {
    const onInsert = vi.fn()
    const onClose = vi.fn()
    r = await render(<TableDialog onInsert={onInsert} onClose={onClose} />)
    const live = () => dialog().querySelector('[aria-live="polite"]')!.textContent
    const cell = dialog().querySelector<HTMLButtonElement>('[aria-label="4 by 6"]')!
    await act(async () => {
      cell.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }))
    })
    expect(live()).toBe('4 × 6')
    expect(dialog().querySelectorAll('[role="gridcell"].on')).toHaveLength(24)
    // Leaving the grid goes back to the number fields.
    const grid = dialog().querySelector('[role="grid"]')!
    await act(async () => {
      grid.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })
    expect(live()).toBe('3 × 3')
    // Focus also previews.
    await act(async () => dialog().querySelector<HTMLButtonElement>('[aria-label="2 by 2"]')!.focus())
    expect(live()).toBe('2 × 2')
    await click(cell)
    expect(onInsert).toHaveBeenLastCalledWith(4, 6)

    const [rows, cols] = dialog().querySelectorAll<HTMLInputElement>('input[type="number"]')
    await act(async () => setValue(rows, '99'))
    await act(async () => setValue(cols, '0'))
    expect(rows.value).toBe('50')
    expect(cols.value).toBe('1')
    await act(async () => setValue(cols, '7'))
    await click(button(dialog(), 'Insert'))
    expect(onInsert).toHaveBeenLastCalledWith(50, 7)
    await act(async () => setValue(rows, '-3'))
    expect(rows.value).toBe('1')
    await click(button(dialog(), 'Cancel'))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('tab rename dialog', () => {
  it('saves a trimmed name and refuses an empty one', async () => {
    const onSave = vi.fn()
    const onClose = vi.fn()
    r = await render(<TabRenameDialog title="Notes" onSave={onSave} onClose={onClose} />)
    const input = dialog().querySelector<HTMLInputElement>('input')!
    // Autofocused and selected for quick replacement.
    expect(document.activeElement).toBe(input)
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(5)
    await act(async () => setValue(input, '   '))
    expect(button(dialog(), 'Rename')!.disabled).toBe(true)
    await act(async () => {
      dialog()
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onSave).not.toHaveBeenCalled()
    await act(async () => setValue(input, '  Budget  '))
    await click(button(dialog(), 'Rename'))
    expect(onSave).toHaveBeenCalledWith('Budget')
    await click(button(dialog(), 'Cancel'))
    expect(onClose).toHaveBeenCalled()
  })
})
