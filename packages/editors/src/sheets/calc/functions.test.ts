import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { createEngine } from './graph'
import { exampleDisplay, functionList, functionTable, getFunction, completeFunctions } from './functions'
import { sheetFrom } from './testkit'

// Fixed clock: 2024-12-31 10:30 local time (TODAY → 45657).
const engine = createEngine(sheetFrom({ Sheet1: {} }), { now: () => new Date(2024, 11, 31, 10, 30) })

const required =
  `SUM AVERAGE MIN MAX COUNT COUNTA COUNTBLANK ROUND ROUNDUP ROUNDDOWN ABS INT MOD POWER SQRT IF IFS
IFERROR IFNA AND OR NOT XOR SUMIF SUMIFS COUNTIF COUNTIFS AVERAGEIF AVERAGEIFS VLOOKUP HLOOKUP XLOOKUP INDEX MATCH
XMATCH CHOOSE CONCAT CONCATENATE TEXTJOIN LEFT RIGHT MID LEN LOWER UPPER PROPER TRIM SUBSTITUTE REPLACE FIND SEARCH
TEXT VALUE REPT EXACT DATE TODAY NOW YEAR MONTH DAY WEEKDAY EDATE EOMONTH DATEDIF NETWORKDAYS DAYS FILTER SORT SORTBY
UNIQUE SEQUENCE TRANSPOSE PMT FV PV NPV IRR RATE MEDIAN MODE STDEV STDEV.S STDEV.P VAR VAR.S VAR.P PERCENTILE QUARTILE
RANK LARGE SMALL CORREL`.split(/\s+/)

test('every required function is registered with at least one tested behavior', () => {
  for (const name of required) {
    const f = getFunction(name)
    expect(f, name).toBeDefined()
  }
  for (const f of functionList())
    expect(f.examples.length + (f.notes?.startsWith('Same as') ? 1 : 0), f.name).toBeGreaterThan(0)
})

describe.each(functionList().filter((f) => f.examples.length))('$name', (f) => {
  test.each(f.examples)('%s → %s', (formula, expected) => {
    expect(exampleDisplay(engine.evaluate('t0', formula))).toBe(expected)
  })
})

test('FUNCTIONS.md is generated from the registry', () => {
  const file = readFileSync(new URL('./FUNCTIONS.md', import.meta.url), 'utf8')
  expect(file).toBe(functionTable())
})

test('autocomplete and argument metadata', () => {
  expect(completeFunctions('sumi').map((f) => f.name)).toEqual(['SUMIF', 'SUMIFS'])
  const sumif = getFunction('sumif')!
  expect(sumif.args.map((a) => [a.name, !!a.optional])).toEqual([
    ['range', false],
    ['criterion', false],
    ['sum_range', true],
  ])
  expect(getFunction('SUM')!.args[1].repeat).toBe(true)
})

test('wrong argument counts explain the syntax', () => {
  const v = engine.evaluate('t0', '=ROUND()')
  expect(exampleDisplay(v)).toBe('#N/A')
  expect((v as { detail?: string }).detail).toMatch(/ROUND\(value, \[places\]\)/)
})
