// reviewCommand against an in-memory stand-in for the Prisma transaction: no database, fixed clock, fixed IDs.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Prisma, type User } from '@prisma/client'
import type { Tx } from '../../database/src/client'
import type { NodeInfo } from './policy'
import {
  anchorFor,
  filterMentions,
  mayDelete,
  mayEdit,
  parseTarget,
  recipients,
  reviewCommand,
  wants,
} from './review'
import { registerRoomSignals } from './live'

type Row = Record<string, any>
type File = NodeInfo & { kind: string; head: number; live: boolean; name: string }

const world = vi.hoisted(() => ({ files: new Map<string, unknown>() }))
vi.mock('./access', async (orig) => {
  const real = await orig<typeof import('./access')>()
  const { capabilities, Fault } = await import('./policy')
  return {
    ...real,
    capable: async (_tx: unknown, user: string, id: string) => {
      const f = world.files.get(id) as File | undefined
      const caps = f ? capabilities([f], user) : null
      if (!f || !caps!.view) throw new Fault('Item unavailable', 404)
      return { item: f, caps, path: [f] }
    },
    event: async () => {},
  }
})

const users = {
  owner: 'u-owner',
  editor: 'u-editor',
  commenter: 'u-commenter',
  viewer: 'u-viewer',
  none: 'u-none',
}
type Role = keyof typeof users
const me = (role: Role) => ({ id: users[role], handle: role }) as User

function file(over: Partial<File> = {}): File {
  return {
    id: 'f1',
    parent: null,
    owner: users.owner,
    trashed: null,
    kind: 'doc',
    head: 3,
    live: false,
    name: 'Plan',
    grants: [
      { user: users.editor, edit: true },
      { user: users.commenter, edit: false, comment: true },
      { user: users.viewer, edit: false },
    ],
    ...over,
  }
}

let tables: Record<string, Row[]>
let ids = 0
let clock = 0
let signals: string[]
const now = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000)
const json = (v: unknown) => (v === Prisma.JsonNull ? null : v)
function matches(row: Row, where: Row = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && 'in' in v) return (v.in as unknown[]).includes(row[k])
    return row[k] === v
  })
}
function table(name: string, defaults: () => Row = () => ({})) {
  const t = (tables[name] ??= [])
  return {
    create: async ({ data }: Row) => {
      const row = { id: name + ++ids, created: now(), ...defaults(), ...data }
      for (const k of Object.keys(row)) row[k] = json(row[k])
      t.push(row)
      return { ...row }
    },
    createMany: async ({ data }: Row) => {
      for (const d of data) t.push({ id: name + ++ids, created: now(), read: null, ...d })
      return { count: data.length }
    },
    findUnique: async ({ where }: Row) => {
      const r = t.find((x) => matches(x, where))
      return r ? { ...r } : null
    },
    findMany: async ({ where }: Row = {}) => t.filter((x) => matches(x, where)).map((x) => ({ ...x })),
    update: async ({ where, data }: Row) => {
      const r = t.find((x) => matches(x, where))!
      Object.assign(r, data)
      return { ...r }
    },
    updateMany: async ({ where, data }: Row) => {
      const list = t.filter((x) => matches(x, where))
      for (const r of list) Object.assign(r, data)
      return { count: list.length }
    },
    upsert: async ({ where, create, update }: Row) => {
      const r = t.find((x) => matches(x, where))
      if (r) Object.assign(r, update)
      else t.push({ ...create })
      return {}
    },
  }
}
const commentDefaults = () => ({
  updated: null,
  thread: null,
  resolved: null,
  resolvedBy: null,
  assignee: null,
  mentions: [],
  target: null,
  base: null,
  deleted: null,
})
const tx = () =>
  ({
    comment: table('comment', commentDefaults),
    notification: table('notification'),
    preference: table('preference'),
  }) as unknown as Tx

const run = (role: Role, op: string, body: Row) => reviewCommand(tx(), me(role), op, body)
const outcome = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { status?: number }) => e.status ?? 'error',
  )

const docTarget = {
  v: 1,
  kind: 'doc',
  tab: 't1',
  from: { block: 'b1', offset: 0 },
  to: { block: 'b1', offset: 5 },
  quote: 'Hello',
  prefix: '',
  suffix: ' world',
}

beforeEach(() => {
  tables = {}
  ids = 0
  clock = 0
  signals = []
  world.files.clear()
  world.files.set('f1', file())
  registerRoomSignals({
    reload() {},
    revoke() {},
    review: (item) => void signals.push(item),
    checkpoint() {},
  })
})

/** A discussion started by the commenter, with a reply by the editor. */
async function seedThread() {
  const root = (await run('commenter', 'comment', { id: 'f1', value: 'Root' })) as { id: string }
  const reply = (await run('editor', 'comment', { id: 'f1', value: 'Reply', thread: root.id })) as {
    id: string
  }
  tables.notification = []
  return { root: root.id, reply: reply.id }
}

describe('permission matrix', () => {
  const roles: Role[] = ['owner', 'editor', 'commenter', 'viewer', 'none']
  const cases: [string, (t: { root: string; reply: string }) => Row, Record<Role, 'ok' | number>][] = [
    [
      'comment',
      () => ({ id: 'f1', value: 'Hi' }),
      { owner: 'ok', editor: 'ok', commenter: 'ok', viewer: 403, none: 404 },
    ],
    [
      'comment (reply)',
      (t) => ({ id: 'f1', value: 'Hi', thread: t.root }),
      { owner: 'ok', editor: 'ok', commenter: 'ok', viewer: 403, none: 404 },
    ],
    [
      'comments',
      () => ({ id: 'f1' }),
      { owner: 'ok', editor: 'ok', commenter: 'ok', viewer: 'ok', none: 404 },
    ],
    [
      'commentEdit',
      (t) => ({ id: 'f1', comment: t.root, value: 'Edited' }),
      { owner: 403, editor: 403, commenter: 'ok', viewer: 403, none: 404 },
    ],
    [
      'commentDelete',
      (t) => ({ id: 'f1', comment: t.root }),
      { owner: 'ok', editor: 'ok', commenter: 'ok', viewer: 403, none: 404 },
    ],
    [
      'commentDelete (other author)',
      (t) => ({ id: 'f1', comment: t.reply }),
      { owner: 'ok', editor: 'ok', commenter: 403, viewer: 403, none: 404 },
    ],
    [
      'commentAttach',
      (t) => ({ id: 'f1', comment: t.root, target: docTarget, base: 3 }),
      { owner: 'ok', editor: 'ok', commenter: 'ok', viewer: 403, none: 404 },
    ],
    [
      'resolve',
      (t) => ({ id: 'f1', comment: t.reply, edit: true }),
      { owner: 'ok', editor: 'ok', commenter: 'ok', viewer: 403, none: 404 },
    ],
    [
      'assign',
      (t) => ({ id: 'f1', comment: t.root, value: users.editor }),
      { owner: 'ok', editor: 'ok', commenter: 'ok', viewer: 403, none: 404 },
    ],
  ]
  for (const [name, body, expected] of cases)
    test.each(roles)(name + ' as %s', async (role) => {
      const t = await seedThread()
      const op = name.split(' ')[0]
      expect(await outcome(run(role, op, body(t)))).toBe(expected[role])
    })

  test('a refused write leaves no trace and sends no signal', async () => {
    const t = await seedThread()
    const before = JSON.stringify(tables)
    signals = []
    await outcome(run('viewer', 'resolve', { id: 'f1', comment: t.root, edit: true }))
    await outcome(run('viewer', 'comment', { id: 'f1', value: 'x' }))
    expect(JSON.stringify(tables)).toBe(before)
    expect(signals).toEqual([])
  })

  test('comments in another file are unavailable', async () => {
    const t = await seedThread()
    world.files.set('f2', file({ id: 'f2' }))
    expect(await outcome(run('owner', 'resolve', { id: 'f2', comment: t.root, edit: true }))).toBe(404)
  })
})

describe('comments', () => {
  test('mentions are limited to people who can view the file', async () => {
    const c = (await run('commenter', 'comment', {
      id: 'f1',
      value: 'Look @viewer @none',
      mentions: [users.viewer, users.none, users.commenter, users.viewer],
    })) as { mentions: string[] }
    expect(c.mentions).toEqual([users.viewer])
    expect(tables.notification.map((n) => [n.user, n.kind])).toEqual([[users.viewer, 'mention']])
  })

  test('replies notify participants according to their preference', async () => {
    await run('owner', 'preference', { value: 'all' })
    const root = (await run('owner', 'comment', { id: 'f1', value: 'Root' })) as { id: string }
    await run('editor', 'comment', { id: 'f1', value: 'Me too', thread: root.id })
    // The editor keeps the default (mentions and assignments only), so the commenter's reply reaches only the owner.
    await run('commenter', 'comment', { id: 'f1', value: 'Reply', thread: root.id })
    expect(tables.notification.map((n) => [n.user, n.kind])).toEqual([
      [users.owner, 'reply'],
      [users.owner, 'reply'],
    ])
    expect(await run('editor', 'preference', {})).toEqual({ value: 'mentions' })
  })

  test('assignment needs someone who can comment, and notifies them', async () => {
    const t = await seedThread()
    expect(
      await outcome(run('owner', 'assign', { id: 'f1', comment: t.root, value: users.viewer })),
    ).toBe(400)
    expect(await outcome(run('owner', 'assign', { id: 'f1', comment: t.root, value: users.none }))).toBe(
      400,
    )
    const r = (await run('owner', 'assign', {
      id: 'f1',
      comment: t.reply,
      value: users.commenter,
    })) as Row
    expect(r.id).toBe(t.root)
    expect(r.assignee).toBe(users.commenter)
    expect(tables.notification.map((n) => [n.user, n.kind])).toEqual([[users.commenter, 'assign']])
  })

  test('anchoring against unsaved content is refused unless the file is live', async () => {
    const stale = run('commenter', 'comment', { id: 'f1', value: 'x', target: docTarget, base: 2 })
    await expect(stale).rejects.toMatchObject({ code: 'stale_head', details: { head: 3, base: 2 } })
    const c = (await run('commenter', 'comment', {
      id: 'f1',
      value: 'x',
      target: docTarget,
      base: 3,
    })) as Row
    expect(c).toMatchObject({ base: 3, anchor: 'Hello', target: docTarget })
    world.files.set('f1', file({ live: true }))
    const live = (await run('commenter', 'comment', {
      id: 'f1',
      value: 'y',
      target: docTarget,
      base: 1,
    })) as Row
    expect(live.base).toBe(3)
  })

  test('targets are validated for the file kind', async () => {
    await expect(
      run('owner', 'comment', { id: 'f1', value: 'x', target: { ...docTarget, v: 2 }, base: 3 }),
    ).rejects.toMatchObject({ code: 'invalid' })
    const sheet = { v: 1, kind: 'sheet', tab: 't1', range: { r0: 'r1', c0: 'c1', r1: 'r1', c1: 'c1' } }
    await expect(
      run('owner', 'comment', { id: 'f1', value: 'x', target: sheet, base: 3 }),
    ).rejects.toMatchObject({
      details: { issues: ['Target is for a sheet, not a doc'] },
    })
    expect(() => parseTarget({ ...docTarget, tab: '../x' }, 'doc')).toThrow()
  })

  test('deleted comments keep their place but lose their text; replies to them are refused', async () => {
    const t = await seedThread()
    await run('commenter', 'commentDelete', { id: 'f1', comment: t.root })
    const list = (await run('viewer', 'comments', { id: 'f1' })) as Row[]
    expect(list.map((c) => [c.text, !!c.deleted])).toEqual([
      ['', true],
      ['Reply', false],
    ])
    expect(await outcome(run('owner', 'comment', { id: 'f1', value: 'x', thread: t.root }))).toBe(400)
    expect(
      await outcome(run('commenter', 'commentEdit', { id: 'f1', comment: t.root, value: 'Back' })),
    ).toBe(400)
  })

  test('editing adds notifications only for newly mentioned members', async () => {
    const c = (await run('commenter', 'comment', {
      id: 'f1',
      value: 'Hi @viewer',
      mentions: [users.viewer],
    })) as Row
    await run('commenter', 'commentEdit', {
      id: 'f1',
      comment: c.id,
      value: 'Hi @viewer @editor',
      mentions: [users.viewer, users.editor],
    })
    expect(tables.notification.map((n) => n.user)).toEqual([users.viewer, users.editor])
  })

  test('Git discussions keep their anchor and need no target', async () => {
    const c = (await run('editor', 'comment', {
      id: 'f1',
      value: 'Please rebase',
      anchor: 'queue/abc123',
    })) as Row
    expect(c).toMatchObject({ anchor: 'queue/abc123', target: null, base: null, thread: null })
    const r = (await run('owner', 'comment', {
      id: 'f1',
      value: 'Done',
      thread: c.id,
      anchor: 'ignored',
    })) as Row
    expect(r).toMatchObject({ anchor: 'queue/abc123', thread: c.id })
    expect(signals).toEqual(['f1', 'f1'])
  })
})

describe('notifications', () => {
  test('hide files the person can no longer open and deleted comments', async () => {
    const a = (await run('owner', 'comment', {
      id: 'f1',
      value: 'Hi @viewer',
      mentions: [users.viewer],
    })) as Row
    world.files.set('f2', file({ id: 'f2', name: 'Other' }))
    await run('owner', 'comment', { id: 'f2', value: 'There @viewer', mentions: [users.viewer] })
    const b = (await run('owner', 'comment', {
      id: 'f1',
      value: 'Gone @viewer',
      mentions: [users.viewer],
    })) as Row
    await run('owner', 'commentDelete', { id: 'f1', comment: b.id })
    world.files.set('f2', file({ id: 'f2', grants: [] }))
    const list = (await run('viewer', 'notifications', {})) as Row[]
    expect(list).toEqual([
      expect.objectContaining({
        item: 'f1',
        itemName: 'Plan',
        comment: a.id,
        reply: null,
        kind: 'mention',
      }),
    ])
    expect(await run('viewer', 'notificationsRead', { value: 'all' })).toEqual({ count: 3 })
    expect(await run('viewer', 'notifications', {})).toEqual([])
  })
})

describe('pure rules', () => {
  test('preferences', () => {
    expect(wants(undefined, 'reply')).toBe(false)
    expect(wants(undefined, 'mention')).toBe(true)
    expect(wants('none', 'assign')).toBe(false)
    expect(wants('all', 'reply')).toBe(true)
  })
  test('mentions and recipients', () => {
    const members = new Set(['a', 'b', 'c'])
    expect(filterMentions(['b', 'x', 'a', 'b'], members, 'a')).toEqual(['b'])
    expect(
      recipients({ author: 'a', mentions: ['b'], participants: ['a', 'b', 'c', 'x'], members }),
    ).toEqual([
      { user: 'b', kind: 'mention' },
      { user: 'c', kind: 'reply' },
    ])
  })
  test('authorship', () => {
    const c = { authorId: null, author: 'legacy' }
    expect(mayEdit(c, { id: 'x', handle: 'legacy' })).toBe(true)
    expect(mayEdit({ authorId: 'u1', author: 'legacy' }, { id: 'x', handle: 'legacy' })).toBe(false)
    expect(
      mayDelete({ authorId: 'u1', author: 'a' }, { id: 'u2', handle: 'b' }, { edit: true } as never),
    ).toBe(true)
    expect(anchorFor(undefined, '')).toBe('Document')
  })
})
