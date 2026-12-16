import { describe, expect, test } from 'vitest'
import { applyOps, set, type Op } from '../model/ops'
import { History } from './history'

type Model = {
  tabs: { id: string; cells: Record<string, string> }[]
  slides: { id: string; objects: { id: string; x: number; y: number; fill: string }[] }[]
}

function setup() {
  let t = 0
  const history = new History({ now: () => t, mergeWindow: 1000, limit: 200 })
  let model: Model = {
    tabs: ['t1', 't2', 't3'].map((id) => ({ id, cells: {} })),
    slides: Array.from({ length: 10 }, (_, i) => ({
      id: 's' + (i + 1),
      objects: [{ id: 'o' + (i + 1), x: 0, y: 0, fill: '#000000' }],
    })),
  }
  /** Apply a local edit the way the session does. */
  const local = (ops: Op[], tx: { label: string; group?: string; before?: object; after?: object }) => {
    const r = applyOps(model, ops)
    model = r.root
    history.record({ ...tx, ops, inverse: r.inverse })
  }
  const remote = (ops: Op[]) => (model = applyOps(model, ops).root)
  return {
    history,
    local,
    remote,
    tick: (ms: number) => (t += ms),
    get model() {
      return model
    },
    set model(m) {
      model = m
    },
  }
}

describe('history', () => {
  test('undoing a paste on tab 3 restores the data and returns to tab 3', () => {
    const h = setup()
    h.local([set(['tabs', 't3', 'cells', 'r1:c1'], '10'), set(['tabs', 't3', 'cells', 'r2:c1'], '20')], {
      label: 'Paste',
      before: { tab: 't3', selection: 'A1' },
      after: { tab: 't3', selection: 'A1:A2' },
    })
    // Navigation to tab 1 is never recorded.
    const r = h.history.undo(h.model)!
    h.model = r.model
    expect(r.location).toEqual({ tab: 't3', selection: 'A1' })
    expect(r.label).toBe('Paste')
    expect(h.model.tabs[2].cells).toEqual({})
    const again = h.history.redo(h.model)!
    h.model = again.model
    expect(again.location).toEqual({ tab: 't3', selection: 'A1:A2' })
    expect(h.model.tabs[2].cells).toEqual({ 'r1:c1': '10', 'r2:c1': '20' })
  })

  test('a drag on slide 8 is one undo step that restores position and slide', () => {
    const h = setup()
    const path = ['slides', 's8', 'objects', 'o8']
    for (let i = 1; i <= 5; i++) {
      h.tick(16)
      h.local([set([...path, 'x'], i * 10), set([...path, 'y'], i * 5)], {
        label: 'Move object',
        group: 'drag:o8',
        before: { slide: 's8', selection: ['o8'] },
        after: { slide: 's8', selection: ['o8'] },
      })
    }
    h.tick(2000)
    h.local([set([...path, 'fill'], '#ff0000')], { label: 'Fill color', before: { slide: 's8' } })
    expect(h.history.size.undo).toBe(2)
    let r = h.history.undo(h.model)!
    h.model = r.model
    expect(h.model.slides[7].objects[0].fill).toBe('#000000')
    r = h.history.undo(h.model)!
    h.model = r.model
    expect(r.location).toEqual({ slide: 's8', selection: ['o8'] })
    expect(h.model.slides[7].objects[0]).toMatchObject({ x: 0, y: 0 })
  })

  test('remote changes interleaved with local edits are never undone', () => {
    const h = setup()
    h.local([set(['tabs', 't1', 'cells', 'a'], 'mine')], { label: 'Edit cell' })
    h.remote([
      set(['tabs', 't1', 'cells', 'b'], 'theirs'),
      set(['slides', 's1', 'objects', 'o1', 'x'], 99),
    ])
    const r = h.history.undo(h.model)!
    expect(r.model.tabs[0].cells).toEqual({ b: 'theirs' })
    expect(r.model.slides[0].objects[0].x).toBe(99)
    expect(h.history.canUndo).toBe(false)
  })

  test('groups merge only within the window and until sealed', () => {
    const h = setup()
    const type = (v: string) =>
      h.local([set(['tabs', 't1', 'cells', 'a'], v)], { label: 'Typing', group: 'typing' })
    type('h')
    h.tick(500)
    type('hi')
    expect(h.history.size.undo).toBe(1)
    h.tick(1500)
    type('hi!')
    expect(h.history.size.undo).toBe(2)
    h.history.seal()
    type('hi!!')
    expect(h.history.size.undo).toBe(3)
    let m = h.model
    for (let i = 0; i < 3; i++) m = h.history.undo(m)!.model
    expect(m.tabs[0].cells).toEqual({})
  })

  test('redo survives undo and clears only on a new local edit', () => {
    const h = setup()
    h.local([set(['tabs', 't1', 'cells', 'a'], '1')], { label: 'One' })
    h.model = h.history.undo(h.model)!.model
    expect(h.history.redoLabel).toBe('One')
    h.remote([set(['tabs', 't2', 'cells', 'x'], 'remote')])
    expect(h.history.canRedo).toBe(true)
    h.local([set(['tabs', 't1', 'cells', 'b'], '2')], { label: 'Two' })
    expect(h.history.canRedo).toBe(false)
  })

  test('is bounded', () => {
    const h = setup()
    for (let i = 0; i < 250; i++)
      h.local([set(['tabs', 't1', 'cells', 'c' + i], 'v')], { label: 'Edit' })
    expect(h.history.size.undo).toBe(200)
  })
})
