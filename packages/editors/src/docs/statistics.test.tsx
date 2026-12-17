// @vitest-environment jsdom
// Word counts: visible text rules, the debounced hook, the status bar button and the count dialog.
import { act, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { DocStatus, docStats, useDocStats, visibleText, WordCountDialog } from './Statistics'
import { button, click } from './editor.test-utils'
import { render, type Rendered } from './page.test-utils'
import { doc, makeEditor, p } from './testing'

let r: Rendered | null = null
let e: Editor | null = null
afterEach(async () => {
  await r?.unmount()
  r = null
  e?.destroy()
  e = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('visible text', () => {
  it('skips suggested deletions and turns hard breaks and blocks into newlines', () => {
    e = makeEditor(
      doc(
        {
          type: 'paragraph',
          attrs: { id: 'a' },
          content: [
            { type: 'text', text: 'keep ' },
            {
              type: 'text',
              text: 'gone ',
              marks: [{ type: 'deletion', attrs: { id: 's1', author: 'u1', name: 'Ann', at: 1 } }],
            },
            { type: 'text', text: 'line' },
            { type: 'hardBreak' },
            { type: 'text', text: 'next' },
          ],
        },
        p('Second para', 'b'),
      ),
    )
    expect(visibleText(e.state.doc)).toBe('keep line\nnext\nSecond para')
    expect(docStats(e.state.doc)).toEqual({ words: 5, characters: 24, charactersNoSpaces: 22 })
    // A range inside the first paragraph only.
    expect(visibleText(e.state.doc, 1, 5)).toBe('keep')
  })

  it('counts words with a regular expression when the platform has no word segmenter', async () => {
    vi.resetModules()
    vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined })
    const mod = await import('./Statistics')
    expect(mod.countWords("Don't stop — it's 3.5 km")).toBe(5)
    expect(mod.countWords('   ')).toBe(0)
    expect(mod.countWords('!!!')).toBe(0)
    // The segmenter choice is cached.
    expect(mod.countWords('one two')).toBe(2)
  })
})

function StatsProbe({ editor, out }: { editor: Editor | null; out: { stats?: unknown } }) {
  out.stats = useDocStats(editor)
  return null
}

describe('useDocStats', () => {
  it('computes immediately, then debounces updates after transactions', async () => {
    vi.useFakeTimers()
    e = makeEditor(doc(p('one two', 'a')))
    const out: { stats?: ReturnType<typeof useDocStats> } = {}
    r = await render(<StatsProbe editor={e} out={out} />)
    expect(out.stats!.doc.words).toBe(2)
    expect(out.stats!.selection).toBeNull()
    await act(async () => {
      e!.commands.insertContentAt(8, ' three')
    })
    // Not yet: the count waits 250 ms after the last change.
    expect(out.stats!.doc.words).toBe(2)
    await act(async () => {
      e!.view.dispatch(e!.state.tr.setSelection(TextSelection.create(e!.state.doc, 1, 4)))
      vi.advanceTimersByTime(260)
    })
    expect(out.stats!.doc.words).toBe(3)
    expect(out.stats!.selection).toEqual({ words: 1, characters: 3, charactersNoSpaces: 3 })
    // A pending update is cancelled on unmount.
    await act(async () => {
      e!.commands.insertContentAt(1, 'zero ')
    })
    const pending = vi.getTimerCount()
    await r.unmount()
    r = null
    expect(vi.getTimerCount()).toBe(pending - 1)
  })

  it('stays at zero without an editor', async () => {
    const out: { stats?: ReturnType<typeof useDocStats> } = {}
    r = await render(<StatsProbe editor={null} out={out} />)
    expect(out.stats!.doc).toEqual({ words: 0, characters: 0, charactersNoSpaces: 0 })
  })
})

describe('status and dialog', () => {
  it('shows the word count in the status bar and opens the dialog', async () => {
    const status: ReactNode[] = []
    const onOpen = vi.fn()
    const stats = { doc: { words: 1, characters: 3, charactersNoSpaces: 3 }, selection: null }
    r = await render(<DocStatus stats={stats} onOpen={onOpen} extra={<i>x</i>} />, {
      slots: { setStatus: (_owner, content) => void status.push(content) },
    })
    // Render the status content to read it.
    const shown = await render(<>{status.at(-1)}</>)
    expect(shown.container.textContent).toBe('x1 word')
    await click(shown.container.querySelector('button'))
    expect(onOpen).toHaveBeenCalled()
    await shown.unmount()

    const sel = {
      doc: { words: 1200, characters: 6000, charactersNoSpaces: 5000 },
      selection: { words: 3, characters: 10, charactersNoSpaces: 8 },
    }
    await r.rerender(<DocStatus stats={sel} onOpen={onOpen} />)
    const shown2 = await render(<>{status.at(-1)}</>)
    expect(shown2.container.textContent).toBe(`3 of ${(1200).toLocaleString()} words`)
    await shown2.unmount()
    // The status is cleared when unmounted.
    await r.unmount()
    r = null
    expect(status.at(-1)).toBeNull()

    await r_render_plural(status)
  })

  it('lists document and selection counts in the dialog', async () => {
    const onClose = vi.fn()
    const stats = {
      doc: { words: 10, characters: 50, charactersNoSpaces: 40 },
      selection: { words: 2, characters: 9, charactersNoSpaces: 8 },
    }
    r = await render(<WordCountDialog stats={stats} onClose={onClose} />)
    const rows = [...document.querySelectorAll('.doc-wc tbody tr')].map((tr) =>
      [...tr.children].map((c) => c.textContent),
    )
    expect(rows).toEqual([
      ['Words', '10', '2'],
      ['Characters', '50', '9'],
      ['Characters excluding spaces', '40', '8'],
    ])
    expect(document.querySelectorAll('.doc-wc thead th')).toHaveLength(2)
    await r.rerender(<WordCountDialog stats={{ ...stats, selection: null }} onClose={onClose} />)
    expect(document.querySelectorAll('.doc-wc thead th')).toHaveLength(1)
    expect(document.querySelector('.doc-wc tbody tr')!.children).toHaveLength(2)
    await click(button(document.querySelector('[role="dialog"]')!, 'Done'))
    expect(onClose).toHaveBeenCalled()
  })
})

/** Plural label for several words without a selection. */
async function r_render_plural(status: ReactNode[]) {
  const stats = { doc: { words: 2, characters: 7, charactersNoSpaces: 6 }, selection: null }
  const s = await render(<DocStatus stats={stats} onOpen={() => {}} />, {
    slots: { setStatus: (_o, c) => void status.push(c) },
  })
  const shown = await render(<>{status.at(-1)}</>)
  expect(shown.container.textContent).toBe('2 words')
  await shown.unmount()
  await s.unmount()
}
