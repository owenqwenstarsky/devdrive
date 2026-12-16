// Sorting, filters, personal filter views and slicer-style filter chips.
//
// Who changes what:
// • Editors change the shared filter (tab.filter), which everyone sees, or their own personal filter
//   views (tab.filterViews with owner = current user), which never change what others see.
// • Viewers filter locally (ctx.setLocalFilter): nothing is saved to the file.
import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import type { Filter, FilterView } from '../model/v2'
import { newId } from '../model/ids'
import {
  axisIndex,
  columnName,
  rangeLabel,
  rectIntersection,
  resolveRange,
  toRangeRef,
  usedRect,
  type Rect,
} from './addresses'
import { displayScalar } from './calc/values'
import { useSheet, type SheetContext } from './context'
import { columnValues, dataRegion, looksLikeHeader, sortOps } from './filter'
import { tabFieldOps, tabListOps } from './operations'
import { current } from './selection'
import { ReadOnlyNote } from './NamedRanges'

type Criteria = Filter['criteria'][string]
type CondOp = NonNullable<Criteria['condition']>['op']

const CONDITIONS: { op: CondOp; label: string; values: number }[] = [
  { op: 'eq', label: 'Is equal to', values: 1 },
  { op: 'ne', label: 'Is not equal to', values: 1 },
  { op: 'gt', label: 'Greater than', values: 1 },
  { op: 'gte', label: 'Greater than or equal to', values: 1 },
  { op: 'lt', label: 'Less than', values: 1 },
  { op: 'lte', label: 'Less than or equal to', values: 1 },
  { op: 'between', label: 'Is between', values: 2 },
  { op: 'contains', label: 'Text contains', values: 1 },
  { op: 'notContains', label: 'Text does not contain', values: 1 },
  { op: 'empty', label: 'Is empty', values: 0 },
  { op: 'notEmpty', label: 'Is not empty', values: 0 },
]

export function describeCriteria(c: Criteria) {
  const parts: string[] = []
  if (c.condition) {
    const def = CONDITIONS.find((x) => x.op === c.condition!.op)
    parts.push(
      (def?.label ?? c.condition.op).toLowerCase() +
        (def?.values ? ' ' + c.condition.values.slice(0, def.values).join(' and ') : ''),
    )
  }
  if (c.hidden?.length) parts.push(c.hidden.length + ' hidden')
  return parts.join(', ')
}

const activeCriteria = (c: Criteria | undefined) => !!c && (!!c.hidden?.length || !!c.condition)

/** Save a filter to the right place for this person (local, personal view or shared). */
export function commitFilter(ctx: SheetContext, next: Filter | undefined, label: string): boolean {
  if (ctx.readOnly || ctx.localFilter) {
    ctx.setLocalFilter(next)
    return true
  }
  if (ctx.filterView) {
    const view = ctx.tab.filterViews.find((v) => v.id === ctx.filterView)
    if (view && view.owner === ctx.user) {
      const updated: FilterView = {
        ...view,
        range: next?.range ?? view.range,
        criteria: next?.criteria ?? {},
      }
      if (next?.sort) updated.sort = next.sort
      return ctx.apply(tabListOps(ctx.file, ctx.tab.id, 'filterViews', view.id, updated), label)
    }
  }
  return ctx.apply(tabFieldOps(ctx.file, ctx.tab.id, 'filter', next), label)
}

/** The rectangle to sort or filter: a single cell or single column inside a table expands to the table. */
function clampToUsed(ctx: SheetContext, rect: Rect): Rect {
  const used = usedRect(ctx.tab)
  return used ? (rectIntersection(rect, used) ?? rect) : rect
}

function headerName(ctx: SheetContext, rect: Rect, c: number, header: boolean) {
  const name = header ? displayScalar(ctx.engine.valueAt(ctx.tab.id, rect.r0, c)).trim() : ''
  return 'Column ' + columnName(c) + (name ? ' — ' + name : '')
}

/* ───────────── Sort ───────────── */

export function SortPanel() {
  const ctx = useSheet()
  const sel = clampToUsed(ctx, current(ctx.selection))
  const region = useMemo(() => {
    try {
      return dataRegion(ctx.file, ctx.engine, ctx.tab.id, ctx.selection.active.r, ctx.selection.active.c)
    } catch {
      return sel
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.file, ctx.engine.generation, ctx.tab.id, ctx.selection.active.r, ctx.selection.active.c])
  const singleCell = sel.r0 === sel.r1 && sel.c0 === sel.c1
  const narrow = sel.c0 === sel.c1 && (region.c0 < sel.c0 || region.c1 > sel.c1)
  const [expand, setExpand] = useState(true)
  const rect = singleCell || (narrow && expand) ? region : sel
  const detected = useMemo(() => {
    try {
      return looksLikeHeader(ctx.file, ctx.engine, ctx.tab.id, rect)
    } catch {
      return false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.file, ctx.engine.generation, rect.r0, rect.c0, rect.r1, rect.c1])
  const [headerChoice, setHeader] = useState<boolean | null>(null)
  const header = headerChoice ?? detected
  const [keys, setKeys] = useState<{ col: number; desc: boolean }[]>([
    { col: ctx.selection.active.c, desc: false },
  ])
  const editable = !ctx.readOnly
  const cols: number[] = []
  for (let c = rect.c0; c <= rect.c1 && cols.length < 200; c++) cols.push(c)
  const validKeys = keys.map((k) => (k.col < rect.c0 || k.col > rect.c1 ? { ...k, col: rect.c0 } : k))

  function run() {
    const ops = sortOps(ctx.file, ctx.engine, ctx.tab.id, rect, validKeys, header)
    if (!ops.length) return ctx.notify('Already sorted')
    if (ctx.apply(ops, 'Sort range')) ctx.select(rect)
  }

  return (
    <section className="sp" aria-labelledby="sp-sort-h">
      <h3 id="sp-sort-h" className="sp-h">
        Sort range
      </h3>
      {!editable && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      <p className="sp-muted">Sorting {rangeLabel(undefined, rect)}. Whole records move together.</p>
      {narrow && (
        <div className="sp-warn" role="alert">
          <p>Data next to your selection will not be sorted with it, which can mix up records.</p>
          <label className="sp-check">
            <input type="radio" name="sp-expand" checked={expand} onChange={() => setExpand(true)} />
            Expand selection to {rangeLabel(undefined, region)} (recommended)
          </label>
          <label className="sp-check">
            <input type="radio" name="sp-expand" checked={!expand} onChange={() => setExpand(false)} />
            Sort only this column
          </label>
        </div>
      )}
      <label className="sp-check">
        <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} />
        Data has header row
      </label>
      <ol className="sp-list" aria-label="Sort keys">
        {validKeys.map((k, i) => (
          <li key={i} className="sp-item">
            <label className="sp-field sp-grow">
              <span>{i === 0 ? 'Sort by' : 'Then by'}</span>
              <select
                value={k.col}
                onChange={(e) =>
                  setKeys(validKeys.map((x, j) => (j === i ? { ...x, col: Number(e.target.value) } : x)))
                }
              >
                {cols.map((c) => (
                  <option key={c} value={c}>
                    {headerName(ctx, rect, c, header)}
                  </option>
                ))}
              </select>
            </label>
            <label className="sp-field">
              <span>Order</span>
              <select
                value={k.desc ? 'desc' : 'asc'}
                onChange={(e) =>
                  setKeys(
                    validKeys.map((x, j) => (j === i ? { ...x, desc: e.target.value === 'desc' } : x)),
                  )
                }
              >
                <option value="asc">A → Z</option>
                <option value="desc">Z → A</option>
              </select>
            </label>
            {validKeys.length > 1 && (
              <button
                type="button"
                className="sp-btn"
                aria-label={'Remove sort key ' + (i + 1)}
                onClick={() => setKeys(validKeys.filter((_, j) => j !== i))}
              >
                <X size={14} />
              </button>
            )}
          </li>
        ))}
      </ol>
      <div className="sp-row">
        <button
          type="button"
          className="sp-btn"
          disabled={validKeys.length >= 20}
          onClick={() => setKeys([...validKeys, { col: rect.c0, desc: false }])}
        >
          Add another sort column
        </button>
        <span className="sp-grow" />
        <button type="button" className="sp-btn sp-primary" disabled={!editable} onClick={run}>
          Sort
        </button>
      </div>
    </section>
  )
}

/* ───────────── Filter menu (column popover) ───────────── */

export function FilterMenu({ col, onClose }: { col: number; onClose: () => void }) {
  const ctx = useSheet()
  const filter = ctx.activeFilter
  const rect = filter ? resolveRange(ctx.tab, filter.range) : null
  const colId = ctx.tab.cols[col]
  const existing = filter?.criteria[colId]
  const values = useMemo(() => {
    if (!rect) return []
    try {
      return columnValues(ctx.file, ctx.engine, ctx.tab.id, rect, col)
    } catch {
      return []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.file, ctx.engine.generation, ctx.tab.id, rect?.r0, rect?.r1, rect?.c0, rect?.c1, col])
  const [hidden, setHidden] = useState(() => new Set(existing?.hidden ?? []))
  const [search, setSearch] = useState('')
  const [op, setOp] = useState<CondOp | ''>(existing?.condition?.op ?? '')
  const [condValues, setCondValues] = useState<string[]>(existing?.condition?.values ?? ['', ''])
  if (!filter || !rect || !colId)
    return (
      <div className="sp-popover-body">
        <p className="sp-muted">No filter on this tab. Create one from Data › Create a filter.</p>
        <button type="button" className="sp-btn" onClick={onClose}>
          Close
        </button>
      </div>
    )
  const shown = values.filter((v) => v.value.toLowerCase().includes(search.toLowerCase()))
  const def = CONDITIONS.find((c) => c.op === op)
  const canSort = !ctx.readOnly

  function apply() {
    const criteria = { ...filter!.criteria }
    const next: Criteria = {}
    if (hidden.size) next.hidden = [...hidden]
    if (op) next.condition = { op, values: condValues.slice(0, def?.values ?? 0) }
    if (activeCriteria(next)) criteria[colId] = next
    else delete criteria[colId]
    if (commitFilter(ctx, { ...filter!, criteria }, 'Filter')) onClose()
  }
  function sort(desc: boolean) {
    const ops = sortOps(ctx.file, ctx.engine, ctx.tab.id, rect!, [{ col, desc }], true)
    if (ops.length) ctx.apply(ops, 'Sort range')
    onClose()
  }
  return (
    <div
      className="sp-popover-body"
      role="dialog"
      aria-label={'Filter ' + headerName(ctx, rect, col, true)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="sp-row">
        <button
          type="button"
          className="sp-btn"
          disabled={!canSort}
          title={canSort ? undefined : 'Sorting changes the data. You can filter without editing.'}
          onClick={() => sort(false)}
        >
          Sort A → Z
        </button>
        <button
          type="button"
          className="sp-btn"
          disabled={!canSort}
          title={canSort ? undefined : 'Sorting changes the data. You can filter without editing.'}
          onClick={() => sort(true)}
        >
          Sort Z → A
        </button>
      </div>
      <label className="sp-field">
        <span>Filter by condition</span>
        <select value={op} onChange={(e) => setOp(e.target.value as CondOp | '')}>
          <option value="">None</option>
          {CONDITIONS.map((c) => (
            <option key={c.op} value={c.op}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {def &&
        Array.from({ length: def.values }, (_, i) => (
          <label key={i} className="sp-field">
            <span>{i === 0 ? 'Value' : 'And'}</span>
            <input
              value={condValues[i] ?? ''}
              onChange={(e) => setCondValues(condValues.map((v, j) => (j === i ? e.target.value : v)))}
            />
          </label>
        ))}
      <fieldset className="sp-fieldset">
        <legend>Filter by values</legend>
        <div className="sp-row">
          <button type="button" className="sp-link" onClick={() => setHidden(new Set())}>
            Select all
          </button>
          <button
            type="button"
            className="sp-link"
            onClick={() => setHidden(new Set(values.map((v) => v.value)))}
          >
            Clear
          </button>
        </div>
        <label className="sp-field">
          <span className="sp-sr">Search values</span>
          <input
            placeholder="Search values"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="sp-checklist" role="group" aria-label="Values">
          {shown.slice(0, 1000).map((v) => (
            <label key={v.value} className="sp-check">
              <input
                type="checkbox"
                checked={!hidden.has(v.value)}
                onChange={(e) => {
                  const next = new Set(hidden)
                  if (e.target.checked) next.delete(v.value)
                  else next.add(v.value)
                  setHidden(next)
                }}
              />
              <span className="sp-grow">{v.value === '' ? '(Blanks)' : v.value}</span>
              <span className="sp-muted">{v.count}</span>
            </label>
          ))}
          {shown.length === 0 && <p className="sp-muted">No matching values</p>}
        </div>
      </fieldset>
      {ctx.readOnly && <p className="sp-muted">Your filter is temporary and only visible to you.</p>}
      <div className="sp-row">
        <span className="sp-grow" />
        <button type="button" className="sp-btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="sp-btn sp-primary" onClick={apply}>
          Apply
        </button>
      </div>
    </div>
  )
}

/* ───────────── Slicer chips ───────────── */

export function FilterChips() {
  const ctx = useSheet()
  const [open, setOpen] = useState<number | null>(null)
  const filter = ctx.activeFilter
  const rect = filter ? resolveRange(ctx.tab, filter.range) : null
  if (!filter || !rect) return null
  const idx = axisIndex(ctx.tab)
  const chips = Object.entries(filter.criteria)
    .filter(([, c]) => activeCriteria(c))
    .map(([colId, c]) => ({ colId, c, col: idx.col.get(colId) }))
    .filter((x): x is { colId: string; c: Criteria; col: number } => x.col !== undefined)
    .sort((a, b) => a.col - b.col)
  if (!chips.length) return null
  return (
    <div className="sp-chips" role="toolbar" aria-label="Active filters">
      {chips.map(({ colId, c, col }) => {
        const name =
          displayScalar(ctx.engine.valueAt(ctx.tab.id, rect.r0, col)).trim() ||
          'Column ' + columnName(col)
        return (
          <span key={colId} className="sp-chip" data-open={open === col || undefined}>
            <button
              type="button"
              className="sp-chip-label"
              aria-expanded={open === col}
              onClick={() => setOpen(open === col ? null : col)}
            >
              <strong>{name}</strong> {describeCriteria(c)}
            </button>
            <button
              type="button"
              className="sp-chip-x"
              aria-label={'Clear filter on ' + name}
              onClick={() => {
                const criteria = { ...filter.criteria }
                delete criteria[colId]
                commitFilter(ctx, { ...filter, criteria }, 'Clear filter')
                if (open === col) setOpen(null)
              }}
            >
              <X size={12} />
            </button>
            {open === col && (
              <div className="sp-popover">
                <FilterMenu col={col} onClose={() => setOpen(null)} />
              </div>
            )}
          </span>
        )
      })}
    </div>
  )
}

/* ───────────── Filter views ───────────── */

export function FilterViewsPanel() {
  const ctx = useSheet()
  const { tab } = ctx
  const mine = tab.filterViews.filter((v) => v.owner === ctx.user)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const editable = !ctx.readOnly
  const shared = tab.filter
  const sharedRect = shared ? resolveRange(tab, shared.range) : null

  function regionForSelection(): Rect {
    const sel = clampToUsed(ctx, current(ctx.selection))
    if (sel.r0 !== sel.r1 || sel.c0 !== sel.c1) return sel
    try {
      return dataRegion(ctx.file, ctx.engine, tab.id, ctx.selection.active.r, ctx.selection.active.c)
    } catch {
      return sel
    }
  }
  function createFilter() {
    const next: Filter = { range: toRangeRef(tab, regionForSelection()), criteria: {} }
    if (ctx.readOnly) ctx.setLocalFilter(next)
    else if (ctx.apply(tabFieldOps(ctx.file, tab.id, 'filter', next), 'Create filter'))
      ctx.setFilterView(null)
  }
  function saveView() {
    const base = ctx.activeFilter ?? { range: toRangeRef(tab, regionForSelection()), criteria: {} }
    let n = mine.length + 1
    while (mine.some((v) => v.name === 'Filter view ' + n)) n++
    const view: FilterView = { ...base, id: newId('fv'), name: 'Filter view ' + n, owner: ctx.user }
    if (ctx.apply(tabListOps(ctx.file, tab.id, 'filterViews', view.id, view), 'Save filter view')) {
      ctx.setLocalFilter(undefined)
      ctx.setFilterView(view.id)
    }
  }
  return (
    <section className="sp" aria-labelledby="sp-fv-h">
      <h3 id="sp-fv-h" className="sp-h">
        Filters
      </h3>
      {ctx.readOnly && (
        <p className="sp-note" role="note">
          {ctx.readOnlyReason || 'View only'}. Filters you apply are temporary and visible only to you.
        </p>
      )}
      <h4 className="sp-h4">Filter for everyone</h4>
      {shared && sharedRect ? (
        <div className="sp-item">
          <button type="button" className="sp-link sp-grow" onClick={() => ctx.setFilterView(null)}>
            {rangeLabel(undefined, sharedRect)}
            {ctx.filterView === null && !ctx.localFilter ? ' (applied)' : ''}
          </button>
          {editable && (
            <button
              type="button"
              className="sp-btn"
              onClick={() =>
                ctx.apply(tabFieldOps(ctx.file, tab.id, 'filter', undefined), 'Remove filter')
              }
            >
              Remove
            </button>
          )}
        </div>
      ) : (
        <p className="sp-muted">No shared filter.</p>
      )}
      <div className="sp-row">
        {(!shared || ctx.readOnly) && !ctx.localFilter && (
          <button type="button" className="sp-btn sp-primary" onClick={createFilter}>
            Create a filter
          </button>
        )}
        {ctx.localFilter && (
          <button type="button" className="sp-btn" onClick={() => ctx.setLocalFilter(undefined)}>
            Clear my temporary filter
          </button>
        )}
      </div>
      <h4 className="sp-h4">My filter views</h4>
      <p className="sp-muted">Only you see a filter view. It never changes what others see.</p>
      {mine.length === 0 ? (
        <p className="sp-muted">No filter views yet.</p>
      ) : (
        <ul className="sp-list" aria-label="My filter views">
          {mine.map((v) => {
            const r = resolveRange(tab, v.range)
            const applied = ctx.filterView === v.id
            if (renaming?.id === v.id)
              return (
                <li key={v.id} className="sp-item">
                  <form
                    className="sp-row sp-grow"
                    onSubmit={(e) => {
                      e.preventDefault()
                      const name = renaming.name.trim().slice(0, 200)
                      if (name)
                        ctx.apply(
                          tabListOps(ctx.file, tab.id, 'filterViews', v.id, { ...v, name }),
                          'Rename filter view',
                        )
                      setRenaming(null)
                    }}
                  >
                    <label className="sp-field sp-grow">
                      <span className="sp-sr">View name</span>
                      <input
                        autoFocus
                        value={renaming.name}
                        onChange={(e) => setRenaming({ id: v.id, name: e.target.value })}
                      />
                    </label>
                    <button type="submit" className="sp-btn sp-primary">
                      Save
                    </button>
                  </form>
                </li>
              )
            return (
              <li key={v.id} className="sp-item" data-active={applied || undefined}>
                <button
                  type="button"
                  className="sp-link sp-grow"
                  aria-pressed={applied}
                  onClick={() => ctx.setFilterView(applied ? null : v.id)}
                >
                  <strong>{v.name}</strong>{' '}
                  <span className="sp-muted">{r ? rangeLabel(undefined, r) : '#REF!'}</span>
                </button>
                {editable && (
                  <span className="sp-actions">
                    <button
                      type="button"
                      className="sp-btn"
                      aria-label={'Rename ' + v.name}
                      onClick={() => setRenaming({ id: v.id, name: v.name })}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="sp-btn"
                      aria-label={'Delete ' + v.name}
                      onClick={() => {
                        if (
                          ctx.apply(
                            tabListOps(ctx.file, tab.id, 'filterViews', v.id, undefined),
                            'Delete filter view',
                          ) &&
                          applied
                        )
                          ctx.setFilterView(null)
                      }}
                    >
                      Delete
                    </button>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {editable && (
        <button type="button" className="sp-btn" onClick={saveView}>
          {ctx.activeFilter ? 'Save current filter as a view' : 'New filter view'}
        </button>
      )}
    </section>
  )
}
