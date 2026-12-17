// Formula auditing for the active cell: formula, value, error explanation, cycle path, precedents and
// dependents (each jumps to its cells).
import { axisIndex, cellKey, findTab, formatCell, rangeLabel } from './addresses'
import { displayScalar, explainError, isFormula } from './calc/values'
import { useSheet } from './context'

export function AuditPanel() {
  const ctx = useSheet()
  const { tab, engine } = ctx
  const { r, c } = ctx.selection.active
  const rowId = tab.rows[r],
    colId = tab.cols[c]
  if (rowId === undefined || colId === undefined) return null
  const raw = tab.cells[cellKey(rowId, colId)]?.v
  let info: ReturnType<typeof engine.info> = {}
  let value = ''
  let precedents: ReturnType<typeof engine.precedents> = []
  let dependents: ReturnType<typeof engine.dependents> = []
  try {
    info = engine.info(tab.id, rowId, colId)
    value = displayScalar(engine.value(tab.id, rowId, colId))
    precedents = engine.precedents(tab.id, rowId, colId)
    dependents = engine.dependents(tab.id, rowId, colId)
  } catch {
    // Engine unavailable: show what the raw cell holds.
  }
  const spillAnchor = info.spilledFrom
    ? (() => {
        const idx = axisIndex(tab)
        const ar = idx.row.get(info.spilledFrom!.row),
          ac = idx.col.get(info.spilledFrom!.col)
        return ar === undefined || ac === undefined ? null : { r: ar, c: ac }
      })()
    : null
  return (
    <section className="sp" aria-labelledby="sp-audit-h">
      <h3 id="sp-audit-h" className="sp-h">
        Formula audit · {formatCell(r, c)}
      </h3>
      <dl className="sp-dl">
        <dt>Formula</dt>
        <dd>
          <code>{isFormula(raw) ? raw : raw ? 'None (value: ' + raw + ')' : 'None'}</code>
        </dd>
        <dt>Result</dt>
        <dd>{value === '' ? <span className="sp-muted">Blank</span> : value}</dd>
      </dl>
      {spillAnchor && (
        <p className="sp-muted">
          This cell shows part of an array from{' '}
          <button
            type="button"
            className="sp-link"
            onClick={() =>
              ctx.select({ r0: spillAnchor.r, c0: spillAnchor.c, r1: spillAnchor.r, c1: spillAnchor.c })
            }
          >
            {formatCell(spillAnchor.r, spillAnchor.c)}
          </button>
          .
        </p>
      )}
      {info.error && (
        <div className="sp-warn" role="note">
          <p>
            <strong>{info.error.code}</strong> {explainError(info.error)}
          </p>
          {info.cycle && info.cycle.length > 0 && <p>Cycle: {info.cycle.join(' → ')}</p>}
        </div>
      )}
      <h4 className="sp-h4">Precedents (cells this formula reads)</h4>
      {precedents.length === 0 ? (
        <p className="sp-muted">None</p>
      ) : (
        <ul className="sp-list" aria-label="Precedents">
          {precedents.slice(0, 200).map((p, i) => (
            <li key={i}>
              <button type="button" className="sp-link" onClick={() => ctx.select(p.rect, p.tab)}>
                {p.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h4 className="sp-h4">Dependents (formulas that read this cell)</h4>
      {dependents.length === 0 ? (
        <p className="sp-muted">None</p>
      ) : (
        <ul className="sp-list" aria-label="Dependents">
          {dependents.slice(0, 200).map((d, i) => {
            const t = findTab(ctx.file, d.tab)
            const idx = t ? axisIndex(t) : null
            const dr = idx?.row.get(d.row),
              dc = idx?.col.get(d.col)
            const ok = dr !== undefined && dc !== undefined
            return (
              <li key={i}>
                <button
                  type="button"
                  className="sp-link"
                  disabled={!ok}
                  onClick={() => ok && ctx.select({ r0: dr!, c0: dc!, r1: dr!, c1: dc! }, d.tab)}
                >
                  {d.label ||
                    (t && ok ? rangeLabel(t.name, { r0: dr!, c0: dc!, r1: dr!, c1: dc! }) : '#REF!')}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
