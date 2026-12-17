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
import { command } from './items'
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
  const tx = new Proxy({} as Row, { get: (_, name: string) => table(name) })
  const state = {
    reviewOps: new Set<string>(),
    reviewCommand: vi.fn(async (..._args: unknown[]) => ({ routed: 'review' })),
    liveOps: new Set<string>(),
    liveCommand: vi.fn(async (..._args: unknown[]) => ({ routed: 'live' })),
  }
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
vi.mock('../../auth/src/server', () => ({ hash: (s: string) => 'h:' + s, secret: () => 'secret-code' }))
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
