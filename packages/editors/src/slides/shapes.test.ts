// Shape outlines and the chart snapshot renderer: exact path data for each kind, and chart SVG
// structure (legends, axes, bars, lines, areas, scatter points, pie slices, escaping).
import { describe, expect, test } from 'vitest'
import { chartSvg, escapeXml, shapeKinds, shapeLabels, shapePath, type ChartData } from './shapes'

/** Numbers that appear in path data, in order. */
const nums = (d: string) => (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
const points = (d: string) => {
  const v = nums(d)
  const out: [number, number][] = []
  for (let i = 0; i < v.length; i += 2) out.push([v[i], v[i + 1]])
  return out
}

describe('shapePath', () => {
  test('every kind has a label and a closed outline', () => {
    for (const k of shapeKinds) {
      expect(shapeLabels[k]).toBeTruthy()
      expect(shapePath(k, 100, 50)).toMatch(/^M.* Z$/)
    }
  })

  test('rectangles: plain, rounded with explicit/default/clamped radius', () => {
    expect(shapePath('rect', 100, 50)).toBe('M0 0 L100 0 L100 50 L0 50 Z')
    expect(shapePath(undefined, 10, 20)).toBe('M0 0 L10 0 L10 20 L0 20 Z')
    // A radius on a plain rect rounds it too.
    expect(shapePath('rect', 100, 50, 10)).toMatch(/^M10 0 H90 A10 10 0 0 1 100 10 V40/)
    // Default round-rect radius is 16% of the short side.
    expect(shapePath('roundRect', 100, 50)).toMatch(/^M8 0 H92 A8 8 /)
    // The radius is clamped to half the short side, and a zero radius is square.
    expect(shapePath('roundRect', 100, 50, 999)).toMatch(/^M25 0 H75 A25 25 /)
    expect(shapePath('roundRect', 100, 50, 0)).toBe('M0 0 L100 0 L100 50 L0 50 Z')
    expect(shapePath('roundRect', 100, 50, -5)).toBe('M0 0 L100 0 L100 50 L0 50 Z')
    // Fractions round to two decimals.
    expect(shapePath('rect', 10.555, 1 / 3)).toBe('M0 0 L10.56 0 L10.56 0.33 L0 0.33 Z')
  })

  test('ellipse is two arcs through the middle', () => {
    expect(shapePath('ellipse', 100, 50)).toBe('M0 25 A50 25 0 1 1 100 25 A50 25 0 1 1 0 25 Z')
  })

  test('polygons have the expected vertices', () => {
    expect(points(shapePath('triangle', 100, 50))).toEqual([
      [50, 0],
      [100, 50],
      [0, 50],
    ])
    expect(points(shapePath('diamond', 100, 50))).toEqual([
      [50, 0],
      [100, 25],
      [50, 50],
      [0, 25],
    ])
    expect(points(shapePath('hexagon', 100, 50))).toEqual([
      [25, 0],
      [75, 0],
      [100, 25],
      [75, 50],
      [25, 50],
      [0, 25],
    ])
    expect(points(shapePath('callout', 100, 100))).toEqual([
      [0, 0],
      [100, 0],
      [100, 75],
      [42, 75],
      [20, 100],
      [26, 75],
      [0, 75],
    ])
  })

  test('pentagon and star start at the top and stay inside the box', () => {
    const pent = points(shapePath('pentagon', 100, 100))
    expect(pent).toHaveLength(5)
    expect(pent[0]).toEqual([50, 0])
    const star = points(shapePath('star', 100, 100))
    expect(star).toHaveLength(10)
    expect(star[0]).toEqual([50, 0])
    // Inner points are at 40% of the outer radius.
    const [ix, iy] = star[1]
    expect(Math.hypot(ix - 50, iy - 50)).toBeCloseTo(20, 1)
    for (const [x, y] of [...pent, ...star]) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(100)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(100)
    }
  })

  test('arrows: head is 45% of the width, capped by the height; left mirrors right', () => {
    const right = points(shapePath('arrowRight', 100, 50))
    expect(right).toEqual([
      [0, 12.5],
      [55, 12.5],
      [55, 0],
      [100, 25],
      [55, 50],
      [55, 37.5],
      [0, 37.5],
    ])
    // A flat, wide arrow: the head is limited to the height.
    expect(points(shapePath('arrowRight', 400, 20))[1]).toEqual([380, 5])
    const left = points(shapePath('arrowLeft', 100, 50))
    expect(left.map(([x, y]) => [100 - x, y])).toEqual(right)
    expect(points(shapePath('arrowLeft', 400, 20))[1]).toEqual([20, 5])
  })
})

describe('escapeXml', () => {
  test('escapes the five XML specials', () => {
    expect(escapeXml(`<a href="x">&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;')
    expect(escapeXml('plain')).toBe('plain')
  })
})

describe('chartSvg', () => {
  const style = {
    font: 'Inter "UI"',
    color: '#111111',
    muted: '#777777',
    palette: ['#a00', '#0a0', '#00a'],
  }
  const chart = (over: Partial<ChartData>): ChartData => ({
    type: 'column',
    title: '',
    labels: ['Q1', 'Q2', 'Q3'],
    series: [{ name: 'Revenue', values: [10, 20, 30] }],
    ...over,
  })
  const count = (svg: string, tag: string) => (svg.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length
  const attrs = (svg: string, tag: string, attr: string) =>
    [...svg.matchAll(new RegExp(`<${tag} [^>]*?${attr}="([^"]*)"`, 'g'))].map((m) => m[1])

  test('wraps output in a sized svg with the escaped font family', () => {
    const svg = chartSvg(chart({}), 440, 220, style)
    expect(svg).toMatch(
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 440 220" width="440" height="220"/,
    )
    expect(svg).toContain('font-family="Inter &quot;UI&quot;"')
    expect(svg.endsWith('</svg>')).toBe(true)
  })

  test('column chart: title, five gridlines, one bar per value, category labels, no legend for one series', () => {
    const svg = chartSvg(chart({ title: 'Sales <2026>' }), 440, 220, style)
    expect(svg).toContain('>Sales &lt;2026&gt;</text>')
    expect(count(svg, 'line')).toBe(5)
    const fills = attrs(svg, 'rect', 'fill')
    expect(fills).toEqual(['#a00', '#a00', '#a00'])
    // Bars grow with their values and share a baseline.
    const heights = attrs(svg, 'rect', 'height').map(Number)
    expect(heights[0]).toBeLessThan(heights[1])
    expect(heights[1]).toBeLessThan(heights[2])
    for (const l of ['Q1', 'Q2', 'Q3']) expect(svg).toContain(`>${l}</text>`)
    // Axis max rounds up to a nice number (30 → 50 with steps of 12.5).
    expect(svg).toContain('>50</text>')
    expect(svg).toContain('>12.5</text>')
  })

  test('two series get a legend using explicit series colors, then the palette', () => {
    const svg = chartSvg(
      chart({
        series: [
          { name: 'A', values: [1, 2, 3], color: '#123456' },
          { name: 'B & C', values: [3, null, 1] },
        ],
      }),
      400,
      300,
      style,
    )
    expect(svg).toContain('>A</text>')
    expect(svg).toContain('>B &amp; C</text>')
    const fills = attrs(svg, 'rect', 'fill')
    // Two legend swatches then five bars (the null value is skipped).
    expect(fills).toEqual(['#123456', '#0a0', '#123456', '#123456', '#123456', '#0a0', '#0a0'])
  })

  test('negative values extend the axis below zero; bars hang from the zero line', () => {
    const svg = chartSvg(
      chart({ series: [{ name: 'Net', values: [-5, 10] }], labels: ['a', 'b'] }),
      400,
      300,
      style,
    )
    expect(svg).toContain('>-5</text>')
    const ys = attrs(svg, 'rect', 'y').map(Number)
    const hs = attrs(svg, 'rect', 'height').map(Number)
    // The negative bar starts where the positive bar ends (the zero line).
    expect(ys[0]).toBeCloseTo(ys[1] + hs[1], 1)
  })

  test('large values are abbreviated as k and M', () => {
    expect(chartSvg(chart({ series: [{ name: 's', values: [4500] }] }), 400, 300, style)).toContain(
      '>5k</text>',
    )
    expect(chartSvg(chart({ series: [{ name: 's', values: [2_000_000] }] }), 400, 300, style)).toContain(
      '>2M</text>',
    )
  })

  test('all-zero or empty data still draws an axis from 0 to 1', () => {
    const svg = chartSvg(chart({ labels: [], series: [{ name: 's', values: [0, 0] }] }), 400, 300, style)
    expect(svg).toContain('>1</text>')
    expect(svg).toContain('>0</text>')
    const empty = chartSvg(chart({ labels: [], series: [] }), 400, 300, style)
    expect(count(empty, 'line')).toBe(5)
    expect(count(empty, 'rect')).toBe(0)
  })

  test('a max above the last nice step rounds to the next power of ten', () => {
    // 10^k * 10 is the last candidate; 9.9 → 10.
    expect(chartSvg(chart({ series: [{ name: 's', values: [9.9] }] }), 400, 300, style)).toContain(
      '>10</text>',
    )
    expect(chartSvg(chart({ series: [{ name: 's', values: [2.2] }] }), 400, 300, style)).toContain(
      '>2.5</text>',
    )
  })

  test('bar chart is horizontal: vertical gridlines and one rect per value, labels on the left', () => {
    const svg = chartSvg(
      chart({
        type: 'bar',
        series: [{ name: 's', values: [5, null, Number.NaN, 10] }],
        labels: ['x', 'y'],
      }),
      400,
      300,
      style,
    )
    const lines = [...svg.matchAll(/<line x1="([^"]+)" y1="[^"]+" x2="([^"]+)"/g)]
    expect(lines).toHaveLength(5)
    for (const m of lines) expect(m[1]).toBe(m[2])
    expect(count(svg, 'rect')).toBe(2)
    const widths = attrs(svg, 'rect', 'width').map(Number)
    expect(widths[1]).toBeCloseTo(widths[0] * 2, 0)
    expect(svg).toMatch(/text-anchor="end"[^>]*>x<\/text>/)
  })

  test('line, area and scatter charts', () => {
    const series = [{ name: 's', values: [1, null, 3] }]
    const line = chartSvg(chart({ type: 'line', series }), 400, 300, style)
    expect(count(line, 'path')).toBe(1)
    expect(count(line, 'circle')).toBe(2)
    expect(attrs(line, 'path', 'fill')).toEqual(['none'])

    const area = chartSvg(chart({ type: 'area', series }), 400, 300, style)
    expect(count(area, 'path')).toBe(2)
    expect(area).toContain('fill-opacity="0.3"')

    const scatter = chartSvg(chart({ type: 'scatter', series }), 400, 300, style)
    expect(count(scatter, 'path')).toBe(0)
    expect(count(scatter, 'circle')).toBe(2)

    // A series with no plottable values draws nothing.
    const blank = chartSvg(
      chart({ type: 'line', series: [{ name: 's', values: [null] }] }),
      400,
      300,
      style,
    )
    expect(count(blank, 'path') + count(blank, 'circle')).toBe(0)
  })

  test('pie: one slice per positive value with palette colors and a legend of labels', () => {
    const svg = chartSvg(
      chart({
        type: 'pie',
        labels: ['a', 'b', 'c', 'd'],
        series: [{ name: 's', values: [1, 3, 0, -2] }],
      }),
      400,
      300,
      style,
    )
    // Legend: four swatches, label names.
    expect(count(svg, 'rect')).toBe(4)
    for (const l of ['a', 'b', 'c', 'd']) expect(svg).toContain(`>${l}</text>`)
    const slices = attrs(svg, 'path', 'fill')
    expect(slices).toEqual(['#a00', '#0a0'])
    // The 75% slice uses the large-arc flag; the 25% slice doesn't.
    const ds = attrs(svg, 'path', 'd')
    expect(ds[0]).toMatch(/ 0 0 1 /)
    expect(ds[1]).toMatch(/ 0 1 1 /)
  })

  test('pie: a single full value is a circle; no series draws only the legend', () => {
    const full = chartSvg(
      chart({ type: 'pie', labels: ['all'], series: [{ name: 's', values: [5] }] }),
      400,
      300,
      style,
    )
    expect(count(full, 'circle')).toBe(1)
    expect(count(full, 'path')).toBe(0)
    const none = chartSvg(chart({ type: 'pie', labels: ['x'], series: [] }), 400, 300, style)
    expect(count(none, 'circle') + count(none, 'path')).toBe(0)
    // Null values count as zero.
    const nul = chartSvg(
      chart({ type: 'pie', labels: ['x', 'y'], series: [{ name: 's', values: [null, 2] }] }),
      400,
      300,
      style,
    )
    expect(count(nul, 'circle')).toBe(1)
  })

  test('font size scales with height between 12 and 28', () => {
    const small = chartSvg(chart({ title: 'T' }), 100, 50, style)
    expect(small).toContain(`font-size="${Math.round(12 * 1.15 * 100) / 100}"`)
    const big = chartSvg(chart({ title: 'T' }), 2000, 2000, style)
    expect(big).toContain(`font-size="${Math.round(28 * 1.15 * 100) / 100}"`)
  })
})
