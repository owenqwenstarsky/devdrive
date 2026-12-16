// Wire protocol for live rooms, plus the HTTP/SSE transport used by browsers and the desktop app and an
// in-memory transport (with fault injection) used by tests.
//
// Routes (served by apps/web/app/api/collab/[...path]/route.ts, implemented in apps/collab/src):
//   GET  /api/collab/rooms/:item/events?client=&since=&generation=&writer=   Server-Sent Events (RoomEvent)
//   POST /api/collab/rooms/:item/updates   UpdateRequest -> Ack
//   POST /api/collab/rooms/:item/presence  PresenceRequest -> { ok: true }
import type { Op } from '../model/ops'
import type { NativeFile } from '../model/v2'
import type { Location, Peer } from '../session/types'

/** ProseMirror steps for one Docs tab. `version` is the room sequence the steps were made against. */
export type TextPayload = { tab: string; version: number; steps: unknown[] }
/** One durable room update: structured operations or Docs text steps (exactly one of the two). */
export type UpdatePayload = { ops?: Op[]; text?: TextPayload }

export type UpdateRequest = UpdatePayload & {
  /** Room generation the client is editing; a restore bumps it and obsolete updates are rejected. */
  generation: number
  /** Per-tab client (session) ID. */
  client: string
  /** Strictly increasing per client. A retry with the same number returns the original acknowledgement. */
  clientSeq: number
  /** Native format version this client writes. Older writers are rejected. */
  writer: number
}

export type UpdateEvent = {
  type: 'update'
  generation: number
  seq: number
  user: string
  client: string
  clientSeq: number
} & UpdatePayload

export type RoomEvent =
  | {
      type: 'hello'
      generation: number
      seq: number
      /** Full materialized state at `seq`, sent when the client cannot catch up from updates. */
      file?: NativeFile
      peers: Peer[]
      /** Whether this person may send updates. */
      edit: boolean
      /** Sequence of the last Save version checkpoint. */
      checkpoint: number
    }
  | UpdateEvent
  | { type: 'presence'; peer: Peer }
  | { type: 'leave'; client: string }
  /** The room restarted from a restored revision. Unsent local work belongs to the old generation. */
  | { type: 'reset'; generation: number; seq: number; file: NativeFile }
  | { type: 'access'; edit: boolean }
  | { type: 'checkpoint'; head: number; seq: number }
  /** Review threads changed; reload comments. */
  | { type: 'review' }
  | { type: 'ping' }
  /** Access lost (or the client is too old). The stream closes and the client must not reconnect. */
  | { type: 'denied'; reason: string; code?: 'forbidden' | 'writer_outdated' }
  /** Live editing was turned off for the file, or the room is unavailable. */
  | { type: 'closed'; reason: string; retry?: boolean }

export type AckCode =
  | 'generation'
  | 'forbidden'
  | 'invalid'
  | 'protected'
  | 'conflict'
  | 'stale'
  | 'writer_outdated'
  | 'too_large'
  | 'unavailable'
  | 'busy'
  /** The client sequence number was already used for different content; continue from `next`. */
  | 'sequence'

export type Ack =
  | { ok: true; generation: number; seq: number; duplicate?: boolean; event?: UpdateEvent }
  | { ok: false; code: AckCode; message: string; seq?: number; generation?: number; next?: number }

export type SubscribeParams = {
  item: string
  client: string
  /** Last sequence this client has applied (resume point). */
  since?: number
  generation?: number
  writer: number
}

export type PresenceRequest = {
  client: string
  location?: Location
  selection?: unknown
  following?: string
}

/** Server side of a room, implemented by apps/collab/src/server.ts. `U` identifies the caller. */
export interface RoomSink {
  send(e: RoomEvent): void
  close(): void
}
export interface RoomEndpoint<U = string> {
  subscribe(user: U, params: SubscribeParams, sink: RoomSink): Promise<() => void>
  update(user: U, item: string, req: UpdateRequest): Promise<Ack>
  presence(user: U, item: string, req: PresenceRequest): Promise<void>
}

export type SubscriptionHandlers = {
  event: (e: RoomEvent) => void
  /** The stream failed or ended. Not called after close(). */
  error: (e: unknown) => void
}

/** Client side. `update` rejects only for network failures; semantic rejections are `{ ok: false }`. */
export interface Transport {
  subscribe(params: SubscribeParams, handlers: SubscriptionHandlers): { close(): void }
  update(item: string, req: UpdateRequest): Promise<Ack>
  presence(item: string, req: PresenceRequest): Promise<void>
  /** Whether the device believes it has a network connection. */
  online(): boolean
  /** Subscribe to connectivity changes. */
  watch(fn: (online: boolean) => void): () => void
}

/* ───────────────────────── HTTP + Server-Sent Events ───────────────────────── */

export const collabPath = (item: string, route: 'events' | 'updates' | 'presence') =>
  '/api/collab/rooms/' + encodeURIComponent(item) + '/' + route

/** Incremental Server-Sent Events parser. Feed decoded text; returns complete `data` payloads. */
export function sseParser() {
  let buffer = ''
  let data: string[] = []
  return (chunk: string) => {
    buffer += chunk
    const out: string[] = []
    let i: number
    while ((i = buffer.search(/\r\n|\r|\n/)) >= 0) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + (buffer.startsWith('\r\n', i) ? 2 : 1))
      if (line === '') {
        if (data.length) out.push(data.join('\n'))
        data = []
      } else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5))
      // Comments (":") and other fields (event, id, retry) are ignored.
    }
    return out
  }
}

export function httpTransport(options: { fetch?: typeof fetch; base?: string } = {}): Transport {
  const f = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const base = options.base ?? ''
  const json = async (path: string, body: unknown) => {
    const res = await f(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-devdrive': '1' },
      body: JSON.stringify(body),
      cache: 'no-store',
    })
    const text = await res.text()
    let data: unknown
    try {
      data = text ? JSON.parse(text) : undefined
    } catch {
      data = undefined
    }
    return { res, data }
  }
  return {
    subscribe(params, handlers) {
      const ctrl = new AbortController()
      let closed = false
      const q = new URLSearchParams({ client: params.client, writer: String(params.writer) })
      if (params.since !== undefined) q.set('since', String(params.since))
      if (params.generation !== undefined) q.set('generation', String(params.generation))
      void (async () => {
        try {
          const res = await f(base + collabPath(params.item, 'events') + '?' + q, {
            headers: { accept: 'text/event-stream', 'x-devdrive': '1' },
            cache: 'no-store',
            signal: ctrl.signal,
          })
          if (res.status === 401 || res.status === 403 || res.status === 404) {
            handlers.event({ type: 'denied', reason: 'You no longer have access to this file' })
            return
          }
          if (!res.ok || !res.body) throw new Error('Live connection failed (' + res.status + ')')
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          const parse = sseParser()
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            for (const data of parse(decoder.decode(value, { stream: true })))
              if (!closed) handlers.event(JSON.parse(data) as RoomEvent)
          }
          if (!closed) handlers.error(new Error('Live connection ended'))
        } catch (e) {
          if (!closed) handlers.error(e)
        }
      })()
      return {
        close() {
          closed = true
          ctrl.abort()
        },
      }
    },
    async update(item, req) {
      const { res, data } = await json(collabPath(item, 'updates'), req)
      if (data && typeof data === 'object' && 'ok' in data) return data as Ack
      if (res.status === 401 || res.status === 403 || res.status === 404)
        return { ok: false, code: 'forbidden', message: 'You no longer have access to this file' }
      if (res.status === 413) return { ok: false, code: 'too_large', message: 'Change too large' }
      // Anything else (proxy errors, 5xx without a body) is treated as a network failure and retried.
      throw new Error('Live update failed (' + res.status + ')')
    },
    async presence(item, req) {
      await json(collabPath(item, 'presence'), req)
    },
    online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    watch(fn) {
      if (typeof window === 'undefined') return () => {}
      const on = () => fn(true),
        off = () => fn(false)
      window.addEventListener('online', on)
      window.addEventListener('offline', off)
      return () => {
        window.removeEventListener('online', on)
        window.removeEventListener('offline', off)
      }
    },
  }
}

/* ───────────────────────── In-memory transport (tests) ───────────────────────── */

/**
 * A simulated network between clients and a RoomEndpoint. Deliveries are asynchronous (microtasks).
 * Set `hold` to queue server-to-client events until `release()`, and install fault predicates to drop,
 * duplicate or reorder traffic.
 */
export class MemoryNetwork {
  online = true
  /** Queue events to clients instead of delivering them. */
  hold = false
  held: { deliver: () => void; event: RoomEvent; client: string }[] = []
  faults: {
    /** Drop an event on its way to a client. */
    dropEvent?: (e: RoomEvent, client: string) => boolean
    /** Process a request on the server but lose its response (the client sees a network error). */
    dropResponse?: (req: UpdateRequest) => boolean
    /** Lose a request before it reaches the server. */
    dropRequest?: (req: UpdateRequest) => boolean
    /** Deliver a request to the server twice. */
    duplicateRequest?: (req: UpdateRequest) => boolean
  } = {}
  private watchers = new Set<(online: boolean) => void>()
  private streams = new Set<{ fail: (e: unknown) => void }>()

  setOnline(online: boolean) {
    this.online = online
    if (!online) for (const s of [...this.streams]) s.fail(new Error('offline'))
    for (const w of this.watchers) w(online)
  }
  /** Deliver held events, optionally in another order. */
  release(order: 'fifo' | 'reverse' = 'fifo') {
    const list = order === 'reverse' ? this.held.reverse() : this.held
    this.held = []
    for (const h of list) h.deliver()
  }
  /** @internal */
  watch(fn: (online: boolean) => void) {
    this.watchers.add(fn)
    return () => void this.watchers.delete(fn)
  }
  /** @internal */
  track(s: { fail: (e: unknown) => void }) {
    this.streams.add(s)
    return () => void this.streams.delete(s)
  }
}

const tick = () => new Promise<void>((r) => queueMicrotask(r))

export function memoryTransport<U>(
  endpoint: RoomEndpoint<U>,
  user: U,
  net = new MemoryNetwork(),
): Transport {
  return {
    subscribe(params, handlers) {
      let closed = false,
        unsubscribe: (() => void) | undefined
      const stream = {
        fail: (e: unknown) => {
          if (closed) return
          closed = true
          unsubscribe?.()
          untrack()
          handlers.error(e)
        },
      }
      const untrack = net.track(stream)
      const sink: RoomSink = {
        send(e) {
          if (closed) return
          if (net.faults.dropEvent?.(e, params.client)) return
          const deliver = () => {
            if (!closed) handlers.event(structuredClone(e))
          }
          if (net.hold) net.held.push({ deliver, event: e, client: params.client })
          else queueMicrotask(deliver)
        },
        close() {
          queueMicrotask(() => stream.fail(new Error('closed by server')))
        },
      }
      void (async () => {
        await tick()
        if (closed) return
        if (!net.online) return stream.fail(new Error('offline'))
        try {
          const off = await endpoint.subscribe(user, structuredClone(params), sink)
          if (closed) off()
          else unsubscribe = off
        } catch (e) {
          stream.fail(e)
        }
      })()
      return {
        close() {
          closed = true
          untrack()
          unsubscribe?.()
        },
      }
    },
    async update(item, req) {
      await tick()
      if (!net.online || net.faults.dropRequest?.(req)) throw new Error('offline')
      const copy = structuredClone(req)
      if (net.faults.duplicateRequest?.(req)) void endpoint.update(user, item, structuredClone(req))
      const ack = await endpoint.update(user, item, copy)
      await tick()
      if (!net.online || net.faults.dropResponse?.(req)) throw new Error('response lost')
      return structuredClone(ack)
    },
    async presence(item, req) {
      await tick()
      if (!net.online) throw new Error('offline')
      await endpoint.presence(user, item, structuredClone(req))
    },
    online: () => net.online,
    watch: (fn) => net.watch(fn),
  }
}
