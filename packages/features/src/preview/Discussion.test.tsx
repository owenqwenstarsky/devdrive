// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Detail, Item, State } from '../../../contracts/src/client'
import { Comments, History, sentence } from './Discussion'
import { MountedAccess, PublicLinks } from '../drive/ShareParts'

const calls = vi.hoisted(() => [] as [string, Record<string, unknown>][])
const replies = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../../contracts/src/client', async (actual) => ({
  ...(await actual<object>()),
  action: async (op: string, data: Record<string, unknown> = {}) => {
    calls.push([op, data])
    return replies.get(op) ?? {}
  },
}))

const x: Item = {
  id: 'f',
  name: 'notes.txt',
  owner: 'mount:m',
  parent: 'root',
  head: 2,
  kind: 'file',
  size: 4,
  level: 1,
  updated: '2026-01-01',
  trashed: null,
  tags: [],
  star: false,
  mount: 'm',
}
const s = { me: { id: 'me', handle: 'me', email: 'me@example.com', admin: false } } as State
const members = [
  { id: 'me', handle: 'me', level: 1, comment: true },
  { id: 'ann', handle: 'ann', level: 2, comment: true },
  { id: 'root', handle: 'root', level: 3, comment: true },
]
const detail = (over: Partial<Detail> = {}): Detail =>
  ({
    head: 2,
    comments: [],
    grants: [],
    revisions: [],
    caps: { view: true, comment: true, edit: false, share: false, owner: false },
    members,
    ...over,
  }) as Detail

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const run = async (fn: () => Promise<unknown>) => void (await fn())
const find = (sel: string) => host.querySelector<HTMLElement>(sel)
const text = () => host.textContent || ''
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim().startsWith(label) || b.getAttribute('aria-label') === label,
  ) ?? null
const flush = () => act(async () => {})
function type(el: HTMLElement | null, value: string) {
  const input = el as HTMLInputElement | HTMLTextAreaElement
  const proto = Object.getPrototypeOf(input) as object
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
function choose(el: HTMLElement | null, value: string) {
  const select = el as HTMLSelectElement
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  calls.length = 0
  replies.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('file discussions', () => {
  it('posts a comment with the people it mentions and reloads', async () => {
    const reload = vi.fn(async () => {})
    await act(async () => root.render(<Comments x={x} d={detail()} s={s} reload={reload} run={run} />))
    expect(text()).toContain('No comments yet.')
    await act(async () => type(find('textarea'), 'Looks good'))
    await act(async () => choose(find('select[aria-label="Mention someone"]'), 'ann'))
    // The person picker never offers the author.
    expect(find('select[aria-label="Mention someone"]')!.textContent).not.toContain('me')
    expect((find('textarea') as HTMLTextAreaElement).value).toBe('Looks good @ann ')
    await act(async () => button('Comment')!.click())
    expect(calls).toContainEqual([
      'comment',
      { id: 'f', value: 'Looks good @ann', mentions: ['ann'], thread: undefined },
    ])
    expect(reload).toHaveBeenCalled()
  })
  it('replies, resolves and deletes only what the person may', async () => {
    const d = detail({
      comments: [
        {
          id: 'c1',
          author: 'ann',
          authorId: 'ann',
          text: 'Check this',
          anchor: '',
          created: '2026-01-01',
          mentions: [],
        },
        {
          id: 'c2',
          author: 'me',
          authorId: 'me',
          text: 'Done',
          anchor: '',
          created: '2026-01-02',
          thread: 'c1',
          mentions: [],
        },
      ],
    })
    await act(async () => root.render(<Comments x={x} d={d} s={s} reload={async () => {}} run={run} />))
    // Viewers may delete their own comments but not someone else's.
    expect(host.querySelectorAll('[aria-label="Delete comment"]').length).toBe(1)
    await act(async () => button('Resolve')!.click())
    expect(calls).toContainEqual(['resolve', { id: 'f', comment: 'c1', edit: true }])
    await act(async () => button('Reply')!.click())
    await act(async () => type(find('textarea[aria-label="Reply to this discussion"]'), 'Thanks'))
    await act(async () =>
      find('textarea[aria-label="Reply to this discussion"]')!.closest('form')!.requestSubmit(),
    )
    expect(calls).toContainEqual(['comment', { id: 'f', value: 'Thanks', mentions: [], thread: 'c1' }])
  })
  it('lets people who cannot comment read without a composer', async () => {
    const d = detail({
      caps: { view: true, comment: false, edit: false, share: false, owner: false } as Detail['caps'],
    })
    await act(async () => root.render(<Comments x={x} d={d} s={s} reload={async () => {}} run={run} />))
    expect(find('textarea')).toBeNull()
    expect(text()).toContain('You can view comments but not add them.')
  })
  it('shows activity, with host changes in plain language', async () => {
    replies.set('activity', [
      { id: '2', action: 'upload', actor: null, host: true, created: '2026-01-02' },
      { id: '1', action: 'transfer', actor: 'ann', host: false, created: '2026-01-01' },
    ])
    await act(async () => root.render(<History id="f" />))
    await flush()
    expect(calls).toContainEqual(['activity', { id: 'f' }])
    expect(text()).toContain('Changed on the host')
    expect(text()).toContain('ann copied or moved this between storage locations')
    expect(sentence({ id: '3', action: 'mystery', actor: null, host: false, created: '' })).toBe(
      'Someone mystery',
    )
    expect(
      sentence({ id: '4', action: 'rename', actor: 'ann', host: false, created: '', via: 'Codex' }),
    ).toBe('ann via Codex renamed this')
  })
})

describe('mounted sharing', () => {
  it('lists access and notifies a member instead of granting access', async () => {
    await act(async () => root.render(<MountedAccess x={x} me="me" members={members} run={run} />))
    await flush()
    expect(text()).toContain('Administrators manage access to mounted folders')
    expect(text()).toContain('Editor')
    expect(text()).toContain('Administrator')
    expect(find('input[type="email"]')).toBeNull()
    await act(async () => choose(find('select[name="to"]'), 'ann'))
    await act(async () => type(find('input[name="note"]'), 'For review'))
    await act(async () => find('select[name="to"]')!.closest('form')!.requestSubmit())
    expect(calls).toContainEqual(['notify', { id: 'f', value: 'ann', note: 'For review' }])
    expect(text()).toContain('Sent to ann.')
  })
  it('creates, lists and revokes single public links', async () => {
    replies.set('links', [
      { id: 'l1', version: 2, created: '2026-01-01', expires: '2026-01-02', creator: 'ann' },
    ])
    replies.set('link', { code: 'secret' })
    await act(async () => root.render(<PublicLinks x={x} run={run} />))
    await flush()
    expect(text()).toContain('Version 2 · by ann')
    expect(text()).toContain('stops working if the file changes')
    // "Revoke" removes one link; "Revoke all links" is separate.
    await act(async () => find('.links button')!.click())
    expect(calls).toContainEqual(['unlink', { id: 'f', value: 'l1' }])
    await act(async () => button('Create link')!.click())
    expect(calls).toContainEqual(['link', { id: 'f' }])
    expect(find('.copy-field code')?.textContent).toMatch(/\/api\/v1\/public\/secret$/)
  })
})
