import { describe, expect, test } from 'vitest'
import type { SheetFile, SheetTab, Validation } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { createEngine } from './calc/graph'
import {
  checkValidation,
  conditionalStyles,
  describeRule,
  listOptions,
  scaleColor,
  validationAt,
} from './rules'

function tab(id: string, cells: Record<string, string>, rows = 20, cols = 8, name = id): SheetTab {
  const t: SheetTab = {
    id,
    name,
    rows: Array.from({ length: rows }, (_, i) => `${id}r${i}`),
    cols: Array.from({ length: cols }, (_, i) => `${id}c${i}`),
    rowProps: {},
    colProps: {},
    cells: {},
    frozen: { rows: 0, cols: 0 },
    merges: [],
    filterViews: [],
    validations: [],
    conditional: [],
    protected: [],
    charts: [],
    pivots: [],
  }
  for (const [a1, v] of Object.entries(cells)) {
    const p = parseCell(a1)!
    t.cells[cellKey(t.rows[p.r], t.cols[p.c])] = { v }
  }
  return t
}
const book = (...tabs: SheetTab[]): SheetFile => ({
  version: 2,
  kind: 'sheet',
  tabs,
  names: [],
  styles: [],
  settings: { locale: 'en-US', iterative: false },
})
const v = (f: SheetFile, tabId: string, a1: string) => {
  const p = parseCell(a1)!
  const t = f.tabs.find((x) => x.id === tabId)!
  return t.cells[cellKey(t.rows[p.r], t.cols[p.c])]?.v
}

describe('conditional formatting', () => {
  test('ordered rules, stop, duplicates, formula and color scale', () => {
    const f = book(tab('s', { A1: '1', A2: '5', A3: '10', A4: '5', B1: 'apple', B2: 'pear' }))
    const R = (r0: number, r1: number, c = 0) => ({
      r0: 'sr' + r0,
      c0: 'sc' + c,
      r1: 'sr' + r1,
      c1: 'sc' + c,
    })
    f.tabs[0].conditional.push(
      {
        id: 'a',
        range: R(0, 3),
        rule: { type: 'gt', values: ['4'] },
        style: { bold: true, color: '#ff0000' },
        stop: true,
      },
      { id: 'b', range: R(0, 3), rule: { type: 'duplicate', values: [] }, style: { italic: true } },
      { id: 'c', range: R(0, 3), rule: { type: 'formula', values: ['=A1<2'] }, style: { strike: true } },
      {
        id: 'd',
        range: R(0, 3),
        rule: { type: 'scale', values: [] },
        style: {},
        scale: ['#000000', '#ffffff'],
      },
      {
        id: 'e',
        range: R(0, 1, 1),
        rule: { type: 'contains', values: ['PP'] },
        style: { fill: '#00ff00' },
      },
    )
    const e = createEngine(f)
    const m = conditionalStyles(f, e, 's', { r0: 0, c0: 0, r1: 10, c1: 3 })
    const s = (a1: string) => {
      const p = parseCell(a1)!
      return m.get(cellKey('sr' + p.r, 'sc' + p.c))
    }
    expect(s('A2')).toEqual({ bold: true, color: '#ff0000' })
    expect(s('A1')).toEqual({ strike: true, fill: '#000000' })
    expect(s('A3')).toEqual({ bold: true, color: '#ff0000' })
    expect(s('B1')).toEqual({ fill: '#00ff00' })
    expect(s('B2')).toBeUndefined()
    expect(scaleColor(['#000000', '#ffffff'], 0.5)).toBe('#808080')
    expect(scaleColor(['#ff0000', '#ffffff', '#0000ff'], 1)).toBe('#0000ff')
  })
})

describe('validation', () => {
  const f = book(
    tab('s', { A1: 'Red', A2: 'Green', A3: 'Red', D1: '5' }),
    tab('lists', { A1: 'x', A2: 'y' }, 5, 5, 'Lists'),
  )
  const e = createEngine(f)
  const rule = (r: Validation['rule'], strict = true, message?: string): Validation => ({
    id: 'v',
    range: { r0: 'sr0', c0: 'sc1', r1: 'sr9', c1: 'sc1' },
    rule: r,
    strict,
    ...(message ? { message } : {}),
  })
  const check = (v: Validation, raw: string) => checkValidation(f, e, 's', v, raw, { r: 0, c: 1 })
  test('list, range and dropdown options', () => {
    expect(check(rule({ type: 'list', values: ['Yes', 'No'] }), 'yes')).toEqual({ ok: true })
    expect(check(rule({ type: 'list', values: ['Yes', 'No'] }, true, 'Pick one'), 'maybe')).toEqual({
      ok: false,
      message: 'Pick one',
      strict: true,
    })
    expect(listOptions(f, e, 's', rule({ type: 'range', values: ['A1:A3'] }))).toEqual(['Red', 'Green'])
    expect(listOptions(f, e, 's', rule({ type: 'range', values: ['=Lists!A1:A5'] }))).toEqual(['x', 'y'])
    expect(check(rule({ type: 'range', values: ['Lists!A1:A2'] }), 'y').ok).toBe(true)
  })
  test('number, date, text, checkbox and custom', () => {
    const between = rule({ type: 'number', op: 'between', values: ['1', '10'] }, false)
    expect(check(between, '5').ok).toBe(true)
    const bad = check(between, '11')
    expect(bad).toEqual({
      ok: false,
      message: 'Enter a valid value: Number between 1 and 10.',
      strict: false,
    })
    expect(check(between, 'abc').ok).toBe(false)
    expect(check(rule({ type: 'number', op: 'lte', values: ['=D1'] }), '6').ok).toBe(false)
    expect(check(rule({ type: 'date', op: 'gt', values: ['2024-01-01'] }), '2024-02-01').ok).toBe(true)
    expect(check(rule({ type: 'date' }), 'soon').ok).toBe(false)
    expect(check(rule({ type: 'text', op: 'email' }), 'a@b.co').ok).toBe(true)
    expect(check(rule({ type: 'text', op: 'url' }), 'nope').ok).toBe(false)
    expect(check(rule({ type: 'checkbox' }), 'TRUE').ok).toBe(true)
    expect(check(rule({ type: 'checkbox' }), 'x').ok).toBe(false)
    expect(check(rule({ type: 'custom', formula: '=D1>3' }), 'x').ok).toBe(true)
    expect(check(rule({ type: 'number' }), '').ok).toBe(true)
    expect(describeRule({ type: 'number', op: 'gte', values: ['3'] })).toBe(
      'Number greater than or equal to 3',
    )
    expect(describeRule({ type: 'list', values: ['a', 'b'] })).toBe('Value from the list: a, b')
  })
  test('validationAt finds the rule covering a cell', () => {
    const g = structuredClone(f)
    g.tabs[0].validations.push(rule({ type: 'checkbox' }))
    expect(validationAt(g, 's', 3, 1)?.id).toBe('v')
    expect(validationAt(g, 's', 3, 2)).toBeUndefined()
  })
})
