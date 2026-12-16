import { Bold, Download, Upload, ChartLine, Plus } from 'lucide-react'
import { useState, useMemo } from 'react'
import Papa from 'papaparse'
import { calculator, address } from '../formulas'
import { download, sheet, type Sheet, type Tool } from '../session/legacy'
export function Sheets({ data, change, props }: Tool) {
  const [tab, set] = useState(0),
    [cell, focus] = useState('A1'),
    [editing, edit] = useState(false)
  const page = data.sheets[Math.min(tab, data.sheets.length - 1)],
    { cells, bold } = page
  const calc = useMemo(() => calculator(cells), [cells])
  const update = (p: Partial<Sheet>) =>
    change({ sheets: data.sheets.map((v, i) => (i === tab ? { ...v, ...p } : v)) })
  const write = (key: string, value: string) => update({ cells: { ...cells, [key]: value } })
  const rows = Array.from({ length: 100 }, (_, i) => Array.from({ length: 26 }, (_, j) => address(j, i)))
  const nums = rows
    .map((r) => calc(r[cell.charCodeAt(0) - 65]))
    .filter((t) => t && Number.isFinite(+t))
    .map(Number)
  const low = Math.min(...nums, 0),
    span = Math.max(...nums, 1) - low
  function append(next: Sheet) {
    change({ sheets: [...data.sheets, next] })
    set(data.sheets.length)
  }
  return (
    <>
      <div className="row scroll tools formula">
        <span className="cell-name" aria-label="Selected cell">
          {cell}
        </span>
        <span className="fx" aria-hidden>
          ƒx
        </span>
        <input
          className="grow"
          aria-label="Cell value"
          placeholder="Enter a value or formula, e.g. =SUM(B2:B5)"
          value={cells[cell] || ''}
          onChange={(e) => write(cell, e.target.value)}
        />
        <button
          className="toggle"
          aria-pressed={bold.includes(cell)}
          aria-label="Bold"
          title="Bold"
          onClick={() =>
            update({ bold: bold.includes(cell) ? bold.filter((t) => t !== cell) : [...bold, cell] })
          }
        >
          <Bold />
        </button>
        <button
          className="toggle"
          aria-pressed={page.chart}
          title="Chart the selected column"
          onClick={() => update({ chart: !page.chart })}
        >
          <ChartLine /> Chart column
        </button>
        <span className="sep" />
        <button
          title="Download this sheet as CSV"
          onClick={() =>
            download(
              Papa.unparse(
                rows.map((r) => r.map((k) => calc(k))),
                { escapeFormulae: true },
              ),
              page.name + '.csv',
            )
          }
        >
          <Download /> Export CSV
        </button>
        <label title="Import a CSV file as a new sheet">
          <Upload /> Import CSV
          <input
            type="file"
            accept=".csv"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file)
                void props.run(async () => {
                  const result = Papa.parse<string[]>(await file.text(), { skipEmptyLines: true })
                  if (
                    result.errors.length ||
                    result.data.length > 100 ||
                    result.data.some((r) => r.length > 26)
                  )
                    throw Error('Check CSV format. Maximum 100 × 26.')
                  const next = sheet(file.name)
                  result.data.forEach((r, i) => r.forEach((v, j) => (next.cells[address(j, i)] = v)))
                  append(next)
                })
            }}
          />
        </label>
      </div>
      {page.chart && (
        <figure className="chart-card">
          <small>
            Column {cell.charAt(0)} ·{' '}
            {nums.length
              ? nums.length + ' numeric ' + (nums.length === 1 ? 'value' : 'values')
              : 'No numbers to chart in this column yet'}
          </small>
          <svg className="chart" viewBox="0 0 600 110" preserveAspectRatio="none" role="img">
            <title>{'Line chart of column ' + cell.charAt(0)}</title>
            <line x1="0" x2="600" y1="105" y2="105" stroke="#2a2b2e" />
            <polyline
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.5"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              points={nums
                .map((n, i) =>
                  [(i * 590) / Math.max(1, nums.length - 1), 105 - (100 * (n - low)) / span].join(','),
                )
                .join(' ')}
            />
          </svg>
        </figure>
      )}
      <div className="workbook">
        <table>
          <thead>
            <tr>
              <th />
              {rows[0].map((k) => (
                <th key={k}>{k[0]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th>{i + 1}</th>
                {r.map((k) => (
                  <td key={k}>
                    <input
                      aria-label={k}
                      style={{ fontWeight: bold.includes(k) ? 700 : 400 }}
                      onFocus={() => {
                        focus(k)
                        edit(true)
                      }}
                      onBlur={() => edit(false)}
                      value={cell === k && editing ? cells[k] || '' : calc(k)}
                      onChange={(e) => write(k, e.target.value)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav className="sheet-tabs" aria-label="Sheets">
        {data.sheets.map((v, i) => (
          <button
            key={i}
            aria-current={i === tab ? 'page' : undefined}
            className={i === tab ? 'active' : ''}
            onClick={() => set(i)}
          >
            {v.name}
          </button>
        ))}
        <button
          className="add"
          aria-label="Add sheet"
          title="Add sheet"
          onClick={() => append(sheet('Sheet ' + (data.sheets.length + 1)))}
        >
          <Plus />
        </button>
      </nav>
    </>
  )
}
