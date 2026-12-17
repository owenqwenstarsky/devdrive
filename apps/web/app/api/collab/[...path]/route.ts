// Live editing routes (see packages/editors/src/collab/transport.ts for the protocol):
//   GET  /api/collab/rooms/:item/events?client=&since=&generation=&writer=   Server-Sent Events
//   POST /api/collab/rooms/:item/updates    UpdateRequest -> Ack
//   POST /api/collab/rooms/:item/presence   PresenceRequest -> { ok: true }
import { actor, sameOrigin } from '../../../../../../packages/auth/src/server'
import { toResponse } from '../../../../../../packages/domain/src/errors'
import { Fault } from '../../../../../../packages/domain/src/policy'
import { limited } from '../../../../../../packages/storage/src/local'
import type { RoomEvent, RoomSink } from '../../../../../../packages/editors/src/collab/transport'
import { collab } from '../../../../../../apps/collab/src/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const UPDATE_LIMIT = 5_000_000
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
const int = (v: string | null) => (v !== null && /^\d{1,10}$/.test(v) ? Number(v) : undefined)

function route(r: Request) {
  const [kind, item, action] = new URL(r.url).pathname.slice('/api/collab/'.length).split('/')
  if (kind !== 'rooms' || !item || !/^[0-9a-f-]{36}$/i.test(item)) throw new Fault('Unknown route', 404)
  return { item, action }
}

export async function GET(r: Request) {
  try {
    const { item, action } = route(r)
    if (action !== 'events') throw new Fault('Unknown route', 404)
    const user = await actor(r)
    const url = new URL(r.url)
    const params = {
      item,
      client: url.searchParams.get('client') ?? '',
      since: int(url.searchParams.get('since')),
      generation: int(url.searchParams.get('generation')),
      writer: int(url.searchParams.get('writer')) ?? 1,
    }
    const server = await collab()
    const encoder = new TextEncoder()
    let off: (() => void) | undefined
    let closed = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const sink: RoomSink = {
          send(e: RoomEvent) {
            if (closed) return
            try {
              controller.enqueue(encoder.encode('data: ' + JSON.stringify(e) + '\n\n'))
            } catch {
              closed = true
            }
          },
          close() {
            if (closed) return
            closed = true
            off?.()
            try {
              controller.close()
            } catch {
              // already closed by the client
            }
          },
        }
        // A comment first so proxies flush headers immediately.
        controller.enqueue(encoder.encode(': live\n\n'))
        server.subscribe(user.id, params, sink).then(
          (unsubscribe) => {
            if (closed) unsubscribe()
            else off = unsubscribe
          },
          () => sink.close(),
        )
        // The client went away: release the room subscription (also covered by cancel()).
        const abort = () => sink.close()
        if (r.signal.aborted) abort()
        else r.signal.addEventListener('abort', abort, { once: true })
      },
      cancel() {
        closed = true
        off?.()
      },
    })
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  } catch (e) {
    const { status, body } = toResponse(e)
    return json(body, status)
  }
}

export async function POST(r: Request) {
  try {
    const { item, action } = route(r)
    sameOrigin(r)
    const user = await actor(r)
    const body = JSON.parse((await limited(r, UPDATE_LIMIT)).toString())
    const server = await collab()
    if (action === 'updates') return json(await server.update(user.id, item, body))
    if (action === 'presence') {
      await server.presence(user.id, item, body)
      return json({ ok: true })
    }
    throw new Fault('Unknown route', 404)
  } catch (e) {
    const { status, body } = toResponse(e)
    return json(body, status)
  }
}
