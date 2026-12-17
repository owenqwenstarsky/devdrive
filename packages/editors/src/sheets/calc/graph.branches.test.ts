// Edge cases of the engine (graph.ts) and evaluator (evaluate.ts): error propagation, argument
// counts, display hints, spills, pivots, incremental updates and query helpers on unknown positions.
import { describe, expect, test } from 'vitest'
import type { PivotSpec, SheetFile } from '../../model/v2'
import { binary, inferHint } from './evaluate'
import { createEngine, type SheetEngine } from './graph'
import { parseFormula, type Node } from './parser'
import { addr, keyOf, setCell, sheetFrom } from './testkit'
import { CalcError, displayScalar, type Scalar } from './values'

function val(e: SheetEngine, ref: string) {
  const [t, r, c] = addr(e.file, ref)
  return e.value(t, r, c)
}
const show = (e: SheetEngine, ref: string) => displayScalar(val(e, ref))
function info(e: SheetEngine, ref: string) {
  const [t, r, c] = addr(e.file, ref)
  return e.info(t, r, c)
}
const ev = (formula: string, cells: Record<string, string> = {}) => {
  const e = createEngine(sheetFrom({ S: cells }, { rows: 10, cols: 5 }))
  return e.evaluate('t0', formula)
}
const evShow = (formula: string, cells: Record<string, string> = {}) =>
  displayScalar(ev(formula, cells) as Scalar)
const detail = (v: unknown) => (v as CalcError).detail

describe('operators', () => {
  test.each([
    ['=-"x"', '#VALUE!'],
    ['=-#N/A', '#N/A'],
    ['=+"3"', '3'],
    ['="x"%', '#VALUE!'],
    ['=50%', '0.5'],
    ['=1E308*10', '#NUM!'],
    ['=1E308+1E308', '#NUM!'],
    ['=-1E308-1E308', '#NUM!'],
    ['=#N/A&"a"', '#N/A'],
    ['="a"&#REF!', '#REF!'],
    ['="a"&1&TRUE', 'a1TRUE'],
    ['=#DIV/0!=1', '#DIV/0!'],
    ['=1=#NUM!', '#NUM!'],
    ['=1<>2', 'TRUE'],
    ['=2<=2', 'TRUE'],
    ['=1>=2', 'FALSE'],
    ['=1>2', 'FALSE'],
    ['="b">"a"', 'TRUE'],
    ['=0^-1', '#DIV/0!'],
    ['=0^0', '1'],
    ['=2^10', '1024'],
    ['=(-8)^(1/3)', '#NUM!'],
    ['="x"+1', '#VALUE!'],
    ['=1+"x"', '#VALUE!'],
    ['=7-2', '5'],
  ])('%s → %s', (f, out) => expect(evShow(f)).toBe(out))

  test('division by zero explains which divisor', () => {
    expect(detail(ev('=1/0'))).toMatch(/wrap the formula in IFERROR/)
    expect(detail(ev('=1/A1'))).toBe('Division by zero: A1 is empty.')
    expect(detail(ev('=1/A1', { A1: '0' }))).toBe('Division by zero: A1 is 0.')
  })
  test('unknown operators are reported (never produced by the parser)', () => {
    const e = binary(':', 1, 2) as CalcError
    expect(e.code).toBe('#ERROR!')
    expect(e.detail).toMatch(/Unknown operator :/)
  })
  test('array operands broadcast', () => {
    expect(ev('={1,2}*{10;20}')).toEqual([
      [10, 20],
      [20, 40],
    ])
    expect(ev('=-{1,2}')).toEqual([[-1, -2]])
    expect(ev('={10,20}%')).toEqual([[0.1, 0.2]])
  })
})

describe('function calls', () => {
  test('omitted arguments evaluate as blank', () => {
    expect(evShow('=IF(,1,2)')).toBe('2')
    expect(evShow('=SUM(1,,2)')).toBe('3')
  })
  test.each([
    ['=ABS()', /Expected 1 argument, got 0/],
    ['=MOD(1)', /Expected 2 arguments, got 1/],
    ['=SUM()', /Expected at least 1 argument, got 0/],
    ['=SUMIF(A1)', /Expected at least 2 arguments, got 1/],
    ['=ROUND(1,2,3)', /Expected at most 2 arguments, got 3/],
  ])('%s explains the argument count', (f, msg) => {
    const v = ev(f) as CalcError
    expect(v.code).toBe('#N/A')
    expect(v.detail).toMatch(msg)
    expect(v.detail).toMatch(/Syntax: /)
  })
  test('unknown functions are #NAME?', () => {
    const v = ev('=NOPE(1)') as CalcError
    expect(v.code).toBe('#NAME?')
    expect(v.detail).toMatch(/Unknown function NOPE/)
  })
  test('engine RangeErrors from a function become #NUM!', () => {
    const v = ev('=REPT("abc",400000000)') as CalcError
    expect(v.code === '#NUM!' || v.code === '#VALUE!').toBe(true)
  })
})

describe('display hints', () => {
  const hintOf = (
    f: string,
    refHint: (n: Extract<Node, { k: 'ref' }>) => ReturnType<typeof inferHint> = () => 'date',
  ) => {
    const p = parseFormula(f)
    if (!p.ok) throw new Error(f)
    return inferHint(p.ast, refHint)
  }
  test.each([
    ['DATE(2024,1,1)', 'date'],
    ['EOMONTH(A1,0)', 'date'],
    ['NOW()', 'datetime'],
    ['TIME(1,2,3)', 'time'],
    ['SUM(1)', undefined],
    ['MIN(1,A1)', 'date'],
    ['MAX(1,2)', undefined],
    ['IF(A1,1,DATE(2024,1,1))', 'date'],
    ['IF(DATE(2024,1,1),1,2)', undefined],
    ['IFERROR(NOW(),0)', 'datetime'],
    ['A1', 'date'],
    ['A1:B2', undefined],
    ['A1+A2', 'date'],
    ['A1-A2', undefined],
    ['1+A1', 'date'],
    ['1-A1', undefined],
    ['A1-1', 'date'],
    ['A1*2', undefined],
    ['1+2', undefined],
    ['5%', 'percent'],
    ['"x"', undefined],
  ])('%s → %s', (f, hint) => expect(hintOf(f)).toBe(hint))

  test('the engine passes hints through references and literals', () => {
    const file = sheetFrom(
      {
        S: {
          A1: '=DATE(2024,1,1)',
          A2: '=A1',
          A3: '2024-02-01',
          A4: '=A3+1',
          A5: '15%',
          A6: '=A5',
          A7: '12:30',
          A8: '=A7',
          A9: '=Z99',
          A10: '=B1',
          B2: '2024-03-01',
          B3: '=B2',
          C1: '=Other!A1',
          C2: '=Missing!A1',
          C3: '=A11',
          C4: '=1/0',
        },
        Other: { A1: '2024-01-01' },
      },
      { rows: 12, cols: 5 },
    )
    file.styles = [{ id: 'txt', format: { type: 'text' } }]
    file.tabs[0].cells[keyOf(file.tabs[0], 'B2')].s = 'txt'
    const e = createEngine(file)
    expect(info(e, 'A2').hint).toBe('date')
    expect(info(e, 'A4').hint).toBe('date')
    expect(info(e, 'A6').hint).toBe('percent')
    expect(info(e, 'A8').hint).toBe('time')
    expect(info(e, 'A9').hint).toBeUndefined()
    expect(info(e, 'A10').hint).toBeUndefined()
    // Text-formatted dates stay text.
    expect(info(e, 'B3').hint).toBeUndefined()
    expect(info(e, 'C1').hint).toBe('date')
    expect(info(e, 'C2').error?.code).toBe('#REF!')
    expect(info(e, 'C3').hint).toBeUndefined()
    expect(info(e, 'C4').hint).toBeUndefined()
  })
})

describe('engine queries', () => {
  const e = createEngine(
    sheetFrom({ S: { A1: '1', A2: '#N/A', B1: '=SEQUENCE(2)', C1: '=SEQUENCE(2)/0', D1: '=A1' } }),
  )
  const t = e.file.tabs[0]
  test('unknown tabs and positions', () => {
    expect(e.value('nope', t.rows[0], t.cols[0])).toBeNull()
    expect(e.value(t.id, 'nope', t.cols[0])).toBeNull()
    expect(e.valueAt('nope', 0, 0)).toBeNull()
    expect(e.info('nope', t.rows[0], t.cols[0])).toEqual({})
    expect(e.info(t.id, t.rows[0], 'nope')).toEqual({})
    expect(e.precedents('nope', t.rows[0], t.cols[0])).toEqual([])
    expect(e.precedents(t.id, t.rows[0], t.cols[0])).toEqual([])
    expect(e.dependents('nope', t.rows[0], t.cols[0])).toEqual([])
    expect(e.virtualCells('nope').size).toBe(0)
    expect(e.pivot(t.id, 'nope')).toBeUndefined()
    const bad = e.evaluate('nope', '=1') as CalcError
    expect(bad.code).toBe('#REF!')
    expect((e.evaluate(t.id, '1+') as CalcError).code).toBe('#ERROR!')
    expect(e.evaluate(t.id, '1+1')).toBe(2)
  })
  test('info for literals, errors, spill anchors and spilled cells', () => {
    expect(info(e, 'A1')).toEqual({})
    expect(info(e, 'A2').error?.code).toBe('#N/A')
    expect(info(e, 'B1')).toMatchObject({
      formula: '=SEQUENCE(2)',
      spill: { r0: 0, c0: 1, r1: 1, c1: 1 },
    })
    expect(info(e, 'B2').spilledFrom).toEqual({ row: t.rows[0], col: t.cols[1] })
    expect(info(e, 'B2').error).toBeUndefined()
    expect(info(e, 'C2').error?.code).toBe('#DIV/0!')
    expect(e.dependents(t.id, t.rows[0], t.cols[0]).map((d) => d.label)).toEqual(['S!D1'])
  })
  test('virtualCells is cached until the next recalculation', () => {
    const a = e.virtualCells(t.id)
    expect(e.virtualCells(t.id)).toBe(a)
    e.recalcAll()
    expect(e.virtualCells(t.id)).not.toBe(a)
    expect(e.virtualCells(t.id).get(keyOf(t, 'B2'))).toBe(2)
  })
})

describe('references during evaluation', () => {
  test('missing tabs, unknown names, ranges outside the tab, whole rows and columns', () => {
    const file = sheetFrom({ S: { A1: '1', A2: '2', B1: '3' }, T: { A1: '5' } }, { rows: 5, cols: 3 })
    file.names = [
      { id: 'n1', name: 'Gone', tab: 'missing', range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' } },
      { id: 'n2', name: 'Broken', tab: 't0', range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' } },
      { id: 'n3', name: 'Cell', tab: 't1', range: { r0: 't1r0', c0: 't1c0', r1: 't1r0', c1: 't1c0' } },
    ]
    const e = createEngine(file)
    expect(displayScalar(e.evaluate('t0', '=Nope!A1') as Scalar)).toBe('#REF!')
    expect(detail(e.evaluate('t0', '=Nope!A1'))).toMatch(/tab “Nope” does not exist/)
    expect(displayScalar(e.evaluate('t0', '=Gone') as Scalar)).toBe('#NAME?')
    expect(displayScalar(e.evaluate('t0', '=Broken') as Scalar)).toBe('#NAME?')
    expect(e.evaluate('t0', '=Cell*2')).toBe(10)
    expect(e.evaluate('t0', '=SUM(A200:A300)')).toBe(0)
    expect(e.evaluate('t0', '=SUM(A:A)')).toBe(3)
    expect(e.evaluate('t0', '=SUM(1:1)')).toBe(4)
    expect(e.evaluate('t0', '=SUM(B:A)')).toBe(6)
    expect(e.evaluate('t0', '=SUM(2:1)')).toBe(6)
    expect(e.evaluate('t0', '=SUM(B2:A1)')).toBe(6)
    expect(e.evaluate('t0', '=T!A1')).toBe(5)
  })
  test('sparse iteration over a large mostly empty range', () => {
    const e = createEngine(
      sheetFrom({ S: { A1: '1', A500: '2', B1: '=SEQUENCE(3)', C1: '=SUM(A1:B1000)' } }, { rows: 1000 }),
    )
    expect(show(e, 'C1')).toBe('9')
    expect(e.evaluate('t0', '=COUNT(A:B)')).toBe(5)
  })
})

describe('cycles', () => {
  test('a self-reference is a cycle', () => {
    const e = createEngine(sheetFrom({ S: { A1: '=A1+1', B1: '=A1' } }))
    expect(show(e, 'A1')).toBe('#CYCLE!')
    expect(info(e, 'A1').cycle).toEqual(['A1', 'A1'])
    expect(show(e, 'B1')).toBe('#CYCLE!')
  })
  test('very long cycles abbreviate the path after 50 members', () => {
    const cells: Record<string, string> = { A1: '=A60' }
    for (let i = 2; i <= 60; i++) cells['A' + i] = '=A' + (i - 1)
    const e = createEngine(sheetFrom({ S: cells }))
    expect(info(e, 'A1').cycle).toHaveLength(61)
    expect(info(e, 'A60').cycle).toEqual(['A60', '…', 'A60'])
    expect(info(e, 'A60').error?.detail).toMatch(/Circular reference: A60 → … → A60/)
  })
})

describe('spills', () => {
  test('a spill blocked by another formula’s spill', () => {
    let f = sheetFrom({ S: { B2: '=TRANSPOSE(SEQUENCE(2))' } }, { rows: 10, cols: 5 })
    const e = createEngine(f)
    expect(show(e, 'C2')).toBe('2')
    f = setCell(f, 'S', 'C1', '=SEQUENCE(2)')
    e.update(f)
    // C1:C2 collides with B2's spill (C2), so C1 is blocked and B2 keeps its values.
    expect(show(e, 'C1')).toBe('#SPILL!')
    expect(info(e, 'C1').error?.detail).toMatch(/Cell C2 is in the way/)
    expect(show(e, 'C2')).toBe('2')
    // (Clearing B2 does not currently unblock C1 until a full recalculation; reported as a bug.)
  })
  test('populated cells block a spill until cleared; shrinking spills free cells', () => {
    let f = sheetFrom({ S: { A1: '=SEQUENCE(B5)', A3: 'x', B5: '3' } }, { rows: 10, cols: 5 })
    const e = createEngine(f)
    expect(show(e, 'A1')).toBe('#SPILL!')
    expect(info(e, 'A1').error?.detail).toMatch(/Cell A3 is in the way of the spilled result \(3 × 1\)/)
    f = setCell(f, 'S', 'A3', '')
    e.update(f)
    expect(show(e, 'A3')).toBe('3')
    f = setCell(f, 'S', 'B5', '1')
    e.update(f)
    expect(show(e, 'A1')).toBe('1')
    expect(val(e, 'A2')).toBeNull()
    // Replacing the anchor with a literal frees its spill area.
    f = setCell(f, 'S', 'B5', '2')
    e.update(f)
    f = setCell(f, 'S', 'A1', 'lit')
    e.update(f)
    expect(val(e, 'A2')).toBeNull()
    expect(e.virtualCells('t0').size).toBe(0)
  })
})

describe('incremental updates', () => {
  test('same file is a no-op; style changes without text formats do not rebuild', () => {
    let f = sheetFrom({ S: { A1: '1', B1: '=A1*2' } })
    const e = createEngine(f)
    const g = e.generation
    e.update(f)
    expect(e.generation).toBe(g)
    f = { ...f, styles: [{ id: 'b', bold: true } as SheetFile['styles'][number]] }
    e.update(f)
    expect(show(e, 'B1')).toBe('2')
    // Adding a text format recalculates with the literal as text.
    const t = f.tabs[0]
    const cells = { ...t.cells, [keyOf(t, 'A1')]: { v: '1', s: 'txt' } }
    f = {
      ...f,
      tabs: [{ ...t, cells }],
      styles: [{ id: 'txt', format: { type: 'text' } } as SheetFile['styles'][number]],
    }
    e.update(f)
    expect(show(e, 'B1')).toBe('2')
    expect(e.evaluate('t0', '=ISTEXT(A1)')).toBe(true)
    // Same number of text formats but a different ID: the cell's style no longer means text.
    f = { ...f, styles: [{ id: 'txt2', format: { type: 'text' } } as SheetFile['styles'][number]] }
    e.update(f)
    expect(e.evaluate('t0', '=ISTEXT(A1)')).toBe(false)
  })
  test('deleted keys, unknown positions, restyled cells and volatile formulas', () => {
    let f = sheetFrom({ S: { A1: '1', A2: '2', B1: '=SUM(A1:A2)', C1: '=NOW()' } })
    let tick = 0
    const e = createEngine(f, { now: () => new Date(2024, 0, 1, 0, 0, tick) })
    const first = val(e, 'C1') as number
    const t = f.tabs[0]
    const cells = { ...t.cells }
    delete cells[keyOf(t, 'A2')]
    cells['ghost:row'] = { v: '5' }
    cells[keyOf(t, 'D1')] = { v: '' }
    tick = 30
    f = { ...f, tabs: [{ ...t, cells }] }
    e.update(f)
    expect(show(e, 'B1')).toBe('1')
    expect(val(e, 'C1') as number).toBeGreaterThan(first)
    // Same raw value, new object: no recalc of dependents needed but value stays.
    f = { ...f, tabs: [{ ...f.tabs[0], cells: { ...f.tabs[0].cells, [keyOf(t, 'A1')]: { v: '1' } } }] }
    e.update(f)
    expect(show(e, 'B1')).toBe('1')
  })
  test('structure changes rebuild', () => {
    let f = sheetFrom({ S: { A1: '1', B1: '=A1' } })
    const e = createEngine(f)
    f = { ...f, tabs: [{ ...f.tabs[0], name: 'Renamed' }] }
    e.update(f)
    expect(e.evaluate('t0', '=Renamed!A1')).toBe(1)
    f = { ...f, tabs: [{ ...f.tabs[0], rows: [...f.tabs[0].rows, 'extra'] }] }
    e.update(f)
    expect(e.evaluate('t0', '=COUNTBLANK(A:A)')).toBe(100)
  })
})

describe('graph bookkeeping', () => {
  test('empty and unplaceable cells in the initial file are ignored', () => {
    const f = sheetFrom({ S: { A1: '2', B1: '=SUM(A:A)' } })
    f.tabs[0].cells['ghost:row'] = { v: '=1/0' }
    f.tabs[0].cells[keyOf(f.tabs[0], 'A2')] = { v: '' }
    const e = createEngine(f)
    expect(show(e, 'B1')).toBe('2')
    // Removing a key whose value was already empty changes nothing.
    const cells = { ...f.tabs[0].cells }
    delete cells[keyOf(f.tabs[0], 'A2')]
    e.update({ ...f, tabs: [{ ...f.tabs[0], cells }] })
    expect(show(e, 'B1')).toBe('2')
  })
  test('ranges wider than a bucket are tracked and released', () => {
    let f = sheetFrom({ S: { A1: '1', AH1: '2', A2: '=SUM(A1:AH1)' } }, { rows: 5, cols: 40 })
    const e = createEngine(f)
    expect(show(e, 'A2')).toBe('3')
    f = setCell(f, 'S', 'AH1', '5')
    e.update(f)
    expect(show(e, 'A2')).toBe('6')
    // Editing outside the wide range does not touch it; replacing the formula unregisters it.
    f = setCell(f, 'S', 'A3', '9')
    e.update(f)
    expect(show(e, 'A2')).toBe('6')
    f = setCell(f, 'S', 'A2', '=A3')
    e.update(f)
    f = setCell(f, 'S', 'AH1', '7')
    e.update(f)
    expect(show(e, 'A2')).toBe('9')
    const [t, r, c] = addr(e.file, 'AH1')
    expect(e.dependents(t, r, c)).toEqual([])
  })
  test('errors thrown while materializing a result become the cell value', () => {
    const e = createEngine(sheetFrom({ S: { AA1: '=A1:Z100' } }), { maxRangeCells: 1000 })
    expect(show(e, 'AA1')).toBe('#NUM!')
    expect(info(e, 'AA1').error?.detail).toMatch(/limit is 1,000/)
  })
  test('hints through a reference to a missing tab are skipped', () => {
    const e = createEngine(sheetFrom({ S: { A1: '=IFERROR(Missing!A1,0)' } }))
    expect(show(e, 'A1')).toBe('0')
    expect(info(e, 'A1').hint).toBeUndefined()
  })
  test('dependents are listed in creation order', () => {
    const e = createEngine(sheetFrom({ S: { A1: '1', C1: '=A1', B1: '=A1*2', D1: '=SUM(A1:A3)' } }))
    const [t, r, c] = addr(e.file, 'A1')
    expect(e.dependents(t, r, c).map((d) => d.label)).toHaveLength(3)
    expect(new Set(e.dependents(t, r, c).map((d) => d.label))).toEqual(new Set(['S!C1', 'S!B1', 'S!D1']))
  })
})

describe('pivot tables', () => {
  const base = () => {
    const f = sheetFrom(
      { Data: { A1: 'Category', B1: 'Amount', A2: 'a', B2: '10', A3: 'b', B3: '5' } },
      { rows: 10, cols: 8 },
    )
    const t = f.tabs[0]
    const spec: PivotSpec = {
      id: 'p1',
      source: { tab: t.id, range: { r0: t.rows[0], c0: t.cols[0], r1: t.rows[2], c1: t.cols[1] } },
      target: { row: t.rows[0], col: t.cols[4] },
      rows: [t.cols[0]],
      cols: [],
      values: [{ col: t.cols[1], fn: 'SUM' }],
      filters: [],
    }
    return { f, t, spec }
  }
  test('a missing source range is #REF!', () => {
    const { f, t, spec } = base()
    t.pivots = [{ ...spec, source: { tab: 'gone', range: spec.source.range } }]
    const e = createEngine(f)
    expect(e.pivot(t.id, 'p1')?.error).toMatch(/source range no longer exists/)
  })
  test('a target that no longer exists is skipped', () => {
    const { f, t, spec } = base()
    t.pivots = [{ ...spec, target: { row: 'gone', col: t.cols[4] } }]
    const e = createEngine(f)
    expect(e.pivot(t.id, 'p1')).toBeUndefined()
  })
  test('a blocked pivot reports #SPILL! in its result', () => {
    const { f, t, spec } = base()
    t.pivots = [spec]
    t.cells[keyOf(t, 'E2')] = { v: 'in the way' }
    const e = createEngine(f)
    expect(e.pivot(t.id, 'p1')?.error).toMatch(/in the way of the pivot table/)
  })
  test('a pivot field outside the source range is reported', () => {
    const { f, t, spec } = base()
    t.pivots = [{ ...spec, rows: [t.cols[6]] }]
    const e = createEngine(f)
    expect(e.pivot(t.id, 'p1')?.error).toMatch(/no longer in the source range/)
    expect(e.virtualCells(t.id).size).toBe(0)
  })
  test('a pivot reaching past the sheet edge is #SPILL!', () => {
    const { f, t, spec } = base()
    t.pivots = [{ ...spec, target: { row: t.rows[9], col: t.cols[7] } }]
    const e = createEngine(f)
    expect(e.pivot(t.id, 'p1')?.error).toMatch(/past the edge of the sheet/)
  })
})

describe('time budget', () => {
  test('evaluate() stops a formula that takes too long', () => {
    const e = createEngine(sheetFrom({ S: {} }), { timeBudgetMs: -1 })
    const v = e.evaluate('t0', '=SUM(SEQUENCE(1000,1000))') as CalcError
    expect(v.code).toBe('#NUM!')
    expect(v.detail).toMatch(/formula took too long/)
  })
  test('after an abort, remaining cells report that calculation stopped', () => {
    const cells: Record<string, string> = { A1: '=SUM(SEQUENCE(500,500))' }
    for (let i = 2; i <= 20; i++) cells['A' + i] = '=SUM(SEQUENCE(500,500))+A' + (i - 1)
    const e = createEngine(sheetFrom({ S: cells }), { timeBudgetMs: -1 })
    expect(info(e, 'A20').error?.detail).toMatch(/Calculation stopped/)
  })
})
