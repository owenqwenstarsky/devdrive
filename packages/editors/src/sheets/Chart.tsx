// Charts: an accessible SVG renderer, a data-table alternative and the floating chart object on the grid.
// A chart reads only its persisted source range (spec.source). Moving the grid selection never changes it.
import {
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type { ChartSpec, SheetTab } from '../model/v2'
import { axisIndex } from './addresses'
import { chartData, type ChartData } from './chartData'
import { PANELS, useSheet } from './context'
import { tabListOps } from './operations'
import { formatGeneral } from './calc/values'

/** Distinguishable on dark and light surfaces; the accent comes first. */
export const CHART_PALETTE = [
  '#ff8a3d',
  '#6ea8fe',
  '#5cc98b',
  '#f06c75',
  '#b48cf2',
  '#f5c26b',
  '#4fc3d9',
  '#e88ac6',
  '#a3b18a',
  '#c9a27e',
]
export const seriesColor = (spec: ChartSpec, i: number) =>
  spec.colors[i] ?? CHART_PALETTE[i % CHART_PALETTE.length]

const TYPE_NAMES: Record<ChartSpec['type'], string> = {
  line: 'Line chart',
  bar: 'Bar chart',
  column: 'Column chart',
  pie: 'Pie chart',
  scatter: 'Scatter chart',
  area: 'Area chart',
}

/** "Nice" axis ticks covering [min, max]. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  if (min === max) {
    if (min === 0) return [0, 1]
    min = Math.min(0, min)
    max = Math.max(0, max)
  }
  const span = max - min
  const raw = span / Math.max(1, count)
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag
  const lo = Math.floor(min / step) * step,
    hi = Math.ceil(max / step) * step
  const out: number[] = []
  for (let v = lo; v <= hi + step / 2 && out.length < 50; v += step) out.push(Number(v.toPrecision(12)))
  return out
}

const short = (n: number) => {
  const a = Math.abs(n)
  if (a >= 1e9) return formatGeneral(Number((n / 1e9).toPrecision(3))) + 'B'
  if (a >= 1e6) return formatGeneral(Number((n / 1e6).toPrecision(3))) + 'M'
  if (a >= 1e4) return formatGeneral(Number((n / 1e3).toPrecision(3))) + 'K'
  return formatGeneral(Number(n.toPrecision(6)))
}

function describe(spec: ChartSpec, data: ChartData) {
  const nums = data.series.flatMap((s) => s.values.filter((v): v is number => v !== null))
  const range = nums.length
    ? ' Values range from ' +
      formatGeneral(Math.min(...nums)) +
      ' to ' +
      formatGeneral(Math.max(...nums)) +
      '.'
    : ' No numeric values.'
  return (
    TYPE_NAMES[spec.type] +
    ' with ' +
    data.series.length +
    (data.series.length === 1 ? ' series' : ' series') +
    ' (' +
    data.series.map((s) => s.name).join(', ') +
    ') across ' +
    data.labels.length +
    (data.labels.length === 1 ? ' category.' : ' categories.') +
    range
  )
}

type Box = { x: number; y: number; w: number; h: number }

function Legend({
  spec,
  data,
  box,
  vertical,
}: {
  spec: ChartSpec
  data: ChartData
  box: Box
  vertical: boolean
}) {
  const items = spec.type === 'pie' ? data.labels : data.series.map((s) => s.name)
  let x = box.x,
    y = box.y
  return (
    <g className="sp-chart-legend" aria-hidden="true">
      {items.map((name, i) => {
        const label = name.length > 18 ? name.slice(0, 17) + '…' : name
        const width = 18 + label.length * 6.5
        if (!vertical && x + width > box.x + box.w && x > box.x) {
          x = box.x
          y += 16
        }
        const at = { x, y }
        if (vertical) y += 16
        else x += width + 10
        return (
          <g key={i} transform={`translate(${at.x},${at.y})`}>
            <rect width="10" height="10" y="-9" rx="2" fill={seriesColor(spec, i)} />
            <text x="14" fontSize="11">
              {label}
            </text>
          </g>
        )
      })}
    </g>
  )
}

/** Accessible SVG chart. */
export function ChartView({
  spec,
  data,
  width,
  height,
}: {
  spec: ChartSpec
  data: ChartData
  width: number
  height: number
}) {
  const id = useId()
  const titleId = id + 't',
    descId = id + 'd'
  const W = Math.max(80, width),
    H = Math.max(60, height)
  const top = spec.title ? 30 : 12
  const legendSpace = spec.legend === 'none' ? 0 : spec.legend === 'right' ? 110 : 22
  const plot: Box = {
    x: spec.type === 'pie' ? 12 : 50 + (spec.axisTitles?.y ? 16 : 0),
    y: top + (spec.legend === 'top' ? legendSpace : 0),
    w: 0,
    h: 0,
  }
  plot.w = W - plot.x - 14 - (spec.legend === 'right' ? legendSpace : 0)
  plot.h =
    H -
    plot.y -
    (spec.type === 'pie' ? 12 : 30 + (spec.axisTitles?.x ? 16 : 0)) -
    (spec.legend === 'bottom' ? legendSpace : 0)
  plot.w = Math.max(20, plot.w)
  plot.h = Math.max(20, plot.h)
  const legendBox: Box =
    spec.legend === 'right'
      ? { x: W - legendSpace + 4, y: plot.y + 12, w: legendSpace - 8, h: plot.h }
      : spec.legend === 'top'
        ? { x: plot.x, y: top + 12, w: plot.w, h: 16 }
        : { x: plot.x, y: H - 8, w: plot.w, h: 16 }

  return (
    <svg
      className="sp-chart-svg"
      role="img"
      aria-labelledby={titleId}
      aria-describedby={descId}
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
    >
      <title id={titleId}>{spec.title || TYPE_NAMES[spec.type]}</title>
      <desc id={descId}>{describe(spec, data)}</desc>
      {spec.title && (
        <text
          className="sp-chart-title"
          x={W / 2}
          y={20}
          textAnchor="middle"
          fontSize="13"
          fontWeight="600"
        >
          {spec.title}
        </text>
      )}
      {spec.type === 'pie' ? (
        <Pie spec={spec} data={data} box={plot} />
      ) : (
        <Cartesian spec={spec} data={data} box={plot} />
      )}
      {spec.axisTitles?.x && spec.type !== 'pie' && (
        <text
          className="sp-chart-axis-title"
          x={plot.x + plot.w / 2}
          y={plot.y + plot.h + 40}
          textAnchor="middle"
          fontSize="11"
        >
          {spec.axisTitles.x}
        </text>
      )}
      {spec.axisTitles?.y && spec.type !== 'pie' && (
        <text
          className="sp-chart-axis-title"
          transform={`translate(12,${plot.y + plot.h / 2}) rotate(-90)`}
          textAnchor="middle"
          fontSize="11"
        >
          {spec.axisTitles.y}
        </text>
      )}
      {spec.legend !== 'none' && (
        <Legend spec={spec} data={data} box={legendBox} vertical={spec.legend === 'right'} />
      )}
    </svg>
  )
}

function Pie({ spec, data, box }: { spec: ChartSpec; data: ChartData; box: Box }) {
  const values = (data.series[0]?.values ?? []).map((v) => (v !== null && v > 0 ? v : 0))
  const total = values.reduce((a, b) => a + b, 0)
  const cx = box.x + box.w / 2,
    cy = box.y + box.h / 2,
    rad = Math.max(10, Math.min(box.w, box.h) / 2 - 4)
  if (!total)
    return (
      <text x={cx} y={cy} textAnchor="middle" fontSize="12" className="sp-chart-empty">
        No positive values to chart
      </text>
    )
  let angle = -Math.PI / 2
  return (
    <g>
      {values.map((v, i) => {
        if (!v) return null
        const a0 = angle,
          a1 = angle + (v / total) * Math.PI * 2
        angle = a1
        const color = seriesColor(spec, i)
        if (v === total) return <circle key={i} cx={cx} cy={cy} r={rad} fill={color} />
        const large = a1 - a0 > Math.PI ? 1 : 0
        const p = (a: number) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`
        return (
          <path
            key={i}
            d={`M${cx},${cy} L${p(a0)} A${rad},${rad} 0 ${large} 1 ${p(a1)} Z`}
            fill={color}
            className="sp-chart-slice"
          >
            <title>
              {(data.labels[i] ?? '') +
                ': ' +
                formatGeneral(v) +
                ' (' +
                Math.round((v / total) * 100) +
                '%)'}
            </title>
          </path>
        )
      })}
    </g>
  )
}

function Cartesian({ spec, data, box }: { spec: ChartSpec; data: ChartData; box: Box }) {
  const n = data.labels.length
  const stacked = !!spec.stacked && spec.type !== 'scatter'
  const horizontal = spec.type === 'bar'
  // Value extent (stacked sums positive and negative parts separately).
  let lo = 0,
    hi = 0
  if (stacked) {
    for (let i = 0; i < n; i++) {
      let pos = 0,
        neg = 0
      for (const s of data.series) {
        const v = s.values[i]
        if (v === null || v === undefined) continue
        if (v >= 0) pos += v
        else neg += v
      }
      hi = Math.max(hi, pos)
      lo = Math.min(lo, neg)
    }
  } else
    for (const s of data.series)
      for (const v of s.values)
        if (v !== null) {
          hi = Math.max(hi, v)
          lo = Math.min(lo, v)
        }
  if (spec.type === 'scatter') {
    const nums = data.series.flatMap((s) => s.values.filter((v): v is number => v !== null))
    if (nums.length && Math.min(...nums) > 0) lo = Math.min(...nums)
  }
  const ticks = niceTicks(lo, hi)
  const vMin = ticks[0],
    vMax = ticks[ticks.length - 1]
  const span = vMax - vMin || 1
  // Scatter: x from numeric labels when possible.
  const xs = data.labels.map((l, i) => {
    const v = Number(String(l).replace(/,/g, ''))
    return spec.type === 'scatter' && l !== '' && Number.isFinite(v) ? v : i
  })
  const xTicks = spec.type === 'scatter' ? niceTicks(Math.min(...xs, 0), Math.max(...xs, 1)) : []
  const xMin = xTicks[0] ?? 0,
    xSpan = (xTicks[xTicks.length - 1] ?? 1) - xMin || 1

  const valuePos = (v: number) =>
    horizontal ? box.x + ((v - vMin) / span) * box.w : box.y + box.h - ((v - vMin) / span) * box.h
  const band = (horizontal ? box.h : box.w) / Math.max(1, n)
  const catCenter = (i: number) =>
    spec.type === 'scatter'
      ? box.x + ((xs[i] - xMin) / xSpan) * box.w
      : horizontal
        ? box.y + band * (i + 0.5)
        : box.x + band * (i + 0.5)
  const zero = valuePos(Math.max(vMin, Math.min(vMax, 0)))
  const labelEvery = Math.max(
    1,
    Math.ceil(n / Math.max(1, Math.floor((horizontal ? box.h : box.w) / 56))),
  )

  const grid = ticks.map((t) => {
    const p = valuePos(t)
    return horizontal ? (
      <g key={t}>
        <line x1={p} x2={p} y1={box.y} y2={box.y + box.h} className="sp-chart-grid" />
        <text x={p} y={box.y + box.h + 14} textAnchor="middle" fontSize="10">
          {short(t)}
        </text>
      </g>
    ) : (
      <g key={t}>
        <line x1={box.x} x2={box.x + box.w} y1={p} y2={p} className="sp-chart-grid" />
        <text x={box.x - 6} y={p + 3} textAnchor="end" fontSize="10">
          {short(t)}
        </text>
      </g>
    )
  })
  const categoryLabels =
    spec.type === 'scatter'
      ? xTicks.map((t) => (
          <text
            key={t}
            x={box.x + ((t - xMin) / xSpan) * box.w}
            y={box.y + box.h + 14}
            textAnchor="middle"
            fontSize="10"
          >
            {short(t)}
          </text>
        ))
      : data.labels.map((l, i) =>
          i % labelEvery ? null : horizontal ? (
            <text key={i} x={box.x - 6} y={catCenter(i) + 3} textAnchor="end" fontSize="10">
              {l.length > 10 ? l.slice(0, 9) + '…' : l}
            </text>
          ) : (
            <text key={i} x={catCenter(i)} y={box.y + box.h + 14} textAnchor="middle" fontSize="10">
              {l.length > 12 ? l.slice(0, 11) + '…' : l}
            </text>
          ),
        )

  const marks: ReactNode[] = []
  const posBase = new Array(n).fill(0),
    negBase = new Array(n).fill(0)
  if (spec.type === 'column' || spec.type === 'bar') {
    const groups = stacked ? 1 : Math.max(1, data.series.length)
    const inner = band * 0.8
    const bw = inner / groups
    data.series.forEach((s, si) => {
      s.values.forEach((v, i) => {
        if (v === null || v === undefined) return
        let from = 0,
          to = v
        if (stacked) {
          const base = v >= 0 ? posBase : negBase
          from = base[i]
          to = base[i] + v
          base[i] = to
        }
        const a = valuePos(from),
          b = valuePos(to)
        const offset = catCenter(i) - inner / 2 + (stacked ? 0 : si * bw)
        const title = <title>{s.name + ', ' + (data.labels[i] ?? '') + ': ' + formatGeneral(v)}</title>
        marks.push(
          horizontal ? (
            <rect
              key={si + ':' + i}
              x={Math.min(a, b)}
              y={offset}
              width={Math.abs(b - a)}
              height={Math.max(1, bw - 1)}
              fill={seriesColor(spec, si)}
            >
              {title}
            </rect>
          ) : (
            <rect
              key={si + ':' + i}
              x={offset}
              y={Math.min(a, b)}
              width={Math.max(1, bw - 1)}
              height={Math.abs(b - a)}
              fill={seriesColor(spec, si)}
            >
              {title}
            </rect>
          ),
        )
      })
    })
  } else {
    const cumulative = new Array(n).fill(0)
    data.series.forEach((s, si) => {
      const color = seriesColor(spec, si)
      const pts: ({ x: number; y: number; v: number; base: number } | null)[] = s.values.map((v, i) => {
        if (v === null || v === undefined) return null
        const base = stacked ? cumulative[i] : 0
        const total = base + v
        if (stacked) cumulative[i] = total
        return { x: catCenter(i), y: valuePos(total), v, base }
      })
      if (spec.type === 'scatter') {
        pts.forEach((p, i) =>
          p
            ? marks.push(
                <circle key={si + ':' + i} cx={p.x} cy={p.y} r="3.5" fill={color}>
                  <title>{s.name + ' (' + data.labels[i] + ', ' + formatGeneral(p.v) + ')'}</title>
                </circle>,
              )
            : null,
        )
        return
      }
      // Split into runs at gaps (null values).
      const runs: { x: number; y: number; base: number }[][] = [[]]
      for (const p of pts) {
        if (p) runs[runs.length - 1].push(p)
        else if (runs[runs.length - 1].length) runs.push([])
      }
      runs.forEach((run, ri) => {
        if (!run.length) return
        const line = run.map((p) => `${p.x},${p.y}`).join(' ')
        if (spec.type === 'area') {
          const baseLine = run
            .slice()
            .reverse()
            .map((p) => `${p.x},${stacked ? valuePos(p.base) : zero}`)
            .join(' ')
          marks.push(
            <polygon
              key={si + 'a' + ri}
              points={line + ' ' + baseLine}
              fill={color}
              fillOpacity="0.3"
            />,
          )
        }
        marks.push(
          <polyline
            key={si + 'l' + ri}
            points={line}
            fill="none"
            stroke={color}
            strokeWidth="2"
            strokeLinejoin="round"
          />,
        )
        if (run.length === 1)
          marks.push(<circle key={si + 'p' + ri} cx={run[0].x} cy={run[0].y} r="2.5" fill={color} />)
      })
    })
  }
  return (
    <g>
      <g className="sp-chart-axis">
        {grid}
        {categoryLabels}
        {horizontal ? (
          <line x1={zero} x2={zero} y1={box.y} y2={box.y + box.h} className="sp-chart-zero" />
        ) : (
          <line x1={box.x} x2={box.x + box.w} y1={zero} y2={zero} className="sp-chart-zero" />
        )}
      </g>
      <g className="sp-chart-marks">{marks}</g>
    </g>
  )
}

/** Accessible data-table alternative for a chart. Visually hidden unless `visible`. */
export function ChartTable({
  spec,
  data,
  visible = true,
}: {
  spec: ChartSpec
  data: ChartData
  visible?: boolean
}) {
  return (
    <table className={visible ? 'sp-chart-table' : 'sp-chart-table sp-sr'}>
      <caption>{(spec.title || TYPE_NAMES[spec.type]) + ' data'}</caption>
      <thead>
        <tr>
          <th scope="col">Label</th>
          {data.series.map((s, i) => (
            <th scope="col" key={i}>
              {s.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.labels.map((l, i) => (
          <tr key={i}>
            <th scope="row">{l}</th>
            {data.series.map((s, j) => (
              <td key={j}>
                {s.values[i] === null || s.values[i] === undefined
                  ? ''
                  : formatGeneral(s.values[i] as number)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Safe chart data: an empty chart (with the reason) instead of throwing during render. */
export function useChartData(spec: ChartSpec): { data: ChartData; error?: string } {
  const ctx = useSheet()
  return useMemo(() => {
    try {
      return { data: chartData(ctx.file, ctx.tab.id, spec, ctx.engine) }
    } catch (e) {
      return {
        data: { labels: [], series: [] },
        error: (e as Error).message || 'Chart data unavailable',
      }
    }
    // The engine generation changes whenever computed values change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.file, ctx.tab.id, spec, ctx.engine, ctx.engine.generation])
}

/** Find the display index whose start is the last one at or before `px` (monotonic `start`). */
function indexAt(px: number, count: number, start: (i: number) => number) {
  let lo = 0,
    hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (start(mid) <= px) lo = mid
    else hi = mid - 1
  }
  return Math.max(0, lo)
}

/** Convert a grid pixel position (zoomed) back to an anchor row/col plus logical offset. */
export function anchorAt(
  tab: SheetTab,
  geometry: { rowTop: (r: number) => number; colLeft: (c: number) => number; zoom: number },
  x: number,
  y: number,
) {
  const zoom = geometry.zoom || 1
  const cx = Math.max(0, x),
    cy = Math.max(0, y)
  const c = indexAt(cx, tab.cols.length, geometry.colLeft)
  const r = indexAt(cy, tab.rows.length, geometry.rowTop)
  return {
    row: tab.rows[r],
    col: tab.cols[c],
    dx: Math.round((cx - geometry.colLeft(c)) / zoom),
    dy: Math.round((cy - geometry.rowTop(r)) / zoom),
  }
}

type Gesture = { kind: 'move' | 'resize'; x: number; y: number; dx: number; dy: number; moved: boolean }

/** A chart floating on the grid: select, drag to move, corner handle to resize, Delete to remove. */
export function ChartObject({ spec }: { spec: ChartSpec }) {
  const ctx = useSheet()
  const { geometry } = ctx
  const zoom = geometry.zoom || 1
  const { data, error } = useChartData(spec)
  const [showTable, setShowTable] = useState(false)
  const [gesture, setGesture] = useState<Gesture | null>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const selected = ctx.chart === spec.id
  const idx = axisIndex(ctx.tab)
  const r = idx.row.get(spec.position.row) ?? 0,
    c = idx.col.get(spec.position.col) ?? 0
  const left = geometry.colLeft(c) + spec.position.dx * zoom,
    top = geometry.rowTop(r) + spec.position.dy * zoom
  const w = spec.position.w * zoom,
    h = spec.position.h * zoom
  const editable = !ctx.readOnly

  function start(e: PointerEvent<HTMLElement>, kind: Gesture['kind']) {
    if (e.button !== 0) return
    e.stopPropagation()
    ctx.setChart(spec.id)
    if (!editable) return
    const g = { kind, x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false }
    gestureRef.current = g
    setGesture(g)
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  function move(e: PointerEvent<HTMLElement>) {
    const g = gestureRef.current
    if (!g) return
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y
    const next = { ...g, dx, dy, moved: g.moved || Math.abs(dx) + Math.abs(dy) > 2 }
    gestureRef.current = next
    setGesture(next)
  }
  function end() {
    const g = gestureRef.current
    gestureRef.current = null
    setGesture(null)
    if (!g || !g.moved) return
    if (g.kind === 'move') {
      const anchor = anchorAt(ctx.tab, geometry, left + g.dx, top + g.dy)
      ctx.apply(
        tabListOps(ctx.file, ctx.tab.id, 'charts', spec.id, {
          ...spec,
          position: { ...spec.position, ...anchor },
        }),
        'Move chart',
      )
    } else {
      const nw = Math.round(Math.min(5000, Math.max(40, (w + g.dx) / zoom)))
      const nh = Math.round(Math.min(5000, Math.max(40, (h + g.dy) / zoom)))
      ctx.apply(
        tabListOps(ctx.file, ctx.tab.id, 'charts', spec.id, {
          ...spec,
          position: { ...spec.position, w: nw, h: nh },
        }),
        'Resize chart',
      )
    }
  }
  function onKey(e: KeyboardEvent<HTMLElement>) {
    if (e.target !== e.currentTarget) return
    if ((e.key === 'Delete' || e.key === 'Backspace') && editable) {
      e.preventDefault()
      e.stopPropagation()
      if (ctx.apply(tabListOps(ctx.file, ctx.tab.id, 'charts', spec.id, undefined), 'Delete chart'))
        ctx.setChart(null)
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      ctx.setChart(null)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      ctx.openPanel(PANELS.chart)
    }
  }
  const moving = gesture?.kind === 'move' && gesture.moved
  const resizing = gesture?.kind === 'resize' && gesture.moved
  const style = {
    left: left + (moving ? gesture!.dx : 0),
    top: top + (moving ? gesture!.dy : 0),
    width: Math.max(40, w + (resizing ? gesture!.dx : 0)),
    height: Math.max(40, h + (resizing ? gesture!.dy : 0)),
  }
  return (
    <figure
      className="sp-chart"
      data-selected={selected || undefined}
      style={style}
      tabIndex={0}
      aria-label={
        (spec.title || TYPE_NAMES[spec.type]) +
        (editable ? '. Drag to move, Delete to remove, Enter to edit.' : '')
      }
      onPointerDown={(e) => start(e, 'move')}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={() => {
        gestureRef.current = null
        setGesture(null)
      }}
      onDoubleClick={(e) => {
        e.stopPropagation()
        ctx.setChart(spec.id)
        ctx.openPanel(PANELS.chart)
      }}
      onKeyDown={onKey}
      onFocus={() => ctx.setChart(spec.id)}
    >
      {error ? (
        <p className="sp-chart-error" role="note">
          Chart unavailable: {error}
        </p>
      ) : showTable ? (
        <div className="sp-chart-scroll">
          <ChartTable spec={spec} data={data} />
        </div>
      ) : (
        <>
          <ChartView spec={spec} data={data} width={style.width} height={style.height - 4} />
          <ChartTable spec={spec} data={data} visible={false} />
        </>
      )}
      <button
        type="button"
        className="sp-chart-toggle"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          setShowTable((v) => !v)
        }}
      >
        {showTable ? 'Show chart' : 'Show data table'}
      </button>
      {selected && editable && (
        <span
          className="sp-chart-handle"
          role="presentation"
          title="Drag to resize"
          onPointerDown={(e) => start(e, 'resize')}
          onPointerMove={move}
          onPointerUp={end}
        />
      )}
    </figure>
  )
}
