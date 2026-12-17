// @vitest-environment jsdom
// Review: the suggestions panel (describe, jump, accept, reject, withdraw, preview modes) and the
// Compare versions dialog (loading versions, choosing sides, errors, jumping to a change).
import { act, useEffect, useReducer, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { RevisionInfo } from '../../../contracts/src/client'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import { CompareDialog, decideOne, SuggestionsPanel, type SuggestView } from './Review'
import { findSuggestions } from './Suggestions'
import { docFile, setValue } from './editor.test-utils'
import { doc, makeEditor, p } from './testing'

const { detail, openBody } = vi.hoisted(() => ({ detail: vi.fn(), openBody: vi.fn() }))
vi.mock('../../../contracts/src/client', async (orig) => ({
  ...(await orig<typeof import('../../../contracts/src/client')>()),
  detail,
}))
vi.mock('../schema', async (orig) => ({ ...(await orig<typeof import('../schema')>()), openBody }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let el: HTMLDivElement
let e: Editor | undefined

beforeEach(() => {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  detail.mockReset()
  openBody.mockReset()
})
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  e?.destroy()
  e = undefined
})

const mark = (type: string, id: string, author: string, name: string | null, extra = {}) => ({
  type,
  attrs: { id, author, authorName: name, time: name ? '2026-12-01T10:00:00Z' : null, ...extra },
})
const t = (text: string, marks: RichNode['marks'] = []): RichNode => ({ type: 'text', text, marks })

function reviewDoc(): RichNode {
  return doc(
    {
      type: 'paragraph',
      attrs: { id: 'p1' },
      content: [t('Hello '), t('big ', [mark('insertion', 's1', 'u1', 'Ann')]), t('world')],
    },
    {
      type: 'paragraph',
      attrs: { id: 'p2' },
      content: [t('Drop '), t('this', [mark('deletion', 's2', 'u2', 'Bob')])],
    },
    {
      type: 'paragraph',
      attrs: { id: 'p3' },
      content: [t('Bold', [{ type: 'bold' }, mark('formatChange', 's3', 'u2', null)])],
    },
    {
      type: 'paragraph',
      attrs: {
        id: 'p4',
        suggestion: { type: 'formatChange', id: 's4', author: 'u2', authorName: 'Bob' },
      },
      content: [t('Restyled')],
    },
  )
}

/** In the app the panel re-renders with the editor (its parent re-renders on every transaction). */
function Live(props: ComponentProps<typeof SuggestionsPanel>) {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    props.editor.on('transaction', bump)
    return () => void props.editor.off('transaction', bump)
  }, [props.editor])
  return <SuggestionsPanel {...props} />
}

async function panel(opts: { canAccept: boolean; me?: string; view?: SuggestView }) {
  const setView = vi.fn<(v: SuggestView) => void>()
  await act(async () =>
    root.render(
      <Live
        editor={e as never}
        canAccept={opts.canAccept}
        me={opts.me ?? 'u1'}
        view={opts.view ?? 'markup'}
        setView={setView}
      />,
    ),
  )
  return setView
}
const items = () => [...el.querySelectorAll('.doc-review-list > li')]
const btn = (label: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  )

describe('SuggestionsPanel', () => {
  it('describes each suggestion with its author and time', async () => {
    e = makeEditor(reviewDoc())
    await panel({ canAccept: true })
    const rows = items()
    expect(rows.length).toBe(4)
    expect(rows[0].querySelector('strong')?.textContent).toBe('Ann')
    expect(rows[0].querySelector('small')?.textContent).toBeTruthy()
    expect(rows[0].querySelector('span')?.textContent).toBe('Add “big”')
    expect(rows[1].querySelector('span')?.textContent).toBe('Delete “this”')
    // No author name: falls back to the author ID, and no time is shown.
    expect(rows[2].querySelector('strong')?.textContent).toBe('u2')
    expect(rows[2].querySelector('small')).toBeNull()
    expect(rows[2].querySelector('span')?.textContent).toBe('Change formatting')
    expect(rows[3].querySelector('span')?.textContent).toBe('Change paragraph style')
    expect(el.querySelector('.doc-review-list')?.getAttribute('aria-label')).toBe('Suggestions')
  })

  it('jumps to a suggestion and marks the one at the caret as active', async () => {
    e = makeEditor(reviewDoc())
    await panel({ canAccept: true })
    await act(async () => items()[1].querySelector<HTMLButtonElement>('.doc-review-item')!.click())
    expect(e!.state.doc.textBetween(e!.state.selection.from, e!.state.selection.to)).toBe('this')
    expect(items()[1].classList.contains('is-active')).toBe(true)
    expect(items()[0].classList.contains('is-active')).toBe(false)
  })

  it('accepts and rejects single suggestions', async () => {
    e = makeEditor(reviewDoc())
    await panel({ canAccept: true })
    // Accept the insertion: its text stays, without the mark.
    await act(async () =>
      items()[0].querySelector<HTMLButtonElement>('[aria-label="Accept suggestion"]')!.click(),
    )
    expect(e!.state.doc.child(0).textContent).toBe('Hello big world')
    expect(findSuggestions(e!.state.doc).map((f) => f.id)).not.toContain('s1')
    // Reject the deletion: the text stays.
    const reject = items()[0].querySelector<HTMLButtonElement>('[aria-label="Reject suggestion"]')!
    expect(reject.title).toBe('Reject')
    await act(async () => reject.click())
    expect(e!.state.doc.child(1).textContent).toBe('Drop this')
    expect(items().length).toBe(2)
    // Deciding an unknown suggestion does nothing.
    expect(decideOne(e as never, 'nope', 'accept')).toBe(false)
  })

  it('accepts all and rejects all for editors', async () => {
    e = makeEditor(reviewDoc())
    await panel({ canAccept: true })
    await act(async () => btn('Accept all')!.click())
    expect(findSuggestions(e!.state.doc)).toEqual([])
    expect(e!.state.doc.child(1).textContent).toBe('Drop ')
    // With nothing left, the bulk buttons disappear and the empty state shows.
    expect(btn('Accept all')).toBeUndefined()
    expect(el.textContent).toContain('No suggestions.')

    e.destroy()
    e = makeEditor(reviewDoc())
    await panel({ canAccept: true })
    await act(async () => btn('Reject all')!.click())
    expect(findSuggestions(e!.state.doc)).toEqual([])
    expect(e!.state.doc.child(0).textContent).toBe('Hello world')
  })

  it('lets suggesters withdraw only their own suggestions', async () => {
    e = makeEditor(reviewDoc())
    await panel({ canAccept: false, me: 'u2' })
    expect(btn('Accept all')).toBeUndefined()
    expect(el.querySelector('[aria-label="Accept suggestion"]')).toBeNull()
    // Ann's insertion has no withdraw button; Bob's three do.
    expect(items()[0].querySelector('[aria-label="Withdraw suggestion"]')).toBeNull()
    const withdraw = items()[1].querySelector<HTMLButtonElement>('[aria-label="Withdraw suggestion"]')!
    expect(withdraw.title).toBe('Withdraw')
    await act(async () => withdraw.click())
    expect(findSuggestions(e!.state.doc).map((f) => f.id)).not.toContain('s2')
    await act(async () => btn('Withdraw all mine')!.click())
    expect(findSuggestions(e!.state.doc).map((f) => f.id)).toEqual(['s1'])
    // Nothing of mine is left: the bulk button goes away.
    expect(btn('Withdraw all mine')).toBeUndefined()
  })

  it('switches the preview mode', async () => {
    e = makeEditor(reviewDoc())
    const setView = await panel({ canAccept: true, view: 'accepted' })
    const select = el.querySelector<HTMLSelectElement>('select')!
    expect(select.value).toBe('accepted')
    await act(async () => setValue(select, 'original'))
    expect(setView).toHaveBeenCalledWith('original')
  })

  it('re-renders on selection changes', async () => {
    e = makeEditor(reviewDoc())
    await panel({ canAccept: true })
    expect(items().some((li) => li.classList.contains('is-active'))).toBe(false)
    await act(async () => {
      e!.view.dispatch(e!.state.tr.setSelection(TextSelection.create(e!.state.doc, 8)))
    })
    expect(items()[0].classList.contains('is-active')).toBe(true)
  })
})

/* ───────────── Compare ───────────── */

const v = (text: string, extra: RichNode[] = []): DocFile =>
  docFile(doc(p('Title', 'a'), p(text, 'b'), ...extra))
const revisions: RevisionInfo[] = [
  { number: 3, created: '2026-12-03T10:00:00Z', size: 1, label: 'Final' },
  { number: 2, created: '2026-12-02T10:00:00Z', size: 1 },
]

async function compare(props: Partial<Parameters<typeof CompareDialog>[0]> = {}) {
  const onJump = vi.fn()
  const onClose = vi.fn()
  const load = props.load ?? vi.fn(async (_: string, n: number) => v('Version ' + n + ' text'))
  await act(async () =>
    root.render(
      <CompareDialog
        item="i1"
        current={v('Current text')}
        onJump={onJump}
        onClose={onClose}
        load={load}
        revisions={'revisions' in props ? props.revisions : revisions}
      />,
    ),
  )
  await act(async () => new Promise((r) => setTimeout(r, 0)))
  return { onJump, onClose, load }
}
const selects = () => [...el.querySelectorAll<HTMLSelectElement>('select')]

describe('CompareDialog', () => {
  it('compares the newest version with the current document and jumps to a change', async () => {
    const { onJump, onClose, load } = await compare()
    expect(load).toHaveBeenCalledWith('i1', 3)
    expect(selects()[0].value).toBe('3')
    expect(selects()[1].value).toBe('current')
    // Options name versions with their labels.
    expect(selects()[0].options[1].textContent).toContain('Version 3 “Final”')
    expect(el.querySelector('.doc-diff-summary')?.textContent).toBe('1 changed')
    expect(el.querySelector('.doc-diff')?.getAttribute('aria-label')).toBe(
      'Version 3 → Current document',
    )
    expect(el.querySelector('.doc-diff del')?.textContent).toBe('Version 3 text')
    expect(el.querySelector('.doc-diff ins')?.textContent).toBe('Current text')
    await act(async () => el.querySelector<HTMLButtonElement>('.doc-diff li button')!.click())
    expect(onJump).toHaveBeenCalledWith({ tab: 'tab1', selection: { block: 'b' } })
    expect(onClose).toHaveBeenCalled()
  })

  it('compares two versions without jump links, and reports versions that cannot be opened', async () => {
    const load = vi.fn(async (_: string, n: number) => (n === 2 ? null : v('Version ' + n)))
    await compare({ load })
    await act(async () => setValue(selects()[1], '3'))
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(el.querySelector('.doc-diff-summary')?.textContent).toBe('No differences')
    await act(async () => setValue(selects()[0], 'current'))
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(el.querySelector('.doc-diff li button')).toBeNull()
    expect(el.querySelector('.doc-diff li span:not(.doc-diff-kind)')?.textContent).toBe('Paragraph 2')
    // Version 2 loads as null: an error, not a crash.
    await act(async () => setValue(selects()[0], '2'))
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(el.textContent).toContain('That version could not be opened.')
    // A failing load is also an error.
    load.mockRejectedValueOnce(new Error('offline'))
    await act(async () => setValue(selects()[0], '3'))
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(el.textContent).toContain('That version could not be opened.')
  })

  it('caps the list of changes at 300', async () => {
    const many = Array.from({ length: 305 }, (_, i) => p('Extra ' + i, 'x' + i))
    await compare({ load: async () => v('Current text', many) })
    expect(el.querySelectorAll('.doc-diff li').length).toBe(301)
    expect(el.querySelector('.doc-diff li:last-child')?.textContent).toBe('…and 5 more')
  })

  it('fetches versions newest first when none are given', async () => {
    detail.mockResolvedValue({ revisions: [revisions[1], revisions[0]] })
    const { load } = await compare({ revisions: undefined })
    expect(detail).toHaveBeenCalledWith('i1')
    expect(selects()[0].value).toBe('3')
    expect(load).toHaveBeenCalledWith('i1', 3)
  })

  it('shows the empty state when the versions cannot be fetched, and closes', async () => {
    let fail!: (e: Error) => void
    detail.mockReturnValue(new Promise((_, r) => (fail = r)))
    const { onClose } = await compare({ revisions: undefined })
    expect(el.textContent).toContain('Loading versions…')
    await act(async () => fail(new Error('offline')))
    expect(el.textContent).toContain('No saved versions yet. Save a version to compare.')
    await act(async () => btn('Close')!.click())
    expect(onClose).toHaveBeenCalled()
  })

  it('loads saved versions through the server by default', async () => {
    const file = v('Saved text')
    detail.mockImplementation(async (_id: string, rev?: number) =>
      rev === undefined ? { revisions } : { body: 'BODY' + rev, revisions },
    )
    openBody.mockImplementation((body: string) =>
      body === 'BODY3' ? { status: 'ready', file } : { status: 'error' },
    )
    await act(async () =>
      root.render(
        <CompareDialog item="i1" current={v('Current text')} onJump={() => {}} onClose={() => {}} />,
      ),
    )
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(detail).toHaveBeenCalledWith('i1', 3)
    expect(openBody).toHaveBeenCalledWith('BODY3', 'doc', { file: 'i1', revision: 3 })
    expect(el.querySelector('.doc-diff ins')?.textContent).toBe('Current text')
    // A body that does not open is reported.
    await act(async () => setValue(selects()[0], '2'))
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(el.textContent).toContain('That version could not be opened.')
  })
})
