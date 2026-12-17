import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RequestError } from '../../../contracts/src/client'
import { fixtures, future } from '../fixtures'
import { set } from '../model/ops'
import { AutosaveQueue, TimeoutError, classify, systemClock, type DraftRequest } from './autosave'
import { History } from './history'
import { buildRecovery, describeCandidate, previewOf, type RecoveryCandidate } from './recovery'
import { describeSave } from './status'
import type { JournalEntry } from './journal'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/* ───────────────────────── autosave ───────────────────────── */

type Pending = { request: DraftRequest; resolve: (v?: unknown) => void; reject: (e: unknown) => void }

function queue(over: Partial<ConstructorParameters<typeof AutosaveQueue>[0]> = {}) {
  const sent: Pending[] = []
  const failures: string[] = []
  const q = new AutosaveQueue({
    send: (request) =>
      new Promise((resolve, reject) =>
        sent.push({ request, resolve: (v) => resolve(v as { sequence?: number }), reject }),
      ),
    snapshot: () => ({ base: 1, value: 'body' }),
    delay: 100,
    timeout: 1000,
    backoff: { base: 50, max: 200 },
    onFailure: (f) => failures.push(f.kind),
    ...over,
  })
  return { q, sent, failures }
}

describe('autosave classify', () => {
  test('maps legacy statuses and messages without typed codes', () => {
    const kind = (status: number, message = 'x') => classify(new RequestError(message, status)).kind
    expect(kind(409, 'Quota exceeded')).toBe('quota')
    expect(kind(409)).toBe('conflict')
    expect(kind(507)).toBe('storage-full')
    expect(kind(408)).toBe('unavailable')
    expect(kind(429)).toBe('unavailable')
    expect(kind(503)).toBe('unavailable')
    expect(kind(400)).toBe('invalid')
    expect(kind(418)).toBe('unknown')
    expect(kind(401)).toBe('forbidden')
    expect(kind(404)).toBe('forbidden')
    expect(classify(new TimeoutError())).toMatchObject({ kind: 'timeout', retryable: true })
    expect(classify('weird')).toMatchObject({ kind: 'offline', retryable: true })
    const unknownCode = classify(new RequestError('x', 500, 'nope' as never))
    expect(unknownCode).toMatchObject({ kind: 'unavailable', retryable: true, status: 500 })
  })

  test('the system clock wraps the global timers', () => {
    const fn = vi.fn()
    const h = systemClock.setTimeout(fn, 10)
    systemClock.clearTimeout(h)
    vi.advanceTimersByTime(20)
    expect(fn).not.toHaveBeenCalled()
    systemClock.setTimeout(fn, 10)
    vi.advanceTimersByTime(10)
    expect(fn).toHaveBeenCalledOnce()
    expect(systemClock.now()).toBe(Date.now())
  })
})

describe('autosave queue edges', () => {
  test('defaults apply when no options are given', async () => {
    const send = vi.fn(async (r: DraftRequest) => ({ sequence: r.sequence }))
    const q = new AutosaveQueue({ send, snapshot: () => ({ base: 0, value: '' }) })
    q.edit()
    await vi.advanceTimersByTimeAsync(699)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledOnce()
  })

  test('closed queues ignore edits, flushes and retries; close resolves waiters and is idempotent', async () => {
    const { q, sent } = queue()
    q.edit()
    const waiting = q.flush()
    expect(sent).toHaveLength(1)
    q.close()
    expect(await waiting).toBe(false)
    q.close()
    expect(q.edit()).toBe(1)
    expect(await q.flush()).toBe(false)
    q.retry()
    expect(q.state.status).toBe('closed')
    // A late response is ignored.
    sent[0].resolve({ sequence: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(q.acked).toBe(0)
  })

  test('flush resolves at once when nothing is pending, and fails while blocked', async () => {
    const { q, sent } = queue()
    expect(await q.flush()).toBe(true)
    q.edit()
    await vi.advanceTimersByTimeAsync(100)
    sent[0].reject(new RequestError('Forbidden', 403, 'forbidden'))
    await vi.advanceTimersByTimeAsync(0)
    q.edit()
    expect(await q.flush()).toBe(false)
    expect(sent).toHaveLength(1)
  })

  test('a snapshot that throws fails as invalid, with or without a message', async () => {
    const messages = ['File too big', '']
    const { q, failures } = queue({
      snapshot: () => {
        throw new Error(messages.shift())
      },
    })
    q.edit()
    await vi.advanceTimersByTimeAsync(100)
    expect(q.state.failure).toMatchObject({ kind: 'invalid', message: 'File too big' })
    // The next edit clears a non-blocking failure and tries again.
    q.edit()
    expect(q.state.failure).toBeNull()
    await vi.advanceTimersByTimeAsync(100)
    expect(q.state.failure).toMatchObject({
      kind: 'invalid',
      message: 'The server rejected this content.',
    })
    expect(failures).toEqual(['invalid', 'invalid'])
  })

  test('a send that throws synchronously is treated as a failed request', async () => {
    const { q, failures } = queue({
      send: () => {
        throw new RequestError('Too big', 413)
      },
    })
    q.edit()
    await vi.advanceTimersByTimeAsync(100)
    expect(failures).toEqual(['too-large'])
    expect(q.state.status).toBe('failed')
  })

  test('a void response acknowledges; flush waiters send the remainder immediately', async () => {
    const { q, sent } = queue()
    q.edit()
    await vi.advanceTimersByTimeAsync(100)
    q.edit()
    const all = q.flush()
    sent[0].resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(q.acked).toBe(1)
    expect(sent).toHaveLength(2) // sent at once for the waiter, no debounce
    sent[1].resolve({})
    expect(await all).toBe(true)
    expect(q.dirty).toBe(false)
  })

  test('a timed-out request is retried; its late failure is ignored and the retry timer is cleared', async () => {
    const { q, sent, failures } = queue()
    q.edit()
    await vi.advanceTimersByTimeAsync(100)
    await vi.advanceTimersByTimeAsync(1000)
    expect(failures).toEqual(['timeout'])
    expect(q.state.status).toBe('retrying')
    expect(q.state.retryAt).not.toBeNull()
    sent[0].reject(new Error('late'))
    await vi.advanceTimersByTimeAsync(0)
    expect(failures).toEqual(['timeout'])
    // cancel() clears the pending retry.
    q.cancel()
    expect(q.state).toMatchObject({ status: 'failed', retryAt: null })
    q.retry()
    expect(sent).toHaveLength(2)
    sent[1].resolve({ sequence: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(q.state).toMatchObject({ status: 'idle', acked: 1, failure: null })
  })

  test('backoff grows up to the maximum', async () => {
    const { q, sent } = queue()
    q.edit()
    await vi.advanceTimersByTimeAsync(100)
    const waits: number[] = []
    for (let i = 0; i < 4; i++) {
      sent.at(-1)!.reject(new TypeError('Failed to fetch'))
      await vi.advanceTimersByTimeAsync(0)
      waits.push(q.state.retryAt! - Date.now())
      await vi.advanceTimersByTimeAsync(waits.at(-1)!)
    }
    expect(waits).toEqual([50, 100, 200, 200])
  })

  test('the timeout of a superseded attempt does nothing', async () => {
    const { q, sent } = queue()
    q.edit()
    await vi.advanceTimersByTimeAsync(100)
    // checkpoint waits for the in-flight draft; settle it, then close before its timeout.
    sent[0].resolve({ sequence: 1 })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5000)
    expect(q.state.failure).toBeNull()
  })

  test('a checkpoint on a closed queue still returns its result without acknowledging', async () => {
    const { q } = queue()
    q.edit()
    const result = await q.checkpoint(async () => {
      q.close()
      return 'done'
    })
    expect(result).toBe('done')
    expect(q.acked).toBe(0)
  })
})

/* ───────────────────────── recovery ───────────────────────── */

const scope = { origin: 'o', account: 'u1', item: 'i1' }
const j = (session: string, body: string, over: Partial<JournalEntry> = {}): JournalEntry => ({
  ...scope,
  session,
  kind: 'doc',
  base: 1,
  body,
  sequence: 1,
  acked: 0,
  format: 2,
  device: 'Laptop',
  updated: 100,
  ...over,
})
/** A valid v1 document body holding one paragraph. */
const docWith = (text: string) =>
  JSON.stringify({
    ...fixtures.doc.existing,
    doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  })

describe('recovery edges', () => {
  test('previews truncate long text, show (empty) for no text, and raw text for invalid bodies', () => {
    const long = 'word '.repeat(100)
    expect(previewOf(docWith(long), 'doc')).toMatch(/…$/)
    expect(previewOf(docWith(long), 'doc').length).toBe(221)
    const blank = { ...fixtures.doc.existing, doc: { type: 'doc', content: [] } }
    expect(previewOf(JSON.stringify(blank), 'doc')).toBe('(empty)')
    expect(previewOf('not json at all', 'doc')).toBe('not json at all')
  })

  test('future and invalid bodies are offered but marked unopenable', () => {
    const r = buildRecovery({
      kind: 'doc',
      head: 2,
      headBody: docWith('head'),
      journal: [j('fut', future('doc')), j('bad', '{"broken":')],
    })
    const fut = r.candidates.find((c) => c.session === 'fut')!
    expect(fut).toMatchObject({ valid: false, format: 99 })
    expect(fut.issues[0]).toMatch(/newer version of DevDrive \(format 99\)/)
    const bad = r.candidates.find((c) => c.session === 'bad')!
    expect(bad).toMatchObject({ valid: false, format: null })
    expect(bad.issues.length).toBeGreaterThan(0)
  })

  test('duplicate work in several sessions keeps only the newest copy', () => {
    const body = docWith('same work')
    const r = buildRecovery({
      kind: 'doc',
      head: 1,
      journal: [j('old', body, { updated: 10 }), j('new', body, { updated: 20 })],
      drafts: [
        {
          session: 'srv',
          base: 1,
          body,
          sequence: 1,
          format: 2,
          device: '',
          created: '',
          updated: 'not a date',
        },
      ],
    })
    expect(r.candidates.map((c) => c.session)).toEqual(['new'])
    expect(r.redundant.journal.map((k) => k.session)).toEqual(['old'])
    expect(r.redundant.server).toEqual(['srv'])
    expect(r.head).toMatchObject({ preview: '(empty)', empty: true })
  })

  test('a newer server draft wins over an older local entry and an empty device name reads as This device', () => {
    const r = buildRecovery({
      kind: 'doc',
      head: 3,
      headBody: docWith('head'),
      journal: [j('s', docWith('local'), { sequence: 1, device: '' })],
      drafts: [
        {
          session: 's',
          base: 2,
          body: docWith('server'),
          sequence: 5,
          format: 2,
          device: '',
          created: '',
          updated: '2026-12-01T00:00:00Z',
        },
      ],
    })
    expect(r.candidates[0]).toMatchObject({
      source: 'server',
      device: 'Another device',
      behind: true,
      server: 's',
    })
    const local = buildRecovery({
      kind: 'doc',
      head: 1,
      journal: [j('x', docWith('mine'), { device: '' })],
    })
    expect(local.candidates[0].device).toBe('This device')
  })

  test('a legacy single draft is used only when the server lists no drafts', () => {
    const legacy = { body: docWith('legacy'), base: 1 }
    const only = buildRecovery({ kind: 'doc', head: 1, journal: [], legacyDraft: legacy })
    expect(only.candidates[0]).toMatchObject({ session: 'legacy', source: 'server' })
    const ignored = buildRecovery({
      kind: 'doc',
      head: 1,
      journal: [],
      legacyDraft: legacy,
      drafts: [
        {
          session: 'srv',
          base: 1,
          body: docWith('srv'),
          sequence: 1,
          format: 2,
          device: 'Phone',
          created: '',
          updated: '',
        },
      ],
    })
    expect(ignored.candidates.map((c) => c.session)).toEqual(['srv'])
  })

  test('describeCandidate words each source and base', () => {
    const c = (over: Partial<RecoveryCandidate>): RecoveryCandidate => ({
      id: 'x',
      source: 'device',
      session: 's',
      device: 'Laptop',
      base: 3,
      format: 2,
      updated: 0,
      body: '',
      preview: '',
      behind: false,
      valid: true,
      issues: [],
      ...over,
    })
    expect(describeCandidate(c({}), 3)).toBe('Stored on this device · Laptop · Based on v3')
    expect(describeCandidate(c({ source: 'server', behind: true }), 5)).toBe(
      'Server draft · Laptop · Based on v3 · current is v5',
    )
    expect(describeCandidate(c({ source: 'both', base: 0, device: '' }), 1)).toBe(
      'This device and server · Based on an empty file',
    )
  })
})

/* ───────────────────────── history ───────────────────────── */

describe('history edges', () => {
  test('empty steps are ignored and empty stacks replay nothing', () => {
    const h = new History()
    h.record({ label: 'Nothing', ops: [], inverse: [] })
    expect(h.canUndo).toBe(false)
    expect(h.undo({})).toBeNull()
    expect(h.redo({})).toBeNull()
    h.seal() // no step: no-op
    expect(h.size).toEqual({ undo: 0, redo: 0 })
  })

  test('the limit drops the oldest steps and merging respects the window and seals', () => {
    let now = 0
    const h = new History({ limit: 2, mergeWindow: 10, now: () => now })
    const step = (v: number, group?: string) =>
      h.record({ label: 'L' + v, group, ops: [set(['v'], v)], inverse: [set(['v'], v - 1)] })
    step(1)
    step(2)
    step(3)
    expect(h.size.undo).toBe(2)
    expect(h.undoLabel).toBe('L3')
    step(4, 'typing')
    now = 5
    step(5, 'typing')
    expect(h.size.undo).toBe(2)
    expect(h.undoLabel).toBe('L4')
    now = 100
    step(6, 'typing') // outside the window
    expect(h.undoLabel).toBe('L6')
    h.seal()
    step(7, 'typing')
    expect(h.undoLabel).toBe('L7')
    const r = h.undo({ v: 7 })!
    expect(r.model).toEqual({ v: 6 })
    expect(h.redoLabel).toBe('L7')
    expect(h.redo({ v: 6 })!.model).toEqual({ v: 7 })
  })
})

/* ───────────────────────── status ───────────────────────── */

describe('status wording edges', () => {
  test('live and head-less variants', () => {
    expect(describeSave({ kind: 'idle' }, { live: true })).toMatchObject({ label: 'Live', tone: 'ok' })
    expect(describeSave({ kind: 'idle' })).toEqual({ label: '', tone: 'idle', detail: undefined })
    expect(describeSave({ kind: 'editing' }, { live: true })).toMatchObject({
      label: 'Sharing changes…',
    })
    expect(describeSave({ kind: 'saving-draft' }, { live: true }).label).toBe('Sharing changes…')
    expect(describeSave({ kind: 'saving-draft' }).detail).toBe(
      'Others don’t see your changes until you save a version.',
    )
    expect(describeSave({ kind: 'shared', seq: 3 })).toMatchObject({ label: 'Changes shared' })
    const retry = vi.fn()
    expect(describeSave({ kind: 'error', message: 'Nope.', retry })).toMatchObject({
      label: 'Couldn’t save',
      tone: 'bad',
      retry,
      announce: 'Couldn’t save. Nope.',
    })
  })
})
