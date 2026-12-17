import { describe, expect, test } from 'vitest'
import { applyOps, del, ins, mov, set, type Op } from '../model/ops'
import type { DocFile } from '../model/v2'
import {
  applyPayload,
  materialize,
  rebase,
  replaceConfirmed,
  replay,
  roomState,
  touches,
  undoAll,
  type Batch,
} from './rebase'
import { docSchema } from './text'

type M = {
  rows: string[]
  cells: Record<string, { v: string }>
  items: { id: string; v: number; tags: string[] }[]
}
const base = (): M => ({
  rows: ['a', 'b', 'c'],
  cells: { 'a:1': { v: 'x' } },
  items: [
    { id: 'i1', v: 1, tags: [] },
    { id: 'i2', v: 2, tags: [] },
  ],
})
const batch = (model: M, ops: Op[]): Batch => ({ ops, inverse: applyOps(model, ops).inverse })

describe('touches', () => {
  test('disjoint paths commute, nested and list paths overlap', () => {
    expect(touches([set(['cells', 'a:1'], 1)], [set(['cells', 'b:1'], 1)])).toBe(false)
    expect(touches([set(['cells', 'a:1', 'v'], 1)], [set(['cells', 'a:1'], 1)])).toBe(true)
    expect(touches([ins(['rows'], 'x', 'a')], [ins(['rows'], 'y', 'a')])).toBe(true)
    expect(touches([set(['items', 'i1', 'v'], 3)], [del(['items'], 'i1')])).toBe(true)
    expect(touches([], [set(['x'], 1)])).toBe(false)
  })
})

describe('client rebase', () => {
  test('non-overlapping remote ops are emitted as is', () => {
    const m = base()
    const local = [set(['cells', 'b:1'], { v: 'mine' })]
    const visible = applyOps(m, local).root
    const r = rebase(m, visible, [batch(m, local)], [set(['cells', 'c:1'], { v: 'theirs' })])
    expect(r.emit).toEqual([set(['cells', 'c:1'], { v: 'theirs' })])
    expect(r.visible).toEqual(applyOps(visible, r.emit).root)
    expect(r.conflicts).toEqual([])
  })

  test('overlapping list inserts are replayed in server order so every client converges', () => {
    const m = base()
    const local = [ins(['rows'], 'mine', 'a')]
    const visible = applyOps(m, local).root
    const remote = [ins(['rows'], 'theirs', 'a')]
    const r = rebase(m, visible, [batch(m, local)], remote)
    // Server order: remote first, then the local batch.
    expect(r.visible.rows).toEqual(applyOps(applyOps(m, remote).root, local).root.rows)
    expect(applyOps(visible, r.emit).root).toEqual(r.visible)
    expect(r.confirmed.rows).toEqual(['a', 'theirs', 'b', 'c'])
  })

  test('competing values keep both alternatives', () => {
    const m = base()
    const local = [set(['cells', 'a:1'], { v: 'mine' })]
    const visible = applyOps(m, local).root
    const r = rebase(m, visible, [batch(m, local)], [set(['cells', 'a:1'], { v: 'theirs' })])
    expect(r.visible.cells['a:1']).toEqual({ v: 'mine' })
    expect(r.conflicts).toEqual([
      expect.objectContaining({ path: ['cells', 'a:1'], mine: { v: 'mine' }, theirs: { v: 'theirs' } }),
    ])
    expect(r.conflicts[0].resolve.theirs).toEqual([set(['cells', 'a:1'], { v: 'theirs' })])
    // Same value on both sides is not a conflict.
    const same = rebase(m, visible, [batch(m, local)], [set(['cells', 'a:1'], { v: 'mine' })])
    expect(same.conflicts).toEqual([])
  })

  test('delete versus edit preserves the edited element and offers to restore it', () => {
    const m = base()
    const local = [set(['items', 'i1', 'v'], 9), ins(['items', 'i1', 'tags'], 'red', null)]
    const visible = applyOps(m, local).root
    const r = rebase(m, visible, [batch(m, local)], [del(['items'], 'i1')])
    expect(r.visible.items.map((i) => i.id)).toEqual(['i2'])
    expect(r.pending[0].ops).toEqual([])
    const c = r.conflicts[0]
    expect(c.path).toEqual(['items', 'i1'])
    expect(c.mine).toEqual({ id: 'i1', v: 9, tags: ['red'] })
    expect(c.resolve.mine).toEqual([ins(['items'], { id: 'i1', v: 9, tags: ['red'] }, null, 'i2')])
    expect(applyOps(r.visible, c.resolve.mine).root.items[0]).toEqual({ id: 'i1', v: 9, tags: ['red'] })
  })

  test('replacing the confirmed model reapplies pending work and reports competing values', () => {
    const m = base()
    const local = [set(['cells', 'a:1'], { v: 'mine' }), mov(['rows'], 'c', null)]
    const file = { ...m, cells: { 'a:1': { v: 'theirs' } } }
    const r = replaceConfirmed(m, [batch(m, local)], file)
    expect(r.visible.cells['a:1']).toEqual({ v: 'mine' })
    expect(r.visible.rows).toEqual(['c', 'a', 'b'])
    expect(r.conflicts[0]).toMatchObject({ mine: { v: 'mine' }, theirs: { v: 'theirs' } })
  })

  test('undoAll inverts batches latest first', () => {
    const m = base()
    const b1 = batch(m, [set(['cells', 'a:1'], { v: '1' })])
    const m1 = applyOps(m, b1.ops).root
    const b2 = batch(m1, [set(['cells', 'a:1'], { v: '2' })])
    const m2 = applyOps(m1, b2.ops).root
    expect(applyOps(m2, undoAll([b1, b2])).root).toEqual(m)
  })
})

describe('room state', () => {
  const doc = (): DocFile => ({
    version: 2,
    kind: 'doc',
    tabs: [
      {
        id: 't1',
        title: 'One',
        doc: {
          type: 'doc',
          content: [{ type: 'paragraph', attrs: { id: 'b1' }, content: [{ type: 'text', text: 'Hi' }] }],
        },
      },
    ],
    page: {
      mode: 'pageless',
      size: 'letter',
      orientation: 'portrait',
      margins: { top: 72, right: 72, bottom: 72, left: 72 },
      columns: 1,
      header: '',
      footer: '',
      pageNumbers: 'none',
      differentFirst: false,
    },
    styles: {},
  })
  const insertText = (pos: number, text: string) => ({
    stepType: 'replace',
    from: pos,
    to: pos,
    slice: { content: [{ type: 'text', text }] },
  })
  const schema = docSchema()

  test('text steps need the latest version of their tab; stale batches are refused', () => {
    let s = roomState(doc())
    const r1 = applyPayload(
      s,
      { text: { tab: 't1', version: 0, steps: [insertText(3, '!')] } },
      1,
      schema,
    )
    expect(r1.ok).toBe(true)
    s = (r1 as { state: typeof s }).state
    const stale = applyPayload(
      s,
      { text: { tab: 't1', version: 0, steps: [insertText(1, 'x')] } },
      2,
      schema,
    )
    expect(stale).toMatchObject({ ok: false, code: 'stale' })
    const ok = applyPayload(
      s,
      { text: { tab: 't1', version: 1, steps: [insertText(1, 'x')] } },
      2,
      schema,
    )
    expect(ok.ok).toBe(true)
    const model = materialize((ok as { state: typeof s }).state).model as DocFile
    expect(JSON.stringify(model.tabs[0].doc)).toContain('xHi!')
  })

  test('structured ops must apply without skips; replacing a tab document resets its text version', () => {
    const s = roomState(doc())
    expect(applyPayload(s, { ops: [set(['tabs', 'nope', 'title'], 'x')] }, 1, schema)).toMatchObject({
      ok: false,
      code: 'conflict',
    })
    expect(applyPayload(s, { ops: [] }, 1, schema)).toMatchObject({ ok: false, code: 'invalid' })
    expect(applyPayload(s, {}, 1, schema)).toMatchObject({ ok: false, code: 'invalid' })
    const r = applyPayload(
      s,
      {
        ops: [
          set(['tabs', 't1', 'doc'], {
            type: 'doc',
            content: [{ type: 'paragraph', attrs: { id: 'b2' } }],
          }),
        ],
      },
      5,
      schema,
    )
    expect(r.ok && r.state.lastText.get('t1')).toBe(5)
    expect(
      applyPayload(s, { text: { tab: 'gone', version: 0, steps: [insertText(1, 'x')] } }, 1, schema),
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect(
      applyPayload(s, { text: { tab: 't1', version: 0, steps: [insertText(99, 'x')] } }, 1, schema),
    ).toMatchObject({ ok: false, code: 'invalid' })
  })

  test('replay reproduces accepted updates from a snapshot', () => {
    const file = replay(
      doc(),
      [
        { seq: 1, payload: { text: { tab: 't1', version: 0, steps: [insertText(3, ' there')] } } },
        { seq: 2, payload: { ops: [set(['tabs', 't1', 'title'], 'Renamed')] } },
      ],
      schema,
    ) as DocFile
    expect(file.tabs[0].title).toBe('Renamed')
    expect(JSON.stringify(file.tabs[0].doc)).toContain('Hi there')
    expect(() => replay(doc(), [{ seq: 1, payload: { ops: [del(['tabs'], 'zz')] } }], schema)).toThrow(
      /cannot be replayed/,
    )
  })
})
