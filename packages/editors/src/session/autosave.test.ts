import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RequestError } from '../../../contracts/src/client'
import { AutosaveQueue, classify, type DraftRequest } from './autosave'

type Pending = {
  request: DraftRequest
  resolve: (v?: { sequence?: number }) => void
  reject: (e: unknown) => void
}

/** A draft transport whose responses the test releases explicitly. */
function harness(options: { delay?: number; timeout?: number } = {}) {
  const sent: Pending[] = []
  let body = { base: 3, value: '' }
  const failures: string[] = []
  const queue = new AutosaveQueue({
    send: (request) =>
      new Promise((resolve, reject) => sent.push({ request, resolve: (v) => resolve(v), reject })),
    snapshot: () => body,
    delay: options.delay ?? 700,
    timeout: options.timeout ?? 20_000,
    onFailure: (f) => failures.push(f.kind),
  })
  const type = (text: string) => {
    body = { ...body, value: body.value + text }
    return queue.edit()
  }
  const setBase = (base: number) => (body = { ...body, base })
  return { queue, sent, type, setBase, failures, body: () => body }
}

const ok = (p: Pending) => p.resolve({ sequence: p.request.sequence })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('autosave queue', () => {
  test('debounces bursts of edits into one draft carrying the newest sequence', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(300)
    h.type('b')
    await vi.advanceTimersByTimeAsync(699)
    expect(h.sent).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].request).toEqual({ base: 3, value: 'ab', sequence: 2 })
    ok(h.sent[0])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.queue.state).toMatchObject({ acked: 2, sequence: 2, status: 'idle' })
    expect(h.queue.dirty).toBe(false)
  })

  test('typing during save keeps new edits pending and sends them next', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    expect(h.sent).toHaveLength(1)
    h.type('b') // while the first draft is in flight
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.sent).toHaveLength(1) // one request in flight at a time
    ok(h.sent[0])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.queue.acked).toBe(1)
    expect(h.queue.dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(700)
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].request).toMatchObject({ value: 'ab', sequence: 2 })
    ok(h.sent[1])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.queue.acked).toBe(2)
  })

  test('save version before the debounce cancels the draft timer', async () => {
    const h = harness()
    h.type('a')
    h.type('b')
    const seen: number[] = []
    await h.queue.checkpoint(async (sequence) => {
      seen.push(sequence)
      h.setBase(4)
    })
    expect(seen).toEqual([2])
    expect(h.queue.acked).toBe(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.sent).toHaveLength(0) // the old 700 ms timer never fires after Save version
  })

  test('a checkpoint waits for an in-flight draft and edits made during it are rebased', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    let release!: () => void
    const saving = h.queue.checkpoint(async (sequence) => {
      expect(sequence).toBe(2)
      await new Promise<void>((r) => (release = r))
      h.setBase(4)
    })
    h.type('b')
    ok(h.sent[0]) // draft settles first
    await vi.advanceTimersByTimeAsync(0)
    h.type('c') // typed while the version is being written
    await vi.advanceTimersByTimeAsync(5000)
    expect(h.sent).toHaveLength(1) // no drafts while the version is written
    release()
    await saving
    expect(h.queue.acked).toBe(2)
    await vi.advanceTimersByTimeAsync(700)
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].request).toMatchObject({ base: 4, sequence: 3, value: 'abc' })
  })

  test('a late draft response never reports success over newer edits', async () => {
    const h = harness({ timeout: 5000 })
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    const late = h.sent[0]
    h.type('b')
    await vi.advanceTimersByTimeAsync(5000) // lost response: times out
    expect(h.failures).toEqual(['timeout'])
    await vi.advanceTimersByTimeAsync(1000) // first retry sends both edits
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].request.sequence).toBe(2)
    h.sent[1].reject(new TypeError('Failed to fetch'))
    await vi.advanceTimersByTimeAsync(0)
    ok(late) // the earlier request finally answers
    await vi.advanceTimersByTimeAsync(0)
    expect(h.queue.acked).toBe(0)
    expect(h.queue.state.failure?.kind).toBe('offline')
  })

  test('a lost response is retried with backoff until acknowledged', async () => {
    const h = harness({ timeout: 1000 })
    h.type('a')
    await vi.advanceTimersByTimeAsync(700 + 1000)
    expect(h.queue.state.status).toBe('retrying')
    await vi.advanceTimersByTimeAsync(1000) // 1 s backoff
    expect(h.sent).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000) // times out again
    await vi.advanceTimersByTimeAsync(1999)
    expect(h.sent).toHaveLength(2) // 2 s backoff now
    await vi.advanceTimersByTimeAsync(1)
    expect(h.sent).toHaveLength(3)
    ok(h.sent[2])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.queue.state).toMatchObject({ acked: 1, failure: null, attempts: 0 })
  })

  test('a response for a different sequence does not acknowledge', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    h.sent[0].resolve({ sequence: 9 })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.queue.acked).toBe(0)
    expect(h.queue.state.failure?.kind).toBe('stale-draft')
  })

  test('two tabs keep separate sessions and never overwrite each other', async () => {
    const server = new Map<string, { sequence: number; value: string }>()
    const tab = (session: string) => {
      let value = ''
      const q = new AutosaveQueue({
        snapshot: () => ({ base: 1, value }),
        send: async (r) => {
          const prev = server.get(session)
          if (prev && prev.sequence > r.sequence) throw new RequestError('stale', 409, 'stale_draft')
          server.set(session, { sequence: r.sequence, value: r.value })
          return { sequence: r.sequence }
        },
      })
      return { q, type: (t: string) => ((value += t), q.edit()) }
    }
    const a = tab('tab-a'),
      b = tab('tab-b')
    a.type('A1')
    b.type('B1')
    a.type('A2')
    await vi.advanceTimersByTimeAsync(700)
    expect(server.get('tab-a')).toEqual({ sequence: 2, value: 'A1A2' })
    expect(server.get('tab-b')).toEqual({ sequence: 1, value: 'B1' })
    expect(a.q.acked).toBe(2)
    expect(b.q.acked).toBe(1)
  })

  test('stale head stops automatic sending until an explicit retry', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    h.sent[0].reject(new RequestError('Stale', 409, 'stale_head', { head: 5 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.queue.state.failure).toMatchObject({ kind: 'stale-head', retryable: false })
    h.type('b')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.sent).toHaveLength(1)
    h.setBase(5)
    h.queue.retry()
    expect(h.sent).toHaveLength(2)
    expect(h.sent[1].request).toMatchObject({ base: 5, sequence: 2 })
  })

  test('quota failure is reported and the next edit tries again', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    h.sent[0].reject(new RequestError('Quota exceeded', 409, 'quota'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.queue.state.status).toBe('failed')
    expect(h.queue.state.failure?.kind).toBe('quota')
    expect(h.sent).toHaveLength(1) // no retry storm
    h.type('b')
    await vi.advanceTimersByTimeAsync(700)
    expect(h.sent).toHaveLength(2)
  })

  test('permission downgrade blocks sending and is reported once', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    h.sent[0].reject(new RequestError('Forbidden', 403))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.failures).toEqual(['forbidden'])
    h.type('b')
    expect(await h.queue.flush()).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.sent).toHaveLength(1)
    expect(h.queue.dirty).toBe(true) // the edits are not reported as saved
  })

  test('restore while dirty flushes current work first', async () => {
    const h = harness()
    h.type('work')
    const flushed = h.queue.flush()
    expect(h.sent).toHaveLength(1) // sent immediately, no debounce
    ok(h.sent[0])
    expect(await flushed).toBe(true)
    await h.queue.checkpoint(async () => h.setBase(7))
    h.type('!')
    await vi.advanceTimersByTimeAsync(700)
    expect(h.sent[1].request).toMatchObject({ base: 7, sequence: 2 })
  })

  test('flush waits for an in-flight draft, then sends the remainder immediately', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    h.type('b')
    const flushed = h.queue.flush()
    ok(h.sent[0])
    await vi.advanceTimersByTimeAsync(0)
    expect(h.sent).toHaveLength(2)
    ok(h.sent[1])
    expect(await flushed).toBe(true)
    expect(h.queue.acked).toBe(2)
  })

  test('responses after close are ignored and timers stop', async () => {
    const h = harness()
    h.type('a')
    await vi.advanceTimersByTimeAsync(700)
    h.type('b')
    h.queue.close()
    ok(h.sent[0])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.queue.acked).toBe(0)
    expect(h.sent).toHaveLength(1)
    expect(h.queue.state.status).toBe('closed')
  })

  test('acknowledge never advances beyond the newest edit', () => {
    const h = harness()
    h.type('a')
    h.queue.acknowledge(10)
    expect(h.queue.acked).toBe(1)
  })
})

describe('classify', () => {
  test('maps typed codes and legacy statuses', () => {
    expect(classify(new TypeError('Failed to fetch'))).toMatchObject({
      kind: 'offline',
      retryable: true,
    })
    expect(classify(new RequestError('x', 503))).toMatchObject({ kind: 'unavailable', retryable: true })
    expect(classify(new RequestError('x', 409, 'storage_full')).kind).toBe('storage-full')
    expect(classify(new RequestError('Quota exceeded', 409)).kind).toBe('quota')
    expect(classify(new RequestError('x', 413)).kind).toBe('too-large')
    expect(classify(new RequestError('x', 403)).kind).toBe('forbidden')
    expect(classify(new RequestError('x', 409, 'writer_outdated'))).toMatchObject({
      kind: 'writer-outdated',
      retryable: false,
    })
  })
})
