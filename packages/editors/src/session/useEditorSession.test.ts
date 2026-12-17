import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  RequestError,
  type Detail,
  type DraftInfo,
  type Item,
  type State,
} from '../../../contracts/src/client'
import { fixtures, future } from '../fixtures'
import { set, type Op } from '../model/ops'
import { inspect } from '../model/validate'
import type { DocFile, SheetFile } from '../model/v2'
import type { ConnectOptions, LiveProvider } from '../collab/provider'
import { Journal } from './journal'
import { SessionController, type SessionTransport } from './useEditorSession'
import type { EditorHost } from './types'

const me = { id: 'u1', handle: 'ann', email: 'ann@example.com', admin: false }

function item(over: Partial<Item> = {}): Item {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Budget',
    parent: 'folder-1',
    kind: 'sheet',
    owner: 'u1',
    level: 3,
    head: 1,
    size: 0,
    updated: '2026-12-01',
    trashed: null,
    star: false,
    tags: [],
    ...over,
  }
}

/** In-memory server implementing the session transport. */
class FakeServer implements SessionTransport {
  revisions = new Map<number, string>()
  head = 0
  drafts = new Map<string, DraftInfo>()
  calls: { op: string; args: Record<string, unknown> }[] = []
  level = 3
  /** View access plus the comment grant (comment and suggest). */
  commenter = false
  liveOn = false
  created: Item[] = []
  fail: Partial<Record<string, unknown>> = {}
  constructor(
    public x: Item,
    body?: string,
  ) {
    if (body) {
      this.revisions.set(1, body)
      this.head = 1
    }
  }
  private log(op: string, args: object) {
    this.calls.push({ op, args: args as Record<string, unknown> })
    if (this.fail[op]) throw this.fail[op]
  }
  ops(op: string) {
    return this.calls.filter((c) => c.op === op).map((c) => c.args)
  }
  async detail(id: string, base?: number): Promise<Detail> {
    this.log('detail', { id, base })
    if (this.level < 1) throw new RequestError('Forbidden', 403)
    const created = this.created.find((c) => c.id === id)
    return {
      head: created ? 1 : this.head,
      body: created ? undefined : this.revisions.get(base || this.head),
      drafts: [...this.drafts.values()],
      comments: [],
      grants: [],
      revisions: [...this.revisions.keys()].map((number) => ({
        number,
        created: '2026-12-01',
        size: 1,
      })),
      format: { head: 2, write: 2, read: [1, 2], collab: true },
      caps: {
        level: this.level,
        view: true,
        comment: this.level >= 2 || this.commenter,
        suggest: this.level >= 2 || this.commenter,
        edit: this.level >= 2,
        accept: this.level >= 2,
        share: this.level >= 3,
        owner: this.level >= 3,
        copy: true,
        download: true,
        present: true,
      },
      live: this.liveOn,
    }
  }
  async draft(r: Parameters<SessionTransport['draft']>[0]) {
    this.log('draft', r)
    if (this.level < 2 && !this.commenter) throw new RequestError('Forbidden', 403, 'forbidden')
    this.drafts.set(r.session, {
      session: r.session,
      base: r.base,
      body: r.value,
      sequence: r.sequence,
      format: 2,
      device: r.device,
      created: '2026-12-01T00:00:00Z',
      updated: '2026-12-01T00:00:00Z',
    })
    return { session: r.session, sequence: r.sequence, updated: '2026-12-01T00:00:00Z' }
  }
  async save(r: Parameters<SessionTransport['save']>[0]) {
    this.log('save', r)
    const created = this.created.find((c) => c.id === r.id)
    if (created) return { ...created, head: 1, revision: 1 }
    if (r.base !== this.head) throw new RequestError('Stale', 409, 'stale_head', { head: this.head })
    this.head++
    this.revisions.set(this.head, r.value)
    const d = this.drafts.get(r.session)
    if (d && d.sequence <= r.sequence) this.drafts.delete(r.session)
    return { ...this.x, head: this.head, revision: this.head }
  }
  async discardDraft(r: { id: string; session: string }) {
    this.log('discardDraft', r)
    this.drafts.delete(r.session)
  }
  async label(r: object) {
    this.log('label', r)
  }
  async restoreVersion(r: { id: string; base: number; head: number }) {
    this.log('restoreVersion', r)
    if (r.head !== this.head) throw new RequestError('Stale', 409, 'stale_head')
    this.head++
    this.revisions.set(this.head, this.revisions.get(r.base)!)
    return { ...this.x, head: this.head }
  }
  async create(r: { name: string; kind: string; parent: string | null }) {
    this.log('create', r)
    const x = item({
      id: '00000000-0000-4000-8000-00000000000' + (this.created.length + 2),
      name: r.name,
      kind: r.kind,
      parent: r.parent,
      head: 0,
    })
    this.created.push(x)
    return x
  }
  async rename(r: { id: string; name: string }) {
    this.log('rename', r)
    return { ...this.x, name: r.name }
  }
  async star(r: object) {
    this.log('star', r)
  }
  async move(r: { id: string; parent: string | null }) {
    this.log('move', r)
    return { ...this.x, parent: r.parent }
  }
  async live(r: { id: string; edit: boolean }) {
    this.log('live', r)
    this.liveOn = r.edit
  }
  async checkpoint(r: { id: string }) {
    this.log('checkpoint', r)
    this.head++
    return { ...this.x, head: this.head, revision: this.head }
  }
}

function host(x: Item): EditorHost {
  const state = { me, items: [x] } as unknown as State
  return {
    item: x,
    state,
    go: vi.fn(),
    run: async (fn) => void (await fn()),
    refresh: vi.fn(async () => {}),
    share: vi.fn(),
  }
}

async function open(
  server: FakeServer,
  options: { journal?: Journal; connect?: (o: ConnectOptions) => LiveProvider; sessionId?: string } = {},
) {
  const journal = options.journal ?? Journal.memory()
  const c = new SessionController(host(server.x), {
    transport: server,
    journal,
    origin: 'https://drive.test',
    device: 'Test device',
    legacyStorage: null,
    channel: () => null,
    window: null,
    sessionId: options.sessionId ?? 'tab-1',
    connect: options.connect,
  })
  c.start()
  await vi.advanceTimersByTimeAsync(0)
  return { c, journal }
}

const cellOp = (model: SheetFile, ref: string, v: string): Op => {
  const t = model.tabs[0]
  return set(['tabs', t.id, 'cells', t.rows[0] + ':' + t.cols[0]], { v })
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('session controller', () => {
  test('opens v1 in memory, never writes v1, and saves v2 only on Save version', async () => {
    const x = item()
    const server = new FakeServer(x, JSON.stringify(fixtures.sheet.existing))
    const { c } = await open(server)
    const s = c.getSnapshot()
    expect(s.phase.kind).toBe('ready')
    expect(s.source).toBe(1)
    expect((s.model as SheetFile).version).toBe(2)
    expect(server.ops('draft')).toHaveLength(0)
    expect(server.ops('save')).toHaveLength(0)
    c.apply({ ops: [cellOp(s.model as SheetFile, 'A1', '42')], label: 'Edit cell' })
    expect(c.getSnapshot().save.kind).toBe('editing')
    await vi.advanceTimersByTimeAsync(700)
    const [draft] = server.ops('draft')
    expect(draft).toMatchObject({
      base: 1,
      session: 'tab-1',
      sequence: 1,
      writer: 2,
      device: 'Test device',
    })
    expect(inspect(draft.value as string, 'sheet')).toMatchObject({ status: 'ok', version: 2 })
    expect(c.getSnapshot().save.kind).toBe('draft-saved')
    const saved = await c.saveVersion('First v2')
    expect(saved?.head).toBe(2)
    const [save] = server.ops('save')
    expect(save).toMatchObject({ base: 1, writer: 2, label: 'First v2', sequence: 1 })
    expect(inspect(save.value as string, 'sheet')).toMatchObject({ version: 2 })
    expect(c.getSnapshot()).toMatchObject({
      base: 2,
      dirty: false,
      save: { kind: 'version-saved', number: 2 },
    })
  })

  test('Save version before the debounce sends no draft afterwards', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const { c } = await open(server)
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', '1')], label: 'Edit' })
    await c.saveVersion()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.ops('draft')).toHaveLength(0)
    expect(server.ops('save')).toHaveLength(1)
  })

  test('undo and redo restore data and return the location', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const { c } = await open(server)
    const m = c.getSnapshot().model as SheetFile
    const op = cellOp(m, 'A1', 'pasted')
    const key = (op as { p: string[] }).p.at(-1)!
    const before = m.tabs[0].cells[key]
    c.apply({
      ops: [op],
      label: 'Paste',
      before: { tab: m.tabs[0].id, selection: 'A1' },
      after: { tab: m.tabs[0].id, selection: 'A1:B2' },
    })
    expect(c.getSnapshot().undoLabel).toBe('Paste')
    expect(c.undo()).toEqual({ tab: m.tabs[0].id, selection: 'A1' })
    expect((c.getSnapshot().model as SheetFile).tabs[0].cells[key]).toEqual(before)
    expect(c.redo()).toEqual({ tab: m.tabs[0].id, selection: 'A1:B2' })
    expect((c.getSnapshot().model as SheetFile).tabs[0].cells[key]).toEqual({ v: 'pasted' })
  })

  test('stale head on Save version offers a separate copy with the work', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const { c } = await open(server)
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', 'mine')], label: 'Edit' })
    server.head = 2 // someone else saved
    server.revisions.set(2, JSON.stringify(fixtures.sheet.existing))
    expect(await c.saveVersion()).toBeNull()
    expect(c.getSnapshot().conflict?.kind).toBe('stale-head')
    const copy = await c.saveConflictCopy()
    expect(copy?.name).toBe('Budget (my changes)')
    const [create] = server.ops('create')
    expect(create).toMatchObject({ kind: 'sheet', parent: 'folder-1' })
    const copySave = server.ops('save').at(-1)!
    expect(copySave).toMatchObject({ id: copy!.id, base: 0, writer: 2 })
    expect(copySave.value).toContain('mine')
    expect(c.getSnapshot().conflict).toBeNull()
  })

  test('a mounted file changed on the host offers a copy, reload or replace', async () => {
    const x = item({ mount: 'm1', name: 'Budget.devsheet' })
    const server = new FakeServer(x, JSON.stringify(fixtures.sheet.existing))
    const { c } = await open(server)
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', 'mine')], label: 'Edit' })
    // The server reports the host change and the head it recorded for it.
    server.head = 2
    server.revisions.set(2, JSON.stringify(fixtures.sheet.existing))
    server.fail.save = new RequestError('Changed on the host', 409, 'host_changed', {
      head: 2,
      missing: false,
    })
    expect(await c.saveVersion()).toBeNull()
    expect(c.getSnapshot().conflict).toMatchObject({ kind: 'host-changed', head: 2, missing: false })
    // Replace latest saves on top of the host's version.
    delete server.fail.save
    const saved = await c.replaceLatest()
    expect(saved?.head).toBe(3)
    expect(server.ops('save').at(-1)).toMatchObject({ base: 2 })
    expect(c.getSnapshot().conflict).toBeNull()
  })

  test('Reload latest keeps the unsaved work as a recoverable draft', async () => {
    const x = item({ mount: 'm1', name: 'Budget.devsheet' })
    const server = new FakeServer(x, JSON.stringify(fixtures.sheet.existing))
    const { c, journal } = await open(server)
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', 'mine')], label: 'Edit' })
    server.head = 2
    server.revisions.set(2, JSON.stringify(fixtures.sheet.existing))
    server.fail.save = new RequestError('Changed', 409, 'host_changed', { head: 2 })
    await c.saveVersion()
    delete server.fail.save
    await c.reloadLatest()
    expect(c.getSnapshot()).toMatchObject({ base: 2, dirty: false, conflict: null })
    const kept = server.ops('draft').find((d) => String(d.session).includes('-before-reload-'))
    expect(kept?.value).toContain('mine')
    const kept2 = await journal.entries({ origin: 'https://drive.test', account: 'u1', item: x.id })
    expect(kept2.entries.some((e) => e.session.includes('-before-reload-'))).toBe(true)
  })

  test('a copy of a mounted file drops the extension and saves on top of the new file', async () => {
    const x = item({ mount: 'm1', name: 'Budget.devsheet' })
    const server = new FakeServer(x, JSON.stringify(fixtures.sheet.existing))
    server.create = async (r) => {
      server.calls.push({ op: 'create', args: r })
      const y = item({ id: '00000000-0000-4000-8000-000000000009', name: r.name + '.devsheet', head: 1 })
      server.created.push(y)
      return y
    }
    const { c } = await open(server)
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', 'mine')], label: 'Edit' })
    await c.saveConflictCopy()
    expect(server.ops('create')[0]).toMatchObject({ name: 'Budget (my changes)' })
    expect(server.ops('save').at(-1)).toMatchObject({ base: 1 })
  })

  test('a newer version in the listing reloads a clean editor and warns a dirty one', async () => {
    const x = item({ mount: 'm1', name: 'Budget.devsheet' })
    const server = new FakeServer(x, JSON.stringify(fixtures.sheet.existing))
    const { c } = await open(server)
    server.head = 2
    server.revisions.set(2, JSON.stringify(fixtures.sheet.existing))
    c.noticeHostChange(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot()).toMatchObject({ base: 2, conflict: null })
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', 'mine')], label: 'Edit' })
    c.noticeHostChange(3)
    expect(c.getSnapshot().conflict).toMatchObject({ kind: 'host-changed', head: 3 })
  })

  test('restore while dirty keeps current work as a recoverable draft and reloads', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const { c, journal } = await open(server)
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', 'unsaved')], label: 'Edit' })
    expect(await c.restore(1)).toBe(true)
    expect(server.ops('restoreVersion')).toEqual([{ id: server.x.id, base: 1, head: 1 }])
    expect(server.drafts.get('tab-1-before-v1')?.body).toContain('unsaved')
    const kept = await journal.entries({
      origin: 'https://drive.test',
      account: 'u1',
      item: server.x.id,
    })
    expect(kept.entries.map((e) => e.session)).toContain('tab-1-before-v1')
    const s = c.getSnapshot()
    expect(s.base).toBe(2)
    expect(JSON.stringify(s.model)).not.toContain('unsaved')
    expect(s.canUndo).toBe(false)
    expect(s.notice?.message).toMatch(/kept as a draft/)
  })

  test('recovery offers work from an earlier session and resume moves it to this session', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const journal = Journal.memory()
    const first = await open(server, { journal, sessionId: 'old-tab' })
    first.c.apply({
      ops: [cellOp(first.c.getSnapshot().model as SheetFile, 'A1', 'recover me')],
      label: 'Edit',
    })
    await vi.advanceTimersByTimeAsync(200) // journaled locally, draft not yet sent
    first.c.close()
    const { c } = await open(server, { journal, sessionId: 'new-tab' })
    const r = c.getSnapshot().recovery!
    expect(r.candidates).toHaveLength(1)
    expect(r.candidates[0]).toMatchObject({ source: 'device', session: 'old-tab', base: 1 })
    expect(r.candidates[0].preview).toContain('recover me')
    expect(c.getSnapshot().access).toMatchObject({ readOnly: true, code: 'recovery' })
    await c.resolveRecovery('resume', r.candidates[0].id)
    await vi.advanceTimersByTimeAsync(0)
    const s = c.getSnapshot()
    expect(s.recovery).toBeNull()
    expect(s.access.readOnly).toBe(false)
    expect(JSON.stringify(s.model)).toContain('recover me')
    expect(server.drafts.get('new-tab')?.body).toContain('recover me')
    const left = await journal.entries({
      origin: 'https://drive.test',
      account: 'u1',
      item: server.x.id,
    })
    expect(left.entries.map((e) => e.session)).toEqual(['new-tab'])
  })

  test('future formats open read-only with download guidance', async () => {
    const server = new FakeServer(item({ kind: 'doc' }), future('doc'))
    const { c } = await open(server)
    const s = c.getSnapshot()
    expect(s.phase).toEqual({ kind: 'future', version: 99 })
    expect(s.access).toMatchObject({ readOnly: true, code: 'future' })
  })

  test('viewers never appear to edit', async () => {
    const server = new FakeServer(item({ level: 1 }), JSON.stringify(fixtures.sheet.existing))
    server.level = 1
    const { c } = await open(server)
    const before = c.getSnapshot().model
    c.apply({ ops: [cellOp(before as SheetFile, 'A1', 'x')], label: 'Edit' })
    expect(c.getSnapshot().model).toBe(before)
    expect(c.getSnapshot().save).toEqual({ kind: 'read-only', reason: 'View only' })
    expect(c.getSnapshot().notice?.message).toMatch(/View only/)
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.ops('draft')).toHaveLength(0)
  })

  test('commenters on a document may send text as suggestions, nothing else', async () => {
    const server = new FakeServer(item({ kind: 'doc', level: 1 }), JSON.stringify(fixtures.doc.existing))
    server.level = 1
    server.commenter = true
    const { c } = await open(server)
    const snap = c.getSnapshot()
    expect(snap.access).toMatchObject({ readOnly: true, suggestOnly: true, reason: 'Suggesting' })
    const doc = snap.model as DocFile
    const tab = doc.tabs[0]
    const suggested = { ...tab.doc, content: [...(tab.doc.content ?? []), { type: 'paragraph' }] }
    c.apply({ ops: [set(['tabs', tab.id, 'doc'], suggested)], label: 'Typing', history: false })
    expect((c.getSnapshot().model as DocFile).tabs[0].doc).toBe(suggested)
    c.apply({ ops: [set(['page', 'columns'], 2)], label: 'Columns' })
    expect((c.getSnapshot().model as DocFile).page.columns).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.ops('draft').length).toBeGreaterThan(0)
  })

  test('permission downgrade mid-session turns read-only and keeps work on this device', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const { c, journal } = await open(server)
    server.level = 1
    c.apply({ ops: [cellOp(c.getSnapshot().model as SheetFile, 'A1', 'keep me')], label: 'Edit' })
    await vi.advanceTimersByTimeAsync(700)
    await vi.advanceTimersByTimeAsync(0)
    const s = c.getSnapshot()
    expect(s.access).toMatchObject({ readOnly: true, code: 'revoked' })
    expect(s.save.kind).toBe('error')
    const kept = await journal.entries({
      origin: 'https://drive.test',
      account: 'u1',
      item: server.x.id,
    })
    expect(kept.entries[0].body).toContain('keep me')
  })

  test('live: local edits go to the room, remote ops apply without entering undo', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    server.liveOn = true
    const sent: Op[][] = []
    let options!: ConnectOptions
    const connect = (o: ConnectOptions): LiveProvider => {
      options = o
      return {
        send: (ops: Op[]) => void sent.push(ops),
        flush: async () => 1,
        close: () => {},
      } as unknown as LiveProvider
    }
    const { c } = await open(server, { connect })
    const m = c.getSnapshot().model as SheetFile
    const t = m.tabs[0]
    const original = t.cells[t.rows[1] + ':' + t.cols[1]]
    c.apply({
      ops: [set(['tabs', t.id, 'cells', t.rows[1] + ':' + t.cols[1]], { v: 'mine' })],
      label: 'Edit',
    })
    c.apply({ ops: [set(['tabs', t.id, 'name'], 'Renamed')], label: 'Rename tab', broadcast: false })
    expect(sent).toHaveLength(1)
    options.onRemote([set(['tabs', t.id, 'cells', t.rows[2] + ':' + t.cols[2]], { v: 'theirs' })])
    c.undo()
    c.undo()
    const after = (c.getSnapshot().model as SheetFile).tabs[0]
    expect(after.cells[t.rows[1] + ':' + t.cols[1]]).toEqual(original)
    expect(after.name).toBe(t.name)
    expect(after.cells[t.rows[2] + ':' + t.cols[2]]).toEqual({ v: 'theirs' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.ops('draft')).toHaveLength(0) // no whole-body drafts while live
    await c.saveVersion()
    expect(server.ops('checkpoint')).toHaveLength(1)
    expect(server.ops('save')).toHaveLength(0)
  })

  test('live connection failure falls back to private drafts with an explanation', async () => {
    const server = new FakeServer(item({ kind: 'doc' }), JSON.stringify(fixtures.doc.existing))
    server.liveOn = true
    const { c } = await open(server, {
      connect: () => {
        throw new Error('offline')
      },
    })
    expect(c.getSnapshot().notice?.message).toMatch(/Live editing isn’t available/)
    const m = c.getSnapshot().model as DocFile
    c.apply({ ops: [set(['tabs', m.tabs[0].id, 'title'], 'Intro')], label: 'Rename tab' })
    await vi.advanceTimersByTimeAsync(700)
    expect(server.ops('draft')).toHaveLength(1)
  })

  test('rename updates optimistically and reverts on failure', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const { c } = await open(server)
    await c.rename('Forecast')
    expect(c.getSnapshot().item.name).toBe('Forecast')
    server.fail.rename = new RequestError('Forbidden', 403)
    await c.rename('Nope')
    expect(c.getSnapshot().item.name).toBe('Forecast')
  })
})
