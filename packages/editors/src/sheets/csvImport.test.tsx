// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { downloadBlob } from '../../../ui/src/platform'
import type { CsvPreview } from './csv'
import { CsvImportPanel, downloadCsv } from './CsvImport'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  mountPanel,
  selectOption,
  type Harness,
} from './panels.test-utils'
import { single } from './selection'

vi.mock('../../../ui/src/platform', () => ({ downloadBlob: vi.fn(() => true) }))

// previewCsv runs for real unless a test sets `previewOverride` (to force a parse failure or an unusual
// preview the real parser never produces).
const csvMock = vi.hoisted(() => ({ previewOverride: null as null | (() => unknown) }))
vi.mock('./csv', async (importOriginal) => {
  const real = await importOriginal<typeof import('./csv')>()
  return {
    ...real,
    previewCsv: (...args: Parameters<typeof real.previewCsv>) =>
      csvMock.previewOverride ? csvMock.previewOverride() : real.previewCsv(...args),
  }
})

beforeEach(() => {
  csvMock.previewOverride = null
  vi.mocked(downloadBlob).mockClear()
})
afterEach(cleanup)

const mount = (patch = {}, opts = {}) => mountPanel(() => <CsvImportPanel />, budgetFile(), patch, opts)

/** A File-like object read entirely in memory. */
function memFile(name: string, content: string | Uint8Array) {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  return { name, arrayBuffer: async () => bytes.slice().buffer }
}

async function choose(h: Harness, file: unknown) {
  const input = h.el.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { value: file ? [file] : [], configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

const previewRows = (h: Harness) =>
  [...h.el.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.querySelectorAll('td')].map((td) => td.textContent),
  )
const headerTypes = (h: Harness) => [...h.el.querySelectorAll('thead small')].map((s) => s.textContent)
const tabNames = (h: Harness) => h.file().tabs.map((t) => t.name)
const cellsOf = (h: Harness, name: string) => {
  const tab = h.file().tabs.find((t) => t.name === name)!
  const out: Record<string, string | undefined> = {}
  tab.rows.forEach((r, i) =>
    tab.cols.forEach((c, j) => {
      const v = tab.cells[r + ':' + c]?.v
      if (v !== undefined) out[i + ',' + j] = v
    }),
  )
  return out
}

describe('CsvImportPanel: preview', () => {
  test('previews a chosen file with detected separator, encoding and column types', async () => {
    const h = mount()
    expect(h.el.querySelector('table')).toBeNull()
    await choose(h, memFile('sales.csv', 'Name,Qty,Code\nPens,3,007\nInk,,012\n'))
    expect(previewRows(h)).toEqual([
      ['Name', 'Qty', 'Code'],
      ['Pens', '3', '007'],
      ['Ink', '', '012'],
    ])
    expect(headerTypes(h)).toEqual(['Text', 'Number', 'ID (keeps zeros)'])
    const sep = field<HTMLSelectElement>(h.el, 'Separator')
    expect(sep.options[0].textContent).toBe('Detect automatically (Comma)')
    const enc = field<HTMLSelectElement>(h.el, 'Encoding')
    expect(enc.options[0].textContent).toBe('Detect automatically (utf-8)')
    expect(h.el.querySelector('[aria-live="polite"]')!.textContent).toBe('3 rows.')
  })

  test('choosing a separator and encoding re-parses the preview', async () => {
    const h = mount()
    await choose(h, memFile('x.txt', 'a;b,c\n1;2,3\n'))
    selectOption(field<HTMLSelectElement>(h.el, 'Separator'), ',')
    expect(previewRows(h)[0]).toEqual(['a;b', 'c'])
    // Once chosen, the "detect" option no longer names the detected value.
    expect(field<HTMLSelectElement>(h.el, 'Separator').options[0].textContent).toBe(
      'Detect automatically',
    )
    selectOption(field<HTMLSelectElement>(h.el, 'Separator'), ';')
    expect(previewRows(h)[0]).toEqual(['a', 'b,c'])
    selectOption(field<HTMLSelectElement>(h.el, 'Encoding'), 'windows-1252')
    expect(field<HTMLSelectElement>(h.el, 'Encoding').options[0].textContent).toBe(
      'Detect automatically',
    )
    expect(previewRows(h)[1]).toEqual(['1', '2,3'])
  })

  test('decodes Windows-1252 bytes when that encoding is chosen', async () => {
    const h = mount()
    // "Caf\xe9,\x80" — é and € in Windows-1252.
    await choose(h, memFile('w.csv', new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x80, 0x0a])))
    selectOption(field<HTMLSelectElement>(h.el, 'Encoding'), 'windows-1252')
    expect(previewRows(h)[0]).toEqual(['Café', '€'])
  })

  test('summarises blank rows and formula-like cells', async () => {
    const h = mount()
    await choose(h, memFile('f.csv', 'a,b\n\n=SUM(1),@x\n'))
    expect(h.el.querySelector('[aria-live="polite"]')!.textContent).toBe(
      '3 rows, 1 blank rows kept, 2 cells starting with = + - @ imported as text (formulas are not run).',
    )
  })

  test('choosing no file leaves the panel unchanged', async () => {
    const h = mount()
    await choose(h, null)
    expect(h.el.querySelector('table')).toBeNull()
    expect(h.el.querySelector('[role="alert"]')).toBeNull()
  })

  test('a file that cannot be read shows an error', async () => {
    const h = mount()
    await choose(h, {
      name: 'broken.csv',
      arrayBuffer: () => Promise.reject(new Error('io')),
    })
    expect(h.el.querySelector('[role="alert"]')!.textContent).toBe('The file could not be read.')
    expect(h.el.querySelector('table')).toBeNull()
  })

  test('a parse failure shows its message, or a fallback when it has none', async () => {
    const h = mount()
    csvMock.previewOverride = () => {
      throw new Error('Bad bytes')
    }
    await choose(h, memFile('a.csv', 'x'))
    expect(h.el.querySelector('[role="alert"]')!.textContent).toBe('Bad bytes')
    csvMock.previewOverride = () => {
      throw new Error('')
    }
    await choose(h, memFile('b.csv', 'y'))
    expect(h.el.querySelector('[role="alert"]')!.textContent).toBe('This file could not be read as CSV.')
  })

  test('unknown delimiters and column types are shown as-is', async () => {
    const h = mount()
    const odd: CsvPreview = {
      rows: [['a', 'b', 'c']],
      delimiter: ':',
      encoding: 'utf-8',
      types: ['mystery' as never, undefined as never],
      header: false,
      blankRows: 0,
      formulaCells: 0,
    }
    csvMock.previewOverride = () => odd
    await choose(h, memFile('odd.csv', 'a:b:c'))
    expect(field<HTMLSelectElement>(h.el, 'Separator').options[0].textContent).toBe(
      'Detect automatically (:)',
    )
    expect(headerTypes(h)).toEqual(['mystery', 'Text', 'Text'])
  })

  test('cancel clears the preview', async () => {
    const h = mount()
    await choose(h, memFile('a.csv', 'a,b\n1,2\n'))
    click(button(h.el, 'Cancel'))
    expect(h.el.querySelector('table')).toBeNull()
    expect(h.apply).not.toHaveBeenCalled()
  })
})

describe('CsvImportPanel: import', () => {
  test('imports into a new tab named after the file and selects its first cell', async () => {
    const h = mount()
    await choose(h, memFile('Q3 sales.CSV', 'Item,Code\nPen,007\n'))
    click(button(h.el, 'Import'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.apply.mock.calls[0][1]).toBe('Import CSV')
    expect(tabNames(h)).toEqual(['Budget', 'Q3 sales'])
    // Leading zeros are kept by default.
    expect(cellsOf(h, 'Q3 sales')).toEqual({ '0,0': 'Item', '0,1': 'Code', '1,0': 'Pen', '1,1': '007' })
    const newTab = h.file().tabs[1].id
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 0, c0: 0, r1: 0, c1: 0 }, newTab)
    expect(h.ctx().notify).not.toHaveBeenCalled()
    // The preview is cleared after importing.
    expect(h.el.querySelector('table')).toBeNull()
  })

  test('a file without a usable name imports into "Imported"; leading zeros can be dropped', async () => {
    const h = mount()
    await choose(h, memFile('.csv', 'Code\n007\n'))
    click(field(h.el, 'Keep leading zeros'))
    click(button(h.el, 'Import'))
    expect(tabNames(h)).toEqual(['Budget', 'Imported'])
    expect(cellsOf(h, 'Imported')).toEqual({ '0,0': 'Code', '1,0': '7' })
  })

  test('replacing the tab warns first and notifies about formula-like cells', async () => {
    const h = mount()
    await choose(h, memFile('r.csv', 'x,y\n=1+1,2\n'))
    expect(h.el.querySelector('.sp-warn')).toBeNull()
    click(field(h.el, 'Replace Budget'))
    expect(h.el.querySelector('.sp-warn')!.textContent).toBe(
      'All cells on Budget will be replaced. You can undo this.',
    )
    click(button(h.el, 'Import'))
    expect(tabNames(h)).toEqual(['Budget'])
    expect(cellsOf(h, 'Budget')).toEqual({ '0,0': 'x', '0,1': 'y', '1,0': "'=1+1", '1,1': '2' })
    expect(h.ctx().notify).toHaveBeenCalledWith('1 cell looks like a formula and was imported as text.')
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 0, c0: 0, r1: 0, c1: 0 }, 't0')
  })

  test('inserting writes at the active cell and selects it', async () => {
    const h = mount({ selection: single(5, 2) })
    await choose(h, memFile('i.csv', 'p,q\n'))
    click(field(h.el, 'Insert at C6'))
    click(button(h.el, 'Import'))
    const c = cellsOf(h, 'Budget')
    expect(c['5,2']).toBe('p')
    expect(c['5,3']).toBe('q')
    expect(c['0,0']).toBe('Category')
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 5, c0: 2, r1: 5, c1: 2 }, 't0')
    // Switching back to "New tab" is possible before importing another file.
    await choose(h, memFile('j.csv', 'z\n'))
    click(field(h.el, 'Insert at'))
    click(field(h.el, 'New tab'))
    click(button(h.el, 'Import'))
    expect(tabNames(h)).toEqual(['Budget', 'j'])
  })

  test('a blocked import keeps the preview and does not select or notify', async () => {
    const h = mount({}, { applyResult: false })
    await choose(h, memFile('b.csv', '=1\n'))
    click(button(h.el, 'Import'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.ctx().notify).not.toHaveBeenCalled()
    expect(h.ctx().select).not.toHaveBeenCalled()
    expect(h.el.querySelector('table')).not.toBeNull()
  })

  test('an empty file previews no rows and cannot be imported', async () => {
    const h = mount()
    await choose(h, memFile('empty.csv', ''))
    expect(h.el.querySelector('[aria-live="polite"]')!.textContent).toBe('0 rows.')
    expect(button(h.el, 'Import').disabled).toBe(true)
  })

  test('viewers cannot choose a file or import', async () => {
    const h = mount({ readOnly: true, readOnlyReason: 'View only' })
    expect(h.el.querySelector('[role="note"]')).not.toBeNull()
    expect(h.el.querySelector<HTMLInputElement>('input[type=file]')!.disabled).toBe(true)
    // Even if a file arrives (e.g. dropped), importing stays disabled.
    await choose(h, memFile('a.csv', 'a\n'))
    expect(button(h.el, 'Import').disabled).toBe(true)
  })
})

describe('CSV export', () => {
  test('the export button downloads the tab’s displayed values', async () => {
    const h = mount()
    click(button(h.el, 'Download Budget as CSV'))
    expect(downloadBlob).toHaveBeenCalledTimes(1)
    const [blob, name] = vi.mocked(downloadBlob).mock.calls[0]
    expect(name).toBe('Budget.csv')
    expect(blob.type).toBe('text/csv;charset=utf-8')
    expect(await blob.text()).toBe('Category,Amount\r\nTravel,1200\r\nHardware,3400\r\nTravel,50')
  })

  test('file names drop characters that are unsafe in file names', () => {
    const h = mount()
    downloadCsv({ ...h.ctx(), tab: { ...h.ctx().tab, name: ' Q1/Q2*?plan: ' } })
    expect(vi.mocked(downloadBlob).mock.calls[0][1]).toBe('Q1 Q2 plan.csv')
    downloadCsv({ ...h.ctx(), tab: { ...h.ctx().tab, name: '<>|' } })
    expect(vi.mocked(downloadBlob).mock.calls[1][1]).toBe('Sheet.csv')
  })
})
