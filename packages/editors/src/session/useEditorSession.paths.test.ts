import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RequestError } from '../../../contracts/src/client'
import { fixtures, future, malformed } from '../fixtures'
import { set, type Op } from '../model/ops'
import type { NativeFile, SheetFile } from '../model/v2'
import { openBody } from '../schema'
import { Journal, MemoryJournal, legacyKey, type ChannelLike, type JournalEntry } from './journal'
import { SessionController, staticSession } from './useEditorSession'
import { FakeServer, emptyPending, fakeLive, host, item, liveState, open } from './session.test-utils'

const ID = '00000000-0000-4000-8000-000000000001'
const scope = { origin: 'https://drive.test', account: 'u1', item: ID }
const sheetV1 = JSON.stringify(fixtures.sheet.existing)
/** The v1 sheet fixture migrated to the native format (so it opens with source 2). */
const sheetV2 = () => {
  const o = openBody(sheetV1, 'sheet', { file: ID, revision: 1 })
  if (o.status !== 'ready') throw new Error('fixture')
  return JSON.stringify(o.file)
}
const cell = (m: NativeFile | undefined, v: string, row = 0): Op => {
  const t = (m as SheetFile).tabs[0]
  return set(['tabs', t.id, 'cells', t.rows[row] + ':' + t.cols[0]], { v })
}
const edit = (c: SessionController, v: string, row = 0) =>
  c.apply({ ops: [cell(c.getSnapshot().model, v, row)], label: 'Edit' })
const journalEntry = (
  session: string,
  body: string,
  over: Partial<JournalEntry> = {},
): JournalEntry => ({
  ...scope,
  session,
  kind: 'sheet',
  base: 1,
  body,
  sequence: 1,
  acked: 0,
  format: 2,
  device: 'Old laptop',
  updated: 5,
  ...over,
})
/** A sheet body holding `v` in the first cell. */
const sheetWith = (v: string) => {
  const m = JSON.parse(sheetV2()) as SheetFile
  const t = m.tabs[0]
  t.cells[t.rows[0] + ':' + t.cols[0]] = { v }
  return JSON.stringify(m)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('lifecycle', () => {
  test('subscribers hear updates until they unsubscribe; start and close are idempotent', async () => {
    const server = new FakeServer(item(), sheetV1)
    const c = new SessionController(host(server.x), {
      transport: server,
      journal: Promise.resolve(Journal.memory()),
      origin: 'o',
      device: 'd',
      legacyStorage: null,
      channel: () => null,
      window: null,
      sessionId: 'tab-1',
    })
    const heard = vi.fn()
    const off = c.subscribe(heard)
    c.start()
    c.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.ops('detail')).toHaveLength(1)
    expect(heard).toHaveBeenCalled()
    off()
    heard.mockClear()
    edit(c, 'x')
    expect(heard).not.toHaveBeenCalled()
    c.close()
    c.close()
    // Reopening reuses the controller and loads again.
    c.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.ops('detail')).toHaveLength(2)
    expect(c.getSnapshot().phase.kind).toBe('ready')
  })

  test('a failing load shows an error, with a default message when none is given', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.fail.detail = new RequestError('Not found', 404)
    const { c } = await open(server)
    expect(c.getSnapshot().phase).toEqual({ kind: 'error', message: 'Not found' })
    server.fail.detail = new Error('')
    const second = await open(server)
    expect(second.c.getSnapshot().phase).toEqual({ kind: 'error', message: 'Couldn’t open this file' })
  })

  test('a load that finishes after close is ignored', async () => {
    const server = new FakeServer(item(), sheetV1)
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const detail = server.detail.bind(server)
    server.detail = async (id, base) => {
      await gate
      return detail(id, base)
    }
    const c = new SessionController(host(server.x), {
      transport: server,
      journal: Journal.memory(),
      origin: 'o',
      legacyStorage: null,
      channel: () => null,
      window: null,
    })
    c.start()
    c.close()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().phase.kind).toBe('loading')
  })

  test('a load that fails after close does not report an error', async () => {
    const server = new FakeServer(item(), sheetV1)
    let reject!: (e: Error) => void
    server.detail = () => new Promise((_, r) => (reject = r))
    const c = new SessionController(host(server.x), {
      transport: server,
      journal: Journal.memory(),
      origin: 'o',
      legacyStorage: null,
      channel: () => null,
      window: null,
    })
    c.start()
    await vi.advanceTimersByTimeAsync(0)
    c.close()
    reject(new Error('late'))
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().phase.kind).toBe('loading')
  })

  test('invalid bodies and non-editor kinds open read-only as invalid', async () => {
    const bad = new FakeServer(item(), malformed.notJson)
    const { c } = await open(bad)
    expect(c.getSnapshot().phase.kind).toBe('invalid')
    expect(c.getSnapshot().access).toMatchObject({ readOnly: true, code: 'invalid' })
    expect(c.session).toBeNull()

    const folder = new FakeServer(item({ kind: 'folder' }), sheetV1)
    const f = await open(folder)
    expect(f.c.getSnapshot().phase).toEqual({ kind: 'invalid', issues: ['Not an editor file'] })
  })

  test('origin comes from the desktop app, then the page, then a local fallback', async () => {
    const server = new FakeServer(item(), sheetV1)
    const base = { origin: undefined, journal: Journal.memory() }
    vi.stubGlobal('window', { desktop: { instance: async () => 'desktop://instance' } })
    const desk = await open(server, base)
    edit(desk.c, 'a')
    await vi.advanceTimersByTimeAsync(200)
    const listed = async (j: Journal, origin: string) =>
      (await j.entries({ origin, account: 'u1', item: ID })).entries.length
    expect(await listed(desk.journal, 'desktop://instance')).toBe(1)

    vi.stubGlobal('window', {
      desktop: {
        instance: async () => {
          throw new Error('ipc down')
        },
      },
    })
    vi.stubGlobal('location', { origin: 'https://page.test' })
    const page = await open(server, { ...base, journal: Journal.memory() })
    edit(page.c, 'b')
    await vi.advanceTimersByTimeAsync(200)
    expect(await listed(page.journal, 'https://page.test')).toBe(1)

    vi.stubGlobal('window', undefined)
    vi.stubGlobal('location', undefined)
    const local = await open(server, { ...base, journal: Journal.memory() })
    edit(local.c, 'c')
    await vi.advanceTimersByTimeAsync(200)
    expect(await listed(local.journal, 'local')).toBe(1)
  })

  test('another tab answering presence delays recovery and is listed', async () => {
    const server = new FakeServer(item(), sheetV1)
    const posted: unknown[] = []
    const channel: ChannelLike = {
      onmessage: null,
      postMessage: (m) => {
        posted.push(m)
        // Another tab answers right away.
        if ((m as { type: string }).type === 'hello')
          setTimeout(
            () => channel.onmessage?.({ data: { ...(m as object), type: 'here', session: 'tab-2' } }),
            10,
          )
      },
      close: vi.fn(),
    }
    const journal = Journal.memory()
    // Work from the other (open) tab is not offered for recovery.
    await journal.write(journalEntry('tab-2', sheetWith('their open work')))
    const { c } = await open(server, { channel: () => channel, presenceWait: 50, journal })
    expect(c.getSnapshot().recovery).toBeNull()
    await vi.advanceTimersByTimeAsync(50)
    expect(c.getSnapshot().otherTabs).toEqual(['tab-2'])
    expect(c.getSnapshot().recovery).toBeNull()
    c.close()
    expect(channel.close).toHaveBeenCalled()
  })

  test('closing during the presence wait stops the load', async () => {
    const server = new FakeServer(item(), sheetV1)
    const channel: ChannelLike = { onmessage: null, postMessage: () => {}, close: () => {} }
    const journal = Journal.memory()
    await journal.write(journalEntry('old', sheetWith('old work')))
    const { c } = await open(server, { channel: () => channel, journal })
    c.close()
    await vi.advanceTimersByTimeAsync(100)
    expect(c.getSnapshot().recovery).toBeNull()
  })

  test('the unload guard warns only while edits are unprotected and pagehide writes the journal', async () => {
    const server = new FakeServer(item(), sheetV1)
    const listeners = new Map<string, (e: unknown) => void>()
    const win = {
      addEventListener: vi.fn((type: string, l: (e: unknown) => void) => void listeners.set(type, l)),
      removeEventListener: vi.fn((type: string) => void listeners.delete(type)),
    }
    const { c, journal } = await open(server, { window: win, journalDelay: 10_000 })
    const unload = () => {
      const e = { preventDefault: vi.fn(), returnValue: undefined as unknown }
      listeners.get('beforeunload')!(e)
      return e.preventDefault.mock.calls.length > 0
    }
    expect(unload()).toBe(false)
    edit(c, 'unsaved')
    expect(unload()).toBe(true)
    listeners.get('pagehide')!({})
    await vi.advanceTimersByTimeAsync(0)
    expect((await journal.entries(scope)).entries).toHaveLength(1)
    expect(unload()).toBe(false)
    c.close()
    expect(win.removeEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    expect(win.removeEventListener).toHaveBeenCalledWith('pagehide', expect.any(Function))
  })

  test('the default window is the global one when present', async () => {
    const server = new FakeServer(item(), sheetV1)
    const add = vi.fn()
    vi.stubGlobal('window', { addEventListener: add, removeEventListener: vi.fn() })
    await open(server, { window: undefined })
    expect(add).toHaveBeenCalledWith('beforeunload', expect.any(Function))
  })
})

describe('autosave and failures', () => {
  test('a draft rejected as stale-head raises a conflict', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    server.fail.draft = new RequestError('Stale', 409, 'stale_head', { head: 7 })
    edit(c, 'x')
    await vi.advanceTimersByTimeAsync(700)
    expect(c.getSnapshot().conflict).toMatchObject({ kind: 'stale-head', head: 7 })
    expect(c.getSnapshot().save).toMatchObject({ kind: 'error', code: 'stale-head' })
    // retry() clears the failure and sends again.
    server.fail.draft = undefined
    const save = c.getSnapshot().save as { retry: () => void }
    save.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().save.kind).toBe('draft-saved')
  })

  test('offline with a durable journal shows offline; without one, an error that says so', async () => {
    const server = new FakeServer(item(), sheetV1)
    const durable = await open(server)
    server.fail.draft = new TypeError('Failed to fetch')
    edit(durable.c, 'x')
    await vi.advanceTimersByTimeAsync(700)
    expect(durable.c.getSnapshot().save.kind).toBe('offline')
    durable.c.close()

    const memoryOnly = new Journal(new MemoryJournal(), 'memory')
    const fragile = await open(server, { journal: memoryOnly })
    edit(fragile.c, 'y')
    await vi.advanceTimersByTimeAsync(700)
    expect(fragile.c.getSnapshot().save).toMatchObject({
      kind: 'error',
      message:
        'You’re offline. Changes are stored on this device. Changes are not stored on this device.',
    })
    fragile.c.retry()
  })

  test('a body over the size limit fails as invalid and is not sent', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    edit(c, 'é'.repeat(2_100_000))
    await vi.advanceTimersByTimeAsync(700)
    expect(server.ops('draft')).toHaveLength(0)
    expect(c.getSnapshot().save).toMatchObject({ kind: 'error', code: 'invalid' })
    expect((c.getSnapshot().save as { message: string }).message).toMatch(/too large to save \(\d+ MB\)/)
    expect(await c.saveVersion()).toBeNull()
    expect(c.getSnapshot().notice?.message).toMatch(/Couldn’t save version: This file is too large/)
  })

  test('a failed access recheck turns the session read-only as revoked', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    server.fail.draft = new RequestError('Forbidden', 403, 'forbidden')
    server.fail.detail = new TypeError('offline')
    edit(c, 'x')
    await vi.advanceTimersByTimeAsync(700)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().access).toMatchObject({ readOnly: true, code: 'revoked' })
    expect(c.getSnapshot().notice?.message).toMatch(/access to this file changed/)
    // Read-only but dirty: the error stays visible.
    expect(c.getSnapshot().save.kind).toBe('error')
  })

  test('a recheck that still allows editing does not notify', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    server.fail.draft = new RequestError('Forbidden', 403, 'forbidden')
    edit(c, 'x')
    await vi.advanceTimersByTimeAsync(700)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().access.readOnly).toBe(false)
    expect(c.getSnapshot().notice).toBeNull()
  })

  test('a detail without caps keeps the item level during the recheck', async () => {
    const server = new FakeServer(item({ level: 1 }), sheetV1)
    const { c } = await open(server)
    server.override = { caps: undefined }
    server.fail.draft = new RequestError('Forbidden', 403, 'forbidden')
    edit(c, 'x')
    await vi.advanceTimersByTimeAsync(700)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().caps.edit).toBe(false)
    expect(c.getSnapshot().access).toMatchObject({ code: 'revoked' })
  })
})

describe('editing guards', () => {
  test('edits during preview, no-op edits and read-only replays are ignored', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    const before = c.getSnapshot().model
    // A transaction without operations produces no inverse, so nothing is recorded.
    c.apply({ ops: [], label: 'Nothing' })
    expect(c.getSnapshot().canUndo).toBe(false)
    expect(c.undo()).toBeUndefined()
    expect(c.redo()).toBeUndefined()

    await c.preview(1)
    edit(c, 'during preview')
    expect(c.getSnapshot().model).toBe(before)
    c.closePreview()
    edit(c, 'after preview')
    expect(c.getSnapshot().canUndo).toBe(true)
    c.seal()
    await c.preview(1)
    expect(c.undo()).toBeUndefined()
    c.closePreview()
    expect(c.undo()).toBeUndefined() // the edit had no location
    expect(c.getSnapshot().canRedo).toBe(true)
  })

  test('read-only without a reason uses a generic notice', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    ;(c as unknown as { snap: { access: object } }).snap.access = { readOnly: true }
    edit(c, 'x')
    expect(c.getSnapshot().notice?.message).toBe('You can’t edit this file.')
  })

  test('applyRemote before a model exists does nothing', async () => {
    const server = new FakeServer(item(), sheetV1)
    const c = new SessionController(host(server.x), { transport: server })
    ;(c as unknown as { applyRemote: (ops: Op[]) => void }).applyRemote([set(['x'], 1)])
    expect(c.getSnapshot().model).toBeUndefined()
    expect(await c.saveVersion()).toBeNull()
    expect(await c.makeCopy()).toBeNull()
    expect(await c.restore(1)).toBe(false)
    await c.discardChanges()
    expect(server.calls).toEqual([])
  })
})

describe('recovery paths', () => {
  test('an unreadable legacy local draft is preserved with a notice', async () => {
    const server = new FakeServer(item(), sheetV1)
    const data = new Map([[legacyKey('u1', ID), 'garbage']])
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    }
    const { c } = await open(server, { legacyStorage: storage })
    expect(c.getSnapshot().notice?.message).toBe(
      'An unreadable local draft was kept for recovery (Unreadable draft).',
    )
  })

  test('the default legacy storage is localStorage when available', async () => {
    const server = new FakeServer(item(), sheetV1)
    const getItem = vi.fn(() => null)
    vi.stubGlobal('localStorage', { getItem, setItem: vi.fn(), removeItem: vi.fn() })
    await open(server, { legacyStorage: undefined })
    expect(getItem).toHaveBeenCalledWith(legacyKey('u1', ID))
  })

  test('copies identical to the head are cleaned up silently', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.drafts.set('srv', {
      session: 'srv',
      base: 1,
      body: sheetV1,
      sequence: 1,
      format: 1,
      device: 'Phone',
      created: '',
      updated: '',
    })
    const journal = Journal.memory()
    await journal.write(journalEntry('dup', sheetV1))
    server.fail.discardDraft = new Error('ignored')
    const { c } = await open(server, { journal })
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().recovery).toBeNull()
    expect(server.ops('discardDraft')).toEqual([{ id: ID, session: 'srv' }])
    expect((await journal.entries(scope)).entries).toHaveLength(0)
  })

  test('a legacy single draft from an older server is offered', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.legacyDrafts = true
    server.override = {
      draft: {
        session: 'x',
        base: 1,
        body: sheetWith('legacy server draft'),
        sequence: 1,
        format: 2,
        device: '',
        created: '',
        updated: '',
      },
    }
    const { c } = await open(server)
    expect(c.getSnapshot().recovery?.candidates[0]).toMatchObject({ session: 'legacy' })
  })

  async function withCandidate(body = sheetWith('recovered'), over: Partial<JournalEntry> = {}) {
    const server = new FakeServer(item(), sheetV1)
    const journal = Journal.memory()
    await journal.write(journalEntry('old', body, over))
    const opened = await open(server, { journal })
    const r = opened.c.getSnapshot().recovery!
    return { ...opened, server, candidate: r.candidates[0] }
  }

  test('resolveRecovery ignores calls without recovery or with an unknown candidate', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    await c.resolveRecovery('resume', 'nope')
    const w = await withCandidate()
    await w.c.resolveRecovery('resume', 'missing')
    expect(w.c.getSnapshot().recovery).not.toBeNull()
  })

  test('keep closes the prompt, keeps the work stored and connects live', async () => {
    const w = await withCandidate()
    w.server.liveOn = true
    const live = fakeLive()
    // Live is turned on after opening; the reloaded detail is not used by keep, so emulate it.
    const snap = w.c.getSnapshot()
    ;(w.c as unknown as { snap: typeof snap }).snap = {
      ...snap,
      detail: { ...snap.detail!, live: true },
    }
    ;(w.c as unknown as { options: { connect: typeof live.connect } }).options.connect = live.connect
    await w.c.resolveRecovery('keep')
    expect(w.c.getSnapshot().recovery).toBeNull()
    expect(w.c.getSnapshot().access.readOnly).toBe(false)
    expect(live.connects).toBe(1)
    expect((await w.journal.entries(scope)).entries.map((e) => e.session)).toEqual(['old'])
  })

  test('discard removes the candidate and ends recovery', async () => {
    const w = await withCandidate()
    await w.c.resolveRecovery('discard', w.candidate.id)
    expect(w.c.getSnapshot().recovery).toBeNull()
    expect((await w.journal.entries(scope)).entries).toHaveLength(0)
  })

  test('discarding one of two candidates keeps recovering', async () => {
    const server = new FakeServer(item(), sheetV1)
    const journal = Journal.memory()
    await journal.write(journalEntry('a', sheetWith('first'), { updated: 1 }))
    await journal.write(journalEntry('b', sheetWith('second'), { updated: 2 }))
    server.drafts.set('srv', {
      session: 'srv',
      base: 1,
      body: sheetWith('server'),
      sequence: 1,
      format: 2,
      device: 'Phone',
      created: '',
      updated: '',
    })
    const { c } = await open(server, { journal })
    const r = c.getSnapshot().recovery!
    expect(r.candidates).toHaveLength(3)
    const srv = r.candidates.find((x) => x.server === 'srv')!
    await c.resolveRecovery('discard', srv.id)
    expect(server.ops('discardDraft')).toContainEqual({ id: ID, session: 'srv' })
    expect(c.getSnapshot().recovery!.candidates).toHaveLength(2)
    expect(c.getSnapshot().access).toMatchObject({ readOnly: true, code: 'recovery' })
  })

  test('a candidate that cannot be opened explains itself', async () => {
    const w = await withCandidate(future('sheet'))
    await w.c.resolveRecovery('resume', w.candidate.id)
    expect(w.c.getSnapshot().notice?.message).toBe('This copy can’t be opened. Download it instead.')
    expect(w.c.getSnapshot().recovery).not.toBeNull()
  })

  test('copy saves the recovered work as a new file and removes the candidate', async () => {
    const w = await withCandidate()
    await w.c.resolveRecovery('copy', w.candidate.id)
    expect(w.server.ops('create')[0]).toMatchObject({ name: 'Budget (recovered)' })
    expect(w.c.getSnapshot().notice?.message).toBe('Saved your recovered work as “Budget (recovered)”.')
    expect(w.c.getSnapshot().recovery).toBeNull()
    expect((await w.journal.entries(scope)).entries).toHaveLength(0)
  })

  test('copy that fails keeps the candidate', async () => {
    const w = await withCandidate()
    w.server.fail.create = new RequestError('Full', 507)
    await w.c.resolveRecovery('copy', w.candidate.id)
    expect(w.c.getSnapshot().notice?.message).toBe('Couldn’t make a copy: The server’s storage is full.')
    expect(w.c.getSnapshot().recovery).not.toBeNull()
  })

  test('resume of work behind the head raises a conflict; an unsent resume still clears the old entry', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.revisions.set(2, sheetV1)
    server.head = 2
    const journal = Journal.memory()
    await journal.write(journalEntry('old', sheetWith('behind'), { base: 1 }))
    const { c } = await open(server, { journal })
    const candidate = c.getSnapshot().recovery!.candidates[0]
    expect(candidate.behind).toBe(true)
    server.fail.draft = new RequestError('Forbidden', 403, 'forbidden')
    await c.resolveRecovery('resume', candidate.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().conflict).toMatchObject({
      kind: 'stale-head',
      head: 2,
      message: 'This work is based on version 1. Save it as a copy, or review the newer version.',
    })
    const sessions = (await journal.entries(scope)).entries.map((e) => e.session)
    expect(sessions).toEqual(['tab-1'])
  })

  test('live pending work is resumed into the room when live is on', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.liveOn = true
    const journal = Journal.memory()
    const model = JSON.parse(sheetWith('pending live work')) as NativeFile
    const pending = { ...emptyPending(), batches: [{ ops: [set(['x'], 1)], inverse: [] }] }
    await journal.write(
      journalEntry('old.live', JSON.stringify({ pending, model, head: 1 }), { kind: 'live-pending' }),
    )
    const live = fakeLive()
    const { c } = await open(server, { journal, connect: live.connect })
    await vi.advanceTimersByTimeAsync(0)
    expect(live.options!.resume).toEqual(pending)
    expect(live.options!.base).toEqual(model)
    expect(c.getSnapshot().model).toEqual(model)
    expect((await journal.entries(scope)).entries).toHaveLength(0)
  })

  test('live pending work becomes an ordinary recovery copy once live is off; unreadable work stays', async () => {
    const server = new FakeServer(item(), sheetV1)
    const journal = Journal.memory()
    const model = JSON.parse(sheetWith('was live')) as NativeFile
    await journal.write(
      journalEntry('old.live', JSON.stringify({ pending: emptyPending(), model, head: 1 }), {
        kind: 'live-pending',
        updated: 10,
      }),
    )
    const { c } = await open(server, { journal })
    const r = c.getSnapshot().recovery!
    expect(r.candidates).toHaveLength(1)
    expect(r.candidates[0].preview).toContain('was live')

    const broken = Journal.memory()
    await broken.write(journalEntry('x.live', '{not json', { kind: 'live-pending' }))
    const b = await open(server, { journal: broken })
    expect(b.c.getSnapshot().recovery).toBeNull()
    expect((await broken.entries(scope)).entries).toHaveLength(1)
  })
})

describe('versions', () => {
  test('nothing new: naming the current version or explaining there are no changes', async () => {
    const server = new FakeServer(item(), sheetV2())
    const { c } = await open(server)
    expect(c.getSnapshot().source).toBe(2)
    expect(await c.saveVersion('Final')).toBeNull()
    expect(server.ops('label')).toEqual([{ id: ID, base: 1, value: 'Final' }])
    expect(c.getSnapshot().notice?.message).toBe('Named version 1 “Final”.')
    expect(await c.saveVersion()).toBeNull()
    expect(c.getSnapshot().notice?.message).toBe('No changes since version 1.')
  })

  test('read-only sessions and concurrent saves return null', async () => {
    const viewer = new FakeServer(item({ level: 1 }), sheetV1)
    viewer.level = 1
    expect(await (await open(viewer)).c.saveVersion()).toBeNull()

    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    edit(c, 'x')
    const first = c.saveVersion()
    expect(c.getSnapshot().save.kind).toBe('saving-version')
    expect(await c.saveVersion()).toBeNull()
    expect((await first)?.head).toBe(2)
  })

  test('edits made while saving stay dirty and are journaled', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c, journal } = await open(server)
    edit(c, 'one')
    const save = server.save.bind(server)
    server.save = async (r) => {
      edit(c, 'two', 1)
      return save(r)
    }
    await c.saveVersion()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().dirty).toBe(true)
    const entries = (await journal.entries(scope)).entries
    expect(entries).toHaveLength(1)
    expect(entries[0].body).toContain('two')
  })

  test('a forbidden save rechecks access and failures leave a notice', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    edit(c, 'x')
    server.level = 1
    server.fail.save = new RequestError('Forbidden', 403, 'forbidden')
    expect(await c.saveVersion()).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().access).toMatchObject({ code: 'revoked' })
    expect(c.getSnapshot().notice?.message).toMatch(/access to this file changed/)
  })

  test('a save without a revision number reports the head; refresh failures are ignored', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    const save = server.save.bind(server)
    // Older servers answer without a revision field.
    ;(server as { save: unknown }).save = async (r: Parameters<typeof save>[0]) => {
      const { revision: _revision, ...rest } = await save(r)
      return rest
    }
    ;(c.host.refresh as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'))
    edit(c, 'x')
    await c.saveVersion()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().save).toEqual({ kind: 'version-saved', number: 2 })
  })

  test('detail reload failures after saving are ignored', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    edit(c, 'x')
    const save = server.save.bind(server)
    server.save = async (r) => {
      const out = await save(r)
      server.fail.detail = new Error('offline')
      return out
    }
    expect(await c.saveVersion()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().base).toBe(2)
  })

  test('labels: success reloads detail, failure explains', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    const before = server.ops('detail').length
    await c.setLabel(1, 'Q4')
    expect(server.ops('detail').length).toBe(before + 1)
    server.fail.label = new RequestError('Nope', 403)
    await c.setLabel(1, 'Q5')
    expect(c.getSnapshot().notice?.message).toBe(
      'Couldn’t rename version: You no longer have permission to edit this file.',
    )
  })
})

describe('copies', () => {
  test('without access to the folder the copy goes to the top level', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    const create = server.create.bind(server)
    let first = true
    server.create = async (r) => {
      if (first) {
        first = false
        server.calls.push({ op: 'create', args: r })
        throw new RequestError('Forbidden', 403)
      }
      return create(r)
    }
    const copy = await c.makeCopy()
    expect(copy?.name).toBe('Copy of Budget')
    expect(server.ops('create').map((x) => x.parent)).toEqual(['folder-1', null])
  })

  test('other create errors are reported', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    server.fail.create = new RequestError('Bad', 400)
    expect(await c.makeCopy('Mine')).toBeNull()
    expect(c.getSnapshot().notice?.message).toBe(
      'Couldn’t make a copy: The server rejected this content.',
    )
    expect(await c.saveConflictCopy()).toBeNull()
  })

  test('the conflict copy clears local state even when discarding the draft fails', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c, journal } = await open(server)
    edit(c, 'mine')
    await vi.advanceTimersByTimeAsync(200)
    server.fail.discardDraft = new Error('offline')
    ;(c.host.refresh as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'))
    expect(await c.saveConflictCopy()).not.toBeNull()
    expect(c.getSnapshot().dirty).toBe(false)
    expect((await journal.entries(scope)).entries).toHaveLength(0)
  })
})

describe('previews and comparisons', () => {
  test('preview states: ready, future, invalid, error; superseded responses are dropped', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.revisions.set(2, future('sheet'))
    server.revisions.set(3, malformed.notJson)
    server.head = 3
    const { c } = await open(server)
    await c.preview(1)
    expect(c.getSnapshot().preview).toMatchObject({ revision: 1, status: 'ready' })
    await c.preview(2)
    expect(c.getSnapshot().preview).toMatchObject({
      status: 'future',
      message: 'Saved by a newer version of DevDrive.',
    })
    await c.preview(3)
    expect(c.getSnapshot().preview).toMatchObject({ status: 'invalid' })
    server.fail.detail = new RequestError('Gone', 404)
    await c.preview(1)
    expect(c.getSnapshot().preview).toMatchObject({ status: 'error' })
    server.fail.detail = undefined

    const p1 = c.preview(1)
    const p2 = c.preview(2)
    await Promise.all([p1, p2])
    expect(c.getSnapshot().preview?.revision).toBe(2)

    server.fail.detail = new Error('x')
    const e1 = c.preview(1)
    c.closePreview()
    await e1
    expect(c.getSnapshot().preview).toBeNull()
  })

  test('compare uses the differ, caches bodies and forgets failed loads', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.revisions.set(2, malformed.notJson) // stored, but not the head
    const noDiff = await open(server)
    expect(await noDiff.c.compare(1, 'current')).toBeNull()

    const diff = vi.fn(() => ({ summary: 'changed' }) as never)
    const { c } = await open(server, { diff })
    expect(await c.compare(1, 'current')).toEqual({ summary: 'changed' })
    expect(diff).toHaveBeenCalledWith('sheet', expect.any(Object), c.getSnapshot().model)
    const loads = () => server.ops('detail').filter((d) => d.base === 1).length
    await c.compare('current', 1)
    expect(loads()).toBe(1)
    expect(await c.compare(2, 1)).toBeNull() // revision 2 does not open
    server.fail.detail = new Error('offline')
    await expect(c.compare(3, 1)).rejects.toThrow('offline')
    server.fail.detail = undefined
    server.revisions.set(3, sheetV1)
    expect(await c.compare(3, 1)).toEqual({ summary: 'changed' })
  })
})

describe('restore and discard', () => {
  test('restore when clean keeps no draft; read-only sessions cannot restore', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    expect(await c.restore(1)).toBe(true)
    expect(server.ops('draft')).toHaveLength(0)
    expect(c.getSnapshot().notice?.message).toBe('Restored version 1 as version 2.')

    const viewer = new FakeServer(item({ level: 1 }), sheetV1)
    viewer.level = 1
    expect(await (await open(viewer)).c.restore(1)).toBe(false)
  })

  test('a restored version that cannot be opened, or a failing restore, explains itself', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.revisions.set(2, future('sheet'))
    server.head = 2
    server.revisions.set(1, sheetV1)
    const { c } = await open(server, { journal: Journal.memory() })
    // Head 2 is a future format, so the file opened read-only; use a fresh server instead.
    expect(c.getSnapshot().phase.kind).toBe('future')

    const s2 = new FakeServer(item(), sheetV1)
    s2.revisions.set(2, future('sheet'))
    const o = await open(s2)
    expect(await o.c.restore(2)).toBe(false)
    expect(o.c.getSnapshot().notice?.message).toMatch(/^Couldn’t restore: /)

    s2.fail.restoreVersion = new RequestError('Stale', 409, 'stale_head')
    expect(await o.c.restore(1)).toBe(false)
    expect(o.c.getSnapshot().notice?.message).toBe('Couldn’t restore: Someone saved a newer version.')
  })

  test('restore while dirty still succeeds when keeping the server draft fails', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    edit(c, 'unsaved')
    server.fail.draft = new TypeError('offline')
    server.fail.discardDraft = new TypeError('offline')
    expect(await c.restore(1)).toBe(true)
    expect(c.getSnapshot().notice?.message).toMatch(/kept as a draft/)
  })

  test('discardChanges returns to the fresh head; unopenable heads are left alone', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c, journal } = await open(server)
    edit(c, 'throw away')
    await vi.advanceTimersByTimeAsync(200)
    server.fail.discardDraft = new Error('offline')
    await c.discardChanges()
    expect(JSON.stringify(c.getSnapshot().model)).not.toContain('throw away')
    expect(c.getSnapshot()).toMatchObject({ dirty: false, canUndo: false, conflict: null })
    expect((await journal.entries(scope)).entries).toHaveLength(0)

    edit(c, 'keep me')
    server.revisions.set(1, malformed.notJson)
    await c.discardChanges()
    expect(JSON.stringify(c.getSnapshot().model)).toContain('keep me')
  })
})

describe('file actions', () => {
  test('rename ignores blank and unchanged names and falls back to the requested name', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    await c.rename('   ')
    await c.rename('Budget')
    expect(server.ops('rename')).toHaveLength(0)
    server.rename = async () => ({ ...server.x, name: undefined as unknown as string })
    ;(c.host.refresh as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'))
    await c.rename('  Forecast ')
    expect(c.getSnapshot().item.name).toBe('Forecast')
  })

  test('star toggles optimistically and reverts on failure', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    ;(c.host.refresh as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'))
    await c.star()
    expect(c.getSnapshot().item.star).toBe(true)
    expect(server.ops('star')).toEqual([{ id: ID, edit: true }])
    server.fail.star = new RequestError('No', 403)
    await c.star()
    expect(c.getSnapshot().item.star).toBe(true)
    expect(c.getSnapshot().notice?.message).toMatch(/^Couldn’t update star: /)
  })

  test('move updates the parent, tolerates empty responses and reports failures', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    ;(c.host.refresh as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'))
    expect(await c.move('folder-2')).toBe(true)
    expect(c.getSnapshot().item.parent).toBe('folder-2')
    server.move = async () => undefined as never
    expect(await c.move(null)).toBe(true)
    expect(c.getSnapshot().item.parent).toBeNull()
    server.move = async () => {
      throw new RequestError('No', 403)
    }
    expect(await c.move('folder-3')).toBe(false)
    expect(c.getSnapshot().notice?.message).toMatch(/^Couldn’t move: /)
  })
})

describe('live sessions', () => {
  async function liveSession(over: { journal?: Journal } = {}) {
    const server = new FakeServer(item(), sheetV1)
    server.liveOn = true
    const live = fakeLive()
    const opened = await open(server, { connect: live.connect, ...over })
    return { ...opened, server, live, o: live.options! }
  }

  test('save state follows the live connection', async () => {
    const { c, o } = await liveSession()
    o.onState(liveState({ status: 'offline' }))
    expect(c.getSnapshot().save.kind).toBe('offline')
    o.onState(liveState({ status: 'reconnecting' }))
    expect(c.getSnapshot().save.kind).toBe('offline')
    o.onState(liveState({ pending: 2 }))
    expect(c.getSnapshot().save.kind).toBe('saving-draft')
    o.onState(liveState({ seq: 4 }))
    expect(c.getSnapshot().save).toEqual({ kind: 'shared', seq: 4 })
    o.onState(liveState())
    expect(c.getSnapshot().save).toEqual({ kind: 'idle' })
  })

  test('remote ops reach listeners until they unsubscribe', async () => {
    const { c, o } = await liveSession()
    const heard = vi.fn()
    const off = c.onRemote(heard)
    const t = (c.getSnapshot().model as SheetFile).tabs[0]
    o.onRemote([set(['tabs', t.id, 'name'], 'Remote')])
    expect(heard).toHaveBeenCalledTimes(1)
    off()
    o.onRemote([set(['tabs', t.id, 'name'], 'Again')])
    expect(heard).toHaveBeenCalledTimes(1)
    expect((c.getSnapshot().model as SheetFile).tabs[0].name).toBe('Again')
  })

  test('pending live work is journaled and cleared once acknowledged', async () => {
    const { c, o, live, journal } = await liveSession()
    edit(c, 'live edit')
    live.pending = { ...emptyPending(), batches: [{ ops: [set(['x'], 1)], inverse: [] }] }
    o.onPending!(1)
    await vi.advanceTimersByTimeAsync(0)
    const stored = (await journal.entries(scope)).entries.find((e) => e.kind === 'live-pending')!
    expect(stored.session).toBe('tab-1.live')
    expect(JSON.parse(stored.body).pending.batches).toHaveLength(1)
    live.pending = emptyPending()
    o.onPending!(0)
    await vi.advanceTimersByTimeAsync(0)
    expect((await journal.entries(scope)).entries.filter((e) => e.kind === 'live-pending')).toEqual([])
  })

  test('reset, recovery copies, access changes, checkpoints and review updates', async () => {
    const { c, o, journal, server } = await liveSession()
    edit(c, 'mine')
    const restored = JSON.parse(sheetWith('restored by someone')) as NativeFile
    o.onReset(restored, 9)
    expect(c.getSnapshot().model).toEqual(restored)
    expect(c.getSnapshot().canUndo).toBe(false)
    expect(c.getSnapshot().notice?.message).toMatch(/restored by someone else/)

    o.onRecovery!(JSON.parse(sheetWith('lost work')) as NativeFile, 'reset')
    await vi.advanceTimersByTimeAsync(0)
    const kept = (await journal.entries(scope)).entries.find((e) => e.session.startsWith('tab-1-live-'))!
    expect(kept.body).toContain('lost work')
    expect(c.getSnapshot().notice?.message).toMatch(/couldn’t be merged/)

    o.onAccess!(false)
    expect(c.getSnapshot().access).toMatchObject({ readOnly: true, code: 'revoked' })
    expect(c.getSnapshot().notice?.message).toBe(
      'Your access changed. You can no longer edit this file.',
    )
    const notice = c.getSnapshot().notice
    o.onAccess!(true)
    expect(c.getSnapshot().access.readOnly).toBe(false)
    expect(c.getSnapshot().notice).toBe(notice)

    const details = server.ops('detail').length
    o.onCheckpoint!(5, 12)
    expect(c.getSnapshot()).toMatchObject({ base: 5 })
    expect(c.getSnapshot().item.head).toBe(5)
    o.onReview!()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.ops('detail').length).toBe(details + 2)
  })

  test('flushLive flushes the room, or resolves 0 without one', async () => {
    const { c, live } = await liveSession()
    live.flush.mockResolvedValueOnce(7)
    expect(await c.flushLive()).toBe(7)
    const server = new FakeServer(item(), sheetV1)
    expect(await (await open(server)).c.flushLive()).toBe(0)
  })

  test('a connection error without a message still explains itself', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.liveOn = true
    const { c } = await open(server, {
      connect: () => {
        throw new Error('')
      },
    })
    expect(c.getSnapshot().notice?.message).toBe(
      'Live editing isn’t available right now (unknown error). Changes are saved as private drafts.',
    )
  })

  test('setLive: turning on saves a dirty draft first and connects; turning off flushes and closes', async () => {
    const server = new FakeServer(item(), sheetV1)
    const live = fakeLive()
    const { c } = await open(server, { connect: live.connect })
    edit(c, 'draft first')
    expect(await c.setLive(true)).toBe(true)
    expect(server.ops('save')).toHaveLength(1)
    expect(server.ops('live')).toEqual([{ id: ID, edit: true }])
    expect(live.connects).toBe(1)
    live.flush.mockRejectedValueOnce(new Error('offline'))
    expect(await c.setLive(false)).toBe(true)
    expect(live.closed).toBe(1)
    expect(c.getSnapshot().live).toBeUndefined()
    // Turning off again with no provider just updates detail.
    expect(await c.setLive(false)).toBe(true)
  })

  test('setLive refuses without permission, stops when the save fails and reports errors', async () => {
    const viewer = new FakeServer(item({ level: 1 }), sheetV1)
    viewer.level = 1
    expect(await (await open(viewer)).c.setLive(true)).toBe(false)

    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    edit(c, 'x')
    server.fail.save = new RequestError('Stale', 409, 'stale_head')
    expect(await c.setLive(true)).toBe(false)
    expect(server.ops('live')).toHaveLength(0)
    server.fail.save = undefined
    server.fail.live = new RequestError('Off', 403)
    await c.saveVersion()
    expect(await c.setLive(true)).toBe(false)
    expect(c.getSnapshot().notice?.message).toMatch(/^Couldn’t change live editing: /)
  })

  test('setLive does not connect when the server lacks collaboration support', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.collab = false
    const live = fakeLive()
    const { c } = await open(server, { connect: live.connect })
    expect(await c.setLive(true)).toBe(true)
    expect(live.connects).toBe(0)
  })

  test('journalLive is a no-op without a journal or provider', async () => {
    const server = new FakeServer(item(), sheetV1)
    const c = new SessionController(host(server.x), { transport: server })
    await (c as unknown as { journalLive: () => Promise<void> }).journalLive()
    expect(server.calls).toEqual([])
  })
})

describe('editor-facing session', () => {
  test('is cached per snapshot and exposes the current state', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    const s = c.session!
    expect(c.session).toBe(s)
    expect(s).toMatchObject({ sessionId: 'tab-1', readOnly: false, canUndo: false })
    s.apply({ ops: [cell(s.model, 'via session')], label: 'Edit' })
    const next = c.session!
    expect(next).not.toBe(s)
    expect(next.canUndo).toBe(true)
    expect(next.undoLabel).toBe('Edit')
  })

  test('staticSession is read-only and inert', () => {
    const model = JSON.parse(sheetV2()) as NativeFile
    const caps = {
      level: 3,
      view: true,
      comment: true,
      suggest: true,
      edit: true,
      accept: true,
      share: true,
      owner: true,
      copy: true,
      download: true,
      present: true,
    }
    const s = staticSession(model, caps)
    expect(s).toMatchObject({ readOnly: true, readOnlyReason: 'Preview', sessionId: 'preview' })
    expect(s.caps).toMatchObject({
      edit: false,
      accept: false,
      comment: false,
      suggest: false,
      view: true,
    })
    expect(s.save).toEqual({ kind: 'read-only', reason: 'Preview' })
    s.apply({ ops: [], label: 'x' })
    expect(s.undo()).toBeUndefined()
    expect(s.redo()).toBeUndefined()
    expect(s.onRemote(() => {})).toBeTypeOf('function')
    s.onRemote(() => {})()
    expect(staticSession(model, caps, 'Version 3').readOnlyReason).toBe('Version 3')
  })
})

describe('more paths', () => {
  test('journal status changes reach the snapshot', async () => {
    const server = new FakeServer(item(), sheetV1)
    const journal = new Journal(new MemoryJournal({ quota: 10 }))
    const { c } = await open(server, { journal })
    expect(c.getSnapshot().journal).toBe('ok')
    edit(c, 'too big for the quota')
    await vi.advanceTimersByTimeAsync(200)
    expect(c.getSnapshot().journal).toBe('quota')
  })

  test('the newest of several live-pending entries is resumed', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.liveOn = true
    const journal = Journal.memory()
    const older = JSON.parse(sheetWith('older live work')) as NativeFile
    const newer = JSON.parse(sheetWith('newer live work')) as NativeFile
    const body = (model: NativeFile) => JSON.stringify({ pending: emptyPending(), model, head: 1 })
    await journal.write(journalEntry('a.live', body(older), { kind: 'live-pending', updated: 1 }))
    await journal.write(journalEntry('b.live', body(newer), { kind: 'live-pending', updated: 2 }))
    const live = fakeLive()
    const { c } = await open(server, { journal, connect: live.connect })
    expect(c.getSnapshot().model).toEqual(newer)
  })

  test('refreshDetail reloads detail and capabilities', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    server.head = 4
    await c.refreshDetail()
    expect(c.getSnapshot().item.head).toBe(4)
    expect(c.getSnapshot().detail?.head).toBe(4)
  })

  test('connecting twice keeps the existing room', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.liveOn = true
    const live = fakeLive()
    const { c } = await open(server, { connect: live.connect })
    expect(live.connects).toBe(1)
    expect(await c.setLive(true)).toBe(true)
    expect(live.connects).toBe(1)
  })

  test('discarding a server candidate tolerates a failed discard request', async () => {
    const server = new FakeServer(item(), sheetV1)
    server.drafts.set('srv', {
      session: 'srv',
      base: 1,
      body: sheetWith('server work'),
      sequence: 1,
      format: 2,
      device: 'Phone',
      created: '',
      updated: '',
    })
    const { c } = await open(server)
    server.fail.discardDraft = new TypeError('offline')
    await c.resolveRecovery('discard', c.getSnapshot().recovery!.candidates[0].id)
    expect(c.getSnapshot().recovery).toBeNull()
  })

  test('restore succeeds when the host refresh fails', async () => {
    const server = new FakeServer(item(), sheetV1)
    const { c } = await open(server)
    ;(c.host.refresh as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'))
    expect(await c.restore(1)).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.getSnapshot().base).toBe(2)
  })
})
