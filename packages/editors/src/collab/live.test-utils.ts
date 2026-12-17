// Shared fakes for live-collaboration tests: a scripted transport (every request and stream is
// controlled by the test), a manual clock, and small Docs fixtures.
import { Transform } from '@tiptap/pm/transform'
import { defaultPage, defaultStyles } from '../model/defaults'
import type { RichNode } from '../model/richtext'
import type { DocFile, NativeFile } from '../model/v2'
import type { Clock } from './provider'
import { docSchema, parseDoc } from './text'
import type {
  Ack,
  PresenceRequest,
  RoomEvent,
  SubscribeParams,
  SubscriptionHandlers,
  Transport,
  UpdateRequest,
} from './transport'

/** Let queued microtasks (and the promise chains they start) run. */
export async function flushMicrotasks(rounds = 20) {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

export type FakeStream = { params: SubscribeParams; handlers: SubscriptionHandlers; closed: boolean }
export type FakeUpdate = {
  item: string
  req: UpdateRequest
  resolve: (a: Ack) => void
  reject: (e: unknown) => void
}

/** Transport whose streams and update responses are driven by the test. */
export function scriptedTransport() {
  let online = true
  const watchers = new Set<(online: boolean) => void>()
  const streams: FakeStream[] = []
  const updates: FakeUpdate[] = []
  const presence: PresenceRequest[] = []
  const transport: Transport = {
    subscribe(params, handlers) {
      const s: FakeStream = { params, handlers, closed: false }
      streams.push(s)
      return { close: () => void (s.closed = true) }
    },
    update: (item, req) =>
      new Promise<Ack>((resolve, reject) => updates.push({ item, req, resolve, reject })),
    presence: async (_item, req) => void presence.push(req),
    online: () => online,
    watch(fn) {
      watchers.add(fn)
      return () => void watchers.delete(fn)
    },
  }
  return {
    transport,
    streams,
    updates,
    presence,
    /** The most recent stream. */
    get stream() {
      return streams[streams.length - 1]
    },
    /** Deliver an event on the most recent stream. */
    emit(e: RoomEvent) {
      streams[streams.length - 1].handlers.event(e)
    },
    /** Take the oldest unanswered update request. */
    next() {
      const u = updates.shift()
      if (!u) throw new Error('No update was sent')
      return u
    },
    setOnline(v: boolean, notify = true) {
      online = v
      if (notify) for (const w of watchers) w(v)
    },
    get watchers() {
      return watchers.size
    },
  }
}

/** Manual clock: timers run only when the test advances time. */
export function manualClock() {
  let now = 0,
    id = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const clock: Clock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      timers.set(++id, { at: now + ms, fn })
      return id
    },
    clearTimeout: (t) => void timers.delete(t as number),
  }
  return {
    clock,
    get pending() {
      return timers.size
    },
    /** Advance time, running due timers in order. */
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        now = Math.max(now, due[1].at)
        due[1].fn()
      }
      now = end
    },
  }
}

export const schema = docSchema()

export const richDoc = (text: string, id = 'b1'): RichNode => ({
  type: 'doc',
  content: [{ type: 'paragraph', attrs: { id }, content: [{ type: 'text', text }] }],
})

export function docFile(text = 'Hello', tabs = ['t1']): DocFile {
  return {
    version: 2,
    kind: 'doc',
    tabs: tabs.map((id) => ({ id, title: id, doc: richDoc(text) })),
    page: defaultPage('paged'),
    styles: defaultStyles(),
  } as DocFile
}

/** JSON steps made against `doc` by `fn`. */
export function stepsOn(doc: RichNode, fn: (tr: Transform) => void) {
  const tr = new Transform(parseDoc(schema, doc))
  fn(tr)
  return tr.steps.map((s) => s.toJSON() as unknown)
}

/** JSON steps typing `text` at `pos` in `doc`. */
export const typeAt = (doc: RichNode, pos: number, text: string) =>
  stepsOn(doc, (tr) => void tr.insert(pos, schema.text(text)))

/** Plain text of a stored document. */
export function textOf(doc: unknown): string {
  return parseDoc(schema, doc).textContent
}

export function sheetFile(): NativeFile {
  return {
    version: 2,
    kind: 'sheet',
    tabs: [{ id: 's1', name: 'Sheet1', cells: { a: { v: '1' } }, rows: ['r1', 'r2'] }],
  } as unknown as NativeFile
}
