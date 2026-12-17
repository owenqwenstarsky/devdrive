// Edge cases of the pure collaboration modules: rebasing against deletions and replacements, room
// payload validation, text step application, detached text channels, presence, local undo and the
// desktop offline cache adapter.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { applyOps, del, ins, mov, set, type Op } from '../model/ops'
import type { DocFile, NativeFile } from '../model/v2'
import { docExtensions } from '../docs/extensions'
import { JournalError, type JournalEntry } from '../session/journal'
import type { Peer } from '../session/types'
import { Awareness, colorName, followed } from './awareness'
import { peerDecorations, TextChannel, type ChannelHost } from './bindings'
import { docFile, richDoc, schema, textOf, typeAt } from './live.test-utils'
import { checkCacheRecord, desktopCache, desktopJournal, type DesktopEditorCache } from './offline'
import {
  applyPayload,
  materialize,
  rebase,
  replaceConfirmed,
  roomState,
  same,
  type Batch,
} from './rebase'
import { applySteps, docSchema, getVersion, parseDoc } from './text'
import { LocalUndo } from './undo'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type M = {
  items: { id: string; v: number; tags?: string[] }[]
  meta: { title: string }
  list: unknown[]
}
const model = (): M => ({
  items: [
    { id: 'i1', v: 1 },
    { id: 'i2', v: 2 },
    { id: 'i3', v: 3 },
  ],
  meta: { title: 'T' },
  list: [{ x: 1 }, { id: 'e1' }, { x: 2 }],
})
const batch = (m: M, ops: Op[]): Batch => ({ ops, inverse: applyOps(m, ops).inverse })
const pendingOn = (m: M, ops: Op[]) => ({ visible: applyOps(m, ops).root, pending: [batch(m, ops)] })

describe('same', () => {
  test('compares JSON structurally', () => {
    expect(same([1], { 0: 1 })).toBe(false)
    expect(same([1, [2]], [1, [2]])).toBe(true)
    expect(same({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(same({ a: 1 }, { a: 2 })).toBe(false)
    expect(same(null, {})).toBe(false)
  })
})

describe('rebase edge cases', () => {
  test('a remote value equal to mine is not a conflict', () => {
    const m = model()
    const local = [set(['meta', 'title'], 'Same')]
    const { visible, pending } = pendingOn(m, local)
    const r = rebase(m, visible, pending, [set(['meta', 'title'], 'Same')])
    expect(r.conflicts).toEqual([])
  })

  test('list operations that no longer apply are reported with the operation itself', () => {
    const m = model()
    const local = [ins(['items'], { id: 'i4', v: 4 }, 'i3')]
    const { visible, pending } = pendingOn(m, local)
    // The remote side replaced the whole list's parent key with something that is not a list.
    const r = rebase(m, visible, pending, [set(['items'], { replaced: true })])
    expect(r.conflicts).toEqual([
      expect.objectContaining({
        label: 'Your change could not be applied',
        mine: local[0],
        theirs: undefined,
      }),
    ])
  })

  test('replacing a deleted first element offers it back at the start', () => {
    const m = model()
    const replacement = { id: 'i1', v: 10 }
    const { visible, pending } = pendingOn(m, [set(['items', 'i1'], replacement)])
    const r = rebase(m, visible, pending, [del(['items'], 'i1')])
    const c = r.conflicts.find((x) => x.label === 'You edited something someone else deleted')!
    expect(c.mine).toEqual(replacement)
    expect(c.resolve.mine).toEqual([ins(['items'], replacement, null, 'i2')])
  })

  test('moving a deleted last element restores it after its neighbour', () => {
    const m = model()
    const { visible, pending } = pendingOn(m, [mov(['items'], 'i3', null)])
    const r = rebase(m, visible, pending, [del(['items'], 'i3')])
    const c = r.conflicts.find((x) => x.label === 'You edited something someone else deleted')!
    expect(c.mine).toEqual({ id: 'i3', v: 3 })
    expect(c.resolve.mine).toEqual([ins(['items'], { id: 'i3', v: 3 }, 'i2', null)])
  })

  test('neighbours without IDs anchor nothing', () => {
    const m = model()
    const { visible, pending } = pendingOn(m, [set(['list', 'e1', 'v'], 5)])
    const r = rebase(m, visible, pending, [del(['list'], 'e1')])
    const c = r.conflicts.find((x) => x.label === 'You edited something someone else deleted')!
    expect(c.resolve.mine).toEqual([ins(['list'], { id: 'e1', v: 5 }, null, null)])
  })

  test('a remote deletion of an element the confirmed model does not have', () => {
    const m = model()
    const local = [ins(['items'], { id: 'i9', v: 9 }, 'i3'), set(['items', 'i9', 'v'], 10)]
    // Confirmed lacks i9, so the local set on it already applies only on top of the local insert.
    const { visible, pending } = pendingOn(m, local)
    const r = rebase(m, visible, pending, [del(['items'], 'i9'), set(['meta', 'title'], 'x')])
    // Nothing of the confirmed list is lost; the remote delete had nothing to remove there.
    expect(r.confirmed).toEqual({ ...m, meta: { title: 'x' } })
    expect((r.visible as M).items.map((i) => i.id)).toEqual(['i1', 'i2', 'i3', 'i9'])
  })

  test('a full replacement reports skipped list operations with the operation', () => {
    const m = model()
    const local = [del(['items'], 'i2')]
    const r = replaceConfirmed(m, [batch(m, local)], { ...m, items: [{ id: 'i1', v: 1 }] })
    expect(r.conflicts).toEqual([
      expect.objectContaining({ mine: local[0], label: 'You edited something someone else deleted' }),
    ])
    expect(r.pending[0].ops).toEqual([])
  })
})

describe('room payloads', () => {
  const sheet = () =>
    ({ version: 2, kind: 'sheet', tabs: [{ id: 's1', cells: {} }] }) as unknown as NativeFile

  test('invalid operations are refused as invalid; other kinds just apply', () => {
    const state = roomState(sheet())
    expect(applyPayload(state, { ops: [set([], 1)] }, 1, schema)).toMatchObject({
      ok: false,
      code: 'invalid',
    })
    const ok = applyPayload(state, { ops: [set(['tabs', 's1', 'cells', 'a'], { v: '1' })] }, 1, schema)
    expect(ok.ok && ok.state.model).toMatchObject({ tabs: [{ cells: { a: { v: '1' } } }] })
    expect(applyPayload(state, { text: { tab: 't1', version: 0, steps: [] } }, 1, schema)).toMatchObject(
      {
        ok: false,
        message: 'Not a document',
      },
    )
  })

  test('removing a tab forgets its text state; unparsable documents are refused', () => {
    const file = docFile('Hello', ['t1', 't2'])
    let state = roomState(file)
    const r = applyPayload(
      state,
      { text: { tab: 't2', version: 0, steps: typeAt(richDoc('Hello'), 1, 'x') } },
      1,
      schema,
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    state = r.state
    expect(state.dirty.has('t2')).toBe(true)
    const removed = applyPayload(state, { ops: [del(['tabs'], 't2')] }, 2, schema)
    expect(removed.ok).toBe(true)
    if (!removed.ok) return
    expect(removed.state.docs.has('t2')).toBe(false)
    expect(removed.state.lastText.has('t2')).toBe(false)
    expect(materialize(removed.state)).toBe(removed.state)

    const broken = {
      ...file,
      tabs: [{ id: 't1', title: 't1', doc: { type: 'nope' } }],
    } as unknown as DocFile
    expect(
      applyPayload(roomState(broken), { text: { tab: 't1', version: 0, steps: [] } }, 1, schema),
    ).toMatchObject({ ok: false, message: 'Document does not match the editor schema' })
  })
})

describe('text steps', () => {
  const doc = parseDoc(schema, richDoc('Hello'))

  test('failing and out-of-range steps are refused', () => {
    const invalid = applySteps(schema, doc, [
      { stepType: 'replace', from: 0, to: 0, slice: { content: [{ type: 'text', text: 'x' }] } },
    ])
    expect(invalid.ok).toBe(false)
    const range = applySteps(schema, doc, [
      { stepType: 'replace', from: 500, to: 500, slice: { content: [{ type: 'text', text: 'x' }] } },
    ])
    expect(range).toMatchObject({ ok: false })
    expect(applySteps(schema, doc, 'x' as never)).toEqual({ ok: false, message: 'No steps' })
  })

  test('schemas from an explicit extension list declare block IDs', () => {
    const own = docSchema(docExtensions().filter((e) => e.name !== 'blockIds'))
    expect(own.nodes.paragraph.spec.attrs?.id).toBeDefined()
    expect(docSchema(docExtensions()).nodes.paragraph).toBeDefined()
    expect(getVersion(EditorState.create({ doc }))).toBe(0)
  })
})

describe('detached text channels', () => {
  function host(stored: unknown): ChannelHost {
    return {
      schema,
      seq: () => 0,
      changed: () => {},
      select: () => {},
      peers: () => [],
      onPeers: () => () => {},
      stored: () => stored as never,
    }
  }

  test('a stored document that does not parse is not loaded', () => {
    const ch = new TextChannel('t1', host({ type: 'nope' }))
    expect(ch.receive(typeAt(richDoc('Hello'), 1, 'x'), 0, 1)).toBeNull()
    expect(ch.current()).toBeNull()
    expect(ch.snapshot()).toBeNull()
  })

  test('own steps confirm; reset adopts a document; detaching another view is ignored', () => {
    const ch = new TextChannel('t1', host(richDoc('Hello')))
    const steps = typeAt(richDoc('Hello'), 6, '!')
    expect(textOf(ch.restore(richDoc('Hello'), steps))).toBe('Hello!')
    expect(ch.pending).toBe(1)
    expect(ch.receive(steps, 1, 1)).toBeNull()
    expect(ch.pending).toBe(0)
    ch.detach({} as EditorView)
    expect(ch.attached).toBe(false)
    ch.reset(undefined)
    expect(ch.current()).toBeNull()
    ch.reset(richDoc('New'))
    expect(ch.current()?.textContent).toBe('New')
    // An unchanged reset keeps the same document.
    const before = ch.current()
    ch.reset(richDoc('New'))
    expect(ch.current()).toBe(before)
    expect(ch.sendable()).toBeNull()
  })
})

describe('remote cursor decorations', () => {
  const doc = parseDoc(schema, richDoc('Hello'))
  const peer = (selection: unknown): Peer => ({
    client: 'p',
    user: 'p',
    name: 'P',
    color: '#fff',
    selection,
  })

  test('ignore malformed selections, other tabs and blocks that are gone', () => {
    const anchor = { block: 'b1', offset: 1 }
    const set = peerDecorations(doc, 't1', [
      peer(null),
      peer({ tab: 't1' }),
      peer({ tab: 't2', anchor, head: anchor }),
      peer({ tab: 't1', anchor: { block: 'gone', offset: 0 }, head: anchor }),
    ])
    expect(set.find()).toEqual([])
    expect(peerDecorations(doc, 't1', [peer({ tab: 't1', anchor, head: anchor })]).find()).toHaveLength(
      1,
    )
  })
})

describe('presence', () => {
  test('defaults to real timers and a 120 ms throttle; dispose cancels a scheduled send', async () => {
    vi.useFakeTimers()
    const sent: unknown[] = []
    const a = new Awareness('me', async (p) => void sent.push(p))
    a.set({ following: 'x' })
    a.set({ following: 'y' })
    expect(sent).toHaveLength(1)
    a.dispose()
    vi.advanceTimersByTime(500)
    expect(sent).toHaveLength(1)
    a.set({ following: 'z' })
    a.remove('nobody')
    expect(sent).toHaveLength(2)
    // Send failures are ignored.
    const failing = new Awareness('me', () => Promise.reject(new Error('offline')))
    failing.flush()
    await Promise.resolve()
  })

  test('helpers', () => {
    expect(colorName('#000000')).toBe('Collaborator')
    expect(followed([], undefined)).toBeUndefined()
  })
})

describe('local undo', () => {
  test('empty edits are not recorded; history is bounded; empty stacks return null', () => {
    const u = new LocalUndo<M>(2)
    let m = model()
    expect(u.undo(m)).toBeNull()
    expect(u.redo(m)).toBeNull()
    u.record('nothing', [], [])
    expect(u.canUndo).toBe(false)
    for (const v of [10, 20, 30]) {
      const r = applyOps(m, [set(['items', 'i1', 'v'], v)])
      u.record('edit', [set(['items', 'i1', 'v'], v)], r.inverse)
      m = r.root
    }
    m = u.undo(m)!.model
    m = u.undo(m)!.model
    expect(u.undo(m)).toBeNull()
    expect(m.items[0].v).toBe(10)
  })
})

describe('desktop offline cache', () => {
  const entry = { account: 'a', item: 'i', session: 's', updated: 1 } as unknown as JournalEntry

  test('found on window when present', () => {
    vi.stubGlobal('window', {})
    expect(desktopCache()).toBeNull()
    const cache = {} as DesktopEditorCache
    vi.stubGlobal('window', { desktopEditorCache: cache })
    expect(desktopCache()).toBe(cache)
  })

  test('errors without a message are unavailable; journal errors pass through', async () => {
    const fail = (e: unknown) => async () => {
      throw e
    }
    const cache: DesktopEditorCache = {
      get: fail(null),
      put: fail(new JournalError('quota', 'full')),
      delete: fail({}),
      list: async () => [],
      clear: async () => {},
    }
    const j = desktopJournal(cache)!
    await expect(j.get({ account: 'a', item: 'i', session: 's' } as never)).rejects.toMatchObject({
      reason: 'unavailable',
    })
    await expect(j.put(entry)).rejects.toMatchObject({ reason: 'quota', message: 'full' })
    await expect(j.delete({ account: 'a', item: 'i', session: 's' } as never)).rejects.toMatchObject({
      reason: 'unavailable',
    })
  })

  test('records that cannot be serialized are refused', () => {
    expect(() => checkCacheRecord({ session: 's', updated: 1, big: 1n })).toThrow('Invalid cache entry')
  })
})
