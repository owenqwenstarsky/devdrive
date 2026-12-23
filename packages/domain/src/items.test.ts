// command() against an in-memory stand-in for the Prisma transaction: no database, fixed clock, fixed IDs.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { User } from '@prisma/client'
import type { RichNode } from '../../editors/src/model/richtext'
import type { DocFile, SheetFile } from '../../editors/src/model/v2'
import { fixtures, oversized, malformed } from '../../editors/src/fixtures'
import { openBody } from '../../editors/src/schema'
import { blankTab } from '../../editors/src/model/defaults'
import type { Detail } from '../../contracts/src/client'
import { toResponse } from './errors'
import { command, list } from './items'
import { registerRoomSignals } from './live'
import { visible } from './access'

type Row = Record<string, any>
const fake = vi.hoisted(() => {
  let clock = 0
  const now = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000)
  const tables: Record<string, Row[]> = {}
  const t = (name: string) => (tables[name] ??= [])
  const cond = (v: unknown) => v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)
  function match(name: string, row: Row, where: Row = {}): boolean {
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue
      // Columns a fixture leaves out are NULL, as in PostgreSQL (e.g. Item.mount).
      if (!(k in row)) row = { ...row, [k]: null }
      if (k === 'target' && name === 'revision') {
        if (!match('item', t('item').find((i) => i.id === row.item) ?? {}, v)) return false
      } else if (k.includes('_') && cond(v)) {
        if (!match(name, row, v)) return false
      } else if (cond(v)) {
        const o = v as Row
        if ('in' in o && !o.in.includes(row[k])) return false
        if ('lte' in o && !(row[k] <= o.lte)) return false
        if ('lt' in o && !(row[k] < o.lt)) return false
        if ('gt' in o && !(row[k] > o.gt)) return false
        if ('not' in o && o.not !== undefined && row[k] === o.not) return false
      } else if (row[k] !== v) return false
    }
    return true
  }
  const unique: Record<string, string[][]> = {
    revision: [
      ['item', 'number'],
      ['item', 'request'],
    ],
    draft: [['item', 'user', 'session']],
    grant: [['item', 'user']],
    favorite: [['user', 'item']],
  }
  const defaults: Record<string, () => Row> = {
    item: () => ({
      id: 'new' + clock,
      tags: [],
      size: 0n,
      head: 0,
      trashed: null,
      live: false,
      updated: now(),
    }),
    revision: () => ({
      key: null,
      digest: null,
      body: null,
      created: now(),
      label: null,
      format: null,
      request: null,
    }),
    draft: () => ({
      session: 'legacy',
      sequence: 0,
      format: 1,
      device: '',
      created: now(),
      updated: now(),
    }),
    comment: () => ({
      id: 'cm' + clock,
      created: now(),
      thread: null,
      authorId: null,
      updated: null,
      resolved: null,
      resolvedBy: null,
      assignee: null,
      mentions: [],
      target: null,
      base: null,
      deleted: null,
    }),
    grant: () => ({ comment: false }),
    apiKey: () => ({ id: 'key' + clock, created: now(), revoked: null }),
  }
  function project(name: string, row: Row | undefined, q: Row = {}) {
    if (!row) return null
    let out: Row = { ...row }
    if (q.include?.grants)
      out.grants = t('grant')
        .filter((g) => g.item === row.id)
        .map((g) => ({ ...g }))
    if (q.select)
      out = Object.fromEntries(
        Object.keys(q.select)
          .filter((k) => q.select[k])
          .map((k) => [k, row[k]]),
      )
    return out
  }
  function sorted(rows: Row[], orderBy?: Row | Row[]) {
    const order = Array.isArray(orderBy) ? orderBy[0] : orderBy
    if (!order) return rows
    const [k, dir] = Object.entries(order)[0]
    return [...rows].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (dir === 'desc' ? -1 : 1))
  }
  function table(name: string) {
    const find = (where: Row) => t(name).find((r) => match(name, r, where))
    const self = {
      findUnique: async (q: Row) => project(name, find(q.where), q),
      findFirst: async (q: Row = {}) =>
        project(
          name,
          sorted(
            t(name).filter((r) => match(name, r, q.where)),
            q.orderBy,
          )[0],
          q,
        ),
      findUniqueOrThrow: async (q: Row) => {
        const r = find(q.where)
        if (!r) throw Object.assign(new Error('not found'), { code: 'P2025' })
        return project(name, r, q)
      },
      findFirstOrThrow: async (q: Row = {}) => self.findUniqueOrThrow({ ...q, where: q.where ?? {} }),
      findMany: async (q: Row = {}) =>
        sorted(
          t(name).filter((r) => match(name, r, q.where)),
          q.orderBy,
        ).map((r) => project(name, r, q)),
      count: async (q: Row = {}) => t(name).filter((r) => match(name, r, q.where)).length,
      create: async (q: Row) => {
        const row = { ...defaults[name]?.(), ...q.data }
        for (const keys of unique[name] ?? [])
          if (
            keys.every((k) => row[k] != null) &&
            t(name).some((r) => keys.every((k) => r[k] === row[k]))
          )
            throw Object.assign(new Error('unique'), { code: 'P2002' })
        t(name).push(row)
        return { ...row }
      },
      update: async (q: Row) => {
        const r = find(q.where)
        if (!r) throw Object.assign(new Error('not found'), { code: 'P2025' })
        Object.assign(r, q.data, 'updated' in r ? { updated: now() } : {})
        return { ...r }
      },
      upsert: async (q: Row) =>
        find(q.where)
          ? self.update({ where: q.where, data: q.update })
          : self.create({ data: q.create }),
      delete: async (q: Row) => {
        const r = find(q.where)
        tables[name] = t(name).filter((x) => x !== r)
        return r
      },
      updateMany: async (q: Row) => {
        const rows = t(name).filter((r) => match(name, r, q.where))
        for (const r of rows) Object.assign(r, q.data)
        return { count: rows.length }
      },
      deleteMany: async (q: Row = {}) => {
        const before = t(name).length
        tables[name] = t(name).filter((r) => !match(name, r, q.where))
        return { count: before - t(name).length }
      },
      aggregate: async (q: Row) => ({
        _sum: {
          size: t(name)
            .filter((r) => match(name, r, q.where))
            .reduce((s: bigint | null, r) => (s ?? 0n) + BigInt(r.size), null),
        },
      }),
    }
    return self
  }
  const state = {
    reviewOps: new Set<string>(),
    reviewCommand: vi.fn(async (..._args: unknown[]) => ({ routed: 'review' })),
    liveOps: new Set<string>(),
    liveCommand: vi.fn(async (..._args: unknown[]) => ({ routed: 'live' })),
    /** Full-text preview search: item IDs whose current preview matches. */
    queryRaw: vi.fn(async (..._args: unknown[]): Promise<{ item: string }[]> => []),
    transaction: vi.fn(async (fn: (tx: unknown) => unknown, _options?: unknown) => fn(tx)),
  }
  const tx: Row = new Proxy({} as Row, {
    get: (_, name: string) =>
      name === '$queryRaw' ? state.queryRaw : name === '$transaction' ? state.transaction : table(name),
  })
  const reset = () => {
    for (const k of Object.keys(tables)) delete tables[k]
    clock = 0
  }
  return { tx, t, reset, state }
})

vi.mock('../../database/src/client', () => ({
  db: fake.tx,
  write: (fn: (tx: unknown) => unknown) => fn(fake.tx),
}))
vi.mock('../../auth/src/server', () => ({
  DESKTOP: 'desktop',
  hash: (s: string) => 'h:' + s,
  secret: () => 'secret-code-0123456789abcdefghijklmnop',
  mcpResource: () => 'https://drive.example.test/mcp',
  isAgentScope: () => false,
}))
// OAuth applications are tested in packages/auth.
const apps = vi.hoisted(() => ({ list: vi.fn(), command: vi.fn() }))
vi.mock('../../auth/src/apps', () => ({
  oauthAppOps: new Set(['createOauthApp', 'deleteOauthApp']),
  oauthApps: apps.list,
  oauthAppCommand: apps.command,
}))
// Listing and disconnecting agents is tested in packages/auth; here only the ops around them.
const agents = vi.hoisted(() => ({ connected: vi.fn(), disconnect: vi.fn() }))
vi.mock('../../auth/src/agents', () => ({
  connectedAgents: agents.connected,
  disconnectAgent: agents.disconnect,
}))
vi.mock('./review', async (actual) => ({
  ...(await actual<typeof import('./review')>()),
  reviewOps: fake.state.reviewOps,
  reviewCommand: fake.state.reviewCommand,
}))
vi.mock('./live', async (actual) => ({
  ...(await actual<typeof import('./live')>()),
  liveOps: fake.state.liveOps,
  liveCommand: fake.state.liveCommand,
}))
vi.mock('../../editors/src/docs/suggestionsCore', () => {
  type N = RichNode
  const kinds = new Set(['insertion', 'deletion', 'formatChange'])
  const reject = (n: N): N | null => {
    if (n.marks?.some((m) => m.type === 'insertion')) return null
    const out: N = { ...n }
    const marks = n.marks?.filter((m) => !kinds.has(m.type))
    if (marks?.length) out.marks = marks
    else delete out.marks
    if (n.content) out.content = n.content.map(reject).filter((c): c is N => !!c)
    return out
  }
  const list = (n: N, acc: { id: string; author: string; type: string }[] = []) => {
    for (const m of n.marks ?? [])
      if (kinds.has(m.type))
        acc.push({ id: String(m.attrs?.id), author: String(m.attrs?.author), type: m.type })
    n.content?.forEach((c) => list(c, acc))
    return acc
  }
  return { rejectAllSuggestions: (d: N) => reject(d), listSuggestions: (d: N) => list(d) }
})
vi.mock('../../editors/src/sheets/protection', () => ({
  protectedViolations: (before: SheetFile, after: SheetFile, user: string) =>
    before.tabs.flatMap((tab, i) =>
      tab.protected.some((p) => !p.editors.includes(user)) &&
      JSON.stringify(tab.cells) !== JSON.stringify(after.tabs[i]?.cells)
        ? [tab.name + ' is protected']
        : [],
    ),
}))

const users = {
  o: { id: 'o', handle: 'olivia', email: 'o@example.test', admin: false, quota: null },
  e: { id: 'e', handle: 'eli', email: 'e@example.test', admin: false, quota: null },
  v: { id: 'v', handle: 'vera', email: 'v@example.test', admin: false, quota: null },
  c: { id: 'c', handle: 'cam', email: 'c@example.test', admin: false, quota: null },
  s: { id: 's', handle: 'sam', email: 's@example.test', admin: false, quota: null },
}
type Who = keyof typeof users
const me = (who: Who) => users[who] as unknown as User

const v1doc = JSON.stringify(fixtures.doc.existing)
const migrated = (body: string, kind = 'doc', revision = 1) => {
  const o = openBody(body, kind, { file: 'doc1', revision })
  if (o.status !== 'ready') throw new Error('fixture')
  return o.file
}
const v2doc = (edit = '') => {
  const f = migrated(v1doc) as DocFile
  if (edit) f.tabs[0].doc.content![0].content = [{ type: 'text', text: edit }]
  return JSON.stringify(f)
}
const tab = { ...blankTab('Budget', 3, 3), protected: [{ id: 'p1', editors: [], description: '' }] }
const sheet = (value?: string): string =>
  JSON.stringify({
    version: 2,
    kind: 'sheet',
    tabs: [{ ...tab, cells: value ? { [tab.rows[0] + ':' + tab.cols[0]]: { v: value } } : {} }],
    names: [],
    styles: [],
    settings: { locale: 'en-US', iterative: false },
  } satisfies SheetFile)

beforeEach(() => {
  fake.reset()
  fake.state.reviewOps.clear()
  fake.state.liveOps.clear()
  fake.state.reviewCommand.mockClear()
  fake.t('user').push(...Object.values(users).map((u) => ({ ...u })))
  fake.t('instance').push({ id: 1, quota: 0n, name: 'Drive', retention: 30, banner: '' })
  const item = (
    id: string,
    kind: string,
    parent: string | null,
    body?: string,
    format: number | null = null,
  ) => {
    fake.t('item').push({
      id,
      owner: 'o',
      parent,
      name: id,
      kind,
      tags: [],
      size: 0n,
      head: body ? 1 : 0,
      trashed: null,
      live: false,
      updated: new Date(0),
    })
    if (body)
      fake.t('revision').push({
        item: id,
        number: 1,
        size: BigInt(body.length),
        key: null,
        digest: null,
        body,
        author: 'o',
        created: new Date(0),
        label: null,
        format,
        request: null,
      })
  }
  item('f1', 'folder', null)
  item('doc1', 'doc', 'f1', v1doc)
  item('sheet1', 'sheet', null, sheet(), 2)
  fake
    .t('grant')
    .push(
      { item: 'f1', user: 'v', edit: false, comment: false },
      { item: 'doc1', user: 'e', edit: true, comment: true },
      { item: 'doc1', user: 'c', edit: false, comment: true },
      { item: 'sheet1', user: 'e', edit: true, comment: true },
    )
})

const run = <T = Row>(who: Who, body: Row) => command(me(who), body) as Promise<T>
async function fail(who: Who, body: Row) {
  try {
    await command(me(who), body)
  } catch (e) {
    return toResponse(e)
  }
  throw new Error('did not fail')
}
const drafts = (item = 'doc1') => fake.t('draft').filter((d) => d.item === item)
const head = (item = 'doc1') => fake.t('item').find((i) => i.id === item)!.head
const draft = (who: Who, extra: Row) =>
  run(who, { op: 'draft', id: 'doc1', base: 1, writer: 2, ...extra })
const save = (who: Who, extra: Row) => run(who, { op: 'save', id: 'doc1', base: 1, writer: 2, ...extra })

describe('drafts', () => {
  test('acknowledged per session and listed newest first in detail', async () => {
    const ack = await draft('o', { value: v2doc('A1'), session: 'tabA', sequence: 1, device: 'Safari' })
    expect(ack).toMatchObject({ session: 'tabA', sequence: 1 })
    await draft('o', { value: v2doc('B1'), session: 'tabB', sequence: 1 })
    await draft('o', { value: v2doc('A2'), session: 'tabA', sequence: 2 })
    const d = await run<Detail>('o', { op: 'detail', id: 'doc1' })
    expect(d.drafts?.map((x) => [x.session, x.sequence])).toEqual([
      ['tabA', 2],
      ['tabB', 1],
    ])
    expect(d.draft?.session).toBe('tabA')
    expect(d.drafts?.[0]).toMatchObject({ format: 2, base: 1, device: 'Safari' })
    expect(typeof d.drafts?.[0].updated).toBe('string')
  })
  test('late draft is rejected with the stored sequence; exact retry is acknowledged', async () => {
    await draft('o', { value: v2doc('new'), session: 'tabA', sequence: 5 })
    expect(
      await fail('o', {
        op: 'draft',
        id: 'doc1',
        base: 1,
        writer: 2,
        value: v2doc('old'),
        session: 'tabA',
        sequence: 4,
      }),
    ).toMatchObject({
      status: 409,
      body: { code: 'stale_draft', details: { sequence: 5 } },
    })
    const before = drafts()[0].updated
    expect(await draft('o', { value: v2doc('new'), session: 'tabA', sequence: 5 })).toMatchObject({
      sequence: 5,
    })
    expect(drafts()[0].updated).toBe(before)
  })
  test('old clients without session or sequence keep working on the legacy session', async () => {
    await run('o', { op: 'draft', id: 'doc1', base: 1, value: v1doc })
    await run('o', {
      op: 'draft',
      id: 'doc1',
      base: 1,
      value: JSON.stringify({ ...fixtures.doc.blank }),
    })
    expect(drafts()).toHaveLength(1)
    expect(drafts()[0]).toMatchObject({ session: 'legacy', format: 1 })
  })
  test('drafts against an older base are allowed; unknown bases are not', async () => {
    await save('o', { value: v2doc('v2'), session: 'x', sequence: 1 })
    await draft('o', { value: v2doc('old base'), session: 'tabB', sequence: 1, base: 1 })
    expect(
      (
        await fail('o', {
          op: 'draft',
          id: 'doc1',
          base: 9,
          writer: 2,
          value: v2doc(),
          session: 'z',
          sequence: 1,
        })
      ).body.code,
    ).toBe('invalid')
  })
  test('corrupt and oversized multibyte bodies are refused before storage', async () => {
    expect(
      (
        await fail('o', {
          op: 'draft',
          id: 'doc1',
          base: 1,
          value: malformed.notJson,
          session: 'a',
          sequence: 1,
        })
      ).body,
    ).toMatchObject({ code: 'invalid' })
    expect(
      (
        await fail('o', {
          op: 'draft',
          id: 'doc1',
          base: 1,
          value: oversized('doc'),
          session: 'a',
          sequence: 1,
        })
      ).body,
    ).toMatchObject({
      code: 'too_large',
      details: { limit: 4_000_000 },
    })
    expect(drafts()).toHaveLength(0)
  })
  test('explicit discard removes only that session from recovery', async () => {
    await draft('o', { value: v2doc('A'), session: 'tabA', sequence: 3 })
    await draft('o', { value: v2doc('B'), session: 'tabB', sequence: 1 })
    expect(await run('o', { op: 'discardDraft', id: 'doc1', session: 'tabA' })).toEqual({
      session: 'tabA',
      discarded: true,
    })
    const d = await run<Detail>('o', { op: 'detail', id: 'doc1' })
    expect(d.drafts?.map((x) => x.session)).toEqual(['tabB'])
    // A delayed write from the discarded session cannot resurrect it.
    expect(
      (
        await fail('o', {
          op: 'draft',
          id: 'doc1',
          base: 1,
          writer: 2,
          value: v2doc('A'),
          session: 'tabA',
          sequence: 2,
        })
      ).body.code,
    ).toBe('stale_draft')
  })
})

describe('saves', () => {
  test('creates a revision with format, request and label, and returns its number', async () => {
    const r = await save('o', {
      value: v2doc('Saved'),
      session: 'tabA',
      sequence: 3,
      request: 'req-1',
      label: 'Draft 1',
    })
    expect(r).toMatchObject({ id: 'doc1', head: 2, revision: 2, session: 'tabA', sequence: 3 })
    expect(fake.t('revision').find((x) => x.number === 2)).toMatchObject({
      format: 2,
      request: 'req-1',
      label: 'Draft 1',
      author: 'o',
    })
    expect(fake.t('job')).toEqual([expect.objectContaining({ type: 'index', key: 'doc1:2' })])
  })
  test('lost response: retrying with the same request key returns the same revision', async () => {
    const body = { value: v2doc('Saved'), session: 'tabA', sequence: 3, request: 'req-1' }
    await save('o', body)
    const retry = await save('o', body)
    expect(retry).toMatchObject({ revision: 2, head: 2 })
    expect(fake.t('revision')).toHaveLength(3)
    expect(
      (await fail('o', { op: 'save', id: 'doc1', base: 1, writer: 2, ...body, value: v2doc('Other') }))
        .body.code,
    ).toBe('conflict')
  })
  test('stale head carries head and base', async () => {
    await save('o', { value: v2doc('first'), session: 'a', sequence: 1 })
    expect(
      await fail('e', {
        op: 'save',
        id: 'doc1',
        base: 1,
        writer: 2,
        value: v2doc('second'),
        session: 'b',
        sequence: 1,
      }),
    ).toEqual({
      status: 409,
      body: { error: expect.any(String), code: 'stale_head', details: { head: 2, base: 1 } },
    })
  })
  test('typing during save keeps the newer draft; the acknowledged one is cleared', async () => {
    await draft('o', { value: v2doc('typed 5'), session: 'tabA', sequence: 5 })
    await draft('o', { value: v2doc('typed 6'), session: 'tabA', sequence: 6 })
    await save('o', { value: v2doc('typed 5'), session: 'tabA', sequence: 5 })
    expect(drafts()).toEqual([
      expect.objectContaining({ session: 'tabA', sequence: 6, body: v2doc('typed 6') }),
    ])
  })
  test('save before the debounce: a late draft from before the save is stale, later edits continue', async () => {
    await save('o', { value: v2doc('now'), session: 'tabA', sequence: 7 })
    expect((await run<Detail>('o', { op: 'detail', id: 'doc1' })).drafts).toEqual([])
    expect(
      (
        await fail('o', {
          op: 'draft',
          id: 'doc1',
          base: 1,
          writer: 2,
          value: v2doc('late'),
          session: 'tabA',
          sequence: 6,
        })
      ).body.code,
    ).toBe('stale_draft')
    expect(
      await draft('o', { value: v2doc('next'), base: 2, session: 'tabA', sequence: 8 }),
    ).toMatchObject({ sequence: 8 })
  })
  test('another session keeps its draft when one tab saves', async () => {
    await draft('o', { value: v2doc('B'), session: 'tabB', sequence: 2 })
    await save('o', { value: v2doc('A'), session: 'tabA', sequence: 1 })
    expect((await run<Detail>('o', { op: 'detail', id: 'doc1' })).drafts?.map((d) => d.session)).toEqual(
      ['tabB'],
    )
  })
  test('old client save clears its legacy draft with the same body', async () => {
    await run('o', { op: 'draft', id: 'doc1', base: 1, value: v1doc })
    const r = await run('o', { op: 'save', id: 'doc1', base: 1, value: v1doc })
    expect(r).toMatchObject({ revision: 2 })
    expect(fake.t('revision').find((x) => x.number === 2)?.format).toBe(1)
    expect(drafts()).toHaveLength(0)
  })
  test('old writer after a v2 save is rejected even with a fresh head', async () => {
    await save('o', { value: v2doc('v2'), session: 'a', sequence: 1 })
    expect(await fail('e', { op: 'save', id: 'doc1', base: 2, value: v1doc })).toMatchObject({
      status: 409,
      body: { code: 'writer_outdated', details: { required: 2 } },
    })
    expect((await fail('e', { op: 'draft', id: 'doc1', base: 2, value: v1doc })).body.code).toBe(
      'writer_outdated',
    )
    expect((await run<Detail>('o', { op: 'detail', id: 'doc1' })).format).toEqual({
      head: 2,
      write: 2,
      read: [1, 2],
      collab: true,
    })
  })
  test('declared writer must match the body', async () =>
    expect(
      (await fail('o', { op: 'save', id: 'doc1', base: 1, writer: 2, value: v1doc })).body.code,
    ).toBe('invalid'))
  test('quota failure leaves the head and draft untouched', async () => {
    fake.t('instance')[0].quota = 10n
    await draft('o', { value: v2doc('x'), session: 'a', sequence: 1 })
    expect(
      (
        await fail('o', {
          op: 'save',
          id: 'doc1',
          base: 1,
          writer: 2,
          value: v2doc('x'),
          session: 'a',
          sequence: 1,
        })
      ).body.code,
    ).toBe('quota')
    expect(head()).toBe(1)
    expect(drafts()).toHaveLength(1)
  })
  test('live files refuse whole-body drafts and saves', async () => {
    fake.t('item').find((i) => i.id === 'doc1')!.live = true
    expect(
      await fail('o', { op: 'save', id: 'doc1', base: 1, writer: 2, value: v2doc() }),
    ).toMatchObject({ status: 409, body: { code: 'conflict' } })
    expect(
      (await fail('o', { op: 'draft', id: 'doc1', base: 1, writer: 2, value: v2doc() })).body.code,
    ).toBe('conflict')
  })
})

describe('permissions', () => {
  test('viewers read detail but cannot write; downgraded editors can still recover their drafts', async () => {
    await draft('e', { value: v2doc('mine'), session: 'tabE', sequence: 1 })
    fake.t('grant').find((g) => g.item === 'doc1' && g.user === 'e')!.edit = false
    const d = await run<Detail>('e', { op: 'detail', id: 'doc1' })
    expect(d.caps).toMatchObject({ view: true, edit: false, comment: true })
    expect(d.drafts).toHaveLength(1)
    expect(
      await fail('e', { op: 'save', id: 'doc1', base: 1, writer: 2, value: v2doc('mine') }),
    ).toMatchObject({ status: 403, body: { code: 'forbidden' } })
    expect(
      (await fail('v', { op: 'draft', id: 'doc1', base: 1, writer: 2, value: v2doc() })).body.code,
    ).toBe('forbidden')
    expect((await fail('v', { op: 'rename', id: 'doc1', name: 'x' })).body.code).toBe('forbidden')
    expect(await run('e', { op: 'discardDraft', id: 'doc1', session: 'tabE' })).toMatchObject({
      discarded: true,
    })
  })
  test('people without access get 404 unavailable', async () => {
    expect(await fail('s', { op: 'detail', id: 'doc1' })).toMatchObject({
      status: 404,
      body: { code: 'unavailable' },
    })
    expect((await fail('s', { op: 'asset', id: 'doc1' })).body.code).toBe('unavailable')
  })
  test('commenters may save only their own suggestions', async () => {
    const base = migrated(v1doc) as DocFile
    const p = base.tabs[0].doc.content![0]
    p.content = [
      ...p.content!,
      { type: 'text', text: ' soon', marks: [{ type: 'insertion', attrs: { id: 's1', author: 'c' } }] },
    ]
    expect(
      await run('c', {
        op: 'save',
        id: 'doc1',
        base: 1,
        writer: 2,
        value: JSON.stringify(base),
        session: 'c1',
        sequence: 1,
      }),
    ).toMatchObject({ revision: 2 })
    expect(
      (await fail('c', { op: 'save', id: 'doc1', base: 2, writer: 2, value: v2doc('rewritten') })).body
        .code,
    ).toBe('forbidden')
    expect(
      (await fail('c', { op: 'draft', id: 'doc1', base: 2, writer: 2, value: v2doc('rewritten') })).body
        .code,
    ).toBe('forbidden')
  })
  test('protected ranges bind non-owner editors on sheets', async () => {
    const body = { op: 'save', id: 'sheet1', base: 1, writer: 2, value: sheet('42') }
    expect(await fail('e', body)).toMatchObject({
      status: 403,
      body: { code: 'protected', details: { violations: ['Budget is protected'] } },
    })
    expect((await fail('e', { ...body, op: 'draft' })).body.code).toBe('protected')
    expect(await run('o', body)).toMatchObject({ revision: 2 })
  })
  test('legacy comment op needs the comment capability and records the author ID', async () => {
    expect(
      (await fail('v', { op: 'comment', id: 'doc1', value: 'Hi', anchor: 'Document' })).body.code,
    ).toBe('forbidden')
    expect(await run('c', { op: 'comment', id: 'doc1', value: 'Hi', anchor: 'Document' })).toMatchObject(
      { authorId: 'c', author: 'cam', base: 1 },
    )
  })
  test('share stores the comment grant; edit implies it', async () => {
    await run('o', { op: 'share', id: 'doc1', value: 's@example.test', comment: true })
    expect(fake.t('grant').find((g) => g.user === 's')).toMatchObject({ edit: false, comment: true })
    await run('o', { op: 'share', id: 'doc1', value: 's@example.test', edit: true })
    expect(fake.t('grant').find((g) => g.user === 's')).toMatchObject({ edit: true, comment: true })
    await run('o', { op: 'share', id: 'doc1', value: 's@example.test' })
    expect(fake.t('grant').find((g) => g.user === 's')).toMatchObject({ edit: false, comment: false })
  })
  test('inventory reports comment and live per item', async () => {
    const rows = await visible(fake.tx as never, 'c')
    expect(rows.find((r) => r.id === 'doc1')).toMatchObject({ level: 1, comment: true, live: false })
    expect((await visible(fake.tx as never, 'v')).find((r) => r.id === 'doc1')).toMatchObject({
      comment: false,
    })
  })
})

describe('history', () => {
  test('detail resolves authors, labels and formats, and lists members for mentions', async () => {
    await save('e', { value: v2doc('by eli'), session: 'a', sequence: 1, label: 'Review copy' })
    const d = await run<Detail>('v', { op: 'detail', id: 'doc1' })
    expect(d.revisions).toEqual([
      expect.objectContaining({ number: 2, author: 'eli', label: 'Review copy', format: 2 }),
      expect.objectContaining({ number: 1, author: 'olivia', label: null, format: null }),
    ])
    expect(d.members?.map((m) => [m.handle, m.level, m.comment]).sort()).toEqual([
      ['cam', 1, true],
      ['eli', 2, true],
      ['olivia', 3, true],
      ['vera', 1, false],
    ])
    expect(d.members?.some((m) => m.email)).toBe(false)
    expect(d.grants).toEqual([])
    expect((await run<Detail>('o', { op: 'detail', id: 'doc1' })).members?.every((m) => m.email)).toBe(
      true,
    )
    expect(d.live).toBe(false)
  })
  test('label requires edit; empty clears; long labels are invalid', async () => {
    expect(await run('e', { op: 'label', id: 'doc1', base: 1, value: '  Final  ' })).toEqual({
      number: 1,
      label: 'Final',
    })
    expect(await run('e', { op: 'label', id: 'doc1', base: 1, value: '' })).toEqual({
      number: 1,
      label: null,
    })
    expect(
      (await fail('e', { op: 'label', id: 'doc1', base: 1, value: 'x'.repeat(121) })).body.code,
    ).toBe('invalid')
    expect((await fail('v', { op: 'label', id: 'doc1', base: 1, value: 'x' })).body.code).toBe(
      'forbidden',
    )
    expect((await fail('e', { op: 'label', id: 'doc1', base: 7, value: 'x' })).body.code).toBe(
      'unavailable',
    )
  })
  test('restore needs a fresh head, keeps current work and never downgrades the format', async () => {
    await save('o', { value: v2doc('current'), session: 'a', sequence: 1, request: 'r1', label: 'Mine' })
    await draft('o', { value: v2doc('unsaved'), base: 2, session: 'b', sequence: 1 })
    expect((await fail('o', { op: 'restoreVersion', id: 'doc1', base: 1 })).body.code).toBe('invalid')
    expect(await fail('o', { op: 'restoreVersion', id: 'doc1', base: 1, head: 1 })).toMatchObject({
      status: 409,
      body: { code: 'stale_head', details: { head: 2, base: 1 } },
    })
    const r = await run('o', { op: 'restoreVersion', id: 'doc1', base: 1, head: 2 })
    expect(r).toMatchObject({ head: 3, revision: 3 })
    const revs = fake.t('revision').filter((x) => x.item === 'doc1')
    expect(revs.map((x) => x.number)).toEqual([1, 2, 3])
    expect(revs[2]).toMatchObject({ format: 2, request: null, label: null, author: 'o' })
    expect(revs[2].body).toBe(JSON.stringify(migrated(v1doc)))
    expect(drafts().filter((d) => d.body)).toHaveLength(1)
    // Restoring a version with a request key twice must not collide on the unique key.
    await run('o', { op: 'restoreVersion', id: 'doc1', base: 2, head: 3 })
    expect(fake.t('revision').find((x) => x.number === 4)).toMatchObject({
      request: null,
      label: null,
      format: 2,
    })
  })
  test('plain files may still restore without naming the head (older viewer)', async () => {
    fake.t('item').push({
      id: 'file1',
      owner: 'o',
      parent: null,
      name: 'a.txt',
      kind: 'file',
      tags: [],
      size: 3n,
      head: 2,
      trashed: null,
      live: false,
      updated: new Date(0),
    })
    for (const number of [1, 2])
      fake.t('revision').push({
        item: 'file1',
        number,
        size: 3n,
        key: 'k' + number,
        digest: 'd' + number,
        body: null,
        author: 'o',
        created: new Date(0),
        label: 'L',
        format: null,
        request: 'q' + number,
      })
    expect(await run('o', { op: 'restoreVersion', id: 'file1', base: 1 })).toMatchObject({
      head: 3,
      revision: 3,
    })
    expect(fake.t('revision').find((x) => x.item === 'file1' && x.number === 3)).toMatchObject({
      key: 'k1',
      digest: 'd1',
      format: null,
      request: null,
      label: null,
    })
    expect((await fail('o', { op: 'restoreVersion', id: 'file1', base: 1, head: 2 })).body.code).toBe(
      'stale_head',
    )
  })
  test('copy keeps the source format and drops the request key and label', async () => {
    await save('o', { value: v2doc('current'), session: 'a', sequence: 1, request: 'r1', label: 'Mine' })
    const r = await run('o', { op: 'copy', id: 'doc1', name: 'Copy' })
    expect(fake.t('revision').find((x) => x.item === r.id)).toMatchObject({
      number: 1,
      format: 2,
      request: null,
      label: null,
    })
  })
  test('asset lookup by ID', async () =>
    expect(await run('v', { op: 'asset', id: 'doc1' })).toEqual({
      id: 'doc1',
      name: 'doc1',
      kind: 'doc',
      head: 1,
      size: 0,
      updated: new Date(0).toISOString(),
    }))
})

describe('dispatch', () => {
  test('review and live operations are routed before generic checks', async () => {
    fake.state.reviewOps.add('comment')
    fake.state.liveOps.add('checkpoint')
    const raw = { op: 'comment', id: 'doc1', value: 'Hi', target: { v: 1 } }
    expect(await run('s', raw)).toEqual({ routed: 'review' })
    const [tx, who, op, body] = fake.state.reviewCommand.mock.calls[0]
    expect(tx).toBe(fake.tx)
    expect([who, op, body]).toEqual([users.s, 'comment', raw])
    expect(await run('o', { op: 'checkpoint', id: 'doc1' })).toEqual({ routed: 'live' })
  })
  test('unknown operations fail', async () =>
    expect((await fail('o', { op: 'nope', id: 'doc1' })).body.code).toBe('invalid'))
})

const SECRET = 'secret-code-0123456789abcdefghijklmnop'
const admin = { ...users.o, admin: true } as unknown as User
const as = <T = Row>(user: User, body: Row) => command(user, body) as Promise<T>
async function failAs(user: User, body: Row) {
  try {
    await command(user, body)
  } catch (e) {
    return toResponse(e)
  }
  throw new Error('did not fail')
}
const events = () => fake.t('change').map((c) => [c.action, c.actor, c.item])
const row = (name: string, id: string) => fake.t(name).find((r) => r.id === id)!

describe('inventory', () => {
  const params = (q = '') => new URLSearchParams(q)
  test('lists visible items with the account, instance, usage and change cursor', async () => {
    fake.t('change').push({ id: 3n }, { id: 7n })
    const r = await list(me('o'), params())
    expect(r.items.map((x) => x.id)).toEqual(['f1', 'doc1', 'sheet1'])
    expect(r).toMatchObject({
      me: { id: 'o', handle: 'olivia', admin: false, email: 'o@example.test' },
      instance: { id: 1, name: 'Drive' },
      usage: { max: 0n, allowed: true },
      cursor: 7n,
      next: null,
    })
    expect(fake.state.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
    })
    expect(fake.state.queryRaw).not.toHaveBeenCalled()
  })
  test('an empty change log starts the cursor at 0 and only visible items are listed', async () => {
    const r = await list(me('s'), params())
    expect(r.items).toEqual([])
    expect(r.cursor).toBe(0n)
  })
  test('search matches names, tags and preview text, case-insensitively', async () => {
    row('item', 'doc1').tags = ['Budget']
    expect((await list(me('o'), params('q=SHEET'))).items.map((x) => x.id)).toEqual(['sheet1'])
    expect((await list(me('o'), params('q=budget'))).items.map((x) => x.id)).toEqual(['doc1'])
    fake.state.queryRaw.mockResolvedValueOnce([{ item: 'f1' }])
    expect((await list(me('o'), params('q=Quarterly'))).items.map((x) => x.id)).toEqual(['f1'])
    expect(fake.state.queryRaw.mock.calls.at(-1)!.slice(1)).toEqual(['quarterly'])
  })
  test('pages continue after the given item', async () => {
    expect((await list(me('o'), params('after=f1'))).items.map((x) => x.id)).toEqual(['doc1', 'sheet1'])
  })
})

describe('administration', () => {
  test('only administrators can invite, configure, set quotas or read the admin view', async () => {
    for (const body of [
      { op: 'invite', value: 'new@example.test' },
      { op: 'config', name: 'X', quota: 0, retention: 1, banner: '' },
      { op: 'quota', id: 'e', value: '5' },
      { op: 'admin' },
    ])
      expect(await fail('o', body)).toMatchObject({ status: 403 })
    expect(fake.t('invitation')).toEqual([])
    expect(events()).toEqual([])
  })
  test('invitations store a hashed single-use code for a day and return the code once', async () => {
    const before = Date.now()
    expect(await as(admin, { op: 'invite', value: 'New@Example.test' })).toEqual({ code: SECRET })
    const [inv] = fake.t('invitation')
    expect(inv).toMatchObject({ id: 'h:' + SECRET, email: 'new@example.test' })
    expect(inv.expires.getTime() - before).toBeGreaterThanOrEqual(86400000)
    expect(inv.expires.getTime() - Date.now()).toBeLessThanOrEqual(86400000)
    expect(events()).toEqual([['invite', 'o', undefined]])
    expect((await failAs(admin, { op: 'invite', value: 'not-an-email' })).body.code).toBe('invalid')
  })
  test('instance settings are validated before saving', async () => {
    const config = {
      op: 'config',
      name: 'Team',
      quota: 100,
      retention: 60,
      banner: 'data:image/png;base64,AAAA',
    }
    expect(await as(admin, config)).toMatchObject({ name: 'Team', quota: 100, retention: 60 })
    expect(fake.t('instance')[0]).toMatchObject({ name: 'Team', banner: 'data:image/png;base64,AAAA' })
    for (const bad of [{ banner: 'https://x/y.png' }, { retention: 0 }, { name: '' }, { quota: -1 }])
      expect((await failAs(admin, { ...config, ...bad })).status).toBe(400)
    expect(events()).toEqual([['config', 'o', undefined]])
  })
  test('AI agents are turned off and on; leaving the setting out keeps it', async () => {
    const config = { op: 'config', name: 'Team', quota: 100, retention: 60, banner: '' }
    fake.t('instance')[0].agents = true
    await as(admin, { ...config, agents: false })
    expect(fake.t('instance')[0].agents).toBe(false)
    await as(admin, config)
    expect(fake.t('instance')[0].agents).toBe(false)
    await as(admin, { ...config, agents: true })
    expect(fake.t('instance')[0].agents).toBe(true)
    expect((await failAs(admin, { ...config, agents: 'no' })).status).toBe(400)
  })
  test('per-user quotas are set, or cleared to the instance default', async () => {
    expect(await as(admin, { op: 'quota', id: 'e', value: '1024' })).toEqual({ ok: true })
    expect(row('user', 'e').quota).toBe(1024)
    await as(admin, { op: 'quota', id: 'e', value: '' })
    expect(row('user', 'e').quota).toBeNull()
    expect((await failAs(admin, { op: 'quota', id: 'e', value: '-3' })).status).toBe(400)
    expect(events()).toEqual([
      ['quota', 'o', 'e'],
      ['quota', 'o', 'e'],
    ])
  })
  test('the admin view lists users, recent events, failed jobs and storage', async () => {
    fake.t('job').push({ id: 1, failed: true }, { id: 2, failed: false })
    fake.t('change').push({ id: 1n, action: 'x' })
    const r = await as(admin, { op: 'admin' })
    expect(r.users).toContainEqual({
      id: 'e',
      email: 'e@example.test',
      quota: null,
      handle: 'eli',
      admin: false,
    })
    expect(r.users[0]).not.toHaveProperty('name')
    expect(r.jobs).toEqual([{ id: 2 - 1, failed: true }])
    expect(r.events).toEqual([{ id: 1n, action: 'x' }])
    expect(r.storage).toEqual({ _sum: { size: 2n * 0n + BigInt(v1doc.length + sheet().length) } })
  })
})

describe('account security', () => {
  const future = new Date(Date.now() + 3600000)
  beforeEach(() => {
    fake.t('credential').push({ user: 'o', id: 'k1', kind: 'ssh' }, { user: 'e', id: 'k2', kind: 'ssh' })
    const key = { instance: false, revoked: null, expires: null, users: [], created: new Date(0) }
    fake.t('apiKey').push(
      { ...key, id: 'g', creator: 'o', name: 'CI', scopes: ['git.read', 'git.write'] },
      // A key that does more than Git, and someone else's: neither is a Git token of mine.
      { ...key, id: 'wide', creator: 'o', name: 'Wide', scopes: ['drive.read', 'git.read'] },
      { ...key, id: 'theirs', creator: 'e', name: 'CI', scopes: ['git.read'] },
    )
    fake
      .t('session')
      .push(
        { id: 's1', userId: 'o', userAgent: 'Firefox', expiresAt: future, token: 'secret' },
        { id: 's2', userId: 'e', userAgent: 'Chrome', expiresAt: future, token: 'secret' },
      )
    fake.t('oauthRefreshToken').push(
      {
        id: 'd1',
        userId: 'o',
        clientId: 'desktop',
        revoked: null,
        expiresAt: future,
        createdAt: new Date(0),
      },
      {
        id: 'd2',
        userId: 'o',
        clientId: 'desktop',
        revoked: null,
        expiresAt: new Date(1),
        createdAt: new Date(0),
      },
      {
        id: 'd3',
        userId: 'e',
        clientId: 'desktop',
        revoked: null,
        expiresAt: future,
        createdAt: new Date(0),
      },
      // An AI agent's refresh token: not a desktop app.
      {
        id: 'g1',
        userId: 'o',
        clientId: 'https://agent.example/client.json',
        revoked: null,
        expiresAt: future,
        createdAt: new Date(0),
      },
    )
    fake
      .t('oauthAccessToken')
      .push(
        { id: 'a1', userId: 'o', clientId: 'desktop', revoked: null },
        { id: 'a2', userId: 'e', clientId: 'desktop', revoked: null },
        { id: 'a3', userId: 'o', clientId: 'https://agent.example/client.json', revoked: null },
      )
  })
  test('security lists only my keys, sessions and active devices without secrets', async () => {
    expect(await run('o', { op: 'security' })).toEqual({
      keys: [
        { user: 'o', id: 'k1', kind: 'ssh' },
        { user: 'o', id: 'g', kind: 'token', label: 'CI', write: true, created: new Date(0) },
      ],
      sessions: [{ id: 's1', userAgent: 'Firefox', expiresAt: future }],
      devices: [{ id: 'd1', createdAt: new Date(0) }],
    })
  })
  test('revoking a key or session removes only my own', async () => {
    expect(await run('o', { op: 'revoke', id: 'k2' })).toEqual({ ok: true })
    expect(fake.t('credential')).toHaveLength(2)
    await run('o', { op: 'revoke', id: 'k1' })
    await run('o', { op: 'revoke', id: 's1' })
    await run('o', { op: 'revoke', id: 's2' })
    await run('o', { op: 'revoke', id: 'g' })
    await run('o', { op: 'revoke', id: 'theirs' })
    expect(fake.t('credential').map((c) => c.id)).toEqual(['k2'])
    expect(fake.t('apiKey').map((k) => !!k.revoked)).toEqual([true, false, false])
    expect(fake.t('session').map((c) => c.id)).toEqual(['s2'])
    expect(fake.t('oauthRefreshToken').every((t) => t.revoked === null)).toBe(true)
  })
  test('revoking a device signs out every desktop token of mine', async () => {
    await run('o', { op: 'revoke', id: 'd1' })
    expect(fake.t('oauthRefreshToken').map((t) => [t.id, t.revoked instanceof Date])).toEqual([
      ['d1', true],
      ['d2', true],
      ['d3', false],
      ['g1', false],
    ])
    expect(fake.t('oauthAccessToken').map((t) => [t.id, t.revoked instanceof Date])).toEqual([
      ['a1', true],
      ['a2', false],
      ['a3', false],
    ])
    await run('e', { op: 'revoke', id: 'd1' })
    expect(row('oauthRefreshToken', 'd3').revoked).toBeNull()
  })
  test('an agent is not a device: its id signs nothing out', async () => {
    expect(await run('o', { op: 'revoke', id: 'g1' })).toEqual({ ok: true })
    expect(fake.t('oauthRefreshToken').every((t) => t.revoked === null)).toBe(true)
    expect(fake.t('oauthAccessToken').every((t) => t.revoked === null)).toBe(true)
  })
  test('the Agents page gets the switch, the server address and my connected agents', async () => {
    const claude = { clientId: 'c', name: 'Claude Code' }
    agents.connected.mockReset().mockResolvedValue([claude])
    apps.list.mockReset().mockResolvedValue([{ clientId: 'app' }])
    fake.t('instance')[0].agents = false
    expect(await run('e', { op: 'agents' })).toEqual({
      enabled: false,
      url: 'https://drive.example.test/mcp',
      agents: [claude],
      apps: [{ clientId: 'app' }],
    })
    expect(agents.connected).toHaveBeenCalledWith(expect.anything(), 'e')
    expect(events()).toEqual([])
  })
  test('disconnecting an agent is mine alone and recorded; failures record nothing', async () => {
    agents.disconnect.mockReset().mockResolvedValueOnce({ ok: true })
    expect(await run('e', { op: 'disconnectAgent', value: 'c' })).toEqual({ ok: true })
    expect(agents.disconnect).toHaveBeenCalledWith(expect.anything(), 'e', 'c')
    expect(events()).toEqual([['disconnectAgent', 'e', undefined]])
    agents.disconnect.mockRejectedValueOnce(Object.assign(Error('Unknown agent'), { status: 404 }))
    await expect(run('e', { op: 'disconnectAgent', value: 'x' })).rejects.toThrow('Unknown agent')
    expect(events()).toHaveLength(1)
  })
  test('an older app’s access token is a Git-only API key, stored hashed and shown once', async () => {
    const code = 'ddkey_' + SECRET
    expect(await run('o', { op: 'token', name: ' CI ', edit: true })).toEqual({ code })
    expect(fake.t('credential')).toHaveLength(2)
    expect(fake.t('apiKey').find((k) => k.digest === 'h:' + code)).toMatchObject({
      creator: 'o',
      name: 'CI',
      instance: false,
      scopes: ['git.read', 'git.write'],
      expires: null,
    })
    expect((await fail('o', { op: 'token', name: '' })).body.error).toBe('Invalid file name')
  })
  test('API keys and OAuth applications go to their own modules', async () => {
    const made = await run('o', { op: 'createApiKey', name: 'Script', scopes: ['drive.read'] })
    expect(made.secret).toBe('ddkey_' + SECRET)
    const { keys } = await run('o', { op: 'apiKeys' })
    expect(keys.map((k: Row) => k.name).sort()).toEqual(['CI', 'Script', 'Wide'])
    apps.command.mockReset().mockResolvedValue({ ok: true })
    const body = { op: 'deleteOauthApp', value: 'app' }
    expect(await run('o', body)).toEqual({ ok: true })
    expect(apps.command).toHaveBeenCalledWith(expect.objectContaining({ id: 'o' }), body.op, body)
  })
  test('SSH keys must be Ed25519 and are stored by their key material', async () => {
    const material = 'A'.repeat(68)
    expect(
      await run('o', { op: 'ssh', name: 'laptop', value: ` ssh-ed25519 ${material} me@laptop ` }),
    ).toEqual({
      code: '',
    })
    expect(row('credential', 'h:' + material)).toMatchObject({
      kind: 'ssh',
      write: false,
      label: 'laptop',
    })
    for (const value of ['ssh-rsa ' + material, 'ssh-ed25519 short', ''])
      expect(await fail('o', { op: 'ssh', name: 'k', value })).toMatchObject({
        status: 400,
        body: { error: 'Use an Ed25519 public key' },
      })
  })
})

describe('creating items', () => {
  test('creates at the root for me, or in a folder I can edit, owned by the folder owner', async () => {
    const mine = await run('e', { op: 'create', name: ' Notes ', kind: 'doc' })
    expect(mine).toMatchObject({ name: 'Notes', owner: 'e', parent: null, kind: 'doc' })
    fake.t('grant').push({ item: 'f1', user: 's', edit: true, comment: true })
    const shared = await run('s', { op: 'create', name: 'Plan', kind: 'sheet', parent: 'f1' })
    expect(shared).toMatchObject({ owner: 'o', parent: 'f1' })
    expect(events()).toEqual([
      ['create', 'e', mine.id],
      ['create', 's', shared.id],
    ])
  })
  test('needs edit access to a folder destination', async () => {
    expect(await fail('v', { op: 'create', name: 'x', parent: 'f1' })).toMatchObject({ status: 404 })
    expect(await fail('o', { op: 'create', name: 'x', parent: 'doc1' })).toMatchObject({ status: 403 })
    expect(await fail('o', { op: 'create', name: '..' })).toMatchObject({ status: 400 })
  })
  test('repositories get a remote under my handle and need a lowercase slug in my drive', async () => {
    const repo = await run('o', { op: 'create', name: 'my-repo', kind: 'repo' })
    expect(fake.t('repository')).toEqual([{ item: repo.id, remote: 'olivia/my-repo.git' }])
    expect(await fail('o', { op: 'create', name: 'My Repo', kind: 'repo' })).toMatchObject({
      status: 400,
      body: { error: 'Use lowercase repository slugs in your drive' },
    })
    fake.t('grant').push({ item: 'f1', user: 'e', edit: true, comment: true })
    expect((await fail('e', { op: 'create', name: 'code', kind: 'repo', parent: 'f1' })).status).toBe(
      400,
    )
    expect(fake.t('repository')).toHaveLength(1)
  })
})

describe('item operations', () => {
  beforeEach(() => {
    fake.t('item').push({
      id: 'bin1',
      owner: 'o',
      parent: null,
      name: 'report.pdf',
      kind: 'file',
      tags: [],
      size: 3n,
      head: 1,
      trashed: null,
      live: false,
      updated: new Date(0),
    })
  })
  test('share links are for stored files only, expire in a day and are removed by unlink and trash', async () => {
    expect(await run('o', { op: 'link', id: 'bin1' })).toEqual({ code: SECRET })
    expect(fake.t('shareLink')[0]).toMatchObject({ id: 'h:' + SECRET, item: 'bin1', version: 1 })
    expect((await fail('o', { op: 'link', id: 'doc1' })).status).toBe(403)
    expect((await fail('e', { op: 'link', id: 'doc1' })).status).toBe(403)
    expect(await run('o', { op: 'unlink', id: 'bin1' })).toEqual({ count: 1 })
    await run('o', { op: 'link', id: 'bin1' })
    await run('o', { op: 'trash', id: 'bin1' })
    expect(fake.t('shareLink')).toEqual([])
  })
  test('anyone who can view can star and unstar', async () => {
    await run('v', { op: 'star', id: 'doc1', edit: true })
    await run('v', { op: 'star', id: 'doc1', edit: true })
    expect(fake.t('favorite')).toEqual([{ user: 'v', item: 'doc1' }])
    expect((await visible(fake.tx as never, 'v')).find((x) => x.id === 'doc1')?.star).toBe(true)
    await run('v', { op: 'star', id: 'doc1', edit: false })
    expect(fake.t('favorite')).toEqual([])
  })
  test('editors tag (trimmed, at most 20) and rename', async () => {
    const tags = Array.from({ length: 25 }, (_, i) => ' t' + i).join(',') + ',,'
    await run('e', { op: 'tag', id: 'doc1', value: tags })
    expect(row('item', 'doc1').tags).toEqual(Array.from({ length: 20 }, (_, i) => 't' + i))
    await run('e', { op: 'rename', id: 'doc1', name: '  Plan  ' })
    expect(row('item', 'doc1').name).toBe('Plan')
    expect((await fail('e', { op: 'rename', id: 'doc1', name: 'a/b' })).status).toBe(400)
    expect(events()).toEqual([
      ['tag', 'e', 'doc1'],
      ['rename', 'e', 'doc1'],
      ['rename', 'e', 'doc1'],
    ])
  })
  test('trash hides the item from everyone and revokes live subscribers; the owner can restore it', async () => {
    const revoke = vi.fn()
    registerRoomSignals({ revoke, reload: vi.fn(), checkpoint: vi.fn() } as never)
    try {
      await run('o', { op: 'trash', id: 'doc1' })
      expect(row('item', 'doc1').trashed).toBeInstanceOf(Date)
      expect(revoke).toHaveBeenCalledTimes(1)
      expect((await fail('o', { op: 'detail', id: 'doc1' })).status).toBe(404)
      expect((await fail('e', { op: 'restore', id: 'doc1' })).status).toBe(404)
      await run('o', { op: 'restore', id: 'doc1' })
      expect(row('item', 'doc1').trashed).toBeNull()
      await run('o', { op: 'rename', id: 'doc1', name: 'n' })
      expect(revoke).toHaveBeenCalledTimes(1)
    } finally {
      registerRoomSignals(null)
    }
  })
  test('restoring into a folder needs ownership of that folder', async () => {
    row('item', 'f1').owner = 'e'
    row('item', 'doc1').owner = 'o'
    await run('o', { op: 'trash', id: 'doc1' })
    expect((await fail('o', { op: 'restore', id: 'doc1' })).status).toBe(404)
    expect(row('item', 'doc1').trashed).toBeInstanceOf(Date)
  })
  test('moves need confirmation, an owned folder destination and no cycles', async () => {
    fake.t('item').push({ ...row('item', 'f1'), id: 'f2', parent: 'f1', name: 'f2' })
    expect(await fail('o', { op: 'move', id: 'f1', parent: 'f2', edit: true })).toMatchObject({
      status: 400,
      body: { error: 'Invalid destination' },
    })
    expect((await fail('o', { op: 'move', id: 'bin1', parent: 'doc1', edit: true })).status).toBe(400)
    expect(await fail('o', { op: 'move', id: 'bin1', parent: 'f2' })).toMatchObject({
      status: 409,
      body: { error: 'Confirm inherited access changes' },
    })
    await run('o', { op: 'move', id: 'bin1', parent: 'f2', edit: true })
    expect(row('item', 'bin1').parent).toBe('f2')
    await run('o', { op: 'move', id: 'bin1', parent: null, edit: true })
    expect(row('item', 'bin1').parent).toBeNull()
    expect((await fail('e', { op: 'move', id: 'doc1', parent: null, edit: true })).status).toBe(403)
  })
  test('sharing needs an existing account other than the owner; unshare removes the grant', async () => {
    expect(await fail('o', { op: 'share', id: 'doc1', value: 'nobody@example.test' })).toMatchObject({
      status: 400,
      body: {
        error: 'No account uses that email. Ask an administrator to invite them to DevDrive first.',
      },
    })
    expect((await fail('o', { op: 'share', id: 'doc1', value: 'O@example.test' })).body.error).toBe(
      'You already have full access as the owner.',
    )
    await run('o', { op: 'unshare', id: 'doc1', value: 'E@Example.test' })
    expect(fake.t('grant').some((g) => g.item === 'doc1' && g.user === 'e')).toBe(false)
    expect((await fail('e', { op: 'detail', id: 'doc1' })).status).toBe(404)
  })
  test('owners see grant emails in detail', async () => {
    const d = await run<Detail>('o', { op: 'detail', id: 'doc1' })
    expect(d.grants).toContainEqual(expect.objectContaining({ user: 'e', email: 'e@example.test' }))
    expect(d.members?.find((m) => m.handle === 'eli')).toMatchObject({ email: 'e@example.test' })
  })
  test('drafts and saves are for native editor files at a known base', async () => {
    expect(await fail('o', { op: 'draft', id: 'bin1', value: 'x' })).toMatchObject({
      status: 400,
      body: { error: 'Not an editable file', code: 'invalid' },
    })
    expect(await fail('o', { op: 'draft', id: 'doc1', base: 5, value: v2doc() })).toMatchObject({
      status: 400,
      body: { error: 'Unknown base version' },
    })
  })
  test('labels need an existing version', async () =>
    expect(await fail('o', { op: 'label', id: 'doc1', base: 9, value: 'x' })).toMatchObject({
      status: 404,
      body: { code: 'unavailable' },
    }))
  test('versions that do not exist cannot be restored or copied', async () => {
    expect((await fail('o', { op: 'restoreVersion', id: 'doc1', base: 9, head: 1 })).body.code).toBe(
      'unavailable',
    )
    expect((await fail('o', { op: 'copy', id: 'doc1', base: 9, name: 'c' })).body.code).toBe(
      'unavailable',
    )
  })
  test('native files must name the head to restore, and live files restore from live history', async () => {
    expect(await fail('o', { op: 'restoreVersion', id: 'doc1', base: 1 })).toMatchObject({
      status: 400,
      body: { error: 'Reload version history and try again', code: 'invalid' },
    })
    row('item', 'doc1').live = true
    expect((await fail('o', { op: 'restoreVersion', id: 'doc1', base: 1, head: 1 })).body.code).toBe(
      'conflict',
    )
  })
  test('copies and restores count against the owner quota', async () => {
    row('user', 'o').quota = 1n
    expect((await fail('o', { op: 'copy', id: 'doc1', name: 'c' })).body.code).toBe('quota')
    expect((await fail('o', { op: 'restoreVersion', id: 'doc1', base: 1, head: 1 })).body.code).toBe(
      'quota',
    )
    expect(fake.t('revision').filter((r) => r.item === 'doc1')).toHaveLength(1)
  })
})
