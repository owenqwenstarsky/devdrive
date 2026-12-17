import { describe, expect, test } from 'vitest'
import type { ConditionalRule, SheetFile, Validation } from '../model/v2'
import { createEngine } from './calc/graph'
import { keyOf, sheetFrom } from './calc/testkit'
import {
  checkValidation,
  conditionalStyles,
  describeRule,
  listOptions,
  scaleColor,
  validationAt,
} from './rules'

const col = (f: SheetFile, r0: number, r1: number, c = 0, t = 0) => ({
  r0: f.tabs[t].rows[r0],
  c0: f.tabs[t].cols[c],
  r1: f.tabs[t].rows[r1],
  c1: f.tabs[t].cols[c],
})
const all = { r0: 0, c0: 0, r1: 50, c1: 10 }

/** Apply one conditional rule over A1:A{n} and return the A1 → style map for those cells. */
function styles(cells: Record<string, string>, rule: Omit<ConditionalRule, 'id' | 'range'>, rows = 6) {
  const f = sheetFrom({ S: cells }, { rows: 10, cols: 4 })
  f.tabs[0].conditional.push({ id: 'r', range: col(f, 0, rows - 1), ...rule } as ConditionalRule)
  const m = conditionalStyles(f, createEngine(f), 't0', all)
  const out: Record<string, unknown> = {}
  for (let i = 1; i <= rows; i++) {
    const s = m.get(keyOf(f.tabs[0], 'A' + i))
    if (s) out['A' + i] = s
  }
  return out
}
const hits = (cells: Record<string, string>, type: string, values: string[]) =>
  Object.keys(styles(cells, { rule: { type, values }, style: { bold: true } } as never))

describe('conditionalStyles operators', () => {
  const nums = { A1: '1', A2: '5', A3: '10', A5: 'x' }
  test.each([
    ['gt', ['5'], ['A3', 'A5']],
    ['gte', ['5'], ['A2', 'A3', 'A5']],
    ['lt', ['5'], ['A1']],
    ['lte', ['5'], ['A1', 'A2']],
    ['eq', ['5'], ['A2']],
    ['ne', ['5'], ['A1', 'A3', 'A4', 'A5', 'A6']],
    ['between', ['2', '10'], ['A2', 'A3']],
    ['empty', [], ['A4', 'A6']],
    ['notEmpty', [], ['A1', 'A2', 'A3', 'A5']],
  ])('%s %j', (type, values, expected) => {
    // Text ranks above numbers, so 'x' is greater than any number; blanks never match comparisons.
    expect(hits(nums, type, values)).toEqual(expected)
  })
  test('missing operands default to blank', () => {
    expect(hits({ A1: '1', A2: '-1' }, 'gt', [])).toEqual(['A1'])
    expect(hits({ A1: '0', A2: '3' }, 'eq', [])).toEqual(['A1', 'A3', 'A4', 'A5', 'A6'])
    expect(hits({ A1: '0', A2: '3' }, 'ne', [])).toEqual(['A2'])
    expect(hits({ A1: '0' }, 'between', [])).toEqual(['A1'])
  })
  test('text matches use the displayed text, case-insensitively', () => {
    const cells = { A1: 'Apple pie', A2: 'pineapple', A3: 'PIE', A4: '1234' }
    expect(hits(cells, 'contains', ['PIE'])).toEqual(['A1', 'A3'])
    expect(hits(cells, 'startsWith', ['p'])).toEqual(['A2', 'A3'])
    expect(hits(cells, 'endsWith', ['E'])).toEqual(['A1', 'A2', 'A3'])
    expect(hits(cells, 'startsWith', ['12'])).toEqual(['A4'])
    // An empty needle matches every non-blank cell.
    expect(hits(cells, 'contains', [])).toEqual(['A1', 'A2', 'A3', 'A4'])
    expect(hits(cells, 'endsWith', [])).toEqual(['A1', 'A2', 'A3', 'A4'])
    expect(hits(cells, 'startsWith', [])).toEqual(['A1', 'A2', 'A3', 'A4'])
  })
  test('duplicate and unique compare normalised values across types', () => {
    const cells = { A1: 'Red', A2: 'red', A3: 'TRUE', A4: '=1/0', A5: '=1/0', A6: '2' }
    expect(hits(cells, 'duplicate', [])).toEqual(['A1', 'A2', 'A4', 'A5'])
    expect(hits(cells, 'unique', [])).toEqual(['A3', 'A6'])
  })
  test('formula rules shift relative refs, accept a missing "=" and ignore empty formulas', () => {
    const cells = { A1: '1', A2: '2', A3: '3' }
    expect(hits(cells, 'formula', ['A1>=2'])).toEqual(['A2', 'A3'])
    expect(hits(cells, 'formula', ['=$A$1=1'])).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6'])
    expect(hits(cells, 'formula', [''])).toEqual([])
    expect(hits(cells, 'formula', [])).toEqual([])
    // Non-boolean text result is an error → no hit.
    expect(hits(cells, 'formula', ['="yes"'])).toEqual([])
  })
  test('formula operands are evaluated at the cell', () => {
    expect(hits({ A1: '1', A2: '5', B1: '3' }, 'gt', ['=$B$1'])).toEqual(['A2'])
    // A matrix operand uses its top-left value.
    expect(hits({ A1: '1', A2: '5', B1: '3', B2: '9' }, 'lt', ['=$B$1:$B$2'])).toEqual(['A1'])
  })
})

describe('conditionalStyles color scales', () => {
  test('default stops, explicit bounds, equal min/max and non-numeric cells', () => {
    const s = styles({ A1: '0', A2: '10', A3: 'x' }, {
      rule: { type: 'scale', values: [] },
      style: {},
    } as never)
    expect(s.A1).toEqual({ fill: '#ffffff' })
    expect(s.A2).toEqual({ fill: '#57bb8a' })
    expect(s.A3).toBeUndefined()
    const bounded = styles({ A1: '5' }, {
      rule: { type: 'scale', values: ['0', '', '10'] },
      style: {},
      scale: ['#000000', '#ffffff'],
    } as never)
    expect(bounded.A1).toEqual({ fill: '#808080' })
    const same = styles({ A1: '4', A2: '4' }, {
      rule: { type: 'scale', values: ['abc', '', 'def'] },
      style: {},
      scale: ['#000000', '#ffffff'],
    } as never)
    expect(same.A1).toEqual({ fill: '#808080' })
  })
  test('a scale over a range without numbers produces nothing', () => {
    expect(styles({ A1: 'a' }, { rule: { type: 'scale', values: [] }, style: {} } as never)).toEqual({})
  })
  test('scaleColor clamps t and handles 1 or 3 stops', () => {
    expect(scaleColor(['#123456'], 0.3)).toBe('#123456')
    expect(scaleColor(['#000000', '#ffffff'], -5)).toBe('#000000')
    expect(scaleColor(['#000000', '#ffffff'], 7)).toBe('#ffffff')
    expect(scaleColor(['#ff0000', '#ffffff', '#0000ff'], 0.25)).toBe('#ff8080')
    expect(scaleColor(['#ff0000', '#ffffff', '#0000ff'], 0.5)).toBe('#ffffff')
  })
})

describe('conditionalStyles scoping', () => {
  test('unknown tabs, tabs without rules, unresolvable or invisible ranges yield nothing', () => {
    const f = sheetFrom({ S: { A1: '1' } }, { rows: 10, cols: 4 })
    const e = createEngine(f)
    expect(conditionalStyles(f, e, 'nope', all).size).toBe(0)
    expect(conditionalStyles(f, e, 't0', all).size).toBe(0)
    f.tabs[0].conditional.push(
      {
        id: 'gone',
        range: { r0: 'zz', c0: 'zz', r1: 'zz', c1: 'zz' },
        rule: { type: 'notEmpty', values: [] },
        style: { bold: true },
      },
      {
        id: 'off',
        range: col(f, 0, 0),
        rule: { type: 'notEmpty', values: [] },
        style: { italic: true },
      },
    )
    const e2 = createEngine(f)
    expect(conditionalStyles(f, e2, 't0', { r0: 5, c0: 0, r1: 9, c1: 3 }).size).toBe(0)
    expect(conditionalStyles(f, e2, 't0', all).get(keyOf(f.tabs[0], 'A1'))).toEqual({ italic: true })
  })
  test('visible areas past the grid edge are skipped', () => {
    const f = sheetFrom({ S: { A1: '1' } }, { rows: 3, cols: 2 })
    f.tabs[0].conditional.push({
      id: 'r',
      range: col(f, 0, 2),
      rule: { type: 'empty', values: [] },
      style: { fill: '#eeeeee' },
    })
    const m = conditionalStyles(f, createEngine(f), 't0', { r0: 0, c0: 0, r1: 9, c1: 9 })
    expect([...m.keys()]).toEqual([keyOf(f.tabs[0], 'A2'), keyOf(f.tabs[0], 'A3')])
  })
})

describe('validationAt', () => {
  test('unknown tab and the last matching rule wins', () => {
    const f = sheetFrom({ S: {} }, { rows: 10, cols: 4 })
    expect(validationAt(f, 'nope', 0, 0)).toBeUndefined()
    const mk = (id: string, r1: number): Validation => ({
      id,
      range: col(f, 0, r1),
      rule: { type: 'checkbox' },
      strict: true,
    })
    f.tabs[0].validations.push(mk('a', 5), mk('b', 2), {
      ...mk('c', 0),
      range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' },
    })
    expect(validationAt(f, 't0', 1, 0)?.id).toBe('b')
    expect(validationAt(f, 't0', 4, 0)?.id).toBe('a')
    expect(validationAt(f, 't0', 7, 0)).toBeUndefined()
    expect(validationAt(f, 't0', 1, 1)).toBeUndefined()
  })
})

describe('listOptions', () => {
  const f = sheetFrom({ S: { A1: 'a', A2: '', A3: 'b', A4: 'a' }, L: { A1: 'z' } }, { rows: 6, cols: 3 })
  const e = createEngine(f)
  const v = (rule: Validation['rule']): Validation => ({
    id: 'v',
    range: col(f, 0, 0),
    rule,
    strict: true,
  })
  test('list drops blanks; other rule types have no options', () => {
    expect(listOptions(f, e, 't0', v({ type: 'list', values: ['x', '', 'y'] }))).toEqual(['x', 'y'])
    expect(listOptions(f, e, 't0', v({ type: 'list' }))).toEqual([])
    expect(listOptions(f, e, 't0', v({ type: 'number' }))).toEqual([])
  })
  test('range sources: missing tab, bad range, unknown sheet, dedupe', () => {
    expect(listOptions(f, e, 'nope', v({ type: 'range', values: ['A1:A4'] }))).toEqual([])
    expect(listOptions(f, e, 't0', v({ type: 'range', values: ['not a range!!'] }))).toEqual([])
    expect(listOptions(f, e, 't0', v({ type: 'range' }))).toEqual([])
    expect(listOptions(f, e, 't0', v({ type: 'range', values: ['Missing!A1:A3'] }))).toEqual([])
    expect(listOptions(f, e, 't0', v({ type: 'range', values: ['A1:C6'] }))).toEqual(['a', 'b'])
    expect(listOptions(f, e, 't0', v({ type: 'range', values: ['L!A1'] }))).toEqual(['z'])
  })
})

describe('describeRule', () => {
  test.each([
    [{ type: 'range' }, 'Value from the range '],
    [{ type: 'range', values: ['L!A1:A3'] }, 'Value from the range L!A1:A3'],
    [{ type: 'list', values: ['a', '', 'b'] }, 'Value from the list: a, b'],
    [{ type: 'number' }, 'Number'],
    [{ type: 'number', op: 'between' }, 'Number between  and '],
    [{ type: 'number', op: 'notBetween', values: ['1', '2'] }, 'Number not between 1 and 2'],
    [{ type: 'number', op: 'lt' }, 'Number less than '],
    [{ type: 'date', op: 'eq', values: ['2024-01-01'] }, 'Date equal to 2024-01-01'],
    [{ type: 'date', op: 'weird', values: ['1'] }, 'Date weird 1'],
    [{ type: 'text', op: 'email' }, 'Valid email address'],
    [{ type: 'text', op: 'url' }, 'Valid URL'],
    [{ type: 'text', op: 'contains', values: ['ab'] }, 'Text containing “ab”'],
    [{ type: 'text', op: 'contains' }, 'Text containing “”'],
    [{ type: 'text', op: 'ne', values: ['q'] }, 'Text not equal to q'],
    [{ type: 'text' }, 'Text'],
    [{ type: 'checkbox' }, 'Checkbox'],
    [{ type: 'custom', formula: '=A1>0' }, 'Custom formula =A1>0'],
    [{ type: 'custom', values: ['=B1'] }, 'Custom formula =B1'],
    [{ type: 'custom' }, 'Custom formula '],
  ] as [Validation['rule'], string][])('%j', (rule, text) => {
    expect(describeRule(rule)).toBe(text)
  })
})

describe('checkValidation', () => {
  const f = sheetFrom({ S: { D1: '5', E1: 'hello', F1: '=1/0' } }, { rows: 6, cols: 8 })
  const e = createEngine(f)
  const check = (rule: Validation['rule'], raw: string, message?: string) =>
    checkValidation(
      f,
      e,
      't0',
      { id: 'v', range: col(f, 0, 0), rule, strict: false, ...(message ? { message } : {}) },
      raw,
      { r: 0, c: 0 },
    ).ok
  test('number comparison operators', () => {
    const n = (op: string, values: string[], raw: string) =>
      check({ type: 'number', op, values } as Validation['rule'], raw)
    expect(n('notBetween', ['1', '3'], '0')).toBe(true)
    expect(n('notBetween', ['1', '3'], '4')).toBe(true)
    expect(n('notBetween', ['1', '3'], '2')).toBe(false)
    expect(n('eq', ['2'], '2')).toBe(true)
    expect(n('eq', ['2'], '3')).toBe(false)
    expect(n('ne', ['2'], '3')).toBe(true)
    expect(n('ne', ['2'], '2')).toBe(false)
    expect(n('gt', ['2'], '3')).toBe(true)
    expect(n('gt', ['2'], '2')).toBe(false)
    expect(n('gte', ['2'], '2')).toBe(true)
    expect(n('lt', ['2'], '1')).toBe(true)
    expect(n('lt', ['2'], '2')).toBe(false)
    expect(n('lte', ['2'], '2')).toBe(true)
    // Unknown operators accept any number; a missing bound compares as blank (0).
    expect(n('weird', ['2'], '-9')).toBe(true)
    expect(n('gt', [], '1')).toBe(true)
    expect(check({ type: 'number' }, '42')).toBe(true)
  })
  test('formula input is evaluated before checking', () => {
    expect(check({ type: 'number', op: 'gt', values: ['4'] }, '=D1')).toBe(true)
    expect(check({ type: 'number', op: 'gt', values: ['5'] }, '=D1')).toBe(false)
    expect(check({ type: 'text', op: 'eq', values: ['HELLO'] }, '=E1')).toBe(true)
    // Blank formula result shows as '' and is checked like text.
    expect(check({ type: 'text', op: 'eq', values: [''] }, '=Z9')).toBe(true)
    // A formula yielding a number counts as a date serial.
    expect(check({ type: 'date', op: 'gt', values: ['1'] }, '=D1')).toBe(true)
    expect(check({ type: 'date' }, '=E1')).toBe(false)
  })
  test('dates: numbers that are not typed as dates fail', () => {
    expect(check({ type: 'date' }, '42')).toBe(false)
    expect(check({ type: 'date' }, '2024-03-01')).toBe(true)
    expect(check({ type: 'date', op: 'lt', values: ['2024-01-01'] }, '2024-03-01')).toBe(false)
    expect(
      check({ type: 'date', op: 'between', values: ['2024-01-01', '2024-12-31'] }, '2024-03-01 10:00'),
    ).toBe(true)
  })
  test('text operators', () => {
    expect(check({ type: 'text', op: 'email' }, 'not an email')).toBe(false)
    expect(check({ type: 'text', op: 'url' }, 'https://example.com/x')).toBe(true)
    expect(check({ type: 'text', op: 'contains', values: ['ELL'] }, 'Hello')).toBe(true)
    expect(check({ type: 'text', op: 'contains', values: ['zz'] }, 'Hello')).toBe(false)
    expect(check({ type: 'text', op: 'contains' }, 'Hello')).toBe(true)
    expect(check({ type: 'text', op: 'eq', values: ['abc'] }, 'ABC')).toBe(true)
    expect(check({ type: 'text', op: 'eq' }, 'ABC')).toBe(false)
    expect(check({ type: 'text', op: 'ne', values: ['abc'] }, 'ABC')).toBe(false)
    expect(check({ type: 'text', op: 'ne' }, 'abc')).toBe(true)
    expect(check({ type: 'text', op: 'gt' }, 'abc')).toBe(true)
    expect(check({ type: 'text' }, 'abc')).toBe(true)
    // A leading apostrophe forces text and is not part of the shown value.
    expect(check({ type: 'text', op: 'eq', values: ['007'] }, "'007")).toBe(true)
  })
  test('checkbox with custom checked/unchecked values', () => {
    const box = { type: 'checkbox', values: ['Yes', 'No'] } as Validation['rule']
    expect(check(box, ' yes ')).toBe(true)
    expect(check(box, 'NO')).toBe(true)
    expect(check(box, 'TRUE')).toBe(false)
    expect(check({ type: 'checkbox', values: ['Yes'] }, 'FALSE')).toBe(true)
  })
  test('custom formulas: empty passes, missing "=" is added, non-true fails', () => {
    expect(check({ type: 'custom' }, 'x')).toBe(true)
    expect(check({ type: 'custom', values: ['D1=5'] }, 'x')).toBe(true)
    expect(check({ type: 'custom', formula: 'D1=4' }, 'x')).toBe(false)
    expect(check({ type: 'custom', formula: '=F1' }, 'x')).toBe(false)
  })
  test('the default message describes the rule; list mismatch fails', () => {
    const res = checkValidation(
      f,
      e,
      't0',
      { id: 'v', range: col(f, 0, 0), rule: { type: 'list', values: ['a'] }, strict: true },
      'b',
      { r: 0, c: 0 },
    )
    expect(res).toEqual({
      ok: false,
      message: 'Enter a valid value: Value from the list: a.',
      strict: true,
    })
    expect(check({ type: 'list', values: ['a'] }, ' A ')).toBe(true)
  })
  test('unknown rule types pass', () => {
    expect(check({ type: 'mystery' } as unknown as Validation['rule'], 'x')).toBe(true)
  })
})
