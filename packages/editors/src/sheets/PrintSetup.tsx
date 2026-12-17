// Print setup (area, repeated header rows, scale, paper, page breaks) and printing through print CSS.
import { useMemo, useState } from 'react'
import type { PrintSetup } from '../model/v2'
import { cellKey, rangeLabel, rectEquals, resolveRange, toRangeRef } from './addresses'
import { displayScalar } from './calc/values'
import { useSheet, type SheetContext } from './context'
import { displayText } from './format'
import { tabFieldOps } from './operations'
import { paginate } from './printLayout'
import { current } from './selection'

export const DEFAULT_PRINT: PrintSetup = {
  repeatRows: 0,
  scale: 'fit-width',
  orientation: 'portrait',
  size: 'letter',
  gridlines: true,
  breaks: [],
}

const SIZES: PrintSetup['size'][] = ['letter', 'legal', 'a4', 'a5', 'tabloid']
const SIZE_LABEL: Record<PrintSetup['size'], string> = {
  letter: 'Letter',
  legal: 'Legal',
  a4: 'A4',
  a5: 'A5',
  tabloid: 'Tabloid',
}

function layout(ctx: SheetContext, setup: PrintSetup) {
  const z = ctx.geometry.zoom || 1
  return paginate(ctx.file, ctx.tab.id, setup, {
    rowHeight: (r) => ctx.geometry.rowHeight(r) / z,
    colWidth: (c) => ctx.geometry.colWidth(c) / z,
    selection: current(ctx.selection),
  })
}

function cellText(ctx: SheetContext, r: number, c: number) {
  const rowId = ctx.tab.rows[r],
    colId = ctx.tab.cols[c]
  try {
    return displayText(ctx.file, ctx.engine, ctx.tab.id, rowId, colId)
  } catch {
    try {
      return displayScalar(ctx.engine.value(ctx.tab.id, rowId, colId))
    } catch {
      return ctx.tab.cells[cellKey(rowId, colId)]?.v ?? ''
    }
  }
}

/** Render print-only pages for the current tab and open the browser's print dialog. */
export function printSheet(ctx: SheetContext, override?: PrintSetup) {
  const setup = override ?? ctx.tab.print ?? DEFAULT_PRINT
  const { pages, scale } = layout(ctx, setup)
  if (typeof document === 'undefined') return 0
  document.querySelectorAll('.sheet-print, style[data-sheet-print]').forEach((n) => n.remove())
  const root = document.createElement('div')
  root.className = 'sheet-print'
  root.setAttribute('aria-hidden', 'true')
  const z = ctx.geometry.zoom || 1
  for (const page of pages) {
    const section = document.createElement('section')
    section.className = 'sheet-print-page'
    const table = document.createElement('table')
    table.className = setup.gridlines ? 'sheet-print-grid' : ''
    table.style.zoom = String(scale)
    const colgroup = document.createElement('colgroup')
    let width = 0
    for (const c of page.cols) {
      const col = document.createElement('col')
      const w = ctx.geometry.colWidth(c) / z
      col.style.width = w + 'px'
      width += w
      colgroup.appendChild(col)
    }
    table.appendChild(colgroup)
    // An explicit width keeps the planned column widths: the app's global `table { width: 100% }`
    // would otherwise stretch a fixed-layout table's columns across the page.
    table.style.width = width + 'px'
    const addRows = (rows: number[], parent: HTMLElement, header: boolean) => {
      for (const r of rows) {
        const tr = document.createElement('tr')
        for (const c of page.cols) {
          const td = document.createElement(header ? 'th' : 'td')
          td.textContent = cellText(ctx, r, c)
          tr.appendChild(td)
        }
        parent.appendChild(tr)
      }
    }
    if (page.repeatRows.length) {
      const thead = document.createElement('thead')
      addRows(page.repeatRows, thead, true)
      table.appendChild(thead)
    }
    const tbody = document.createElement('tbody')
    addRows(page.rows, tbody, false)
    table.appendChild(tbody)
    section.appendChild(table)
    root.appendChild(section)
  }
  const style = document.createElement('style')
  style.setAttribute('data-sheet-print', '')
  style.textContent = `@page { size: ${setup.size} ${setup.orientation}; margin: 0.5in; }`
  document.head.appendChild(style)
  document.body.appendChild(root)
  let fallback: ReturnType<typeof setTimeout> | undefined
  const cleanup = () => {
    clearTimeout(fallback)
    root.remove()
    style.remove()
    window.removeEventListener('afterprint', cleanup)
  }
  window.addEventListener('afterprint', cleanup)
  // afterprint normally cleans up. print() does not block everywhere (Safari, some desktop shells),
  // so the fallback waits long enough not to empty a print dialog that is still open; the pages are
  // hidden on screen meanwhile, and the next print replaces them.
  fallback = setTimeout(cleanup, 60_000)
  try {
    window.print()
  } catch {
    cleanup()
  }
  return pages.length
}

export function PrintPanel() {
  const ctx = useSheet()
  const { tab } = ctx
  const editable = !ctx.readOnly
  const [local, setLocal] = useState<PrintSetup>(() => tab.print ?? DEFAULT_PRINT)
  // Editors share print settings through the file; viewers keep them for this session only.
  const setup = editable ? (tab.print ?? local) : local
  const change = (patch: Partial<PrintSetup>) => {
    const next: PrintSetup = { ...setup, ...patch }
    if (!('range' in patch) && setup.range) next.range = setup.range
    if ('range' in patch && patch.range === undefined) delete next.range
    setLocal(next)
    if (editable) ctx.apply(tabFieldOps(ctx.file, tab.id, 'print', next), 'Print setup')
  }
  const whole = { r0: 0, c0: 0, r1: tab.rows.length - 1, c1: tab.cols.length - 1 }
  const area = setup.range ? resolveRange(tab, setup.range) : null
  const areaKind = !setup.range ? 'used' : area && rectEquals(area, whole) ? 'tab' : 'range'
  const result = useMemo(() => {
    try {
      return layout(ctx, setup)
    } catch {
      return null
    }
  }, [ctx.file, ctx.engine.generation, setup, ctx.selection])
  const activeRow = tab.rows[ctx.selection.active.r]
  const hasBreak = setup.breaks.includes(activeRow)
  const scaleKind = typeof setup.scale === 'number' ? 'custom' : setup.scale

  return (
    <section className="sp" aria-labelledby="sp-print-h">
      <h3 id="sp-print-h" className="sp-h">
        Print
      </h3>
      {!editable && (
        <p className="sp-muted">Print settings you change here are not saved to the file.</p>
      )}
      <fieldset className="sp-fieldset">
        <legend>Print area</legend>
        <label className="sp-check">
          <input
            type="radio"
            name="sp-print-area"
            checked={areaKind === 'used'}
            onChange={() => change({ range: undefined })}
          />
          Cells with data
        </label>
        <label className="sp-check">
          <input
            type="radio"
            name="sp-print-area"
            checked={areaKind === 'range'}
            onChange={() => change({ range: toRangeRef(tab, current(ctx.selection)) })}
          />
          {areaKind === 'range' && area
            ? 'Range ' + rangeLabel(undefined, area)
            : 'Selected cells ' + rangeLabel(undefined, current(ctx.selection))}
        </label>
        {areaKind === 'range' && (
          <button
            type="button"
            className="sp-link"
            onClick={() => change({ range: toRangeRef(tab, current(ctx.selection)) })}
          >
            Use current selection {rangeLabel(undefined, current(ctx.selection))}
          </button>
        )}
        <label className="sp-check">
          <input
            type="radio"
            name="sp-print-area"
            checked={areaKind === 'tab'}
            onChange={() => change({ range: toRangeRef(tab, whole) })}
          />
          Whole tab
        </label>
      </fieldset>
      <label className="sp-field">
        <span>Repeat header rows on every page</span>
        <input
          type="number"
          min={0}
          max={100}
          value={setup.repeatRows}
          onChange={(e) =>
            change({ repeatRows: Math.max(0, Math.min(100, Math.floor(Number(e.target.value) || 0))) })
          }
        />
      </label>
      <div className="sp-row sp-wrap">
        <label className="sp-field">
          <span>Scale</span>
          <select
            value={scaleKind}
            onChange={(e) =>
              change({
                scale:
                  e.target.value === 'custom'
                    ? 100
                    : (e.target.value as Exclude<PrintSetup['scale'], number>),
              })
            }
          >
            <option value="actual">Actual size</option>
            <option value="fit-width">Fit to width</option>
            <option value="fit-height">Fit to height</option>
            <option value="fit-page">Fit to page</option>
            <option value="custom">Custom percent</option>
          </select>
        </label>
        {typeof setup.scale === 'number' && (
          <label className="sp-field">
            <span>Percent</span>
            <input
              type="number"
              min={10}
              max={400}
              value={setup.scale}
              onChange={(e) =>
                change({ scale: Math.max(10, Math.min(400, Number(e.target.value) || 100)) })
              }
            />
          </label>
        )}
      </div>
      <div className="sp-row sp-wrap">
        <label className="sp-field">
          <span>Paper size</span>
          <select
            value={setup.size}
            onChange={(e) => change({ size: e.target.value as PrintSetup['size'] })}
          >
            {SIZES.map((s) => (
              <option key={s} value={s}>
                {SIZE_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="sp-field">
          <span>Orientation</span>
          <select
            value={setup.orientation}
            onChange={(e) => change({ orientation: e.target.value as PrintSetup['orientation'] })}
          >
            <option value="portrait">Portrait</option>
            <option value="landscape">Landscape</option>
          </select>
        </label>
      </div>
      <label className="sp-check">
        <input
          type="checkbox"
          checked={setup.gridlines}
          onChange={(e) => change({ gridlines: e.target.checked })}
        />
        Print gridlines
      </label>
      <div className="sp-row">
        <button
          type="button"
          className="sp-btn"
          disabled={!activeRow}
          onClick={() =>
            change({
              breaks: hasBreak
                ? setup.breaks.filter((b) => b !== activeRow)
                : [...setup.breaks, activeRow],
            })
          }
        >
          {hasBreak ? 'Remove page break above row ' : 'Insert page break above row '}
          {ctx.selection.active.r + 1}
        </button>
        {setup.breaks.length > 0 && (
          <button type="button" className="sp-btn" onClick={() => change({ breaks: [] })}>
            Clear page breaks
          </button>
        )}
      </div>
      <p className="sp-muted" aria-live="polite">
        {result
          ? result.pages.length
            ? result.pages.length +
              (result.pages.length === 1 ? ' page' : ' pages') +
              ' at ' +
              Math.round(result.scale * 100) +
              '%'
            : 'Nothing to print'
          : 'Page count unavailable'}
      </p>
      <button
        type="button"
        className="sp-btn sp-primary"
        disabled={!result?.pages.length}
        onClick={() => printSheet(ctx, setup)}
      >
        Print
      </button>
    </section>
  )
}
