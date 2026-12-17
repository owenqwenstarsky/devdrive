// @vitest-environment jsdom
// Clipboard behaviour of the Workbook: native copy/cut/paste events on the grid editor (fragments,
// HTML, plain text, cut-and-move, values-only paste, charts) and the menu commands, which go through
// execCommand or the async clipboard API.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FRAGMENT_MIME } from '../interop/fragments'
import { sheetFrom } from './calc/testkit'
import { at, clipEvent, pointer, refOf, setupWorkbook } from './workbook.test-utils'

const h = setupWorkbook()
const { mount, key, raw, editor, type, run, flush } = h
const copy = () => clipEvent(editor(), 'copy').data
const cut = () => clipEvent(editor(), 'cut').data
const paste = (data: Record<string, string>) => clipEvent(editor(), 'paste', data)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (document as { execCommand?: unknown }).execCommand
})

describe('copy and paste events', () => {
  test('copy writes a fragment, HTML and TSV; paste of the fragment adjusts formulas', () => {
    mount(sheetFrom({ Budget: { A1: '1', A2: '=A1*2' } }, { rows: 6, cols: 4 }))
    key('ArrowDown', { shiftKey: true })
    const { ev, data } = clipEvent(editor(), 'copy')
    expect(ev.defaultPrevented).toBe(true)
    expect(data['text/plain']).toBe('1\n2')
    expect(data['text/html']).toContain('<table')
    expect(JSON.parse(data[FRAGMENT_MIME]).cells.rows).toHaveLength(2)
    expect(h.container.querySelector('.sg-mark-copy:not(.cut)')).not.toBeNull()
    key('ArrowRight')
    paste(data)
    expect([raw('B1'), raw('B2')]).toEqual(['1', '=B1*2'])
    expect(h.nameBox().value).toBe('B1:B2')
    expect(h.rec.txs.at(-1)?.label).toBe('Paste')
  })

  test('copy of several ranges is refused; whole columns copy only the used part', () => {
    mount(sheetFrom({ Budget: { A1: 'a', A2: 'b' } }, { rows: 6, cols: 4 }))
    key(' ', { ctrlKey: true })
    expect(copy()['text/plain']).toBe('a\nb')
    // A second range added with Ctrl-click.
    pointer(h.cellEl(3, 2)!, 'pointerdown', { ...at(3, 2), ctrlKey: true })
    pointer(h.cellEl(3, 2)!, 'pointerup')
    expect(copy()).toEqual({})
    expect(h.rec.notes).toEqual(['Copy works on one range at a time. Select a single range.'])
  })

  test('copying while editing is left to the text field', () => {
    mount(sheetFrom({ Budget: { A1: 'a' } }, { rows: 6, cols: 4 }))
    type('abc')
    const { ev, data } = clipEvent(editor(), 'copy')
    expect(ev.defaultPrevented).toBe(false)
    expect(data).toEqual({})
    const p = paste({ 'text/plain': 'zzz' })
    expect(p.ev.defaultPrevented).toBe(false)
  })

  test('cut then paste moves the cells', () => {
    mount(sheetFrom({ Budget: { A1: 'x', A2: '=A1' } }, { rows: 6, cols: 4 }))
    const data = cut()
    expect(h.container.querySelector('.sg-mark-copy.cut')).not.toBeNull()
    key('ArrowRight')
    key('ArrowRight')
    paste(data)
    expect(raw('A1')).toBeUndefined()
    expect(raw('C1')).toBe('x')
    // References follow the moved cell.
    expect(raw('A2')).toBe('=C1')
    expect(h.rec.txs.at(-1)?.label).toBe('Move cells')
    expect(h.container.querySelector('.sg-mark-copy')).toBeNull()
  })

  test('outside text is parsed; formula-like values become text with a note', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 6, cols: 4 }))
    paste({ 'text/plain': 'a\t=1+1\n=2\tb' })
    expect([raw('A1'), raw('B1'), raw('A2'), raw('B2')]).toEqual(['a', "'=1+1", "'=2", 'b'])
    expect(h.rec.notes.at(-1)).toMatch(
      / 2 formula-like values were pasted as text because they came from outside DevDrive\.$/,
    )
    key('ArrowDown')
    key('ArrowDown')
    key('ArrowDown')
    paste({ 'text/html': '<table><tr><td>=X</td></tr></table>' })
    expect(raw('A4')).toBe("'=X")
    expect(h.rec.notes.at(-1)).toMatch(
      / 1 formula-like value was pasted as text because they came from outside DevDrive\.$/,
    )
  })

  test('an empty clipboard has nothing to paste; a multi-cell selection is filled by the paste', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 6, cols: 4 }))
    paste({})
    expect(h.rec.notes).toEqual(['Nothing to paste'])
    key('ArrowDown', { shiftKey: true })
    key('ArrowDown', { shiftKey: true })
    paste({ 'text/plain': 'v' })
    expect([raw('A1'), raw('A2'), raw('A3')]).toEqual(['v', 'v', 'v'])
  })

  test('Ctrl+Shift+V pastes values only', () => {
    mount(sheetFrom({ Budget: { A1: '2', A2: '=A1*5' } }, { rows: 6, cols: 4 }))
    key('ArrowDown')
    const data = copy()
    key('ArrowRight')
    key('v', { ctrlKey: true, shiftKey: true })
    paste(data)
    expect(raw('B2')).toBe('10')
    expect(h.rec.txs.at(-1)?.label).toBe('Paste values')
    // The next paste is a normal one again.
    key('ArrowRight')
    paste(data)
    expect(raw('C2')).toBe('=C1*5')
  })

  test('a copy whose fragment was dropped by the clipboard is matched by its text', () => {
    mount(sheetFrom({ Budget: { A1: '3', A2: '=A1+1' } }, { rows: 6, cols: 4 }))
    key('ArrowDown', { shiftKey: true })
    const data = copy()
    key('ArrowRight')
    paste({ 'text/plain': data['text/plain'] })
    expect(raw('B2')).toBe('=B1+1')
  })

  test('read-only: paste explains, cut only copies', () => {
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 6, cols: 4 }), { readOnly: true })
    const data = cut()
    expect(data['text/plain']).toBe('x')
    expect(h.rec.notes).toContain('View only · copied instead of cut')
    expect(h.container.querySelector('.sg-mark-copy:not(.cut)')).not.toBeNull()
    paste(data)
    expect(h.rec.notes.at(-1)).toBe('View only')
    expect(h.rec.txs).toHaveLength(0)
  })

  test('paste over a protected range is refused with the reason', () => {
    const file = sheetFrom({ Budget: {} }, { rows: 6, cols: 4 })
    const t = file.tabs[0]
    t.protected = [
      { id: 'p1', range: refOf(t, 'A1:B2'), editors: [], warningOnly: false, description: 'Totals' },
      { id: 'p2', range: refOf(t, 'C1:D2'), editors: [], warningOnly: false, description: 'More' },
    ]
    mount(file, { owner: false })
    paste({ 'text/plain': '1\t2\t3\t4' })
    expect(h.rec.txs).toHaveLength(0)
    expect(h.rec.notes.at(-1)).toMatch(/\(and 1 more\)$/)
  })
})

describe('charts on the clipboard', () => {
  function chartFile() {
    return sheetFrom(
      { Budget: { A1: 'k', B1: 'v', A2: 'a', B2: '1', A3: 'b', B3: '2' } },
      { rows: 10, cols: 6 },
    )
  }

  test('copying a selected chart writes the chart fragment and its data as text', async () => {
    mount(chartFile())
    await run('sheet.insertChart')
    const data = copy()
    const fragment = JSON.parse(data[FRAGMENT_MIME])
    expect(fragment.chart.spec.type).toBe('column')
    expect(data['text/plain']).toBe('\tv\na\t1\nb\t2')
    expect(h.rec.notes.at(-1)).toBe(
      'Chart copied. Paste it into a document or deck, or here to duplicate it.',
    )
  })

  test('copy events from elsewhere in the workbook copy the selected chart', async () => {
    mount(chartFile())
    await run('sheet.insertChart')
    const figure = h.container.querySelector('.sp-chart')!
    const { ev, data } = clipEvent(figure, 'copy')
    expect(ev.defaultPrevented).toBe(true)
    expect(JSON.parse(data[FRAGMENT_MIME]).chart).toBeDefined()
  })

  test('a chart pasted onto the tab holding its data is duplicated there', async () => {
    mount(chartFile())
    await run('sheet.insertChart')
    const data = copy()
    key('Escape')
    key('ArrowRight')
    key('ArrowRight')
    key('ArrowRight')
    // Only the text arrives: the copy made here supplies the chart.
    paste({ 'text/plain': data['text/plain'] })
    const charts = h.rec.model().tabs[0].charts
    expect(charts).toHaveLength(2)
    expect(charts[1].position.col).toBe(h.rec.model().tabs[0].cols[3])
    expect(h.rec.txs.at(-1)?.label).toBe('Paste chart')
  })

  test('a chart pasted on another tab of the same file explains and pastes its data', async () => {
    const file = chartFile()
    file.tabs.push({ ...file.tabs[0], id: 't1', name: 'Other', cells: {}, charts: [] })
    file.tabs[1].rows = file.tabs[1].rows.map((r) => r.replace('t0', 't1'))
    file.tabs[1].cols = file.tabs[1].cols.map((c) => c.replace('t0', 't1'))
    mount(file)
    await run('sheet.insertChart')
    const data = copy()
    act(() => h.container.querySelectorAll<HTMLElement>('.sg-tab')[1].click())
    paste({ 'text/plain': data['text/plain'] })
    expect(h.rec.notes.at(-1)).toBe(
      'Charts can be pasted onto the tab that holds their data. Paste here inserts its data instead.',
    )
    expect(h.rec.model().tabs[1].charts).toHaveLength(0)
    expect([raw('B1', 1), raw('A2', 1), raw('B2', 1)]).toEqual(['v', 'a', '1'])
  })

  test('a chart from another sheet file pastes its data instead', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 10, cols: 6 }))
    const fragment = {
      v: 1,
      source: { item: 'other', kind: 'sheet' },
      chart: {
        spec: { id: 'c1', source: { range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' } } },
        data: { labels: ['a', 'b'], series: [{ name: 'S', values: [1, null] }] },
        source: { item: 'other', tab: 't9' },
      },
    }
    paste({ [FRAGMENT_MIME]: JSON.stringify(fragment) })
    expect([raw('B1'), raw('A2'), raw('B2'), raw('A3')]).toEqual(['S', 'a', '1', 'b'])
    expect(raw('B3')).toBeUndefined()
  })
})

describe('menu clipboard', () => {
  test('Copy uses the browser copy command when it is allowed', async () => {
    const exec = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true })
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 6, cols: 4 }))
    await run('edit.copy')
    await run('edit.cut')
    expect(exec.mock.calls).toEqual([['copy'], ['cut']])
    expect(h.rec.notes).toEqual([])
  })

  test('without execCommand, a successful clipboard write is silent; a failed one explains', async () => {
    Object.defineProperty(document, 'execCommand', {
      value: () => {
        throw new Error('nope')
      },
      configurable: true,
    })
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    mount(sheetFrom({ Budget: { A1: 'x' } }, { rows: 6, cols: 4 }))
    await run('edit.cut')
    await flush()
    expect(writeText).toHaveBeenCalledWith('x')
    expect(h.rec.notes).toEqual([])
    expect(h.container.querySelector('.sg-mark-copy.cut')).not.toBeNull()
    // Paste from the menu moves the cut cells (the clipboard still holds their text).
    vi.stubGlobal('navigator', { clipboard: { readText: async () => 'x' } })
    key('ArrowDown')
    await run('edit.paste')
    expect([raw('A1'), raw('A2')]).toEqual([undefined, 'x'])
    // Without any clipboard API, Cut explains how to cut for other apps.
    vi.stubGlobal('navigator', {})
    await run('edit.cut')
    await flush()
    expect(h.rec.notes.at(-1)).toBe(
      'Copied for pasting in this spreadsheet. To copy to other apps, use Ctrl+X.',
    )
  })

  test('menu copy with nothing to copy does nothing', async () => {
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    mount(sheetFrom({ Budget: {} }, { rows: 6, cols: 4 }))
    key(' ', { ctrlKey: true })
    await run('edit.copy')
    await flush()
    expect(writeText).not.toHaveBeenCalled()
  })

  test('paste special: formulas, formats and transposed', async () => {
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
    const clip: { text: string } = { text: '' }
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async (t: string) => void (clip.text = t),
        readText: async () => clip.text,
      },
    })
    mount(sheetFrom({ Budget: { A1: '1', B1: '=A1+1' } }, { rows: 6, cols: 6 }))
    await run('format.bold')
    key('ArrowRight', { shiftKey: true })
    await run('edit.copy')
    await flush()
    key('ArrowDown')
    key('ArrowRight')
    await run('sheet.paste.transpose')
    expect([raw('B2'), raw('B3')]).toEqual(['1', '=A3+1'])
    key('ArrowRight')
    key('ArrowRight')
    await run('sheet.paste.formulas')
    expect([raw('D2'), raw('E2')]).toEqual(['1', '=D2+1'])
    expect(h.cellOf('D2')?.s).toBeUndefined()
    key('ArrowDown')
    await run('sheet.paste.formats')
    expect(raw('D3')).toBeUndefined()
    expect(h.cellOf('D3')?.s).toBeDefined()
    expect(h.rec.txs.map((t) => t.label).slice(-3)).toEqual(['Paste', 'Paste formulas', 'Paste formats'])
  })

  test('a menu paste reads HTML and text from the system clipboard when nothing was copied here', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        read: async () => [
          {
            types: ['text/plain', 'image/png'],
            getType: async () => ({ text: async () => 'from\tapp' }),
          },
        ],
      },
    })
    mount(sheetFrom({ Budget: {} }, { rows: 6, cols: 4 }))
    // Any copy made earlier in this page holds different text, so the clipboard wins.
    await act(async () => void (await h.rec.registry.run('edit.paste')))
    expect([raw('A1'), raw('B1')]).toEqual(['from', 'app'])
  })

  test('where only plain text can be read, a menu paste uses it', async () => {
    vi.stubGlobal('navigator', { clipboard: { readText: async () => 'plain\ttext' } })
    mount(sheetFrom({ Budget: {} }, { rows: 6, cols: 4 }))
    await run('sheet.paste.values')
    expect([raw('A1'), raw('B1')]).toEqual(['plain', 'text'])
    expect(h.rec.txs.at(-1)?.label).toBe('Paste values')
  })
})
