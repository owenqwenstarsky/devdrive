// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ChartSpec, SheetFile } from '../model/v2'
import {
  anchorAt,
  ChartObject,
  ChartTable,
  ChartView,
  niceTicks,
  seriesColor,
  CHART_PALETTE,
} from './Chart'
import type { ChartData } from './chartData'
import { newChartSpec } from './ChartEditor'
import { createEngine } from './calc/graph'
import { budgetFile, button, cleanup, click, keyDown, mountPanel, renderNode } from './panels.test-utils'

// jsdom throws for pointer capture without a real active pointer.
const capture = vi.fn()
beforeEach(() => {
  capture.mockClear()
  vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(capture)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const spec = (patch: Partial<ChartSpec> = {}): ChartSpec => ({
  id: 'ch1',
  type: 'column',
  source: { range: { r0: 'a', c0: 'b', r1: 'c', c1: 'd' }, headers: true, series: 'columns' },
  title: '',
  colors: [],
  legend: 'none',
  position: { row: 'a', col: 'b', dx: 0, dy: 0, w: 400, h: 240 },
  ...patch,
})
const view = (s: ChartSpec, data: ChartData, w = 400, h = 240) =>
  renderNode(<ChartView spec={s} data={data} width={w} height={h} />).el
const desc = (el: HTMLElement) => el.querySelector('desc')!.textContent
const texts = (el: HTMLElement, sel: string) => [...el.querySelectorAll(sel)].map((n) => n.textContent)

describe('niceTicks and colors', () => {
  test('handles non-finite, equal and tiny ranges', () => {
    expect(niceTicks(NaN, 1)).toEqual([0, 1])
    expect(niceTicks(0, Infinity)).toEqual([0, 1])
    expect(niceTicks(5, 5)).toEqual([0, 1, 2, 3, 4, 5])
    expect(niceTicks(-5, -5)).toEqual([-5, -4, -3, -2, -1, 0])
    expect(niceTicks(0, 4, 0)).toEqual([0, 5])
    expect(niceTicks(0, 40)).toEqual([0, 10, 20, 30, 40])
    expect(niceTicks(0, 10)).toEqual([0, 2, 4, 6, 8, 10])
  })
  test('seriesColor prefers explicit colors and cycles the palette', () => {
    const s = spec({ colors: ['#000000'] })
    expect(seriesColor(s, 0)).toBe('#000000')
    expect(seriesColor(s, 1)).toBe(CHART_PALETTE[1])
    expect(seriesColor(s, CHART_PALETTE.length)).toBe(CHART_PALETTE[0])
  })
})

describe('ChartView', () => {
  const two: ChartData = {
    labels: ['Q1', 'Q2', 'Q3'],
    series: [
      { name: 'Travel', values: [1, null, 3] },
      { name: 'Hardware', values: [-2, 5, null] },
    ],
  }

  test('describes the chart, falls back to the type name, and summarises empty data', () => {
    const el = view(spec(), { labels: ['Only'], series: [{ name: 'S', values: [null] }] })
    expect(el.querySelector('title')!.textContent).toBe('Column chart')
    expect(el.querySelector('.sp-chart-title')).toBeNull()
    expect(desc(el)).toBe('Column chart with 1 series (S) across 1 category. No numeric values.')
  })

  test.each(['top', 'bottom', 'right', 'none'] as const)('legend %s', (legend) => {
    const el = view(spec({ legend, title: 'T' }), two)
    const items = el.querySelectorAll('.sp-chart-legend > g')
    if (legend === 'none') expect(items).toHaveLength(0)
    else {
      expect(texts(el, '.sp-chart-legend text')).toEqual(['Travel', 'Hardware'])
      const ys = [...items].map((g) => g.getAttribute('transform'))
      // Right legends stack vertically; top and bottom legends flow horizontally.
      if (legend === 'right') expect(ys[0]!.split(',')[0]).toBe(ys[1]!.split(',')[0])
      else expect(ys[0]!.split(',')[1]).toBe(ys[1]!.split(',')[1])
    }
    expect(el.querySelector('.sp-chart-title')!.textContent).toBe('T')
  })

  test('long legend names are truncated and wrap onto a new line', () => {
    const names = Array.from({ length: 6 }, (_, i) => 'A rather long series name ' + i)
    const data: ChartData = { labels: ['x'], series: names.map((name) => ({ name, values: [1] })) }
    const el = view(spec({ legend: 'bottom', type: 'line' }), data, 300, 200)
    const legend = texts(el, '.sp-chart-legend text')
    expect(legend[0]).toBe('A rather long ser…')
    const rows = new Set(
      [...el.querySelectorAll('.sp-chart-legend > g')].map(
        (g) => g.getAttribute('transform')!.split(',')[1],
      ),
    )
    expect(rows.size).toBeGreaterThan(1)
  })

  test('axis titles show on cartesian charts only', () => {
    const titled = { axisTitles: { x: 'Quarter', y: 'USD' } }
    const el = view(spec(titled), two)
    expect(texts(el, '.sp-chart-axis-title')).toEqual(['Quarter', 'USD'])
    cleanup()
    const pie = view(spec({ ...titled, type: 'pie' }), {
      labels: ['a'],
      series: [{ name: 's', values: [1] }],
    })
    expect(pie.querySelectorAll('.sp-chart-axis-title')).toHaveLength(0)
  })

  test('grouped columns: one rect per non-null value, nulls skipped', () => {
    const el = view(spec(), two)
    const rects = el.querySelectorAll('.sp-chart-marks rect')
    expect(rects).toHaveLength(4)
    expect(texts(el, '.sp-chart-marks rect title')).toEqual([
      'Travel, Q1: 1',
      'Travel, Q3: 3',
      'Hardware, Q1: -2',
      'Hardware, Q2: 5',
    ])
    expect(desc(el)).toContain('Values range from -2 to 5.')
    expect(rects[0].getAttribute('fill')).toBe(CHART_PALETTE[0])
    expect(rects[2].getAttribute('fill')).toBe(CHART_PALETTE[1])
  })

  test('stacked columns stack positive and negative parts separately', () => {
    const data: ChartData = {
      labels: ['a', 'b'],
      series: [
        { name: 'p', values: [2, -1] },
        { name: 'q', values: [3, -4] },
        { name: 'r', values: [null, 1] },
      ],
    }
    const el = view(spec({ stacked: true }), data)
    const rects = [...el.querySelectorAll<SVGRectElement>('.sp-chart-marks rect')]
    expect(rects).toHaveLength(5)
    // All stacked bars in one category share x.
    expect(rects[0].getAttribute('x')).toBe(rects[2].getAttribute('x'))
    // q in category a sits on top of p (its bottom edge is p's top edge).
    const bottom = (r: SVGRectElement) => Number(r.getAttribute('y')) + Number(r.getAttribute('height'))
    expect(bottom(rects[2])).toBeCloseTo(Number(rects[0].getAttribute('y')))
  })

  test('horizontal bars truncate long category labels; large values use K/M/B', () => {
    const data: ChartData = {
      labels: ['A very long category', 'Short'],
      series: [{ name: 's', values: [2_500_000_000, 12_000] }],
    }
    const el = view(spec({ type: 'bar' }), data)
    const all = texts(el, '.sp-chart-axis text')
    expect(all).toContain('A very lo…')
    expect(all).toContain('Short')
    expect(all.some((t) => /B$/.test(t!))).toBe(true)
    const rects = [...el.querySelectorAll('.sp-chart-marks rect')]
    expect(Number(rects[0].getAttribute('width'))).toBeGreaterThan(
      Number(rects[1].getAttribute('width')),
    )
    cleanup()
    const m = view(spec(), { labels: ['x'], series: [{ name: 's', values: [3_000_000] }] })
    expect(texts(m, '.sp-chart-axis text').some((t) => /M$/.test(t!))).toBe(true)
    cleanup()
    const k = view(spec(), { labels: ['x'], series: [{ name: 's', values: [40_000] }] })
    expect(texts(k, '.sp-chart-axis text').some((t) => /K$/.test(t!))).toBe(true)
  })

  test('crowded column labels are thinned and truncated', () => {
    const labels = Array.from({ length: 40 }, (_, i) => 'Category number ' + i)
    const el = view(
      spec(),
      { labels, series: [{ name: 's', values: labels.map((_, i) => i) }] },
      400,
      240,
    )
    const cats = texts(el, '.sp-chart-axis > text')
    expect(cats.length).toBeLessThan(40)
    expect(cats[0]).toBe('Category nu…')
  })

  test('line charts split at gaps and mark single points', () => {
    const data: ChartData = {
      labels: ['a', 'b', 'c', 'd', 'e'],
      series: [{ name: 's', values: [1, 2, null, 4, null] }],
    }
    const el = view(spec({ type: 'line' }), data)
    expect(el.querySelectorAll('polyline')).toHaveLength(2)
    expect(el.querySelectorAll('.sp-chart-marks circle')).toHaveLength(1)
    expect(el.querySelectorAll('polygon')).toHaveLength(0)
  })

  test('area charts fill to zero, or to the series below when stacked', () => {
    const data: ChartData = {
      labels: ['a', 'b'],
      series: [
        { name: 's', values: [1, 2] },
        { name: 't', values: [3, null] },
      ],
    }
    const flat = view(spec({ type: 'area' }), data)
    expect(flat.querySelectorAll('polygon')).toHaveLength(2)
    cleanup()
    const stacked = view(spec({ type: 'area', stacked: true }), data)
    const polys = [...stacked.querySelectorAll('polygon')].map((p) => p.getAttribute('points')!)
    // The second series' base is the first series' top at category a.
    const firstTop = polys[0].split(' ')[0]
    expect(polys[1].split(' ').at(-1)).toBe(firstTop)
  })

  test('scatter charts place points by numeric x labels and start the axis at the data', () => {
    const data: ChartData = {
      labels: ['10', '20', '1,000', ''],
      series: [{ name: 's', values: [50, 60, 70, null] }],
    }
    const el = view(spec({ type: 'scatter', stacked: true }), data)
    const pts = [...el.querySelectorAll<SVGCircleElement>('.sp-chart-marks circle')]
    expect(pts).toHaveLength(3)
    expect(texts(el, '.sp-chart-marks circle title')).toEqual([
      's (10, 50)',
      's (20, 60)',
      's (1,000, 70)',
    ])
    const cx = pts.map((p) => Number(p.getAttribute('cx')))
    expect(cx[2]).toBeGreaterThan(cx[1])
    expect(cx[1]).toBeGreaterThan(cx[0])
    expect(texts(el, '.sp-chart-axis > text')).toContain('1000')
  })

  test('pie charts: slices with titles, a full circle, and an empty message', () => {
    const pie = spec({ type: 'pie', legend: 'right' })
    const el = view(pie, {
      labels: ['a', 'b', 'c', 'd'],
      series: [{ name: 's', values: [3, 1, -2, null] }],
    })
    const slices = el.querySelectorAll('path.sp-chart-slice')
    expect(slices).toHaveLength(2)
    expect(texts(el, 'path.sp-chart-slice title')).toEqual(['a: 3 (75%)', 'b: 1 (25%)'])
    // The large slice uses the large-arc flag.
    expect(slices[0].getAttribute('d')).toMatch(/ 0 1 1 /)
    expect(slices[1].getAttribute('d')).toMatch(/ 0 0 1 /)
    expect(texts(el, '.sp-chart-legend text')).toEqual(['a', 'b', 'c', 'd'])
    cleanup()
    const one = view(pie, { labels: ['a', 'b'], series: [{ name: 's', values: [0, 5] }] })
    expect(one.querySelectorAll('.sp-chart-marks, path')).toHaveLength(0)
    expect(one.querySelectorAll('circle')).toHaveLength(1)
    cleanup()
    const none = view(pie, { labels: [], series: [] }, 10, 10)
    expect(none.querySelector('.sp-chart-empty')!.textContent).toBe('No positive values to chart')
    expect(none.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 80 60')
  })
})

describe('ChartTable', () => {
  test('is visually hidden on request and names itself after the type', () => {
    const el = renderNode(
      <ChartTable
        spec={spec({ type: 'area' })}
        data={{ labels: ['a'], series: [{ name: 's', values: [1.5] }] }}
        visible={false}
      />,
    ).el
    expect(el.querySelector('table')!.className).toBe('sp-chart-table sp-sr')
    expect(el.querySelector('caption')!.textContent).toBe('Area chart data')
    expect(el.querySelector('td')!.textContent).toBe('1.5')
  })
})

describe('anchorAt', () => {
  const tab = budgetFile().tabs[0]
  const geometry = { rowTop: (r: number) => r * 20, colLeft: (c: number) => c * 50, zoom: 2 }
  test('finds the cell under a point and the logical offset within it', () => {
    expect(anchorAt(tab, geometry, 130, 45)).toEqual({
      row: tab.rows[2],
      col: tab.cols[2],
      dx: 15,
      dy: 3,
    })
  })
  test('clamps negative positions and points past the end, and treats zoom 0 as 1', () => {
    expect(anchorAt(tab, { ...geometry, zoom: 0 }, -10, -10)).toEqual({
      row: tab.rows[0],
      col: tab.cols[0],
      dx: 0,
      dy: 0,
    })
    const far = anchorAt(tab, geometry, 10_000, 10_000)
    expect(far.row).toBe(tab.rows.at(-1))
    expect(far.col).toBe(tab.cols.at(-1))
  })
})

describe('ChartObject', () => {
  function fileWithChart(patch: Partial<ChartSpec> = {}): SheetFile {
    const file = budgetFile()
    const tab = file.tabs[0]
    tab.charts = [
      {
        ...newChartSpec(tab, { r0: 0, c0: 0, r1: 3, c1: 1 }),
        id: 'ch1',
        title: 'Spend',
        position: { row: tab.rows[1], col: tab.cols[1], dx: 10, dy: 5, w: 300, h: 200 },
        ...patch,
      },
    ]
    return file
  }
  const mount = (file = fileWithChart(), patch = {}, opts: { applyResult?: boolean } = {}) =>
    mountPanel(() => <ChartObject spec={file.tabs[0].charts[0]} />, file, patch, opts)
  const fig = (el: HTMLElement) => el.querySelector<HTMLElement>('figure')!
  const pointer = (target: Element, type: string, x: number, y: number, btn = 0) =>
    act(() => {
      target.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, button: btn, clientX: x, clientY: y }),
      )
    })
  const chartOf = (h: { file: () => SheetFile }) => h.file().tabs[0].charts[0]

  test('is positioned from its anchor and zoom, and labelled for keyboard use', () => {
    const h = mount(fileWithChart(), {
      geometry: { ...mountPanel(() => null, budgetFile()).ctx().geometry, zoom: 2 },
    })
    const f = fig(h.el)
    expect(f.style.left).toBe('120px')
    expect(f.style.top).toBe('34px')
    expect(f.style.width).toBe('600px')
    expect(f.style.height).toBe('400px')
    expect(f.getAttribute('aria-label')).toBe('Spend. Drag to move, Delete to remove, Enter to edit.')
    expect(f.dataset.selected).toBeUndefined()
    expect(f.querySelector('svg title')!.textContent).toBe('Spend')
    expect(f.querySelector('table.sp-sr')).toBeTruthy()
  })

  test('a missing anchor falls back to the top-left cell', () => {
    const h = mount(
      fileWithChart({ position: { row: 'gone', col: 'gone', dx: 0, dy: 0, w: 10, h: 10 } }),
    )
    expect(fig(h.el).style.left).toBe('0px')
    // Minimum size is 40px.
    expect(fig(h.el).style.width).toBe('40px')
  })

  test('dragging moves the chart to the cell under the drop point', () => {
    const h = mount()
    const f = fig(h.el)
    pointer(f, 'pointerdown', 0, 0, 2)
    expect(h.ctx().setChart).not.toHaveBeenCalled()
    pointer(f, 'pointerdown', 100, 100)
    expect(h.ctx().setChart).toHaveBeenCalledWith('ch1')
    expect(capture).toHaveBeenCalledTimes(1)
    pointer(f, 'pointermove', 300, 148)
    expect(fig(h.el).style.left).toBe('310px')
    expect(fig(h.el).style.top).toBe('77px')
    pointer(f, 'pointerup', 300, 148)
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Move chart')
    expect(chartOf(h).position).toMatchObject({
      row: h.file().tabs[0].rows[3],
      col: h.file().tabs[0].cols[3],
      dx: 10,
      dy: 5,
      w: 300,
      h: 200,
    })
  })

  test('a click without movement, a stray move or a cancelled drag applies nothing', () => {
    const h = mount()
    const f = fig(h.el)
    pointer(f, 'pointermove', 5, 5)
    pointer(f, 'pointerup', 5, 5)
    pointer(f, 'pointerdown', 100, 100)
    pointer(f, 'pointermove', 101, 101)
    pointer(f, 'pointerup', 101, 101)
    pointer(f, 'pointerdown', 100, 100)
    pointer(f, 'pointermove', 200, 200)
    act(() => void f.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true })))
    expect(fig(h.el).style.left).toBe('110px')
    pointer(f, 'pointerup', 200, 200)
    expect(h.apply).not.toHaveBeenCalled()
  })

  test('the corner handle resizes a selected chart, clamped to the minimum', () => {
    const h = mount(fileWithChart(), { chart: 'ch1' })
    expect(fig(h.el).dataset.selected).toBe('true')
    const handle = h.el.querySelector('.sp-chart-handle')!
    pointer(handle, 'pointerdown', 0, 0)
    pointer(handle, 'pointermove', 50, -20)
    expect(fig(h.el).style.width).toBe('350px')
    expect(fig(h.el).style.left).toBe('110px')
    pointer(handle, 'pointerup', 50, -20)
    expect(h.apply).toHaveBeenLastCalledWith(expect.any(Array), 'Resize chart')
    expect(chartOf(h).position).toMatchObject({ w: 350, h: 180 })
    const again = h.el.querySelector('.sp-chart-handle')!
    pointer(again, 'pointerdown', 0, 0)
    pointer(again, 'pointermove', -1000, -1000)
    pointer(again, 'pointerup', -1000, -1000)
    expect(chartOf(h).position).toMatchObject({ w: 40, h: 40 })
  })

  test('keyboard: Delete removes, Escape deselects, Enter opens the editor', () => {
    const h = mount()
    const f = fig(h.el)
    keyDown(f, 'Enter')
    expect(h.ctx().openPanel).toHaveBeenCalledWith('sheet-chart')
    keyDown(f, 'Escape')
    expect(h.ctx().setChart).toHaveBeenLastCalledWith(null)
    // Keys from inner controls are ignored.
    keyDown(button(h.el, 'Show data table'), 'Delete')
    expect(h.apply).not.toHaveBeenCalled()
    keyDown(f, 'x')
    keyDown(f, 'Backspace')
    expect(h.apply).toHaveBeenCalledWith(
      [{ t: 'del', p: ['tabs', 't0', 'charts'], id: 'ch1' }],
      'Delete chart',
    )
    expect(h.file().tabs[0].charts).toEqual([])
  })

  test('a blocked delete keeps the chart selected', () => {
    const h = mount(fileWithChart(), {}, { applyResult: false })
    keyDown(fig(h.el), 'Delete')
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.ctx().setChart).not.toHaveBeenCalled()
  })

  test('double-click and focus select the chart', () => {
    const h = mount()
    act(() => void fig(h.el).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(h.ctx().setChart).toHaveBeenCalledWith('ch1')
    expect(h.ctx().openPanel).toHaveBeenCalledWith('sheet-chart')
    act(() => fig(h.el).focus())
    expect(h.ctx().setChart).toHaveBeenCalledTimes(2)
  })

  test('the data table toggle swaps views without starting a drag', () => {
    const h = mount()
    const toggleBtn = button(h.el, 'Show data table')
    pointer(toggleBtn, 'pointerdown', 0, 0)
    expect(h.ctx().setChart).not.toHaveBeenCalled()
    click(toggleBtn)
    expect(h.el.querySelector('svg')).toBeNull()
    expect(h.el.querySelector('.sp-chart-scroll table')).toBeTruthy()
    click(button(h.el, 'Show chart'))
    expect(h.el.querySelector('svg')).toBeTruthy()
  })

  test('viewers can select but not move, resize or delete', () => {
    const h = mount(fileWithChart(), { readOnly: true, chart: 'ch1' })
    const f = fig(h.el)
    expect(f.getAttribute('aria-label')).toBe('Spend')
    expect(h.el.querySelector('.sp-chart-handle')).toBeNull()
    pointer(f, 'pointerdown', 0, 0)
    expect(h.ctx().setChart).toHaveBeenCalledWith('ch1')
    expect(capture).not.toHaveBeenCalled()
    pointer(f, 'pointermove', 200, 200)
    pointer(f, 'pointerup', 200, 200)
    keyDown(f, 'Delete')
    expect(h.apply).not.toHaveBeenCalled()
  })

  test('shows why the chart is unavailable when its data cannot be read', () => {
    const file = fileWithChart({ title: '' })
    const engine = createEngine(file)
    engine.valueAt = () => {
      throw new Error('engine down')
    }
    const h = mount(file, { engine })
    expect(h.el.querySelector('.sp-chart-error')!.textContent).toBe('Chart unavailable: engine down')
    expect(fig(h.el).getAttribute('aria-label')).toMatch(/^Column chart\./)
    cleanup()
    const silent = createEngine(file)
    silent.valueAt = () => {
      throw new Error('')
    }
    const h2 = mount(file, { engine: silent })
    expect(h2.el.querySelector('.sp-chart-error')!.textContent).toBe(
      'Chart unavailable: Chart data unavailable',
    )
  })
})
