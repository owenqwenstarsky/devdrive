// Selection rules: groups as units, hit testing (lines by distance, rotated boxes, topmost first),
// marquee, the handle frame, click and Tab selection, filmstrip ranges.
import { describe, expect, test } from 'vitest'
import type { Scene, SceneObject } from './scene'
import {
  clickSelect,
  expandSelection,
  groupOf,
  hitTest,
  hits,
  marqueeSelect,
  nextInOrder,
  pruneSelection,
  rangeSelect,
  selectionFrame,
  units,
} from './selection'

const objs = [{ id: 'a' }, { id: 'g1', group: 'G' }, { id: 'b' }, { id: 'g2', group: 'G' }, { id: 'c' }]

const so = (id: string, x: number, y: number, w: number, h: number, extra: Partial<SceneObject> = {}) =>
  ({
    id,
    type: 'shape',
    x,
    y,
    w,
    h,
    rotation: 0,
    opacity: 1,
    locked: false,
    alt: '',
    radius: 0,
    ...extra,
  }) as SceneObject
const scene = (objects: SceneObject[]): Scene => ({
  slide: 's',
  width: 1920,
  height: 1080,
  background: '#fff',
  objects,
  fonts: { heading: 'A', body: 'B' },
})

describe('groups', () => {
  test('groupOf returns the group members, the object itself, or nothing', () => {
    expect(groupOf(objs, 'g2')).toEqual(['g1', 'g2'])
    expect(groupOf(objs, 'a')).toEqual(['a'])
    expect(groupOf(objs, 'zz')).toEqual([])
  })

  test('expandSelection adds group members in z order and drops unknown IDs', () => {
    expect(expandSelection(objs, ['c', 'g2', 'zz'])).toEqual(['g1', 'g2', 'c'])
  })

  test('pruneSelection keeps existing IDs in z order', () => {
    expect(pruneSelection(objs, ['c', 'gone', 'a'])).toEqual(['a', 'c'])
  })

  test('units groups members and keeps loose objects separate', () => {
    expect(units(objs, ['a', 'g1', 'b', 'g2', 'zz'])).toEqual([['a'], ['g1', 'g2'], ['b']])
  })
})

describe('hit testing', () => {
  test('lines hit within the larger of 10px and their width, plus tolerance', () => {
    const line = so('l', 0, 0, 100, 0, {
      type: 'line',
      line: {
        a: { x: 0, y: 0 },
        b: { x: 100, y: 0 },
        start: 'none',
        end: 'none',
        color: '#000',
        width: 4,
        dash: false,
      },
    })
    expect(hits(line, { x: 50, y: 9 })).toBe(true)
    expect(hits(line, { x: 50, y: 12 })).toBe(false)
    expect(hits(line, { x: 50, y: 12 }, 3)).toBe(true)
    const thick = { ...line, line: { ...line.line!, width: 30 } }
    expect(hits(thick, { x: 50, y: 25 })).toBe(true)
  })

  test('boxes hit by their rotated frame', () => {
    const r = so('r', 0, 0, 100, 20, { rotation: 90 })
    expect(hits(r, { x: 50, y: 50 })).toBe(true)
    expect(hits(r, { x: 5, y: 10 })).toBe(false)
  })

  test('hitTest returns the topmost object under the point, or null', () => {
    const s = scene([so('under', 0, 0, 100, 100), so('over', 50, 50, 100, 100)])
    expect(hitTest(s, { x: 75, y: 75 })).toBe('over')
    expect(hitTest(s, { x: 10, y: 10 })).toBe('under')
    expect(hitTest(s, { x: 500, y: 500 })).toBeNull()
    expect(hitTest(s, { x: 152, y: 152 }, 3)).toBe('over')
  })

  test('marqueeSelect picks objects whose bounds touch the rectangle', () => {
    const s = scene([
      so('a', 0, 0, 10, 10),
      so('b', 100, 100, 10, 10),
      so('c', 50, 0, 10, 10, { rotation: 45 }),
    ])
    expect(marqueeSelect(s, { x: 0, y: 0, w: 49, h: 49 })).toEqual(['a', 'c'])
    expect(marqueeSelect(s, { x: 200, y: 200, w: 5, h: 5 })).toEqual([])
  })
})

describe('frame', () => {
  test('one object keeps its rotated box; several use axis-aligned bounds; none is null', () => {
    const s = scene([so('a', 0, 0, 10, 10, { rotation: 30 }), so('b', 100, 50, 10, 10)])
    expect(selectionFrame(s, [])).toBeNull()
    expect(selectionFrame(s, ['a'])).toEqual({ x: 0, y: 0, w: 10, h: 10, rotation: 30 })
    const f = selectionFrame(s, ['a', 'b'])!
    expect(f.rotation).toBe(0)
    expect(f.x + f.w).toBe(110)
    expect(f.y + f.h).toBe(60)
    expect(f.x).toBeLessThan(0)
  })
})

describe('click, tab and range selection', () => {
  test('plain click selects the unit, or keeps a selection that already contains it', () => {
    expect(clickSelect(objs, [], 'g1', false)).toEqual(['g1', 'g2'])
    expect(clickSelect(objs, ['a', 'g1', 'g2'], 'g2', false)).toEqual(['a', 'g1', 'g2'])
    // Partly selected group: the click narrows to the group.
    expect(clickSelect(objs, ['g1'], 'g1', false)).toEqual(['g1', 'g2'])
    expect(clickSelect(objs, ['a'], 'b', false)).toEqual(['b'])
  })

  test('additive click toggles the whole unit', () => {
    expect(clickSelect(objs, ['c'], 'g2', true)).toEqual(['g1', 'g2', 'c'])
    expect(clickSelect(objs, ['g1', 'g2', 'c'], 'g1', true)).toEqual(['c'])
  })

  test('Tab walks units in reading order and wraps both ways', () => {
    expect(nextInOrder([], ['a'], false)).toEqual([])
    expect(nextInOrder(objs, [], false)).toEqual(['a'])
    expect(nextInOrder(objs, [], true)).toEqual(['c'])
    expect(nextInOrder(objs, ['a'], false)).toEqual(['g1', 'g2'])
    expect(nextInOrder(objs, ['g2'], false)).toEqual(['b'])
    expect(nextInOrder(objs, ['c'], false)).toEqual(['a'])
    expect(nextInOrder(objs, ['a'], true)).toEqual(['c'])
    expect(nextInOrder(objs, ['b'], true)).toEqual(['g1', 'g2'])
  })

  test('rangeSelect spans either direction and falls back to the target', () => {
    const order = ['1', '2', '3', '4']
    expect(rangeSelect(order, '2', '4')).toEqual(['2', '3', '4'])
    expect(rangeSelect(order, '4', '2')).toEqual(['2', '3', '4'])
    expect(rangeSelect(order, 'x', '2')).toEqual(['2'])
    expect(rangeSelect(order, '2', 'x')).toEqual(['x'])
  })
})
