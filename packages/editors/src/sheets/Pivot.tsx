// Pivot table editor and drilldown. The pivot output is computed by the engine from the persisted
// source range and shown at the target cell, so it refreshes when source values change.
import { useMemo, useState, type ReactNode } from 'react'
import { ins, type Op } from '../model/ops'
import { blankTab } from '../model/defaults'
import { newId } from '../model/ids'
import type { PivotSpec, SheetFile, SheetTab } from '../model/v2'
import {
  axisIndex,
  columnName,
  findTab,
  rangeLabel,
  resolveRange,
  toRangeRef,
  type Rect,
} from './addresses'
import { displayScalar } from './calc/values'
import { useSheet } from './context'
import { tabListOps } from './operations'
import { current } from './selection'
import { ReadOnlyNote } from './NamedRanges'

const AGGREGATES: PivotSpec['values'][number]['fn'][] = [
  'SUM',
  'COUNT',
  'COUNTA',
  'AVERAGE',
  'MIN',
  'MAX',
]

/** Create a new tab "Pivot table N" holding a pivot whose source is `rect` on `tabId` and target is A1. */
export function newPivotOps(
  file: SheetFile,
  tabId: string,
  rect: Rect,
): { ops: Op[]; tabId: string; pivotId: string } {
  const source = findTab(file, tabId)
  if (!source) throw new Error('Unknown tab')
  const taken = new Set(file.tabs.map((t) => t.name.toLowerCase()))
  let n = 1
  while (taken.has('pivot table ' + n)) n++
  const tab = blankTab('Pivot table ' + n, 100, 26)
  const pivotId = newId('pv')
  const spec: PivotSpec = {
    id: pivotId,
    source: { tab: tabId, range: toRangeRef(source, rect) },
    target: { row: tab.rows[0], col: tab.cols[0] },
    rows: [],
    cols: [],
    values: [],
    filters: [],
  }
  tab.pivots = [spec]
  return { ops: [ins(['tabs'], tab, tabId)], tabId: tab.id, pivotId }
}

type Field = { id: string; name: string }

/** Field names from the source range's first row (computed values; column letter when blank). */
function useFields(spec: PivotSpec): { fields: Field[]; srcTab?: SheetTab; rect: Rect | null } {
  const ctx = useSheet()
  return useMemo(() => {
    const srcTab = findTab(ctx.file, spec.source.tab)
    const rect = srcTab ? resolveRange(srcTab, spec.source.range) : null
    if (!srcTab || !rect) return { fields: [], srcTab, rect }
    const fields: Field[] = []
    for (let c = rect.c0; c <= rect.c1 && fields.length < 500; c++) {
      const name = displayScalar(ctx.engine.valueAt(srcTab.id, rect.r0, c)).trim()
      fields.push({ id: srcTab.cols[c], name: name || 'Column ' + columnName(c) })
    }
    return { fields, srcTab, rect }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.file, ctx.engine, ctx.engine.generation, spec])
}

function FieldList({
  title,
  items,
  fields,
  editable,
  onAdd,
  onRemove,
  render,
}: {
  title: string
  items: string[]
  fields: Field[]
  editable: boolean
  onAdd: (col: string) => void
  onRemove: (index: number) => void
  render?: (index: number) => ReactNode
}) {
  const nameOf = (id: string) => fields.find((f) => f.id === id)?.name ?? 'Missing column'
  return (
    <fieldset className="sp-fieldset">
      <legend>{title}</legend>
      {items.length === 0 && <p className="sp-muted">None</p>}
      <ul className="sp-list">
        {items.map((id, i) => (
          <li key={id + i} className="sp-item">
            <span className="sp-grow">{nameOf(id)}</span>
            {render?.(i)}
            {editable && (
              <button
                type="button"
                className="sp-btn"
                aria-label={'Remove ' + nameOf(id) + ' from ' + title.toLowerCase()}
                onClick={() => onRemove(i)}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <label className="sp-field">
          <span>Add to {title.toLowerCase()}</span>
          <select
            value=""
            onChange={(e) => {
              if (e.target.value) onAdd(e.target.value)
            }}
          >
            <option value="">Choose a field…</option>
            {fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </fieldset>
  )
}

function FilterValues({
  spec,
  col,
  editable,
  onChange,
}: {
  spec: PivotSpec
  col: string
  editable: boolean
  onChange: (hidden: string[]) => void
}) {
  const ctx = useSheet()
  const values = useMemo(() => {
    const srcTab = findTab(ctx.file, spec.source.tab)
    const rect = srcTab ? resolveRange(srcTab, spec.source.range) : null
    const c = srcTab ? axisIndex(srcTab).col.get(col) : undefined
    const set = new Set<string>()
    if (srcTab && rect && c !== undefined)
      for (let r = rect.r0 + 1; r <= rect.r1 && set.size < 500; r++)
        set.add(displayScalar(ctx.engine.valueAt(srcTab.id, r, c)))
    return [...set].sort((a, b) => a.localeCompare(b))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.file, ctx.engine.generation, spec.source, col])
  const hidden = new Set(spec.filters.find((f) => f.col === col)?.hidden ?? [])
  return (
    <div className="sp-checklist" role="group" aria-label="Values to include">
      {values.map((v) => (
        <label key={v} className="sp-check">
          <input
            type="checkbox"
            disabled={!editable}
            checked={!hidden.has(v)}
            onChange={(e) => {
              const next = new Set(hidden)
              if (e.target.checked) next.delete(v)
              else next.add(v)
              onChange([...next])
            }}
          />
          {v === '' ? '(Blanks)' : v}
        </label>
      ))}
    </div>
  )
}

function Drilldown({ spec, r, c }: { spec: PivotSpec; r: number; c: number }) {
  const ctx = useSheet()
  const { fields, srcTab, rect } = useFields(spec)
  const result = ctx.engine.pivot(ctx.tab.id, spec.id)
  const offsets = result?.records[r]?.[c] ?? []
  if (!srcTab || !rect) return null
  const shown = offsets.slice(0, 500)
  return (
    <div className="sp-stack">
      <h4 className="sp-h4">
        Source rows ({offsets.length}){' '}
        <button type="button" className="sp-btn" onClick={() => ctx.setDrilldown(null)}>
          Close
        </button>
      </h4>
      {offsets.length === 0 ? (
        <p className="sp-muted">This cell does not summarize any source rows.</p>
      ) : (
        <div className="sp-table-scroll">
          <table className="sp-table">
            <thead>
              <tr>
                <th scope="col">Row</th>
                {fields.map((f) => (
                  <th key={f.id} scope="col">
                    {f.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => {
                const row = rect.r0 + 1 + o
                return (
                  <tr key={o}>
                    <th scope="row">
                      <button
                        type="button"
                        className="sp-link"
                        onClick={() =>
                          ctx.select({ r0: row, c0: rect.c0, r1: row, c1: rect.c1 }, srcTab.id)
                        }
                      >
                        {row + 1}
                      </button>
                    </th>
                    {fields.map((f, i) => (
                      <td key={f.id}>
                        {displayScalar(ctx.engine.valueAt(srcTab.id, row, rect.c0 + i))}
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
          {offsets.length > shown.length && <p className="sp-muted">Showing the first 500 rows.</p>}
        </div>
      )}
    </div>
  )
}

function Editor({ spec, tab }: { spec: PivotSpec; tab: SheetTab }) {
  const ctx = useSheet()
  const editable = !ctx.readOnly
  const { fields, srcTab, rect } = useFields(spec)
  const result = ctx.engine.pivot(tab.id, spec.id)
  const update = (patch: Partial<PivotSpec>) =>
    ctx.apply(tabListOps(ctx.file, tab.id, 'pivots', spec.id, { ...spec, ...patch }), 'Edit pivot table')
  const [filterCol, setFilterCol] = useState<string | null>(null)
  return (
    <div className="sp-stack">
      <p className="sp-muted">
        Source: {srcTab && rect ? rangeLabel(srcTab.name, rect) : '#REF! (source range was deleted)'}
      </p>
      {result?.error && (
        <p className="sp-error" role="alert">
          {result.error}
        </p>
      )}
      <FieldList
        title="Rows"
        items={spec.rows}
        fields={fields}
        editable={editable}
        onAdd={(col) => !spec.rows.includes(col) && update({ rows: [...spec.rows, col] })}
        onRemove={(i) => update({ rows: spec.rows.filter((_, j) => j !== i) })}
      />
      <FieldList
        title="Columns"
        items={spec.cols}
        fields={fields}
        editable={editable}
        onAdd={(col) => !spec.cols.includes(col) && update({ cols: [...spec.cols, col] })}
        onRemove={(i) => update({ cols: spec.cols.filter((_, j) => j !== i) })}
      />
      <FieldList
        title="Values"
        items={spec.values.map((v) => v.col)}
        fields={fields}
        editable={editable}
        onAdd={(col) => update({ values: [...spec.values, { col, fn: 'SUM' }] })}
        onRemove={(i) => update({ values: spec.values.filter((_, j) => j !== i) })}
        render={(i) => (
          <select
            aria-label="Summarize by"
            value={spec.values[i].fn}
            disabled={!editable}
            onChange={(e) =>
              update({
                values: spec.values.map((v, j) =>
                  j === i ? { ...v, fn: e.target.value as PivotSpec['values'][number]['fn'] } : v,
                ),
              })
            }
          >
            {AGGREGATES.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        )}
      />
      <FieldList
        title="Filters"
        items={spec.filters.map((f) => f.col)}
        fields={fields}
        editable={editable}
        onAdd={(col) => {
          if (!spec.filters.some((f) => f.col === col))
            update({ filters: [...spec.filters, { col, hidden: [] }] })
          setFilterCol(col)
        }}
        onRemove={(i) => update({ filters: spec.filters.filter((_, j) => j !== i) })}
        render={(i) => (
          <button
            type="button"
            className="sp-btn"
            aria-expanded={filterCol === spec.filters[i].col}
            onClick={() => setFilterCol(filterCol === spec.filters[i].col ? null : spec.filters[i].col)}
          >
            Values
          </button>
        )}
      />
      {filterCol && spec.filters.some((f) => f.col === filterCol) && (
        <FilterValues
          spec={spec}
          col={filterCol}
          editable={editable}
          onChange={(hidden) =>
            update({ filters: spec.filters.map((f) => (f.col === filterCol ? { ...f, hidden } : f)) })
          }
        />
      )}
      <p className="sp-muted">
        Double-click a value in the pivot table to list the source rows behind it.
      </p>
      {editable && (
        <button
          type="button"
          className="sp-btn sp-danger"
          onClick={() => {
            if (
              ctx.apply(tabListOps(ctx.file, tab.id, 'pivots', spec.id, undefined), 'Delete pivot table')
            )
              ctx.setPivot(null)
          }}
        >
          Delete pivot table
        </button>
      )}
    </div>
  )
}

export function PivotPanel() {
  const ctx = useSheet()
  const drill = ctx.drilldown
  const found = (() => {
    const id = drill?.pivot ?? ctx.pivot
    if (id)
      for (const t of [ctx.tab, ...ctx.file.tabs]) {
        const p = t.pivots.find((x) => x.id === id)
        if (p) return { spec: p, tab: t }
      }
    // Fall back to the first pivot on the current tab.
    const p = ctx.tab.pivots[0]
    return p ? { spec: p, tab: ctx.tab } : null
  })()
  return (
    <section className="sp" aria-labelledby="sp-pivot-h">
      <h3 id="sp-pivot-h" className="sp-h">
        Pivot table
      </h3>
      {ctx.readOnly && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      {found && drill && drill.pivot === found.spec.id && (
        <Drilldown spec={found.spec} r={drill.r} c={drill.c} />
      )}
      {found ? (
        <Editor key={found.spec.id} spec={found.spec} tab={found.tab} />
      ) : (
        <div className="sp-stack">
          <p className="sp-muted">
            Summarize records by category. Select a table with a header row
            {ctx.readOnly ? '.' : ', then create a pivot table on a new tab.'}
          </p>
          {!ctx.readOnly && (
            <button
              type="button"
              className="sp-btn sp-primary"
              onClick={() => {
                const made = newPivotOps(ctx.file, ctx.tab.id, current(ctx.selection))
                if (ctx.apply(made.ops, 'Create pivot table')) {
                  ctx.setPivot(made.pivotId)
                  ctx.select({ r0: 0, c0: 0, r1: 0, c1: 0 }, made.tabId)
                }
              }}
            >
              Create pivot table from selection
            </button>
          )}
        </div>
      )}
    </section>
  )
}
