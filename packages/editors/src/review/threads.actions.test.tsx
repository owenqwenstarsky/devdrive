// @vitest-environment jsdom
// Threads panel actions: reply, edit, delete, resolve/reopen, assign, attach, filters, errors and
// labels. Server calls go through a mocked `action`.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  RequestError,
  type Capabilities,
  type CommentInfo,
  type CommentTarget,
  type Member,
} from '../../../contracts/src/client'
import type { AnchorAdapter, EditorHost } from '../session/types'
import {
  Threads,
  buildThreads,
  filterThreads,
  highlightMentions,
  targetLabel,
  type ThreadsProps,
} from './Threads'
import { cleanup, click, key, render, settle, type, type View } from '../shell/dom.test-utils'

const action = vi.hoisted(() => vi.fn())
vi.mock('../../../contracts/src/client', async (orig) => ({ ...(await orig<object>()), action }))

const members: Member[] = [
  { id: 'u1', handle: 'ann', level: 3, comment: true },
  { id: 'u2', handle: 'ben', level: 2, comment: true },
  { id: 'u3', handle: 'cy', level: 1, comment: false },
]
const docTarget: CommentTarget = {
  v: 1,
  kind: 'doc',
  tab: 't1',
  from: { block: 'b1', offset: 0 },
  to: { block: 'b1', offset: 5 },
  quote: 'Hello',
  prefix: '',
  suffix: '',
}
const sheetTarget: CommentTarget = {
  v: 1,
  kind: 'sheet',
  tab: 't1',
  range: { r0: 'r', c0: 'c', r1: 'r', c1: 'c' },
}

let n = 0
const comment = (over: Partial<CommentInfo> = {}): CommentInfo => ({
  id: 'c' + ++n,
  author: 'ann',
  authorId: 'u1',
  text: 'Text',
  anchor: '',
  created: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
  mentions: [],
  ...over,
})

const host = {
  item: { id: 'f1' },
  state: { me: { id: 'u2', handle: 'ben' } },
} as unknown as EditorHost
const caps = (over: Partial<Capabilities> = {}) =>
  ({ view: true, comment: true, edit: false, ...over }) as Capabilities
const adapter = (over: Partial<AnchorAdapter> = {}): AnchorAdapter => ({
  capture: () => docTarget,
  resolve: (t) => ({ placed: t.kind !== 'slides', label: t.kind === 'doc' ? '“' + t.quote + '”' : '' }),
  reveal: vi.fn(),
  highlight: vi.fn(),
  ...over,
})

function props(over: Partial<ThreadsProps> = {}): ThreadsProps {
  return {
    host,
    comments: [],
    caps: caps(),
    members,
    anchors: adapter(),
    head: 3,
    reload: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    ...over,
  }
}

const threadCards = (v: View) => v.$$('.review-thread')
const notice = (v: View) => v.$('.review-toolbar ~ [role=alert]')?.textContent

beforeEach(() => {
  n = 0
  action.mockReset()
  action.mockResolvedValue({})
  history.replaceState(null, '', '/files/f1')
})
afterEach(async () => {
  await cleanup()
  vi.unstubAllGlobals()
})

describe('labels and helpers', () => {
  test('target labels for every kind', () => {
    expect(targetLabel({ ...docTarget, quote: 'x'.repeat(90) })).toBe('“' + 'x'.repeat(80) + '…”')
    expect(targetLabel(sheetTarget)).toBe('Cell range')
    expect(targetLabel({ v: 1, kind: 'slides', slide: 's', quote: 'Title' })).toBe('“Title”')
    expect(targetLabel({ v: 1, kind: 'slides', slide: 's', object: 'o' })).toBe('Slide object')
    expect(targetLabel({ v: 1, kind: 'slides', slide: 's' })).toBe('Slide')
  })

  test('threads without a resolver are placed; deleted roots with live replies stay', () => {
    const root = comment({ target: sheetTarget, deleted: '2026-01-02' })
    const reply = comment({ thread: root.id })
    const gone = comment({ deleted: '2026-01-02' })
    const threads = buildThreads([root, reply, gone])
    expect(threads.map((t) => [t.kind, t.label])).toEqual([['placed', 'Cell range']])
    const resolved = buildThreads([comment({ target: docTarget })], () => ({ placed: true, label: '' }))
    expect(resolved[0].label).toBe('“Hello”')
    expect(filterThreads(threads, 'resolved', 'u1')).toEqual([])
    expect(filterThreads(threads, 'assigned', 'u1')).toEqual([])
  })

  test('mentions are highlighted only for members', () => {
    expect(highlightMentions('no at sign', members)).toBe('no at sign')
    expect(highlightMentions('@ann hi', [])).toBe('@ann hi')
    expect(highlightMentions('mail x@ann.com and @nobody', members)).toEqual([
      'mail x@ann.com and @nobody',
    ])
  })
})

describe('Threads panel', () => {
  test('groups, filters with counts and empty messages', async () => {
    const placed = comment({ target: docTarget, text: 'Placed @ben', mentions: ['u2'] })
    const general = comment({ anchor: 'Document', authorId: 'u2', author: 'ben' })
    const unplaced = comment({ target: { v: 1, kind: 'slides', slide: 's' } })
    const resolved = comment({ anchor: 'Document', resolved: '2026-01-03', resolvedBy: 'u1' })
    const resolvedUnknown = comment({ anchor: 'Document', resolved: '2026-01-03', resolvedBy: 'u9' })
    const assigned = comment({ anchor: 'Old quote', assignee: 'u2' })
    const v = await render(
      <Threads
        {...props({ comments: [placed, general, unplaced, resolved, resolvedUnknown, assigned] })}
      />,
    )
    const counts = v.$$('[role=tab]').map((t) => t.textContent)
    expect(counts).toEqual(['Open4', 'Resolved2', 'Mine1', 'Assigned to me1', 'Mentions1'])
    expect(v.$$('.review-group h3').map((h) => h.textContent)).toEqual([
      'In this file',
      'Whole file',
      'Unplaced',
    ])
    expect(v.$('.review-hint')).not.toBeNull()
    expect(v.$('.review-mention')!.textContent).toBe('@ben')
    expect(v.$$('.badge').map((b) => b.textContent)).toEqual(['Unplaced', 'Unplaced'])
    expect(v.$('.review-assigned')!.textContent).toBe('Assigned to ben')
    await click(v.button('Resolved'))
    expect(v.$$('.badge.success').map((b) => b.textContent)).toEqual([
      'Resolved by ann',
      'Resolved by someone',
    ])
    expect(v.button('Reopen')).toBeTruthy()
    await click(v.button('Mine'))
    expect(threadCards(v)).toHaveLength(1)
    await click(v.button('Mentions'))
    expect(threadCards(v)).toHaveLength(1)
    // Only placed threads: no group heading.
    expect(v.$('.review-group h3')).toBeNull()
    await click(v.button('Assigned to me'))
    expect(threadCards(v)).toHaveLength(1)
    const empty = await render(<Threads {...props({ comments: [resolved] })} />)
    expect(empty.$('.review-empty')!.textContent).toContain('Select content and choose Comment')
    await click(empty.button('Mentions'))
    expect(empty.$('.review-empty')!.textContent).toBe('Nothing here.')
    const ro = await render(<Threads {...props({ caps: caps({ comment: false }) })} />)
    expect(ro.$('.review-empty')!.textContent).toBe('No open comments.')
  })

  test('selecting a card reveals placed targets and updates the link; inner controls do not select', async () => {
    const anchors = adapter()
    const placed = comment({ target: docTarget })
    const general = comment({ anchor: 'Document' })
    const v = await render(<Threads {...props({ comments: [placed, general], anchors })} />)
    const [a, b] = threadCards(v)
    await click(a.querySelector('.review-text')!)
    expect(a.classList.contains('active')).toBe(true)
    expect(anchors.reveal).toHaveBeenCalledWith(docTarget)
    expect(location.search).toBe('?comment=' + placed.id)
    expect(anchors.highlight).toHaveBeenLastCalledWith([
      { id: placed.id, target: docTarget, active: true },
    ])
    await click(b.querySelector('.review-text')!)
    expect(location.search).toBe('?comment=' + general.id)
    expect((b.querySelector('.review-anchor') as HTMLButtonElement).disabled).toBe(true)
    await click(a.querySelector('.review-anchor')!)
    expect(anchors.reveal).toHaveBeenCalledTimes(2)
    await click(a.querySelector('select')!)
    expect(location.search).toBe('?comment=' + placed.id)
    await v.unmount()
    expect(anchors.highlight).toHaveBeenLastCalledWith([])
  })

  test('a link to a resolved thread switches to the Resolved filter', async () => {
    const resolved = comment({ anchor: 'Document', resolved: '2026-01-02' })
    history.replaceState(null, '', '/files/f1?comment=' + resolved.id)
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
    const v = await render(<Threads {...props({ comments: [resolved], anchors: null })} />)
    expect(v.$('[role=tab][aria-selected=true]')!.textContent).toContain('Resolved')
    for (const f of frames.splice(0)) f(0)
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    // New comments arriving later don't re-apply the link (people may have moved on).
    await click(v.button('Open'))
    const later = comment({ anchor: 'Document', assignee: 'u9' })
    await v.rerender(<Threads {...props({ comments: [resolved, later], anchors: null })} />)
    expect(v.$('[role=tab][aria-selected=true]')!.textContent).toContain('Open')
    expect(v.$('.review-assigned')!.textContent).toBe('Assigned to someone')
    // A link to nothing that exists is ignored.
    history.replaceState(null, '', '/files/f1?comment=missing')
    const w = await render(<Threads {...props({ comments: [resolved] })} />)
    expect(w.$('[role=tab][aria-selected=true]')!.textContent).toContain('Open')
  })

  test('reply, edit and delete my comment', async () => {
    const reload = vi.fn(async () => {})
    const mine = comment({
      anchor: 'Document',
      authorId: 'u2',
      author: 'ben',
      text: 'Mine',
      updated: '2026-01-02',
    })
    const theirs = comment({ thread: mine.id, text: 'Theirs' })
    const legacyMine = comment({ thread: mine.id, authorId: null, author: 'ben', text: 'Legacy' })
    const v = await render(<Threads {...props({ comments: [mine, theirs, legacyMine], reload })} />)
    expect(v.$('.review-edited')).not.toBeNull()
    // Edit buttons only on my comments (by ID or legacy handle).
    expect(v.$$('[aria-label="Edit comment"]')).toHaveLength(2)
    expect(v.$$('[aria-label="Delete comment"]')).toHaveLength(2)
    await click(v.button('Reply'))
    const reply = v.$<HTMLTextAreaElement>('textarea[aria-label=Reply]')!
    await type(reply, 'Thanks @ann ')
    await key(reply, 'Enter', { ctrlKey: true })
    await settle()
    expect(action).toHaveBeenCalledWith('comment', {
      id: 'f1',
      value: 'Thanks @ann',
      thread: mine.id,
      mentions: ['u1'],
    })
    expect(reload).toHaveBeenCalled()
    expect(v.$('textarea[aria-label=Reply]')).toBeNull()
    await click(v.button('Reply'))
    await click(v.button('Cancel', '.review-composer button'))
    expect(v.$('textarea[aria-label=Reply]')).toBeNull()

    await click(v.$$('[aria-label="Edit comment"]')[0])
    const edit = v.$<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!
    expect(edit.value).toBe('Mine')
    await type(edit, 'Mine, edited')
    await click(v.button('Save', '.review-composer button'))
    expect(action).toHaveBeenCalledWith('commentEdit', {
      id: 'f1',
      comment: mine.id,
      value: 'Mine, edited',
      mentions: [],
    })
    expect(v.$('textarea[aria-label="Edit comment"]')).toBeNull()
    await click(v.$$('[aria-label="Edit comment"]')[0])
    await click(v.button('Cancel', '.review-composer button'))
    expect(v.$('textarea[aria-label="Edit comment"]')).toBeNull()

    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    await click(v.$$('[aria-label="Delete comment"]')[0])
    expect(action).not.toHaveBeenCalledWith('commentDelete', expect.anything())
    confirm.mockReturnValue(true)
    await click(v.$$('[aria-label="Delete comment"]')[0])
    expect(action).toHaveBeenCalledWith('commentDelete', { id: 'f1', comment: mine.id })
  })

  test('deleted comments show as deleted and deleted roots cannot be replied to', async () => {
    const root = comment({ anchor: 'Document', deleted: '2026-01-02' })
    const reply = comment({ thread: root.id, text: 'Still here' })
    const v = await render(<Threads {...props({ comments: [root, reply] })} />)
    expect(v.$('.review-comment.deleted')!.textContent).toBe('Comment deleted')
    expect(v.$$('button').some((b) => b.textContent === 'Reply')).toBe(false)
  })

  test('editors can delete others’ comments; resolve, reopen and assign', async () => {
    const t = comment({ anchor: 'Document' })
    const done = comment({ anchor: 'Document', resolved: '2026-01-02' })
    const v = await render(<Threads {...props({ comments: [t, done], caps: caps({ edit: true }) })} />)
    expect(v.$$('[aria-label="Delete comment"]')).toHaveLength(1)
    expect(v.$('[aria-label="Edit comment"]')).toBeNull()
    await click(v.button('Resolve'))
    expect(action).toHaveBeenCalledWith('resolve', { id: 'f1', comment: t.id, edit: true })
    const select = v.$<HTMLSelectElement>('select[aria-label="Assign to"]')!
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Unassigned',
      'ann',
      'Me (ben)',
    ])
    await type(select, 'u1')
    await settle()
    expect(action).toHaveBeenCalledWith('assign', { id: 'f1', comment: t.id, value: 'u1' })
    await click(v.button('Resolved'))
    await click(v.button('Reopen'))
    expect(action).toHaveBeenCalledWith('resolve', { id: 'f1', comment: done.id, edit: false })
  })

  test('errors become notices with friendly wording', async () => {
    const t = comment({ anchor: 'Document' })
    const v = await render(<Threads {...props({ comments: [t] })} />)
    action.mockRejectedValueOnce(new RequestError('Stale', 409, 'stale_head'))
    await click(v.button('Resolve'))
    expect(notice(v)).toBe('This file changed. Save a version, then comment again.')
    action.mockRejectedValueOnce(new RequestError('No', 403, 'forbidden'))
    await click(v.button('Resolve'))
    expect(notice(v)).toBe('You can no longer comment on this file.')
    action.mockRejectedValueOnce(new RequestError('Server says no', 500))
    await click(v.button('Resolve'))
    expect(notice(v)).toBe('Server says no')
    action.mockRejectedValueOnce(new Error(''))
    await click(v.button('Resolve'))
    expect(notice(v)).toBe('Something went wrong')
    action.mockRejectedValueOnce(new Error('Offline'))
    await type(v.$<HTMLSelectElement>('select[aria-label="Assign to"]')!, 'u1')
    await settle()
    expect(notice(v)).toBe('Offline')
    // A failed reply keeps the composer open and shows the error there.
    action.mockRejectedValueOnce(new Error('Reply failed'))
    await click(v.button('Reply'))
    await type(v.$<HTMLTextAreaElement>('textarea[aria-label=Reply]')!, 'x')
    await click(v.button('Reply', '.review-composer button'))
    expect(v.$('.review-composer [role=alert]')!.textContent).toBe('Reply failed')
    // Delete failures are reported too.
    vi.stubGlobal('confirm', () => true)
    const mine = comment({ anchor: 'Document', authorId: 'u2' })
    const w = await render(<Threads {...props({ comments: [mine] })} />)
    action.mockRejectedValueOnce(new Error('Delete failed'))
    await click(w.$('[aria-label="Delete comment"]')!)
    expect(notice(w)).toBe('Delete failed')
  })

  test('file-wide comments post without a target; selection comments flush and send the head', async () => {
    action.mockImplementation(async (op: string, data: { value: string }) =>
      op === 'comment' ? comment({ text: data.value }) : {},
    )
    const flush = vi.fn(async () => {})
    const none = await render(
      <Threads {...props({ anchors: adapter({ capture: () => null }), flush })} />,
    )
    await click(none.button('Comment'))
    expect(none.$('.review-quote')).toBeNull()
    await type(none.$<HTMLTextAreaElement>('textarea')!, 'General point')
    await click(none.button('Comment', '.review-composer button'))
    expect(action).toHaveBeenCalledWith('comment', { id: 'f1', value: 'General point', mentions: [] })
    expect(flush).not.toHaveBeenCalled()
    expect(none.$('textarea')).toBeNull()
    expect(location.search).toMatch(/^\?comment=c\d+$/)
    await none.unmount()

    // A sheet target shows the adapter's label as the quote.
    const sheet = await render(
      <Threads
        {...props({
          anchors: adapter({
            capture: () => sheetTarget,
            resolve: () => ({ placed: true, label: 'B2:C3' }),
          }),
          flush,
        })}
      />,
    )
    await click(sheet.button('Comment'))
    expect(sheet.$('.review-quote')!.textContent).toBe('B2:C3')
    await type(sheet.$<HTMLTextAreaElement>('textarea')!, 'Check totals')
    await click(sheet.button('Comment', '.review-composer button'))
    expect(flush).toHaveBeenCalledTimes(1)
    expect(action).toHaveBeenLastCalledWith('comment', {
      id: 'f1',
      value: 'Check totals',
      target: sheetTarget,
      base: 3,
      mentions: [],
    })
    await click(sheet.button('Comment'))
    await click(sheet.button('Cancel', '.review-composer button'))
    expect(sheet.$('textarea')).toBeNull()
    // No anchor adapter at all: file-wide.
    const plain = await render(<Threads {...props({ anchors: null })} />)
    await click(plain.button('Comment'))
    expect(plain.$('.review-quote')).toBeNull()
  })

  test('anchored posts give up on errors other than a stale head', async () => {
    action.mockRejectedValueOnce(new Error('Server down'))
    const flush = vi.fn(async () => {})
    const v = await render(<Threads {...props({ flush })} />)
    await click(v.button('Comment'))
    await type(v.$<HTMLTextAreaElement>('textarea')!, 'x')
    await click(v.button('Comment', '.review-composer button'))
    expect(flush).toHaveBeenCalledTimes(1)
    expect(v.$('.review-composer [role=alert]')!.textContent).toBe('Server down')
    // A stale head without details retries with the current head.
    action
      .mockRejectedValueOnce(new RequestError('Stale', 409, 'stale_head'))
      .mockResolvedValueOnce(comment({ text: 'x' }))
    await click(v.button('Comment', '.review-composer button'))
    expect(flush).toHaveBeenCalledTimes(3)
    expect(action.mock.calls.at(-1)![1]).toMatchObject({ base: 3 })
  })

  test('unplaced threads can be attached to the selection by their author or editors', async () => {
    const reload = vi.fn(async () => {})
    let captured: CommentTarget | null = null
    const anchors = adapter({ capture: () => captured })
    const mine = comment({ anchor: 'Old quote', authorId: 'u2' })
    const theirs = comment({ anchor: 'Other quote', authorId: 'u1' })
    const legacyMine = comment({ anchor: 'Legacy', authorId: null, author: 'ben' })
    const v = await render(
      <Threads {...props({ comments: [mine, theirs, legacyMine], anchors, reload })} />,
    )
    const attach = () => v.$$('button').filter((b) => b.textContent?.includes('Attach to selection'))
    expect(attach()).toHaveLength(2)
    await click(attach()[0])
    expect(notice(v)).toBe('Select the content this discussion is about first.')
    captured = docTarget
    await click(attach()[0])
    expect(action).toHaveBeenCalledWith('commentAttach', {
      id: 'f1',
      comment: mine.id,
      target: docTarget,
      base: 3,
    })
    expect(reload).toHaveBeenCalled()
    // Editors can attach anyone's thread; failures show a notice.
    const w = await render(
      <Threads {...props({ comments: [theirs], anchors, reload, caps: caps({ edit: true }) })} />,
    )
    action.mockRejectedValueOnce(new Error('Attach failed'))
    await click(w.button('Attach to selection'))
    expect(notice(w)).toBe('Attach failed')
    // Without an adapter there is nothing to attach to.
    const x = await render(<Threads {...props({ comments: [mine], anchors: null })} />)
    expect(x.$$('button').some((b) => b.textContent?.includes('Attach'))).toBe(false)
  })
})
