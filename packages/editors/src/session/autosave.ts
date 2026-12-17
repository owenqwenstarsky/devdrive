// Draft autosave queue: one per open file and editor session. Framework-free; transport and clock
// are injected so every interleaving can be tested with fake timers.
//
// Guarantees
//   • Every local edit gets a monotonic sequence number. A draft request carries the sequence of the
//     newest edit included in its body.
//   • One request in flight. Edits made while it is in flight stay pending and go in the next request
//     (they are rebased on whatever base the session reports at send time).
//   • Only the response to the current request, carrying the matching sequence, acknowledges edits.
//     Responses to timed-out, superseded or closed requests are ignored, so an earlier response can
//     never report success over newer edits, and acknowledgement never passes the newest edit.
//   • Save version runs through checkpoint(): pending timers are cancelled first, an in-flight draft
//     is allowed to settle, no draft is sent while the version is written, and edits made meanwhile
//     are scheduled afterwards.
//   • Failures are classified. Retryable ones back off exponentially; others stop automatic sending
//     until the next edit (size or quota problems) or an explicit retry (permission, stale state).
import { RequestError, type ErrorCode } from '../../../contracts/src/client'

export type Clock = {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export type FailureKind =
  | 'offline'
  | 'unavailable'
  | 'timeout'
  | 'stale-head'
  | 'stale-draft'
  | 'writer-outdated'
  | 'too-large'
  | 'quota'
  | 'storage-full'
  | 'forbidden'
  | 'protected'
  | 'conflict'
  | 'invalid'
  | 'generation'
  | 'host-changed'
  | 'unknown'

export type Failure = {
  kind: FailureKind
  /** Retrying the same request later may succeed. */
  retryable: boolean
  /** Short sentence for the status bar. */
  message: string
  code?: ErrorCode
  status?: number
  details?: Record<string, unknown>
}

const messages: Record<FailureKind, string> = {
  offline: 'You’re offline. Changes are stored on this device.',
  unavailable: 'The server is busy. Retrying…',
  timeout: 'The server didn’t respond. Retrying…',
  'stale-head': 'Someone saved a newer version.',
  'stale-draft': 'Newer changes from this session were already saved elsewhere.',
  'writer-outdated': 'This file needs a newer version of DevDrive to edit.',
  'too-large': 'This file is too large to save.',
  quota: 'Storage quota reached. Free up space to keep saving.',
  'storage-full': 'The server’s storage is full.',
  forbidden: 'You no longer have permission to edit this file.',
  protected: 'Part of this change is protected.',
  conflict: 'This change conflicts with the saved file.',
  invalid: 'The server rejected this content.',
  generation: 'The file was restored elsewhere. Reload to continue.',
  'host-changed': 'This file changed on the host.',
  unknown: 'Couldn’t save.',
}

const byCode: Partial<Record<ErrorCode, FailureKind>> = {
  stale_head: 'stale-head',
  stale_draft: 'stale-draft',
  writer_outdated: 'writer-outdated',
  too_large: 'too-large',
  quota: 'quota',
  storage_full: 'storage-full',
  unavailable: 'unavailable',
  forbidden: 'forbidden',
  protected: 'protected',
  conflict: 'conflict',
  invalid: 'invalid',
  generation: 'generation',
  host_changed: 'host-changed',
}

export class TimeoutError extends Error {
  constructor() {
    super('Request timed out')
    this.name = 'TimeoutError'
  }
}

/** Classify a failed request so the UI can explain it and the queue can decide whether to retry. */
export function classify(e: unknown): Failure {
  if (e instanceof TimeoutError) return { kind: 'timeout', retryable: true, message: messages.timeout }
  if (!(e instanceof RequestError)) {
    // fetch() network failures surface as TypeError; anything else unknown is also worth retrying.
    return { kind: 'offline', retryable: true, message: messages.offline }
  }
  const base = { code: e.code, status: e.status, details: e.details }
  let kind: FailureKind | undefined = e.code ? byCode[e.code] : undefined
  if (!kind) {
    if (e.status === 401 || e.status === 403 || e.status === 404) kind = 'forbidden'
    else if (e.status === 413) kind = 'too-large'
    else if (e.status === 409) kind = /quota/i.test(e.message) ? 'quota' : 'conflict'
    else if (e.status === 507) kind = 'storage-full'
    else if (e.status === 408 || e.status === 429 || e.status >= 500) kind = 'unavailable'
    else if (e.status === 400) kind = 'invalid'
    else kind = 'unknown'
  }
  const retryable = kind === 'unavailable' || kind === 'timeout' || kind === 'offline'
  return { kind, retryable, message: messages[kind], ...base }
}

/** Failures that stop automatic sending until retry() (a new edit alone would fail the same way). */
const blocking = new Set<FailureKind>([
  'forbidden',
  'stale-draft',
  'stale-head',
  'writer-outdated',
  'generation',
  'host-changed',
])

export type DraftPayload = { base: number; value: string }
export type DraftRequest = DraftPayload & { sequence: number }
/** Sends a draft. Resolves with the sequence the server stored (undefined for legacy servers). */
export type DraftSend = (request: DraftRequest) => Promise<{ sequence?: number } | void>

export type AutosaveStatus =
  'idle' | 'scheduled' | 'sending' | 'retrying' | 'failed' | 'holding' | 'closed'

export type AutosaveState = {
  /** Newest local edit. */
  sequence: number
  /** Newest edit known to be durable on the server (as a draft or a version). */
  acked: number
  /** Sequence of the request in flight. */
  sending: number | null
  status: AutosaveStatus
  failure: Failure | null
  /** Consecutive failed attempts. */
  attempts: number
  /** When the next automatic retry happens (clock time). */
  retryAt: number | null
}

export type AutosaveOptions = {
  send: DraftSend
  /** Current body and base, read at send time so the request includes every edit so far. */
  snapshot: () => DraftPayload
  clock?: Clock
  /** Debounce after the last edit (ms). */
  delay?: number
  /** Treat a request without a response after this long as lost (ms). */
  timeout?: number
  backoff?: { base: number; max: number }
  onChange?: (state: AutosaveState) => void
  onFailure?: (failure: Failure) => void
}

type Waiter = { target: number; resolve: (ok: boolean) => void }

export class AutosaveQueue {
  private seq = 0
  private ack = 0
  private timer: unknown = null
  private retryTimer: unknown = null
  private timeoutTimer: unknown = null
  private retryAt: number | null = null
  private inflight: { attempt: number; sequence: number; done: Promise<void> } | null = null
  private attempt = 0
  private attempts = 0
  private failure: Failure | null = null
  private blocked = false
  private holding = false
  private closed = false
  private waiters: Waiter[] = []
  private readonly clock: Clock
  private readonly delay: number
  private readonly timeout: number
  private readonly backoff: { base: number; max: number }

  constructor(private readonly options: AutosaveOptions) {
    this.clock = options.clock ?? systemClock
    this.delay = options.delay ?? 700
    this.timeout = options.timeout ?? 20_000
    this.backoff = options.backoff ?? { base: 1000, max: 30_000 }
  }

  get state(): AutosaveState {
    return {
      sequence: this.seq,
      acked: this.ack,
      sending: this.inflight?.sequence ?? null,
      status: this.closed
        ? 'closed'
        : this.holding
          ? 'holding'
          : this.inflight
            ? 'sending'
            : this.retryTimer
              ? 'retrying'
              : this.failure
                ? 'failed'
                : this.timer
                  ? 'scheduled'
                  : 'idle',
      failure: this.failure,
      attempts: this.attempts,
      retryAt: this.retryAt,
    }
  }

  /** True while some edit is not yet durable on the server. */
  get dirty() {
    return this.seq > this.ack
  }

  get sequence() {
    return this.seq
  }

  get acked() {
    return this.ack
  }

  /** Record a local edit and schedule a draft. Returns the edit's sequence. */
  edit(): number {
    if (this.closed) return this.seq
    this.seq++
    if (this.failure && !this.failure.retryable && !this.blocked) this.failure = null
    this.schedule()
    this.emit()
    return this.seq
  }

  /** Send pending edits now. Resolves true once everything up to now is acknowledged. */
  flush(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    this.clear('timer')
    const target = this.seq
    if (this.ack >= target) return Promise.resolve(true)
    const p = new Promise<boolean>((resolve) => this.waiters.push({ target, resolve }))
    if (this.blocked) {
      this.settleWaiters(false)
      return p
    }
    this.clear('retry')
    if (!this.inflight && !this.holding) this.send()
    this.emit()
    return p
  }

  /** Cancel pending debounce and retry timers (an in-flight request is left to settle). */
  cancel() {
    this.clear('timer')
    this.clear('retry')
    this.emit()
  }

  /** Clear a failure and send pending edits now. */
  retry() {
    if (this.closed) return
    this.failure = null
    this.blocked = false
    this.attempts = 0
    this.clear('retry')
    if (this.dirty && !this.inflight && !this.holding) this.send()
    this.emit()
  }

  /** Resolves once no request is in flight. */
  async idle() {
    while (this.inflight) await this.inflight.done
  }

  /**
   * Run an explicit write (Save version, restore) without racing drafts. Timers are cancelled,
   * an in-flight draft settles, `fn` receives the newest sequence, and on success every edit up to
   * that sequence is acknowledged. Edits made while `fn` runs are scheduled afterwards.
   */
  async checkpoint<T>(fn: (sequence: number) => Promise<T>): Promise<T> {
    this.cancel()
    this.holding = true
    this.emit()
    try {
      await this.idle()
      const sequence = this.seq
      const result = await fn(sequence)
      if (!this.closed) {
        this.ack = Math.max(this.ack, sequence)
        this.failure = null
        this.blocked = false
        this.attempts = 0
        this.settleWaiters(true)
      }
      return result
    } finally {
      this.holding = false
      if (!this.closed && this.dirty && !this.blocked) this.schedule()
      this.emit()
    }
  }

  /** Mark edits up to `sequence` durable through another path (never beyond the newest edit). */
  acknowledge(sequence = this.seq) {
    this.ack = Math.max(this.ack, Math.min(sequence, this.seq))
    this.settleWaiters(true)
    if (!this.dirty) this.clear('timer')
    this.emit()
  }

  /** Stop: cancel timers and ignore every later response. */
  close() {
    if (this.closed) return
    this.closed = true
    this.clear('timer')
    this.clear('retry')
    this.clear('timeout')
    this.inflight = null
    for (const w of this.waiters.splice(0)) w.resolve(false)
    this.emit()
  }

  private schedule(delay = this.delay) {
    if (this.closed || this.holding || this.blocked) return
    this.clear('timer')
    if (this.inflight) return // completion reschedules
    this.timer = this.clock.setTimeout(() => {
      this.timer = null
      this.send()
    }, delay)
  }

  private send() {
    if (this.closed || this.holding || this.inflight || !this.dirty) return
    this.clear('timer')
    this.clear('retry')
    const sequence = this.seq
    const attempt = ++this.attempt
    let payload: DraftPayload
    try {
      payload = this.options.snapshot()
    } catch (e) {
      this.fail({ kind: 'invalid', retryable: false, message: (e as Error).message || messages.invalid })
      return
    }
    let finish!: () => void
    const done = new Promise<void>((r) => (finish = r))
    this.inflight = { attempt, sequence, done }
    this.timeoutTimer = this.clock.setTimeout(() => {
      this.timeoutTimer = null
      if (this.inflight?.attempt !== attempt) return
      this.inflight = null
      finish()
      this.fail(classify(new TimeoutError()))
    }, this.timeout)
    this.emit()
    let request: Promise<{ sequence?: number } | void>
    try {
      request = Promise.resolve(this.options.send({ ...payload, sequence }))
    } catch (e) {
      request = Promise.reject(e)
    }
    request.then(
      (res) => {
        if (this.closed || this.inflight?.attempt !== attempt) return finish()
        this.clear('timeout')
        this.inflight = null
        finish()
        const echoed = res && typeof res === 'object' ? res.sequence : undefined
        if (echoed !== undefined && echoed !== sequence) {
          this.fail({ kind: 'stale-draft', retryable: false, message: messages['stale-draft'] })
          return
        }
        this.ack = Math.max(this.ack, sequence)
        this.failure = null
        this.attempts = 0
        this.settleWaiters(true)
        if (this.dirty) {
          if (this.waiters.length) this.send()
          else this.schedule()
        }
        this.emit()
      },
      (e) => {
        if (this.closed || this.inflight?.attempt !== attempt) return finish()
        this.clear('timeout')
        this.inflight = null
        finish()
        this.fail(classify(e))
      },
    )
  }

  private fail(failure: Failure) {
    this.failure = failure
    this.attempts++
    if (failure.retryable) {
      const wait = Math.min(this.backoff.max, this.backoff.base * 2 ** (this.attempts - 1))
      this.clear('retry')
      this.retryAt = this.clock.now() + wait
      this.retryTimer = this.clock.setTimeout(() => {
        this.retryTimer = null
        this.retryAt = null
        this.send()
      }, wait)
    } else if (blocking.has(failure.kind)) this.blocked = true
    this.settleWaiters(false)
    this.options.onFailure?.(failure)
    this.emit()
  }

  private settleWaiters(ok: boolean) {
    const keep: Waiter[] = []
    for (const w of this.waiters) {
      if (this.ack >= w.target) w.resolve(true)
      else if (!ok) w.resolve(false)
      else keep.push(w)
    }
    this.waiters = keep
  }

  private clear(which: 'timer' | 'retry' | 'timeout') {
    if (which === 'timer' && this.timer !== null) {
      this.clock.clearTimeout(this.timer)
      this.timer = null
    }
    if (which === 'retry' && this.retryTimer !== null) {
      this.clock.clearTimeout(this.retryTimer)
      this.retryTimer = null
      this.retryAt = null
    }
    if (which === 'timeout' && this.timeoutTimer !== null) {
      this.clock.clearTimeout(this.timeoutTimer)
      this.timeoutTimer = null
    }
  }

  private emit() {
    this.options.onChange?.(this.state)
  }
}
