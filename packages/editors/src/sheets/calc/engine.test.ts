import { describe, expect, test } from 'vitest'
import { columnIndex, columnName, formatCell, parseCell } from '../addresses'
import type { SheetFile } from '../../model/v2'
import { createEngine, type SheetEngine } from './graph'
import { rewriteAxes, removeSheetRefs, renameSheetRefs } from './references'
import { addr, keyOf, setCell, sheetFrom, tabNamed } from './testkit'
import { CalcError, displayScalar, isError, type Scalar } from './values'

const show = (v: Scalar) => displayScalar(v)
function val(engine: SheetEngine, ref: string) {
  const [t, r, c] = addr(engine.file, ref)
  return engine.value(t, r, c)
}
function info(engine: SheetEngine, ref: string) {
  const [t, r, c] = addr(engine.file, ref)
  return engine.info(t, r, c)
}
const showAt = (e: SheetEngine, ref: string) => show(val(e, ref))

describe('addressing', () => {
  test('Z/AA multi-letter columns', () => {
    expect(columnName(25)).toBe('Z')
    expect(columnName(26)).toBe('AA')
    expect(columnName(701)).toBe('ZZ')
    expect(columnName(702)).toBe('AAA')
    expect(columnIndex('AA')).toBe(26)
    expect(parseCell('AA10')).toEqual({ r: 9, c: 26, absR: false, absC: false })
    expect(formatCell(0, 27, true, true)).toBe('$AB$1')
  })
  test('formulas read beyond Z', () => {
    const e = createEngine(sheetFrom({ S: { Z1: '2', AA1: '3', AB1: '=Z1*AA1', AC1: '=SUM(Z1:AB1)' } }))
    expect(showAt(e, 'AB1')).toBe('6')
    expect(showAt(e, 'AC1')).toBe('11')
  })
})

describe('coercion and errors', () => {
  const e = createEngine(
    sheetFrom({
      S: {
        A1: '3',
        A2: 'abc',
        A3: 'TRUE',
        A4: '2024-01-31',
        A5: '12%',
        A6: '$1,200.50',
        A7: '00123',
        A8: "'5",
        B1: '="3"+1',
        B2: '=TRUE+1',
        B3: '="a"+1',
        B4: '=A9+1',
        B5: '=A9',
        B6: '="1"&2',
        B7: '="a"<"B"',
        B8: '=1<"a"',
        B9: '=A4+1',
        B10: '=A5*100',
        B11: '=A6*2',
        B12: '=A7&""',
        B13: '=A8+1',
        B14: '=SUM(A1:A8)',
        B15: '=0.1+0.2=0.3',
        B16: '=-2^2',
        B17: '=2^3^2',
        B18: '=10%',
        B19: '=1/0',
        B20: '=A1/A9',
        B21: '=FOO(1)',
        B22: '=SUM(1,',
        B23: '=Missing',
        B24: '=A3*2',
        B25: '="x"=A2',
        B26: '=#N/A',
        B27: '="abc"="ABC"',
      },
    }),
  )
  test.each([
    ['B1', '4'],
    ['B2', '2'],
    ['B3', '#VALUE!'],
    ['B4', '1'],
    ['B5', ''],
    ['B6', '12'],
    ['B7', 'TRUE'],
    ['B8', 'TRUE'],
    ['B9', '45323'],
    ['B10', '12'],
    ['B11', '2401'],
    ['B12', '00123'],
    ['B13', '6'],
    ['B14', '46525.62'],
    ['B15', 'TRUE'],
    ['B16', '4'],
    ['B17', '64'],
    ['B18', '0.1'],
    ['B19', '#DIV/0!'],
    ['B20', '#DIV/0!'],
    ['B21', '#NAME?'],
    ['B22', '#ERROR!'],
    ['B23', '#NAME?'],
    ['B24', '2'],
    ['B25', 'FALSE'],
    ['B26', '#N/A'],
    ['B27', 'TRUE'],
  ])('%s → %s', (ref, expected) => expect(showAt(e, ref)).toBe(expected))

  test('errors explain themselves', () => {
    expect(info(e, 'B20').error?.detail).toBe('Division by zero: A9 is empty.')
    expect(info(e, 'B21').error?.detail).toMatch(/Unknown function FOO/)
    expect(info(e, 'B22').error?.detail).toMatch(/closing parenthesis/)
    expect(info(e, 'B23').error?.detail).toMatch(/Unknown name “Missing”/)
    expect(info(e, 'B3').error?.detail).toMatch(/text “a”/)
  })

  test('display hints for dates', () => {
    expect(info(e, 'B9').hint).toBe('date')
    const d = createEngine(
      sheetFrom({ S: { A1: '=DATE(2024,1,1)+5', A2: '=NOW()', A3: '=A1-DATE(2024,1,1)' } }),
    )
    expect(info(d, 'A1').hint).toBe('date')
    expect(info(d, 'A2').hint).toBe('datetime')
    expect(info(d, 'A3').hint).toBeUndefined()
  })

  test('text number format keeps numbers as text', () => {
    const file = sheetFrom({ S: { A1: '123', B1: '=ISTEXT(A1)' } })
    file.styles = [{ id: 'txt', format: { type: 'text' } }]
    const t = file.tabs[0]
    t.cells[keyOf(t, 'A1')].s = 'txt'
    const e2 = createEngine(file)
    expect(val(e2, 'A1')).toBe('123')
    expect(showAt(e2, 'B1')).toBe('TRUE')
  })

  test('parse limits', () => {
    const deep = '=' + '('.repeat(150) + '1' + ')'.repeat(150)
    const long = '=' + Array.from({ length: 5000 }, () => '1').join('+')
    const e2 = createEngine(sheetFrom({ S: { A1: deep, A2: long } }))
    expect(showAt(e2, 'A1')).toBe('#ERROR!')
    expect(info(e2, 'A1').error?.detail).toMatch(/nested/)
    expect(showAt(e2, 'A2')).toBe('#ERROR!')
    expect(info(e2, 'A2').error?.detail).toMatch(/longer than 8192/)
  })

  test('range expansion and time are bounded', () => {
    const e2 = createEngine(
      sheetFrom({ S: { A1: '1', B200: '=VLOOKUP(1,A1:Z100,2)', B201: '=SUM(SEQUENCE(100,100))' } }),
      {
        maxRangeCells: 1000,
      },
    )
    expect(showAt(e2, 'B200')).toBe('#NUM!')
    expect(info(e2, 'B200').error?.detail).toMatch(/limit is 1,000/)
    expect(showAt(e2, 'B201')).toBe('#NUM!')
    const slow = createEngine(
      sheetFrom({
        S: {
          A1: '=SUM(SEQUENCE(1000,1000))+SUM(SEQUENCE(1000,1000))+SUM(SEQUENCE(1000,1000))',
          A2: '=A1+1',
        },
      }),
      { timeBudgetMs: 0 },
    )
    expect(showAt(slow, 'A1')).toBe('#NUM!')
    expect(info(slow, 'A1').error?.detail).toMatch(/Calculation stopped/)
  })
})

describe('cycles', () => {
  test('cycle path is reported for each member and propagates downstream', () => {
    const e = createEngine(
      sheetFrom({ S: { A1: '=B1', B1: '=C1+1', C1: '=A1', D1: '=A1*2', E1: '=E1+1' } }),
    )
    for (const ref of ['A1', 'B1', 'C1', 'D1', 'E1']) expect(showAt(e, ref)).toBe('#CYCLE!')
    expect(info(e, 'A1').cycle).toEqual(['A1', 'B1', 'C1', 'A1'])
    expect(info(e, 'B1').cycle).toEqual(['B1', 'C1', 'A1', 'B1'])
    expect(info(e, 'A1').error?.detail).toBe(
      'Circular reference: A1 → B1 → C1 → A1. Remove one of these references to break the loop.',
    )
    expect(info(e, 'E1').cycle).toEqual(['E1', 'E1'])
    expect(info(e, 'D1').cycle).toBeUndefined()
  })
  test('cross-tab cycle labels are qualified', () => {
    const e = createEngine(sheetFrom({ S: { A1: "='My Tab'!A1" }, 'My Tab': { A1: '=S!A1' } }))
    expect(info(e, 'S!A1').cycle).toEqual(['A1', "'My Tab'!A1", 'A1'])
  })
  test('breaking a cycle incrementally restores values', () => {
    let file = sheetFrom({ S: { A1: '=B1+1', B1: '=A1', C1: '=A1*10' } })
    const e = createEngine(file)
    expect(showAt(e, 'C1')).toBe('#CYCLE!')
    file = setCell(file, 'S', 'B1', '5')
    e.update(file)
    expect(showAt(e, 'A1')).toBe('6')
    expect(showAt(e, 'C1')).toBe('60')
    expect(info(e, 'A1').cycle).toBeUndefined()
    file = setCell(file, 'S', 'B1', '=C1')
    e.update(file)
    expect(showAt(e, 'A1')).toBe('#CYCLE!')
  })
})

describe('references', () => {
  test('cross-tab, quoted and case-insensitive sheet names', () => {
    const e = createEngine(
      sheetFrom({
        Budget: { A1: '10', A2: '20' },
        'My Tab': { A1: '=SUM(Budget!A1:A2)', A2: "='my tab'!A1*2", A3: '=budget!A2', A4: '=Nope!A1' },
      }),
    )
    expect(showAt(e, 'My Tab!A1')).toBe('30')
    expect(showAt(e, 'My Tab!A2')).toBe('60')
    expect(showAt(e, 'My Tab!A3')).toBe('20')
    expect(showAt(e, 'My Tab!A4')).toBe('#REF!')
    expect(info(e, 'My Tab!A4').error?.detail).toMatch(/tab “Nope” does not exist/)
  })

  test('named ranges anchored by IDs', () => {
    const file = sheetFrom({
      Rates: { A1: '0.1', A2: '0.2' },
      Calc: { A1: '=SUM(Rates)*100', A2: '=tax*2', A3: '=Other' },
    })
    const rates = tabNamed(file, 'Rates')
    file.names = [
      {
        id: 'n1',
        name: 'Rates',
        tab: rates.id,
        range: { r0: rates.rows[0], c0: rates.cols[0], r1: rates.rows[1], c1: rates.cols[0] },
      },
      {
        id: 'n2',
        name: 'Tax',
        tab: rates.id,
        range: { r0: rates.rows[1], c0: rates.cols[0], r1: rates.rows[1], c1: rates.cols[0] },
      },
    ]
    let f = file
    const e = createEngine(f)
    expect(showAt(e, 'Calc!A1')).toBe('30')
    expect(showAt(e, 'Calc!A2')).toBe('0.4')
    expect(showAt(e, 'Calc!A3')).toBe('#NAME?')
    f = setCell(f, 'Rates', 'A2', '0.5')
    e.update(f)
    expect(showAt(e, 'Calc!A1')).toBe('60')
    expect(showAt(e, 'Calc!A2')).toBe('1')
  })

  test('whole column and row references, updated incrementally', () => {
    let f = sheetFrom(
      { S: { A1: '1', A2: '2', A3: '3', B1: '=SUM(A:A)', C5: '=COUNT(1:1)' } },
      { rows: 200 },
    )
    const e = createEngine(f)
    expect(showAt(e, 'B1')).toBe('6')
    expect(showAt(e, 'C5')).toBe('2')
    f = setCell(f, 'S', 'A150', '100')
    e.update(f)
    expect(showAt(e, 'B1')).toBe('106')
    // B1 and its reader C5 (COUNT(1:1) includes B1) — nothing else.
    expect(e.stats.evaluated).toBe(2)
    f = setCell(f, 'S', 'Z1', '7')
    e.update(f)
    expect(showAt(e, 'C5')).toBe('3')
  })

  test('#REF! after deleting referenced rows, ranges shrink', () => {
    const ctx = {
      selfTab: 't0',
      tabIdByName: (n: string) => (n.toLowerCase() === 's' ? 't0' : undefined),
    }
    const del3 = {
      tab: 't0',
      axis: 'row' as const,
      map: (i: number) => (i === 2 ? null : i < 2 ? i : i - 1),
    }
    expect(rewriteAxes('=A3*2', ctx, [del3])).toBe('=#REF!*2')
    expect(rewriteAxes('=SUM(A1:A5)+A4', ctx, [del3])).toBe('=SUM(A1:A4)+A3')
    expect(rewriteAxes('=SUM($A$3:$A$3)', ctx, [del3])).toBe('=SUM(#REF!)')
    expect(rewriteAxes('=SUM(A:A)', ctx, [del3])).toBe('=SUM(A:A)')
    const e = createEngine(sheetFrom({ S: { A1: rewriteAxes('=A3*2', ctx, [del3]) } }))
    expect(showAt(e, 'A1')).toBe('#REF!')
    const insert = { tab: 't0', axis: 'col' as const, map: (i: number) => (i >= 1 ? i + 2 : i) }
    expect(rewriteAxes('=SUM(A1:C1)+$B$2+S!B3', ctx, [insert])).toBe('=SUM(A1:E1)+$D$2+S!D3')
  })

  test('deleted and renamed tabs', () => {
    expect(removeSheetRefs("='Old Data'!A1+A1", 'old data')).toBe('=#REF!+A1')
    expect(renameSheetRefs('=Data!A1+data!B2:C3', 'DATA', 'New Data')).toBe(
      "='New Data'!A1+'New Data'!B2:C3",
    )
    const e = createEngine(sheetFrom({ S: { A1: removeSheetRefs('=Gone!A1+1', 'Gone') } }))
    expect(showAt(e, 'A1')).toBe('#REF!')
  })
})

describe('dynamic arrays', () => {
  test('spill into empty cells, dependents read spilled values', () => {
    let f = sheetFrom({
      S: { A1: '=SEQUENCE(3)', B3: '=A3*10', C1: '=SUM(A1:A3)', D1: '=B1:B3*2', B1: '1', B2: '2' },
    })
    const e = createEngine(f)
    expect(showAt(e, 'A2')).toBe('2')
    expect(showAt(e, 'B3')).toBe('30')
    expect(showAt(e, 'C1')).toBe('6')
    expect(showAt(e, 'D3')).toBe('60')
    expect(info(e, 'A2').spilledFrom).toEqual({ row: 't0r0', col: 't0c0' })
    expect(info(e, 'A1').spill).toEqual({ r0: 0, c0: 0, r1: 2, c1: 0 })
    expect(e.virtualCells('t0').get('t0r1:t0c0')).toBe(2)

    f = setCell(f, 'S', 'A2', 'x')
    e.update(f)
    expect(showAt(e, 'A1')).toBe('#SPILL!')
    expect(info(e, 'A1').error?.detail).toMatch(/Cell A2 is in the way/)
    expect(showAt(e, 'B3')).toBe('0')
    expect(showAt(e, 'C1')).toBe('#SPILL!')

    f = setCell(f, 'S', 'A2', '')
    e.update(f)
    expect(showAt(e, 'A1')).toBe('1')
    expect(showAt(e, 'B3')).toBe('30')
    expect(showAt(e, 'C1')).toBe('6')
  })

  test('growing spill reaches readers of newly covered cells', () => {
    let f = sheetFrom({ S: { A1: '=SEQUENCE(B10)', B10: '2', C1: '=A3+A4' } })
    const e = createEngine(f)
    expect(showAt(e, 'C1')).toBe('0')
    f = setCell(f, 'S', 'B10', '4')
    e.update(f)
    expect(showAt(e, 'C1')).toBe('7')
    f = setCell(f, 'S', 'B10', '1')
    e.update(f)
    expect(showAt(e, 'C1')).toBe('0')
  })

  test('spill past the sheet edge', () => {
    const e = createEngine(sheetFrom({ S: { A1: '=SEQUENCE(1,30)' } }, { cols: 26 }))
    expect(showAt(e, 'A1')).toBe('#SPILL!')
  })
})

describe('pivot tables', () => {
  test('pivot output spills from its target and follows source edits', () => {
    let f = sheetFrom({
      Data: { A1: 'Category', B1: 'Amount', A2: 'a', B2: '10', A3: 'b', B3: '5', A4: 'a', B4: '20' },
    })
    const t = f.tabs[0]
    t.pivots = [
      {
        id: 'p1',
        source: { tab: t.id, range: { r0: t.rows[0], c0: t.cols[0], r1: t.rows[3], c1: t.cols[1] } },
        target: { row: t.rows[0], col: t.cols[4] },
        rows: [t.cols[0]],
        cols: [],
        values: [{ col: t.cols[1], fn: 'SUM' }],
        filters: [],
      },
    ]
    const e = createEngine(f)
    const out = () => [...e.virtualCells(t.id).values()].map(show)
    expect(e.pivot(t.id, 'p1')?.error).toBeUndefined()
    expect(out()).toContain('30')
    expect(out()).toContain('35')
    f = setCell(f, 'Data', 'B4', '25')
    e.update(f)
    expect(out()).toContain('35')
    expect(out()).toContain('40')
  })
})

describe('auditing', () => {
  test('precedents and dependents', () => {
    const e = createEngine(
      sheetFrom({ S: { A1: '1', B1: '=A1+SUM(A1:A5)', C1: '=B1', D1: '=T!A1' }, T: { A1: '2' } }),
    )
    const [t, r, c] = addr(e.file, 'B1')
    expect(e.precedents(t, r, c).map((p) => p.label)).toEqual(['S!A1', 'S!A1:A5'])
    const [t2, r2, c2] = addr(e.file, 'A1')
    expect(e.dependents(t2, r2, c2).map((d) => d.label)).toEqual(['S!B1'])
    const [t3, r3, c3] = addr(e.file, 'T!A1')
    expect(e.dependents(t3, r3, c3).map((d) => d.label)).toEqual(['S!D1'])
  })
})

/* ───────────── Randomized incremental vs full recalculation ───────────── */

function mulberry32(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function snapshot(e: SheetEngine, file: SheetFile) {
  const out: string[] = []
  for (const tab of file.tabs)
    for (let r = 0; r < tab.rows.length; r++)
      for (let c = 0; c < tab.cols.length; c++) {
        const v = e.valueAt(tab.id, r, c)
        out.push(isError(v) ? (v as CalcError).code : typeof v + ':' + show(v))
      }
  return out
}

test('incremental recalculation equals full recalculation after randomized edits', () => {
  const rand = mulberry32(20261216)
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
  const ROWS = 12,
    COLS = 6
  const cell = () => columnName(Math.floor(rand() * COLS)) + (1 + Math.floor(rand() * ROWS))
  const range = () => {
    const a = parseCell(cell())!,
      b = parseCell(cell())!
    return (
      formatCell(Math.min(a.r, b.r), Math.min(a.c, b.c)) +
      ':' +
      formatCell(Math.max(a.r, b.r), Math.max(a.c, b.c))
    )
  }
  const makers: (() => string)[] = [
    () => String(Math.floor(rand() * 20) - 5),
    () => String(Math.round(rand() * 1000) / 100),
    () => pick(['abc', 'x', 'TRUE', '', '00123', '2024-02-29']),
    () => '',
    () => '=' + cell() + '+' + cell(),
    () => '=' + cell() + '*$A$1',
    () => '=SUM(' + range() + ')',
    () => '=AVERAGE(' + range() + ')',
    () => '=IF(' + cell() + '>3,' + cell() + ',' + cell() + '/' + cell() + ')',
    () => '=Two!' + cell() + '-' + cell(),
    () => "='One'!" + cell() + '&"-"',
    () => '=COUNTIF(' + range() + ',">2")',
    () => '=SUM(B:B)+' + cell(),
    () => '=IFERROR(' + cell() + '/' + cell() + ',0)',
    () => '=MAX(' + range() + ',Two!' + range() + ')',
  ]
  let file = sheetFrom({ One: {}, Two: {} }, { rows: ROWS, cols: COLS })
  const engine = createEngine(file)
  let checks = 0
  for (let step = 0; step < 400; step++) {
    const tab = rand() < 0.6 ? 'One' : 'Two'
    const edits = 1 + Math.floor(rand() * 3)
    for (let i = 0; i < edits; i++) file = setCell(file, tab, cell(), pick(makers)())
    engine.update(file)
    if (step % 4 === 0 || step > 380) {
      const full = createEngine(file)
      expect(snapshot(engine, file), 'step ' + step).toEqual(snapshot(full, file))
      checks++
    }
  }
  expect(checks).toBeGreaterThan(100)
})

/* ───────────── Benchmark-style workload ───────────── */

test('10,000 rows, 50,000 populated cells and 5,000 dependent formulas', () => {
  const ROWS = 10_000,
    CHAIN = 4950
  const rowIds = Array.from({ length: ROWS }, (_, i) => 'r' + i)
  const colIds = Array.from({ length: 10 }, (_, i) => 'c' + i)
  const cells: Record<string, { v: string }> = {}
  const put = (r: number, c: number, v: string) => (cells[rowIds[r] + ':' + colIds[c]] = { v })
  for (let r = 0; r < ROWS; r++) {
    put(r, 0, String((r % 97) + 1)) // A: numbers
    put(r, 1, String((r * 7) % 13)) // B: numbers
    put(r, 2, r % 3 ? 'item ' + r : 'x' + r) // C: text
    put(r, 3, String(r / 4)) // D: numbers
  }
  for (let r = 0; r < 5000; r++) put(r, 4, String(r % 10)) // E: 5,000 more
  put(0, 7, '1.5') // H1: rate
  // G: a 4,950-long chain mixing relative and absolute references.
  for (let r = 0; r < CHAIN; r++) put(r, 6, r === 0 ? '=A1*$H$1' : '=G' + r + '+A' + (r + 1) + '*$H$1')
  // F: 50 whole-column/range aggregates reading the chain.
  for (let r = 99; r < 5000; r += 100)
    put(r, 5, '=SUM(A:A)+AVERAGE(B1:B10000)+COUNTIF(C:C,"x*")+G' + (r + 1))
  expect(Object.keys(cells).length).toBeGreaterThanOrEqual(50_000)
  const file: SheetFile = sheetFrom({ Big: {} })
  file.tabs[0] = { ...file.tabs[0], rows: rowIds, cols: colIds, cells }
  const id = file.tabs[0].id

  const a = (r: number) => (r % 97) + 1
  let sumA = 0
  for (let r = 0; r < ROWS; r++) sumA += a(r)
  let sumB = 0
  for (let r = 0; r < ROWS; r++) sumB += (r * 7) % 13
  const avgB = sumB / ROWS
  const countX = Math.ceil(ROWS / 3)
  const chain = (rate: number, override: Record<number, number> = {}) => {
    let g = 0
    for (let r = 0; r < CHAIN; r++) g += (override[r] ?? a(r)) * rate
    return g
  }
  const G = (r: number) => engine.valueAt(id, r, 6) as number
  const F = (r: number) => engine.valueAt(id, r, 5) as number

  const t0 = performance.now()
  const engine = createEngine(file)
  expect(performance.now() - t0).toBeLessThan(15_000)
  expect(engine.stats.evaluated).toBe(5000)
  expect(G(CHAIN - 1)).toBeCloseTo(chain(1.5), 6)
  let g100 = 0
  for (let r = 0; r < 100; r++) g100 += a(r) * 1.5
  expect(F(99)).toBeCloseTo(sumA + avgB + countX + g100, 6)

  const edit = (f: SheetFile, r: number, c: number, v: string): SheetFile => ({
    ...f,
    tabs: [{ ...f.tabs[0], cells: { ...f.tabs[0].cells, [rowIds[r] + ':' + colIds[c]]: { v } } }],
  })

  // A far-away input only touches the 50 aggregates.
  let next = edit(file, 9000, 0, '1000')
  let t1 = performance.now()
  engine.update(next)
  expect(performance.now() - t1).toBeLessThan(5_000)
  expect(engine.stats.evaluated).toBe(50)
  const sumA2 = sumA - a(9000) + 1000
  expect(F(99)).toBeCloseTo(sumA2 + avgB + countX + g100, 6)

  // Changing the absolute rate recomputes the chain and every aggregate reading it (F5000 reads G5000, which is past the chain).
  next = edit(next, 0, 7, '2')
  t1 = performance.now()
  engine.update(next)
  expect(performance.now() - t1).toBeLessThan(15_000)
  expect(engine.stats.evaluated).toBe(4999)
  expect(G(CHAIN - 1)).toBeCloseTo(chain(2), 6)

  // An input near the end of the chain evaluates only its dependents (10 chain cells + 50 aggregates).
  next = edit(next, 4940, 0, '0')
  engine.update(next)
  expect(engine.stats.evaluated).toBe(60)
  expect(G(CHAIN - 1)).toBeCloseTo(chain(2, { 4940: 0 }), 6)
  expect(G(4939)).toBeCloseTo(engine.valueAt(id, 4939, 6) as number, 6)
  // The budgets above allow 15s; the default 5s test timeout is too tight on CI runners with coverage.
}, 30_000)
