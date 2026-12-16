// SVG outlines for shape kinds and a small chart renderer. Both produce markup strings so the stage,
// thumbnails, audience and SVG/PNG export draw exactly the same thing.
import type { SlideObject } from '../model/v2'
import { shapeKinds } from '../model/v2'

export type ShapeKind = (typeof shapeKinds)[number]
export { shapeKinds }

export const shapeLabels: Record<ShapeKind, string> = {
  rect: 'Rectangle',
  roundRect: 'Rounded rectangle',
  ellipse: 'Oval',
  triangle: 'Triangle',
  diamond: 'Diamond',
  pentagon: 'Pentagon',
  hexagon: 'Hexagon',
  star: 'Star',
  arrowRight: 'Right arrow',
  arrowLeft: 'Left arrow',
  callout: 'Callout',
}

const n = (v: number) => String(Math.round(v * 100) / 100)

function poly(points: [number, number][]) {
  return 'M' + points.map(([x, y]) => n(x) + ' ' + n(y)).join(' L') + ' Z'
}

function rounded(w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2))
  if (!r)
    return poly([
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ])
  return [
    `M${n(r)} 0`,
    `H${n(w - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(w)} ${n(r)}`,
    `V${n(h - r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(w - r)} ${n(h)}`,
    `H${n(r)}`,
    `A${n(r)} ${n(r)} 0 0 1 0 ${n(h - r)}`,
    `V${n(r)}`,
    `A${n(r)} ${n(r)} 0 0 1 ${n(r)} 0`,
    'Z',
  ].join(' ')
}

function regular(sides: number, w: number, h: number, rotate = -90) {
  const pts: [number, number][] = []
  for (let i = 0; i < sides; i++) {
    const a = ((rotate + (360 / sides) * i) * Math.PI) / 180
    pts.push([w / 2 + (Math.cos(a) * w) / 2, h / 2 + (Math.sin(a) * h) / 2])
  }
  return poly(pts)
}

/** Path data for a shape filling a w×h box. */
export function shapePath(kind: ShapeKind | undefined, w: number, h: number, radius?: number): string {
  switch (kind) {
    case 'roundRect':
      return rounded(w, h, radius ?? Math.min(w, h) * 0.16)
    case 'ellipse':
      return `M0 ${n(h / 2)} A${n(w / 2)} ${n(h / 2)} 0 1 1 ${n(w)} ${n(h / 2)} A${n(w / 2)} ${n(h / 2)} 0 1 1 0 ${n(h / 2)} Z`
    case 'triangle':
      return poly([
        [w / 2, 0],
        [w, h],
        [0, h],
      ])
    case 'diamond':
      return poly([
        [w / 2, 0],
        [w, h / 2],
        [w / 2, h],
        [0, h / 2],
      ])
    case 'pentagon':
      return regular(5, w, h)
    case 'hexagon':
      return poly([
        [w * 0.25, 0],
        [w * 0.75, 0],
        [w, h / 2],
        [w * 0.75, h],
        [w * 0.25, h],
        [0, h / 2],
      ])
    case 'star': {
      const pts: [number, number][] = []
      for (let i = 0; i < 10; i++) {
        const a = ((-90 + 36 * i) * Math.PI) / 180
        const r = i % 2 ? 0.4 : 1
        pts.push([w / 2 + (Math.cos(a) * w * r) / 2, h / 2 + (Math.sin(a) * h * r) / 2])
      }
      return poly(pts)
    }
    case 'arrowRight': {
      const head = Math.min(w * 0.45, h)
      return poly([
        [0, h * 0.25],
        [w - head, h * 0.25],
        [w - head, 0],
        [w, h / 2],
        [w - head, h],
        [w - head, h * 0.75],
        [0, h * 0.75],
      ])
    }
    case 'arrowLeft': {
      const head = Math.min(w * 0.45, h)
      return poly([
        [w, h * 0.25],
        [head, h * 0.25],
        [head, 0],
        [0, h / 2],
        [head, h],
        [head, h * 0.75],
        [w, h * 0.75],
      ])
    }
    case 'callout':
      return poly([
        [0, 0],
        [w, 0],
        [w, h * 0.75],
        [w * 0.42, h * 0.75],
        [w * 0.2, h],
        [w * 0.26, h * 0.75],
        [0, h * 0.75],
      ])
    default:
      return rounded(w, h, radius ?? 0)
  }
}

/* ───────────────────────── Charts ───────────────────────── */

export const escapeXml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  )

export type ChartData = NonNullable<SlideObject['chart']>
export type ChartStyle = { font: string; color: string; muted: string; palette: string[] }

function niceMax(v: number) {
  if (v <= 0) return 1
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p
  return 10 * p
}

const fmt = (v: number) =>
  Math.abs(v) >= 1e6
    ? n(v / 1e6) + 'M'
    : Math.abs(v) >= 1e3
      ? n(v / 1e3) + 'k'
      : String(Math.round(v * 100) / 100)

/** A complete SVG document string for a chart snapshot sized w×h (logical px). */
export function chartSvg(chart: ChartData, w: number, h: number, style: ChartStyle): string {
  const fs = Math.max(12, Math.min(28, h / 22))
  const parts: string[] = []
  const color = (i: number) => chart.series[i]?.color ?? style.palette[i % style.palette.length]
  let top = fs * 0.6
  if (chart.title) {
    parts.push(
      `<text x="${n(w / 2)}" y="${n(fs * 1.4)}" text-anchor="middle" font-size="${n(fs * 1.15)}" font-weight="600" fill="${style.color}">${escapeXml(chart.title)}</text>`,
    )
    top = fs * 2.4
  }
  const legend = chart.series.length > 1 || chart.type === 'pie'
  const bottom = h - fs * (legend ? 3.4 : 1.8)
  const names = chart.type === 'pie' ? chart.labels : chart.series.map((s) => s.name)
  if (legend) {
    let x = fs,
      y = h - fs * 0.8
    names.forEach((name, i) => {
      const c = chart.type === 'pie' ? style.palette[i % style.palette.length] : color(i)
      parts.push(
        `<rect x="${n(x)}" y="${n(y - fs * 0.75)}" width="${n(fs * 0.8)}" height="${n(fs * 0.8)}" rx="2" fill="${c}"/>`,
        `<text x="${n(x + fs * 1.1)}" y="${n(y)}" font-size="${n(fs * 0.85)}" fill="${style.muted}">${escapeXml(name)}</text>`,
      )
      x += fs * 2 + name.length * fs * 0.5
    })
  }
  if (chart.type === 'pie') {
    const values = (chart.series[0]?.values ?? []).map((v) => Math.max(0, v ?? 0))
    const total = values.reduce((a, b) => a + b, 0) || 1
    const r = Math.max(4, Math.min(w, bottom - top) / 2 - fs * 0.5)
    const cx = w / 2,
      cy = (top + bottom) / 2
    let a = -Math.PI / 2
    values.forEach((v, i) => {
      const da = (v / total) * Math.PI * 2
      if (!da) return
      const c = style.palette[i % style.palette.length]
      if (da >= Math.PI * 2 - 1e-9)
        parts.push(`<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" fill="${c}"/>`)
      else {
        const x1 = cx + r * Math.cos(a),
          y1 = cy + r * Math.sin(a)
        const x2 = cx + r * Math.cos(a + da),
          y2 = cy + r * Math.sin(a + da)
        parts.push(
          `<path d="M${n(cx)} ${n(cy)} L${n(x1)} ${n(y1)} A${n(r)} ${n(r)} 0 ${da > Math.PI ? 1 : 0} 1 ${n(x2)} ${n(y2)} Z" fill="${c}" stroke="#ffffff" stroke-width="2"/>`,
        )
      }
      a += da
    })
  } else {
    const all = chart.series.flatMap((s) =>
      s.values.filter((v): v is number => v !== null && Number.isFinite(v)),
    )
    const max = niceMax(Math.max(0, ...all)),
      min = Math.min(0, ...all)
    const left = fs * 3.2,
      right = w - fs
    const horizontal = chart.type === 'bar'
    const count = Math.max(1, chart.labels.length, ...chart.series.map((s) => s.values.length))
    const span = max - min || 1
    const vy = (v: number) => bottom - ((v - min) / span) * (bottom - top)
    const vx = (v: number) => left + ((v - min) / span) * (right - left)
    for (let i = 0; i <= 4; i++) {
      const v = min + (span * i) / 4
      if (horizontal) {
        const x = vx(v)
        parts.push(
          `<line x1="${n(x)}" y1="${n(top)}" x2="${n(x)}" y2="${n(bottom)}" stroke="${style.muted}" stroke-opacity="0.25"/>`,
          `<text x="${n(x)}" y="${n(bottom + fs * 1.2)}" text-anchor="middle" font-size="${n(fs * 0.8)}" fill="${style.muted}">${fmt(v)}</text>`,
        )
      } else {
        const y = vy(v)
        parts.push(
          `<line x1="${n(left)}" y1="${n(y)}" x2="${n(right)}" y2="${n(y)}" stroke="${style.muted}" stroke-opacity="0.25"/>`,
          `<text x="${n(left - fs * 0.4)}" y="${n(y + fs * 0.3)}" text-anchor="end" font-size="${n(fs * 0.8)}" fill="${style.muted}">${fmt(v)}</text>`,
        )
      }
    }
    if (horizontal) {
      const band = (bottom - top) / count
      const bw = (band * 0.7) / Math.max(1, chart.series.length)
      chart.series.forEach((s, si) =>
        s.values.forEach((v, i) => {
          if (v === null || !Number.isFinite(v)) return
          const y = top + band * i + band * 0.15 + bw * si
          const x0 = vx(Math.max(min, 0)),
            x1 = vx(v)
          parts.push(
            `<rect x="${n(Math.min(x0, x1))}" y="${n(y)}" width="${n(Math.abs(x1 - x0))}" height="${n(bw)}" fill="${color(si)}"/>`,
          )
        }),
      )
      chart.labels.forEach((l, i) =>
        parts.push(
          `<text x="${n(left - fs * 0.4)}" y="${n(top + band * (i + 0.5) + fs * 0.3)}" text-anchor="end" font-size="${n(fs * 0.8)}" fill="${style.muted}">${escapeXml(l)}</text>`,
        ),
      )
    } else {
      const band = (right - left) / count
      const cx = (i: number) => left + band * (i + 0.5)
      if (chart.type === 'column') {
        const bw = (band * 0.7) / Math.max(1, chart.series.length)
        chart.series.forEach((s, si) =>
          s.values.forEach((v, i) => {
            if (v === null || !Number.isFinite(v)) return
            const x = left + band * i + band * 0.15 + bw * si
            const y0 = vy(Math.max(min, 0)),
              y1 = vy(v)
            parts.push(
              `<rect x="${n(x)}" y="${n(Math.min(y0, y1))}" width="${n(bw)}" height="${n(Math.abs(y1 - y0))}" fill="${color(si)}"/>`,
            )
          }),
        )
      } else
        chart.series.forEach((s, si) => {
          const pts = s.values
            .map((v, i) => (v === null || !Number.isFinite(v) ? null : ([cx(i), vy(v)] as const)))
            .filter((p): p is readonly [number, number] => !!p)
          if (!pts.length) return
          const d = 'M' + pts.map(([x, y]) => n(x) + ' ' + n(y)).join(' L')
          if (chart.type === 'area')
            parts.push(
              `<path d="${d} L${n(pts[pts.length - 1][0])} ${n(vy(Math.max(min, 0)))} L${n(pts[0][0])} ${n(vy(Math.max(min, 0)))} Z" fill="${color(si)}" fill-opacity="0.3"/>`,
            )
          if (chart.type !== 'scatter')
            parts.push(
              `<path d="${d}" fill="none" stroke="${color(si)}" stroke-width="${n(fs * 0.18)}"/>`,
            )
          for (const [x, y] of pts)
            parts.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(fs * 0.25)}" fill="${color(si)}"/>`)
        })
      chart.labels.forEach((l, i) =>
        parts.push(
          `<text x="${n(cx(i))}" y="${n(bottom + fs * 1.2)}" text-anchor="middle" font-size="${n(fs * 0.8)}" fill="${style.muted}">${escapeXml(l)}</text>`,
        ),
      )
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(w)} ${n(h)}" width="${n(w)}" height="${n(h)}" font-family="${escapeXml(style.font)}">${parts.join('')}</svg>`
}
