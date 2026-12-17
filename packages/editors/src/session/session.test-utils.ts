// Shared in-memory harness for SessionController tests: a fake server implementing the session
// transport, a host, a scripted live provider and an opener. Excluded from coverage.
import { vi } from 'vitest'
import {
  RequestError,
  type Detail,
  type DraftInfo,
  type Item,
  type State,
} from '../../../contracts/src/client'
import type { Op } from '../model/ops'
import type { ConnectOptions, LiveProvider, PendingState } from '../collab/provider'
import { Journal } from './journal'
import { SessionController, type SessionOptions, type SessionTransport } from './useEditorSession'
import type { EditorHost, LiveSession } from './types'

export const me = { id: 'u1', handle: 'ann', email: 'ann@example.com', admin: false }

export function item(over: Partial<Item> = {}): Item {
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
export class FakeServer implements SessionTransport {
  revisions = new Map<number, string>()
  head = 0
  drafts = new Map<string, DraftInfo>()
  calls: { op: string; args: Record<string, unknown> }[] = []
  level = 3
  commenter = false
  liveOn = false
  collab = true
  created: Item[] = []
  /** Errors thrown by the next call of each operation (kept until cleared). */
  fail: Partial<Record<string, unknown>> = {}
  /** Fields merged into every detail response. */
  override: Partial<Detail> = {}
  /** Omit drafts from detail (older servers that only send `draft`). */
  legacyDrafts = false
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
      drafts: this.legacyDrafts ? undefined : [...this.drafts.values()],
      comments: [],
      grants: [],
      revisions: [...this.revisions.keys()].map((number) => ({
        number,
        created: '2026-12-01',
        size: 1,
      })),
      format: { head: 2, write: 2, read: [1, 2], collab: this.collab },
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
      ...this.override,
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

export function host(x: Item): EditorHost {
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

export const emptyPending = (): PendingState => ({
  client: 'tab-1',
  generation: 1,
  seq: 0,
  nextClientSeq: 0,
  batches: [],
  text: [],
})

export const liveState = (over: Partial<LiveSession> = {}): LiveSession => ({
  status: 'live',
  peers: [],
  pending: 0,
  seq: 0,
  setPresence: () => {},
  conflicts: [],
  resolveConflict: () => {},
  ...over,
})

/** A scripted live provider: records sends, lets the test drive callbacks and pending state. */
export function fakeLive() {
  const live = {
    options: null as ConnectOptions | null,
    sent: [] as Op[][],
    pending: emptyPending(),
    closed: 0,
    connects: 0,
    flush: vi.fn(async () => 1),
    connect: (o: ConnectOptions): LiveProvider => {
      live.options = o
      live.connects++
      return {
        send: (ops) => void live.sent.push(ops),
        flush: live.flush,
        close: () => void live.closed++,
        session: () => liveState(),
        pendingState: () => live.pending,
        reconnect: () => {},
      }
    },
  }
  return live
}

export async function open(server: FakeServer, options: SessionOptions = {}) {
  const journal = (options.journal as Journal | undefined) ?? Journal.memory()
  const c = new SessionController(host(server.x), {
    transport: server,
    origin: 'https://drive.test',
    device: 'Test device',
    legacyStorage: null,
    channel: () => null,
    window: null,
    sessionId: 'tab-1',
    ...options,
    journal,
  })
  c.start()
  await vi.advanceTimersByTimeAsync(0)
  return { c, journal }
}
