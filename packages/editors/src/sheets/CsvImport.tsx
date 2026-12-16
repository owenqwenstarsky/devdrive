// CSV/TSV import with a preview (delimiter, encoding, inferred types, leading zeros, destination) and
// safe CSV export of displayed values.
import { useMemo, useState } from 'react'
import { columnName } from './addresses'
import { useSheet, type SheetContext } from './context'
import { exportCsv, importCsvOps, previewCsv, type CsvPreview, type ImportOptions } from './csv'
import { ReadOnlyNote } from './NamedRanges'

const DELIMITERS = [
  { value: '', label: 'Detect automatically' },
  { value: ',', label: 'Comma' },
  { value: ';', label: 'Semicolon' },
  { value: '\t', label: 'Tab' },
  { value: '|', label: 'Pipe' },
]
const ENCODINGS = [
  { value: '', label: 'Detect automatically' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'utf-16le', label: 'UTF-16 LE' },
  { value: 'utf-16be', label: 'UTF-16 BE' },
  { value: 'windows-1252', label: 'Western (Windows-1252)' },
]
const TYPE_LABEL: Record<string, string> = {
  number: 'Number',
  date: 'Date',
  boolean: 'TRUE/FALSE',
  text: 'Text',
  id: 'ID (keeps zeros)',
  empty: 'Empty',
}

/** Download the current tab (used range) as CSV of displayed values with formula-like text escaped. */
export function downloadCsv(ctx: SheetContext) {
  const text = exportCsv(ctx.file, ctx.engine, ctx.tab.id)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  a.download = (ctx.tab.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Sheet') + '.csv'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export function CsvImportPanel() {
  const ctx = useSheet()
  const editable = !ctx.readOnly
  const [bytes, setBytes] = useState<Uint8Array | null>(null)
  const [fileName, setFileName] = useState('')
  const [delimiter, setDelimiter] = useState('')
  const [encoding, setEncoding] = useState('')
  const [keepZeros, setKeepZeros] = useState(true)
  const [destination, setDestination] = useState<ImportOptions['destination']>('new')
  const [readError, setReadError] = useState('')
  const preview = useMemo((): { p?: CsvPreview; error?: string } => {
    if (!bytes) return {}
    try {
      return {
        p: previewCsv(bytes, {
          ...(delimiter ? { delimiter } : {}),
          ...(encoding ? { encoding } : {}),
        }),
      }
    } catch (e) {
      return { error: (e as Error).message || 'This file could not be read as CSV.' }
    }
  }, [bytes, delimiter, encoding])
  const p = preview.p

  function run() {
    if (!p) return
    const { ops, tabId, warnings } = importCsvOps(ctx.file, p.rows, {
      destination,
      tabId: ctx.tab.id,
      at: ctx.selection.active,
      keepLeadingZeros: keepZeros,
      name: fileName.replace(/\.(csv|tsv|txt)$/i, '').slice(0, 90) || 'Imported',
    })
    if (!ctx.apply(ops, 'Import CSV')) return
    for (const w of warnings) ctx.notify(w)
    const at = destination === 'insert' ? ctx.selection.active : { r: 0, c: 0 }
    ctx.select({ r0: at.r, c0: at.c, r1: at.r, c1: at.c }, tabId)
    setBytes(null)
    setFileName('')
  }

  const width = p ? Math.max(0, ...p.rows.slice(0, 20).map((r) => r.length)) : 0
  return (
    <section className="sp" aria-labelledby="sp-csv-h">
      <h3 id="sp-csv-h" className="sp-h">
        Import CSV
      </h3>
      {!editable && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      <label className="sp-field">
        <span>File (.csv, .tsv, .txt)</span>
        <input
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
          disabled={!editable}
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            try {
              setReadError('')
              setFileName(f.name)
              setBytes(new Uint8Array(await f.arrayBuffer()))
            } catch {
              setReadError('The file could not be read.')
            }
          }}
        />
      </label>
      {(readError || preview.error) && (
        <p className="sp-error" role="alert">
          {readError || preview.error}
        </p>
      )}
      {p && (
        <div className="sp-stack">
          <div className="sp-row sp-wrap">
            <label className="sp-field">
              <span>Separator</span>
              <select value={delimiter} onChange={(e) => setDelimiter(e.target.value)}>
                {DELIMITERS.map((d) => (
                  <option key={d.label} value={d.value}>
                    {d.label}
                    {!delimiter && d.value === ''
                      ? ' (' +
                        (DELIMITERS.find((x) => x.value === p.delimiter)?.label ?? p.delimiter) +
                        ')'
                      : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="sp-field">
              <span>Encoding</span>
              <select value={encoding} onChange={(e) => setEncoding(e.target.value)}>
                {ENCODINGS.map((d) => (
                  <option key={d.label} value={d.value}>
                    {d.label}
                    {!encoding && d.value === '' ? ' (' + p.encoding + ')' : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="sp-check">
            <input
              type="checkbox"
              checked={keepZeros}
              onChange={(e) => setKeepZeros(e.target.checked)}
            />
            Keep leading zeros (store numbers like 00123 as text)
          </label>
          <fieldset className="sp-fieldset">
            <legend>Destination</legend>
            <label className="sp-check">
              <input
                type="radio"
                name="sp-csv-dest"
                checked={destination === 'new'}
                onChange={() => setDestination('new')}
              />
              New tab
            </label>
            <label className="sp-check">
              <input
                type="radio"
                name="sp-csv-dest"
                checked={destination === 'replace'}
                onChange={() => setDestination('replace')}
              />
              Replace {ctx.tab.name}
            </label>
            <label className="sp-check">
              <input
                type="radio"
                name="sp-csv-dest"
                checked={destination === 'insert'}
                onChange={() => setDestination('insert')}
              />
              Insert at {columnName(ctx.selection.active.c) + (ctx.selection.active.r + 1)}
            </label>
          </fieldset>
          {destination === 'replace' && (
            <p className="sp-warn" role="note">
              All cells on {ctx.tab.name} will be replaced. You can undo this.
            </p>
          )}
          <p className="sp-muted" aria-live="polite">
            {p.rows.length} rows
            {p.blankRows ? ', ' + p.blankRows + ' blank rows kept' : ''}
            {p.formulaCells
              ? ', ' +
                p.formulaCells +
                ' cells starting with = + - @ imported as text (formulas are not run)'
              : ''}
            .
          </p>
          <div className="sp-table-scroll">
            <table className="sp-table">
              <caption className="sp-sr">Preview of the first 20 rows</caption>
              <thead>
                <tr>
                  <th scope="col" />
                  {Array.from({ length: width }, (_, c) => (
                    <th key={c} scope="col">
                      {columnName(c)}
                      <small className="sp-type">{TYPE_LABEL[p.types[c] ?? 'text'] ?? p.types[c]}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.rows.slice(0, 20).map((row, r) => (
                  <tr key={r}>
                    <th scope="row">{r + 1}</th>
                    {Array.from({ length: width }, (_, c) => (
                      <td key={c}>{row[c] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="sp-row">
            <span className="sp-grow" />
            <button
              type="button"
              className="sp-btn"
              onClick={() => {
                setBytes(null)
                setFileName('')
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="sp-btn sp-primary"
              disabled={!editable || !p.rows.length}
              onClick={run}
            >
              Import
            </button>
          </div>
        </div>
      )}
      <h4 className="sp-h4">Export</h4>
      <button type="button" className="sp-btn" onClick={() => downloadCsv(ctx)}>
        Download {ctx.tab.name} as CSV
      </button>
    </section>
  )
}
