// Chart properties panel and the default spec for a new chart.
import { useEffect, useState } from 'react'
import type { ChartSpec, SheetTab } from '../model/v2'
import { newId } from '../model/ids'
import { cellKey, rangeLabel, resolveRange, toRangeRef, type Rect } from './addresses'
import { isFormula, parseLiteral } from './calc/values'
import { seriesColor, useChartData } from './Chart'
import { useSheet } from './context'
import { tabListOps } from './operations'
import { current } from './selection'
import { parseRangeInput, ReadOnlyNote } from './NamedRanges'

const TYPES: { value: ChartSpec['type']; label: string }[] = [
  { value: 'column', label: 'Column' },
  { value: 'bar', label: 'Bar' },
  { value: 'line', label: 'Line' },
  { value: 'area', label: 'Area' },
  { value: 'pie', label: 'Pie' },
  { value: 'scatter', label: 'Scatter' },
]

/**
 * A new chart for `rect`: the source is pinned to the rectangle (never the live selection), placed two
 * columns to the right of it. Headers are assumed when a first-row cell holds non-numeric text.
 */
export function newChartSpec(tab: SheetTab, rect: Rect, type: ChartSpec['type'] = 'column'): ChartSpec {
  let headers = false
  if (rect.r1 > rect.r0)
    for (let c = rect.c0; c <= rect.c1; c++) {
      const raw = tab.cells[cellKey(tab.rows[rect.r0], tab.cols[c])]?.v
      if (!raw || isFormula(raw)) continue
      if (typeof parseLiteral(raw).value === 'string') {
        headers = true
        break
      }
    }
  const series = rect.c1 - rect.c0 + (rect.c1 > rect.c0 ? 0 : 1)
  return {
    id: newId('ch'),
    type,
    source: { range: toRangeRef(tab, rect), headers, series: 'columns' },
    title: '',
    colors: [],
    legend: series > 1 ? 'bottom' : 'none',
    position: {
      row: tab.rows[Math.max(0, Math.min(tab.rows.length - 1, rect.r0))],
      col: tab.cols[Math.min(tab.cols.length - 1, rect.c1 + 2)],
      dx: 0,
      dy: 0,
      w: 480,
      h: 300,
    },
  }
}

/** Text input that commits on blur or Enter (one undo step per edit, not per keystroke). */
function CommitInput({
  label,
  value,
  onCommit,
  disabled,
  placeholder,
}: {
  label: string
  value: string
  onCommit: (v: string) => void
  disabled?: boolean
  placeholder?: string
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <label className="sp-field">
      <span>{label}</span>
      <input
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== value && onCommit(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (draft !== value) onCommit(draft)
          } else if (e.key === 'Escape') setDraft(value)
        }}
      />
    </label>
  )
}

function Editor({ spec }: { spec: ChartSpec }) {
  const ctx = useSheet()
  const { data } = useChartData(spec)
  const [rangeError, setRangeError] = useState('')
  const editable = !ctx.readOnly
  const rect = resolveRange(ctx.tab, spec.source.range)
  const update = (patch: Partial<ChartSpec>, label = 'Edit chart') =>
    ctx.apply(tabListOps(ctx.file, ctx.tab.id, 'charts', spec.id, { ...spec, ...patch }), label)
  const names = spec.type === 'pie' ? data.labels : data.series.map((s) => s.name)
  return (
    <div className="sp-stack">
      <label className="sp-field">
        <span>Chart type</span>
        <select
          value={spec.type}
          disabled={!editable}
          onChange={(e) => update({ type: e.target.value as ChartSpec['type'] })}
        >
          {TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <CommitInput
        label="Data range"
        value={rect ? rangeLabel(undefined, rect) : '#REF!'}
        disabled={!editable}
        onCommit={(text) => {
          const r = parseRangeInput(ctx.file, ctx.tab.id, text)
          if ('error' in r) return setRangeError(r.error)
          if (r.tabId !== ctx.tab.id) return setRangeError('Charts read data from their own tab.')
          setRangeError('')
          update({ source: { ...spec.source, range: toRangeRef(ctx.tab, r.rect) } }, 'Change chart data')
        }}
      />
      {rangeError && (
        <p className="sp-error" role="alert">
          {rangeError}
        </p>
      )}
      <label className="sp-check">
        <input
          type="checkbox"
          checked={spec.source.headers}
          disabled={!editable}
          onChange={(e) => update({ source: { ...spec.source, headers: e.target.checked } })}
        />
        Use first row and column as headers
      </label>
      <label className="sp-field">
        <span>Series from</span>
        <select
          value={spec.source.series}
          disabled={!editable}
          onChange={(e) =>
            update({ source: { ...spec.source, series: e.target.value as 'columns' | 'rows' } })
          }
        >
          <option value="columns">Columns</option>
          <option value="rows">Rows</option>
        </select>
      </label>
      <CommitInput
        label="Title"
        value={spec.title}
        disabled={!editable}
        onCommit={(title) => update({ title })}
      />
      <label className="sp-field">
        <span>Legend</span>
        <select
          value={spec.legend}
          disabled={!editable}
          onChange={(e) => update({ legend: e.target.value as ChartSpec['legend'] })}
        >
          <option value="none">None</option>
          <option value="top">Top</option>
          <option value="bottom">Bottom</option>
          <option value="right">Right</option>
        </select>
      </label>
      {spec.type !== 'pie' && (
        <>
          <CommitInput
            label="Horizontal axis title"
            value={spec.axisTitles?.x ?? ''}
            disabled={!editable}
            onCommit={(x) => update({ axisTitles: { ...spec.axisTitles, x } })}
          />
          <CommitInput
            label="Vertical axis title"
            value={spec.axisTitles?.y ?? ''}
            disabled={!editable}
            onCommit={(y) => update({ axisTitles: { ...spec.axisTitles, y } })}
          />
        </>
      )}
      {spec.type !== 'pie' && spec.type !== 'scatter' && (
        <label className="sp-check">
          <input
            type="checkbox"
            checked={!!spec.stacked}
            disabled={!editable}
            onChange={(e) => update({ stacked: e.target.checked || undefined })}
          />
          Stacked
        </label>
      )}
      {names.length > 0 && (
        <fieldset className="sp-fieldset">
          <legend>{spec.type === 'pie' ? 'Slice colors' : 'Series colors'}</legend>
          {names.slice(0, 50).map((name, i) => (
            <label key={i} className="sp-color-row">
              <input
                type="color"
                value={seriesColor(spec, i)}
                disabled={!editable}
                onChange={(e) => {
                  const colors = names.slice(0, 50).map((_, j) => seriesColor(spec, j))
                  colors[i] = e.target.value
                  update({ colors }, 'Change chart color')
                }}
              />
              <span>{name || 'Series ' + (i + 1)}</span>
            </label>
          ))}
        </fieldset>
      )}
      {editable && (
        <button
          type="button"
          className="sp-btn sp-danger"
          onClick={() => {
            if (
              ctx.apply(tabListOps(ctx.file, ctx.tab.id, 'charts', spec.id, undefined), 'Delete chart')
            )
              ctx.setChart(null)
          }}
        >
          Delete chart
        </button>
      )}
    </div>
  )
}

export function ChartEditorPanel() {
  const ctx = useSheet()
  const spec = ctx.tab.charts.find((c) => c.id === ctx.chart)
  return (
    <section className="sp" aria-labelledby="sp-chart-h">
      <h3 id="sp-chart-h" className="sp-h">
        Chart
      </h3>
      {ctx.readOnly && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      {spec ? (
        <Editor key={spec.id} spec={spec} />
      ) : (
        <div className="sp-stack">
          <p className="sp-muted">
            Select a chart on the grid to edit it
            {ctx.readOnly ? '.' : ', or insert one from the selected data.'}
          </p>
          {!ctx.readOnly && (
            <button
              type="button"
              className="sp-btn sp-primary"
              onClick={() => {
                const spec = newChartSpec(ctx.tab, current(ctx.selection))
                if (ctx.apply(tabListOps(ctx.file, ctx.tab.id, 'charts', spec.id, spec), 'Insert chart'))
                  ctx.setChart(spec.id)
              }}
            >
              Insert chart from selection
            </button>
          )}
        </div>
      )}
    </section>
  )
}
