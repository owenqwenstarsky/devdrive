// Pure grid behavior: virtualization geometry, selection movement and the shared edit draft.
import { describe, expect, test } from 'vitest'
import { rect } from './addresses'
import { sheetFrom } from './calc/testkit'
import {
  applyCompletion,
  argumentHint,
  beginEdit,
  completionsFor,
  pickReference,
  picking,
  referenceHighlights,
  typed,
} from './editing'
import { addRange, cycleWithin, extendTo, jump, movingCorner, selectAll, single } from './selection'
import { AxisLayout, contentPoint, rowLayout, scrollToReveal, visibleWindow } from './viewport'

describe('viewport', () => {
  const rows = new AxisLayout(1000, (i) => (i === 3 ? 0 : 20)) // row 3 hidden
  const cols = new AxisLayout(100, () => 100)

  test('prefix sums and hidden entries', () => {
    expect(rows.total).toBe(999 * 20)
    expect(rows.start(4)).toBe(60)
    expect(rows.hidden(3)).toBe(true)
    expect(rows.indexAt(59)).toBe(2)
    expect(rows.indexAt(60)).toBe(4) // skips the hidden row sharing the offset
    expect(rows.step(2, 1)).toBe(4)
    expect(rows.step(4, -1)).toBe(2)
  })

  test('visible window: only the viewport plus overscan is mounted', () => {
    const w = visibleWindow(rows, cols, {
      width: 800,
      height: 400,
      scrollX: 0,
      scrollY: 2000,
      frozenRows: 0,
      frozenCols: 0,
    })
    expect(w.rows[0]).toBeGreaterThanOrEqual(90)
    expect(w.rows[1] - w.rows[0]).toBeLessThan(40)
    expect(w.cols).toEqual([0, 11])
  })

  test('frozen panes stay mounted and do not scroll', () => {
    const f = { width: 800, height: 400, scrollX: 500, scrollY: 1000, frozenRows: 2, frozenCols: 1 }
    const w = visibleWindow(rows, cols, f)
    expect(w.frozenRows).toEqual([0, 1])
    expect(w.frozenHeight).toBe(40)
    expect(w.frozenWidth).toBe(100)
    expect(w.rows[0]).toBeGreaterThanOrEqual(2)
    expect(contentPoint(50, 10, f, w)).toEqual({ x: 50, y: 10 })
    expect(contentPoint(150, 50, f, w)).toEqual({ x: 650, y: 1050 })
  })

  test('scrollToReveal moves minimally', () => {
    expect(scrollToReveal(100, 120, 0, 400, 0)).toBe(0)
    expect(scrollToReveal(500, 520, 0, 400, 0)).toBe(120)
    expect(scrollToReveal(40, 60, 200, 400, 20)).toBe(20)
    expect(scrollToReveal(0, 20, 300, 400, 20)).toBe(300) // inside a frozen pane
  })

  test('row layout applies sizes, zoom and filter-hidden rows', () => {
    const l = rowLayout(['a', 'b', 'c'], { b: { size: 40 } }, 2, new Set([2]))
    expect([l.size(0), l.size(1), l.size(2)]).toEqual([l.size(0), 80, 0])
    expect(l.size(0)).toBeGreaterThan(0)
  })

  test('a million rows lay out quickly', () => {
    const t = performance.now()
    const big = new AxisLayout(1_000_000, () => 21)
    expect(big.indexAt(21 * 500_000 + 5)).toBe(500_000)
    expect(performance.now() - t).toBeLessThan(500)
  })
})

describe('selection', () => {
  const b = { rows: 100, cols: 26 }

  test('shift-extend keeps the anchor; moving corner follows the cursor', () => {
    const s = extendTo(single(5, 5), { r: 2, c: 7 }, b)
    expect(s.ranges.at(-1)).toEqual(rect(2, 5, 5, 7))
    expect(s.anchor).toEqual({ r: 5, c: 5 })
    expect(movingCorner(s)).toEqual({ r: 2, c: 7 })
  })

  test('Mod+click adds ranges', () => {
    const s = addRange(single(0, 0), { r: 3, c: 3 }, b)
    expect(s.ranges).toHaveLength(2)
    expect(s.active).toEqual({ r: 3, c: 3 })
  })

  test('Enter/Tab cycle inside a multi-cell selection', () => {
    const s = { ...single(0, 0), ranges: [rect(0, 0, 1, 1)] }
    const a = cycleWithin(s, 0, 1)
    const b2 = cycleWithin(a, 0, 1)
    const c = cycleWithin(b2, 0, 1)
    const d = cycleWithin(c, 0, 1)
    expect([a.active, b2.active, c.active, d.active]).toEqual([
      { r: 0, c: 1 },
      { r: 1, c: 0 },
      { r: 1, c: 1 },
      { r: 0, c: 0 },
    ])
  })

  test('Mod+arrow jumps to data block edges, skipping hidden cells', () => {
    const data = new Set(['0,0', '1,0', '2,0', '6,0'])
    const filled = (r: number, c: number) => data.has(r + ',' + c)
    expect(jump({ r: 0, c: 0 }, 1, 0, b, filled)).toEqual({ r: 2, c: 0 })
    expect(jump({ r: 2, c: 0 }, 1, 0, b, filled)).toEqual({ r: 6, c: 0 })
    expect(jump({ r: 6, c: 0 }, 1, 0, b, filled)).toEqual({ r: 99, c: 0 })
    expect(jump({ r: 0, c: 0 }, 1, 0, b, filled, (r) => r === 1)).toEqual({ r: 2, c: 0 })
  })

  test('select all', () => {
    expect(selectAll(b).ranges[0]).toEqual(rect(0, 0, 99, 25))
  })
})

describe('editing', () => {
  const file = sheetFrom({ Budget: { A1: '1' }, 'Q1 data': {} }, { rows: 20, cols: 10 })
  file.names = [
    { id: 'n1', name: 'Totals', tab: 't0', range: { r0: 't0r1', c0: 't0c1', r1: 't0r2', c1: 't0c1' } },
  ]

  test('reference picking inserts, then replaces while dragging', () => {
    let e = beginEdit('t0', 5, 0, '', { initial: '=SUM(', mode: 'enter' })
    expect(picking(e)).toBe(true)
    e = pickReference(file, e, 't0', { r: 0, c: 0 }, { r: 0, c: 0 })
    expect(e.draft).toBe('=SUM(A1')
    e = pickReference(file, e, 't0', { r: 0, c: 0 }, { r: 2, c: 1 })
    expect(e.draft).toBe('=SUM(A1:B3')
    e = typed(e, '=SUM(A1:B3,', 11)
    e = pickReference(file, e, 't1', { r: 0, c: 0 }, { r: 0, c: 0 })
    expect(e.draft).toBe("=SUM(A1:B3,'Q1 data'!A1")
  })

  test('not picking after a value or inside text', () => {
    expect(picking(beginEdit('t0', 0, 0, '', { initial: '=1', mode: 'enter' }))).toBe(false)
    expect(picking(beginEdit('t0', 0, 0, '', { initial: 'hello', mode: 'enter' }))).toBe(false)
  })

  test('reference highlights color each reference on the shown tab', () => {
    const e = beginEdit('t0', 5, 0, '', { initial: "=A1+B2:C3+'Q1 data'!A1+Totals", mode: 'enter' })
    const h = referenceHighlights(file, e, 't0', { rows: 20, cols: 10 })
    expect(h.map((x) => x.rect)).toEqual([rect(0, 0), rect(1, 1, 2, 2), rect(1, 1, 2, 1)])
    expect(new Set(h.map((x) => x.color)).size).toBe(3)
  })

  test('function and name completions', () => {
    const e = beginEdit('t0', 0, 0, '', { initial: '=Tot', mode: 'enter' })
    const c = completionsFor(file, e)!
    expect(c.items.map((x) => x.label)).toContain('Totals')
    const f = beginEdit('t0', 0, 0, '', { initial: '=vlo', mode: 'enter' })
    const fc = completionsFor(file, f)!
    expect(fc.items[0].label).toBe('VLOOKUP')
    const done = applyCompletion(f, fc.items[0], fc)
    expect(done.draft).toBe('=VLOOKUP(')
    expect(done.caret).toBe(9)
    expect(completionsFor(file, beginEdit('t0', 0, 0, '', { initial: '=A1', mode: 'enter' }))).toBeNull()
  })

  test('argument hint tracks the current argument', () => {
    const e = beginEdit('t0', 0, 0, '', { initial: '=IF(A1>0,', mode: 'enter' })
    const h = argumentHint(e)!
    expect(h.spec.name).toBe('IF')
    expect(h.argIndex).toBe(1)
  })
})
