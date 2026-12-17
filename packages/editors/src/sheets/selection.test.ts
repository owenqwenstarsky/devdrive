// Selection model and viewport geometry helpers not exercised by grid.test.ts: whole-row/column
// selection, rectangles, membership, jumps at the sheet edge, backward cycling, window comparison,
// screen points, axis edge cases and text measurement.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { rect } from './addresses'
import {
  cycleWithin,
  isSelected,
  isWholeCols,
  isWholeRows,
  jump,
  moveTo,
  selectCols,
  selectRect,
  selectRows,
  single,
} from './selection'
import { AxisLayout, sameWindow, screenPoint, visibleWindow } from './viewport'

const b = { rows: 10, cols: 5 }

describe('selection', () => {
  test('moveTo clamps to the sheet', () => {
    expect(moveTo({ r: -3, c: 99 }, b)).toEqual(single(0, 4))
    expect(moveTo({ r: 20, c: -1 }, b).active).toEqual({ r: 9, c: 0 })
  })

  test('whole rows and columns, replacing or adding to the selection', () => {
    const rows = selectRows(2, 4, b)
    expect(rows).toEqual({ anchor: { r: 2, c: 0 }, active: { r: 2, c: 0 }, ranges: [rect(2, 0, 4, 4)] })
    expect(isWholeRows(rows.ranges[0], b)).toBe(true)
    expect(isWholeCols(rows.ranges[0], b)).toBe(false)
    const both = selectCols(1, 1, b, true, rows)
    expect(both.ranges).toEqual([rect(2, 0, 4, 4), rect(0, 1, 9, 1)])
    expect(isWholeCols(both.ranges[1], b)).toBe(true)
    expect(isWholeRows(both.ranges[1], b)).toBe(false)
    // Adding without a current selection starts fresh.
    expect(selectRows(0, 0, b, true).ranges).toHaveLength(1)
    expect(selectCols(0, 0, b, true).ranges).toHaveLength(1)
    expect(selectCols(3, 4, b, false, rows).ranges).toEqual([rect(0, 3, 9, 4)])
    expect(selectRows(1, 1, b, true, both).ranges).toHaveLength(3)
  })

  test('selectRect anchors at the top-left; isSelected checks every range', () => {
    const s = selectRect(rect(1, 1, 2, 3))
    expect(s.anchor).toEqual({ r: 1, c: 1 })
    expect(isSelected(s, 2, 3)).toBe(true)
    expect(isSelected(s, 0, 0)).toBe(false)
  })

  test('jump at the sheet edge stays put; from an empty cell it finds the next filled one', () => {
    const filled = (r: number, c: number) => r === 5 && c === 2
    expect(jump({ r: 0, c: 0 }, -1, 0, b, filled)).toEqual({ r: 0, c: 0 })
    expect(jump({ r: 9, c: 4 }, 0, 1, b, filled)).toEqual({ r: 9, c: 4 })
    expect(jump({ r: 5, c: 0 }, 0, 1, b, filled)).toEqual({ r: 5, c: 2 })
    // Only hidden cells ahead: no move.
    expect(jump({ r: 8, c: 0 }, 1, 0, b, filled, () => true)).toEqual({ r: 8, c: 0 })
  })

  test('cycling backwards and vertically wraps around the current range', () => {
    const s = { ...single(0, 0), ranges: [rect(0, 0, 1, 1)] }
    // Shift+Tab from the top-left goes to the bottom-right.
    expect(cycleWithin(s, 0, -1).active).toEqual({ r: 1, c: 1 })
    expect(cycleWithin({ ...s, active: { r: 1, c: 0 } }, 0, -1).active).toEqual({ r: 0, c: 1 })
    // Enter moves down, then to the next column's top, then wraps.
    expect(cycleWithin(s, 1, 0).active).toEqual({ r: 1, c: 0 })
    expect(cycleWithin({ ...s, active: { r: 1, c: 0 } }, 1, 0).active).toEqual({ r: 0, c: 1 })
    expect(cycleWithin({ ...s, active: { r: 1, c: 1 } }, 1, 0).active).toEqual({ r: 0, c: 0 })
    // Shift+Enter moves up, then to the previous column's bottom, then wraps.
    expect(cycleWithin({ ...s, active: { r: 0, c: 1 } }, -1, 0).active).toEqual({ r: 1, c: 0 })
    expect(cycleWithin(s, -1, 0).active).toEqual({ r: 1, c: 1 })
  })
})

describe('viewport helpers', () => {
  test('axis edge cases: empty axis, sizes outside it, all hidden, stepping at the ends', () => {
    const empty = new AxisLayout(0, () => 10)
    expect(empty.indexAt(50)).toBe(0)
    const axis = new AxisLayout(4, (i) => (i === 1 || i === 2 ? 0 : 10))
    expect(axis.size(-1)).toBe(0)
    expect(axis.size(4)).toBe(0)
    expect(axis.indexAt(-5)).toBe(0)
    expect(axis.indexAt(1000)).toBe(3)
    expect(axis.step(3, 1)).toBe(3)
    expect(axis.step(0, -1)).toBe(0)
    expect(axis.end(0)).toBe(10)
    const hidden = new AxisLayout(3, () => 0)
    expect(hidden.firstVisible(1)).toBe(1)
    expect(hidden.lastVisible(1)).toBe(1)
    expect(hidden.indexAt(0)).toBe(0)
    // Zero-size entries after a visible one at the same offset are skipped forward.
    expect(axis.indexAt(10)).toBe(3)
  })

  test('sameWindow compares every bound', () => {
    const rows = new AxisLayout(100, () => 20),
      cols = new AxisLayout(20, () => 100)
    const f = { width: 500, height: 300, scrollX: 0, scrollY: 0, frozenRows: 1, frozenCols: 1 }
    const w = visibleWindow(rows, cols, f)
    expect(sameWindow(null, w)).toBe(false)
    expect(sameWindow({ ...w }, w)).toBe(true)
    expect(sameWindow(visibleWindow(rows, cols, { ...f, scrollY: 1000 }), w)).toBe(false)
    expect(sameWindow(visibleWindow(rows, cols, { ...f, scrollX: 1000 }), w)).toBe(false)
    expect(sameWindow(visibleWindow(rows, cols, { ...f, frozenRows: 2 }), w)).toBe(false)
  })

  test('screenPoint keeps frozen areas fixed and offsets scrolled ones', () => {
    const f = { width: 500, height: 300, scrollX: 40, scrollY: 60, frozenRows: 0, frozenCols: 0 }
    const w = { frozenWidth: 100, frozenHeight: 20 }
    expect(screenPoint(50, 10, f, w)).toEqual({ x: 50, y: 10 })
    expect(screenPoint(300, 200, f, w)).toEqual({ x: 260, y: 140 })
  })
})

describe('measureText', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  test('uses a canvas context when there is one', async () => {
    const ctx = { font: '', measureText: (t: string) => ({ width: t.length * 3 }) }
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
    const { measureText } = await import('./viewport')
    expect(measureText('abcd', 'bold 20px x')).toBe(12)
    expect(ctx.font).toBe('bold 20px x')
  })

  test('falls back to an estimate when the canvas is unavailable or throws', async () => {
    vi.stubGlobal('document', {
      createElement: () => {
        throw new Error('no canvas')
      },
    })
    const { measureText } = await import('./viewport')
    expect(measureText('abcde')).toBe(5 * 7.2)
  })

  test('falls back to an estimate outside a browser', async () => {
    vi.stubGlobal('document', undefined)
    const { measureText } = await import('./viewport')
    expect(measureText('ab')).toBe(2 * 7.2)
  })
})
