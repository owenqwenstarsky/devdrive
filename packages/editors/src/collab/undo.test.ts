import { describe, expect, test } from 'vitest'
import { applyOps, del, ins, mov, set } from '../model/ops'
import { LocalUndo, revert } from './undo'

type M = { rows: string[]; cells: Record<string, string>; objects: { id: string; x: number }[] }
const start = (): M => ({
  rows: ['r1', 'r2'],
  cells: { a: '1' },
  objects: [
    { id: 'o1', x: 0 },
    { id: 'o2', x: 5 },
  ],
})

describe('local undo in live sessions', () => {
  test('undo reverts only the local edit after remote changes elsewhere and nearby', () => {
    const undo = new LocalUndo<M>()
    let model = start()
    // Local: insert a row and move an object.
    const local = [ins(['rows'], 'mine', 'r1'), set(['objects', 'o1', 'x'], 50)]
    const r = applyOps(model, local)
    model = r.root
    undo.record('Insert row', local, r.inverse)
    // Remote: insert another row next to it, edit a cell, reorder objects.
    model = applyOps(model, [
      ins(['rows'], 'theirs', 'r1'),
      set(['cells', 'b'], '2'),
      mov(['objects'], 'o2', null),
    ]).root
    const u = undo.undo(model)!
    expect(u.model.rows).toEqual(['r1', 'theirs', 'r2'])
    expect(u.model.cells).toEqual({ a: '1', b: '2' })
    expect(u.model.objects).toEqual([
      { id: 'o2', x: 5 },
      { id: 'o1', x: 0 },
    ])
    // Redo re-applies the local edit on top of the remote state.
    const again = undo.redo(u.model)!
    expect(again.model.rows).toContain('mine')
    expect(again.model.objects.find((o) => o.id === 'o1')!.x).toBe(50)
  })

  test('undo skips parts whose target someone else deleted', () => {
    const undo = new LocalUndo<M>()
    const local = [set(['objects', 'o2', 'x'], 9), set(['cells', 'a'], 'mine')]
    const r = applyOps(start(), local)
    undo.record('Edit', local, r.inverse)
    const remote = applyOps(r.root, [del(['objects'], 'o2')]).root
    const u = undo.undo(remote)!
    expect(u.skipped).toHaveLength(1)
    expect(u.ops).toEqual([set(['cells', 'a'], '1')])
    expect(u.model.objects.map((o) => o.id)).toEqual(['o1'])
    expect(u.model.cells.a).toBe('1')
  })

  test('recording clears redo; revert reports what it applied', () => {
    const undo = new LocalUndo<M>(2)
    let model = start()
    for (const v of ['x', 'y', 'z']) {
      const r = applyOps(model, [set(['cells', 'a'], v)])
      model = r.root
      undo.record('Type', [set(['cells', 'a'], v)], r.inverse)
    }
    model = undo.undo(model)!.model
    expect(undo.canRedo).toBe(true)
    undo.record('Other', [set(['cells', 'c'], '1')], [set(['cells', 'c'])])
    expect(undo.canRedo).toBe(false)
    expect(revert(start(), [set(['missing', 'x'], 1)]).ops).toEqual([])
  })
})
