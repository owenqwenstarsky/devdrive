// Named ranges manager, plus small helpers shared by the sheet panels (range text input and labels).
import { useState } from 'react'
import type { SheetFile } from '../model/v2'
import { newId } from '../model/ids'
import {
  MAX_COLS,
  MAX_ROWS,
  findTab,
  parseRange,
  rangeLabel,
  resolveRange,
  tabByName,
  type Rect,
} from './addresses'
import { useSheet } from './context'
import { namedRangeOps } from './operations'
import { current } from './selection'

/** Parse a typed range ("B2:C9", "A:A", "'My tab'!A1") against the file; defaults to `tabId`. */
export function parseRangeInput(
  file: SheetFile,
  tabId: string,
  text: string,
): { tabId: string; rect: Rect } | { error: string } {
  const parsed = parseRange(text, { rows: MAX_ROWS, cols: MAX_COLS })
  if (!parsed) return { error: 'Enter a range like B2:C9, A:A or Sheet1!A1.' }
  const tab = parsed.sheet === undefined ? findTab(file, tabId) : tabByName(file, parsed.sheet)
  if (!tab) return { error: 'No tab named “' + parsed.sheet + '”.' }
  const rows = tab.rows.length,
    cols = tab.cols.length
  let rect = parsed.rect
  if (parsed.whole === 'rows') rect = { ...rect, c0: 0, c1: cols - 1 }
  if (parsed.whole === 'cols') rect = { ...rect, r0: 0, r1: rows - 1 }
  if (rect.r1 >= rows || rect.c1 >= cols) return { error: 'The range is outside ' + tab.name + '.' }
  return { tabId: tab.id, rect }
}

/** "Budget!B2:C9" for a tab ID and rectangle. */
export function labelFor(file: SheetFile, tabId: string, rect: Rect) {
  return rangeLabel(findTab(file, tabId)?.name, rect)
}

/** Shown at the top of panels when the person cannot edit. */
export function ReadOnlyNote({ reason }: { reason?: string }) {
  return (
    <p className="sp-note" role="note">
      {reason || 'View only'}. You can look but not change these settings.
    </p>
  )
}

type Draft = { id: string; name: string; range: string }

export function NamedRangesPanel() {
  const ctx = useSheet()
  const { file } = ctx
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  const editable = !ctx.readOnly

  function commit(
    id: string,
    value: { name: string; tab: string; rect: Rect } | undefined,
    label: string,
  ) {
    const edit = namedRangeOps(file, id, value)
    if (edit.error) {
      setError(edit.error)
      return false
    }
    setError('')
    if (!ctx.apply(edit.ops, label)) return false
    for (const w of edit.warnings) ctx.notify(w)
    return true
  }
  function add() {
    const trimmed = name.trim()
    if (!trimmed) return setError('Enter a name, for example TaxRate.')
    if (
      commit(
        newId('n'),
        { name: trimmed, tab: ctx.tab.id, rect: current(ctx.selection) },
        'Add named range',
      )
    )
      setName('')
  }
  function save(d: Draft) {
    const r = parseRangeInput(file, ctx.tab.id, d.range)
    if ('error' in r) return setError(r.error)
    if (commit(d.id, { name: d.name.trim(), tab: r.tabId, rect: r.rect }, 'Edit named range'))
      setEditing(null)
  }

  return (
    <section className="sp" aria-labelledby="sp-names-h">
      <h3 id="sp-names-h" className="sp-h">
        Named ranges
      </h3>
      {!editable && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      {editable && (
        <form
          className="sp-row"
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
        >
          <label className="sp-field sp-grow">
            <span>Name for {labelFor(file, ctx.tab.id, current(ctx.selection))}</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="TaxRate"
              spellCheck={false}
            />
          </label>
          <button type="submit" className="sp-btn sp-primary">
            Add
          </button>
        </form>
      )}
      {error && (
        <p className="sp-error" role="alert">
          {error}
        </p>
      )}
      {file.names.length === 0 ? (
        <p className="sp-muted">
          No named ranges yet. Name a range to use it in formulas, for example =SUM(Expenses).
        </p>
      ) : (
        <ul className="sp-list" aria-label="Named ranges">
          {file.names.map((n) => {
            const tab = findTab(file, n.tab)
            const rect = tab ? resolveRange(tab, n.range) : null
            const label = rect && tab ? rangeLabel(tab.name, rect) : '#REF!'
            if (editing?.id === n.id)
              return (
                <li key={n.id} className="sp-item">
                  <form
                    className="sp-stack"
                    onSubmit={(e) => {
                      e.preventDefault()
                      save(editing)
                    }}
                  >
                    <label className="sp-field">
                      <span>Name</span>
                      <input
                        value={editing.name}
                        onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                        spellCheck={false}
                      />
                    </label>
                    <label className="sp-field">
                      <span>Range</span>
                      <input
                        value={editing.range}
                        onChange={(e) => setEditing({ ...editing, range: e.target.value })}
                        spellCheck={false}
                      />
                    </label>
                    <div className="sp-row">
                      <button type="submit" className="sp-btn sp-primary">
                        Save
                      </button>
                      <button type="button" className="sp-btn" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                </li>
              )
            return (
              <li key={n.id} className="sp-item">
                <button
                  type="button"
                  className="sp-link"
                  disabled={!rect}
                  onClick={() => rect && ctx.select(rect, n.tab)}
                  title="Go to range"
                >
                  <strong>{n.name}</strong> <span className="sp-muted">{label}</span>
                </button>
                {editable && (
                  <span className="sp-actions">
                    <button
                      type="button"
                      className="sp-btn"
                      onClick={() => setEditing({ id: n.id, name: n.name, range: label })}
                      aria-label={'Edit ' + n.name}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="sp-btn"
                      onClick={() => commit(n.id, undefined, 'Delete named range')}
                      aria-label={'Delete ' + n.name}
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
    </section>
  )
}
