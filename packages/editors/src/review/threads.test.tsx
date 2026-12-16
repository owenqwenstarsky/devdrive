// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import type { Capabilities, CommentInfo, CommentTarget, Member } from '../../../contracts/src/client'
import type { AnchorAdapter, EditorHost } from '../session/types'
import { Composer, mentionQuery, mentionsIn, suggest } from './Composer'
import { buildThreads, filterThreads, highlightMentions, threadFor, Threads } from './Threads'
import { openThread } from './Activity'
import { requestComment } from './compose'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
let root: Root | null = null
let el: HTMLElement | null = null
afterEach(() => {
  act(() => root?.unmount())
  el?.remove()
  root = el = null
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/')
})
function render(node: React.ReactNode) {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  act(() => root!.render(node))
  return el
}
const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
function type(field: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(field, value)
    field.setSelectionRange(value.length, value.length)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const key = (field: HTMLElement, k: string, extra: KeyboardEventInit = {}) =>
  act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...extra })))

const members: Member[] = [
  { id: 'u1', handle: 'ann', level: 3, comment: true },
  { id: 'u2', handle: 'ben', email: 'ben@example.test', level: 2, comment: true },
  { id: 'u3', handle: 'bea', level: 1, comment: false },
]
const target: CommentTarget = {
  v: 1,
  kind: 'doc',
  tab: 't1',
  from: { block: 'b1', offset: 0 },
  to: { block: 'b1', offset: 5 },
  quote: 'Hello',
  prefix: '',
  suffix: '',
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

describe('thread helpers', () => {
  test('groups replies, separates kinds and skips Git discussions', () => {
    n = 0
    const placed = comment({ target, anchor: 'Hello' })
    const general = comment({ anchor: 'Document' })
    const legacy = comment({ anchor: 'Some old quote' })
    const lost = comment({ target: { ...target, quote: 'Gone' } })
    const git = comment({ anchor: 'queue/abc' })
    const reply = comment({ thread: placed.id, authorId: 'u2', mentions: ['u3'] })
    const deleted = comment({ deleted: '2026-01-02T00:00:00.000Z', text: '' })
    const threads = buildThreads([reply, placed, general, legacy, lost, git, deleted], (t) => ({
      placed: t.kind === 'doc' && t.quote === 'Hello',
      label: t.kind === 'doc' ? t.quote : '',
    }))
    expect(threads.map((t) => [t.root.id, t.kind])).toEqual([
      [placed.id, 'placed'],
      [general.id, 'general'],
      [legacy.id, 'unplaced'],
      [lost.id, 'unplaced'],
    ])
    expect(threads[0].replies.map((r) => r.id)).toEqual([reply.id])
    expect(threadFor(threads, reply.id)?.root.id).toBe(placed.id)
    expect(filterThreads(threads, 'mine', 'u2').map((t) => t.root.id)).toEqual([placed.id])
    expect(filterThreads(threads, 'mentions', 'u3').map((t) => t.root.id)).toEqual([placed.id])
  })

  test('mentions', () => {
    expect(mentionQuery('Hi @be', 6)).toEqual({ start: 3, query: 'be' })
    expect(mentionQuery('mail a@b', 8)).toBeNull()
    expect(suggest(members, 'be').map((m) => m.handle)).toEqual(['bea', 'ben'])
    expect(suggest(members, 'ben@').map((m) => m.handle)).toEqual(['ben'])
    expect(mentionsIn('@ann and @bennett and x@bea', members)).toEqual(['u1'])
    const parts = highlightMentions('Hi @ben!', members) as unknown[]
    expect(parts).toHaveLength(3)
  })

  test('notification links open the thread', () => {
    const go = vi.fn()
    openThread(go, { item: 'f1', comment: 'c1', reply: 'c2' })
    expect(go).toHaveBeenCalledWith('/files/f1')
    expect(location.search).toBe('?comment=c2')
  })
})

describe('Composer', () => {
  test('suggests members by keyboard and submits mentions', async () => {
    const submit = vi.fn()
    const view = render(
      <Composer members={members} me="u1" label="Reply" submitLabel="Reply" onSubmit={submit} />,
    )
    const field = view.querySelector('textarea')!
    type(field, 'Thanks @b')
    expect(field.getAttribute('aria-expanded')).toBe('true')
    const options = [...view.querySelectorAll('[role=option]')].map((o) => o.textContent)
    expect(options[0]).toContain('@bea')
    expect(options[0]).toContain('can view')
    key(field, 'ArrowDown')
    key(field, 'Enter')
    expect(field.value).toBe('Thanks @ben ')
    key(field, 'Enter', { ctrlKey: true })
    await flush()
    expect(submit).toHaveBeenCalledWith('Thanks @ben', ['u2'])
    expect(field.value).toBe('')
  })

  test('Escape closes suggestions before cancelling', () => {
    const cancel = vi.fn()
    const view = render(
      <Composer
        members={members}
        label="Reply"
        submitLabel="Reply"
        onSubmit={() => {}}
        onCancel={cancel}
      />,
    )
    const field = view.querySelector('textarea')!
    type(field, '@a')
    key(field, 'Escape')
    expect(field.getAttribute('aria-expanded')).toBe('false')
    expect(cancel).not.toHaveBeenCalled()
    key(field, 'Escape')
    expect(cancel).toHaveBeenCalled()
  })
})

describe('Threads panel', () => {
  const host = {
    item: { id: 'f1' },
    state: { me: { id: 'u2', handle: 'ben' } },
  } as unknown as EditorHost
  const caps = { view: true, comment: true, edit: false } as Capabilities
  function adapter(over: Partial<AnchorAdapter> = {}): AnchorAdapter {
    return {
      capture: () => target,
      resolve: () => ({ placed: true, label: '“Hello”' }),
      reveal: vi.fn(),
      highlight: vi.fn(),
      ...over,
    }
  }

  test('a ?comment= link selects, reveals and highlights the thread', () => {
    n = 0
    const root = comment({ target })
    const reply = comment({ thread: root.id })
    history.replaceState(null, '', '/files/f1?comment=' + reply.id)
    const anchors = adapter()
    const view = render(
      <Threads
        host={host}
        comments={[root, reply]}
        caps={caps}
        members={members}
        anchors={anchors}
        head={3}
        reload={async () => {}}
        flush={async () => {}}
      />,
    )
    expect(view.querySelector('.review-thread.active')).not.toBeNull()
    expect(anchors.reveal).toHaveBeenCalledWith(target)
    expect(location.search).toBe('?comment=' + root.id)
    expect(anchors.highlight).toHaveBeenLastCalledWith([{ id: root.id, target, active: true }])
  })

  test('anchored comments flush first and retry once when the version moved', async () => {
    const bodies: Record<string, unknown>[] = []
    let head = 3
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        bodies.push(body)
        if (body.base !== head)
          return new Response(
            JSON.stringify({
              error: 'Revision changed',
              code: 'stale_head',
              details: { head, base: body.base },
            }),
            { status: 409 },
          )
        return new Response(JSON.stringify(comment({ target, text: body.value })))
      }),
    )
    const flushes = vi.fn(async () => {
      head = 4 // someone saved a version meanwhile
    })
    const reload = vi.fn(async () => {})
    const view = render(
      <Threads
        host={host}
        comments={[]}
        caps={caps}
        members={members}
        anchors={adapter()}
        head={3}
        reload={reload}
        flush={flushes}
      />,
    )
    act(() => (view.querySelector('.review-toolbar button') as HTMLButtonElement).click())
    expect(view.querySelector('.review-quote')?.textContent).toBe('Hello')
    const field = view.querySelector('textarea')!
    type(field, 'Is this right?')
    key(field, 'Enter', { metaKey: true })
    await flush()
    expect(flushes).toHaveBeenCalledTimes(2)
    expect(bodies.map((b) => b.base)).toEqual([3, 4])
    expect(bodies[1]).toMatchObject({ op: 'comment', id: 'f1', value: 'Is this right?', target })
    expect(view.querySelector('.review-error')).toBeNull()
    expect(location.search).toMatch(/^\?comment=c\d+$/)
  })

  test('Insert › Comment opens the composer on the selection, before or after mounting', () => {
    const props = {
      host,
      comments: [],
      caps,
      members,
      head: 3,
      reload: async () => {},
      flush: async () => {},
    }
    requestComment() // the command opens the panel and asks before Threads mounts
    let view = render(<Threads {...props} anchors={adapter()} />)
    expect(view.querySelector('.review-quote')?.textContent).toBe('Hello')
    expect(view.querySelector('textarea')).not.toBeNull()
    act(() => root?.unmount())
    view = render(<Threads {...props} anchors={adapter()} />)
    expect(view.querySelector('textarea')).toBeNull() // the request was consumed once
    act(() => requestComment())
    expect(view.querySelector('.review-quote')?.textContent).toBe('Hello')
    act(() => root?.unmount())
    requestComment() // view-only people never get a composer
    view = render(
      <Threads
        {...props}
        caps={{ view: true, comment: false, edit: false } as Capabilities}
        anchors={adapter()}
      />,
    )
    expect(view.querySelector('textarea')).toBeNull()
  })

  test('view-only people see threads without write controls', () => {
    n = 0
    const view = render(
      <Threads
        host={host}
        comments={[comment({ anchor: 'Document' })]}
        caps={{ view: true, comment: false, edit: false } as Capabilities}
        members={members}
        anchors={null}
        head={1}
        reload={async () => {}}
        flush={async () => {}}
      />,
    )
    expect(view.textContent).toContain('You can view comments but not add them.')
    expect(view.querySelector('.review-thread-actions')).toBeNull()
    expect(view.querySelector('[aria-label="Delete comment"]')).toBeNull()
  })
})
