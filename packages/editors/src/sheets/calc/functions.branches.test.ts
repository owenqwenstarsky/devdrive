// Error paths and edge cases of the function library, beyond the documented examples that
// functions.test.ts evaluates.
import { describe, expect, test } from 'vitest'
import { createEngine } from './graph'
import { completeFunctions, exampleDisplay } from './functions'
import { sheetFrom } from './testkit'
import type { CalcError } from './values'

// A1:A3 = 1, 2, 3 (A4:A5 blank); B1:B3 = a, b, c; D1:D3 = 10, 20, 30.
const engine = createEngine(
  sheetFrom({
    S: { A1: '1', A2: '2', A3: '3', B1: 'a', B2: 'b', B3: 'c', D1: '10', D2: '20', D3: '30' },
  }),
)
const run = (f: string) => engine.evaluate('t0', f)
const show = (f: string) => exampleDisplay(run(f))

const cases: Record<string, [string, string][]> = {
  'scalar functions and omitted arguments': [
    ['=ABS(#N/A)', '#N/A'],
    ['=LEN(#REF!)', '#REF!'],
    ['=PMT(0,10,1000,,)', '-100'],
    ['=YEAR(-1)', '#NUM!'],
  ],
  'math aggregates': [
    ['=SUMPRODUCT({1,2},{1,2,3})', '#VALUE!'],
    ['=SUMPRODUCT({1,#N/A})', '#N/A'],
    ['=SUMPRODUCT({1,"a"},{2,3})', '2'],
    ['=SUMIF({1,2},">0",{1,#N/A})', '#N/A'],
    ['=SUMIF({1,2},">0",{"a",2})', '2'],
    ['=SUMIF(A1:A3,">1",D1)', '50'],
    ['=SUMIFS({1},{1},">0",{1})', '#N/A'],
    ['=SUMIFS({1,#N/A},{1,1},">0")', '#N/A'],
    ['=SUMIFS({"a",2},{1,1},">0")', '2'],
    ['=SUMIFS({1;2},{1;2;3},">0")', '#VALUE!'],
    ['=COUNTIFS({1},">0",{1})', '#N/A'],
    ['=AVERAGEIF({"a","b","a"},"a",{2,9,4})', '3'],
    ['=AVERAGEIF({1,2},">0",{#N/A,1})', '#N/A'],
    ['=AVERAGEIF({1,2},">0",{"x",4})', '4'],
    ['=AVERAGEIFS({1},{1},">0",{1})', '#N/A'],
    ['=AVERAGEIFS({1,2},{1,2},">5")', '#DIV/0!'],
  ],
  statistics: [
    ['=MAX(B1:B3)', '0'],
    ['=MIN(B1:B3)', '0'],
    ['=COUNT(TRUE,"x",#N/A,"3")', '2'],
    ['=MEDIAN(B1:B3)', '#NUM!'],
    ['=STDEV.P(B1:B3)', '#DIV/0!'],
    ['=PERCENTILE(B1:B3,0.5)', '#NUM!'],
    ['=QUARTILE({1},5)', '#NUM!'],
    ['=QUARTILE({1},-1)', '#NUM!'],
    ['=CORREL({1,2},{1,2,3})', '#N/A'],
    ['=CORREL({1,"a"},{1,2})', '#DIV/0!'],
    ['=CORREL({1,1},{1,2})', '#DIV/0!'],
    ['=CORREL({1,2},{5,5})', '#DIV/0!'],
  ],
  logical: [
    ['=IF(TRUE)', 'TRUE'],
    ['=IF({1,0})', '{TRUE,FALSE}'],
    ['=IF({1,"x"},"a","b")', '{a,#VALUE!}'],
    ['=IF(#N/A,1,2)', '#N/A'],
    ['=IF("maybe",1,2)', '#VALUE!'],
    ['=IFS(TRUE,1,FALSE)', '#N/A'],
    ['=IFERROR({1,#N/A},0)', '{1,0}'],
    ['=IFNA({#DIV/0!,#N/A},0)', '{#DIV/0!,0}'],
    ['=AND({1,#N/A})', '#N/A'],
    ['=AND("true",1)', 'TRUE'],
    ['=AND("x")', '#VALUE!'],
    ['=AND(B1:B3)', '#VALUE!'],
    ['=OR(A4)', '#VALUE!'],
  ],
  lookups: [
    ['=MATCH(1,{1,2;3,4},0)', '#VALUE!'],
    ['=MATCH(2,{"a",1,2,3})', '3'],
    ['=MATCH(#N/A,{1})', '#N/A'],
    ['=MATCH(2,{3,"x",2,1},-1)', '3'],
    ['=MATCH(0,{1,2})', '#N/A'],
    ['=VLOOKUP(#DIV/0!,{1,2},2)', '#DIV/0!'],
    ['=VLOOKUP(1,{1,2},0)', '#VALUE!'],
    ['=VLOOKUP(2,{"x",0;1,10;2,20},2)', '20'],
    ['=HLOOKUP("a",{"a";1},3,FALSE)', '#REF!'],
    ['=XLOOKUP(2,{"a";1;3},{10;20;30},,-1)', '20'],
    ['=XLOOKUP(2,{"a";3;1},{10;20;30},,1)', '20'],
    ['=XLOOKUP(20,{10;20;30},{"x";"y";"z"},,1)', 'y'],
    ['=XLOOKUP(5,{10;20},{1;2},,-1)', '#N/A'],
    ['=XLOOKUP(#N/A,{1},{1})', '#N/A'],
    ['=XLOOKUP(1,{1},{1},,5)', '#VALUE!'],
    ['=XLOOKUP(9,{1},{1})', '#N/A'],
    ['=XLOOKUP(1,{1;2},{1;2;3})', '#VALUE!'],
    ['=XLOOKUP(2,{1,2},{10,20})', '20'],
    ['=XLOOKUP(2,{1,2},{10,20;30,40})', '{20;40}'],
    ['=XLOOKUP(2,{1,2},{10,20,30})', '#VALUE!'],
    ['=INDEX({1,2},-1)', '#VALUE!'],
    ['=INDEX({1,2;3,4},1,3)', '#REF!'],
    ['=INDEX({1;2;3},2)', '2'],
    ['=INDEX({1,2;3,4})', '{1,2;3,4}'],
    ['=INDEX(D1:D3,2)', '20'],
    ['=INDEX(A1:B3,0,2)', '{a;b;c}'],
    ['=INDEX(A1:B3,2,0)', '{2,b}'],
    ['=INDEX(A1:B3)', '{1,a;2,b;3,c}'],
    ['=SUM(INDEX(D1:D3,0,1))', '60'],
    ['=XMATCH(#N/A,{1})', '#N/A'],
    ['=XMATCH(2,{2,1,2},0,-1)', '3'],
    ['=XMATCH(9,{1,2})', '#N/A'],
  ],
  text: [
    ['=CONCAT({"a",#N/A})', '#N/A'],
    ['=CONCAT(REPT("a",20000),REPT("b",20000))', '#VALUE!'],
    ['=TEXTJOIN("-",TRUE,A1:A5)', '1-2-3'],
    ['=TEXTJOIN("-",FALSE,A1:A5)', '1-2-3--'],
    ['=RIGHT("abc",-1)', '#VALUE!'],
    ['=RIGHT("abc",0)', ''],
    ['=RIGHT("abc",9)', 'abc'],
    ['=MID("abc",0,1)', '#VALUE!'],
    ['=MID("abc",1,-1)', '#VALUE!'],
    ['=SUBSTITUTE("abc","","x")', 'abc'],
    ['=SUBSTITUTE("aaa","a","b",0)', '#VALUE!'],
    ['=SUBSTITUTE("aaa","a","b",5)', 'aaa'],
    ['=SUBSTITUTE("aaa","a","b",2)', 'aba'],
    ['=REPLACE("abc",0,1,"x")', '#VALUE!'],
    ['=REPLACE("abc",1,-1,"x")', '#VALUE!'],
    ['=FIND("a","abc",5)', '#VALUE!'],
    ['=FIND("a","abc",0)', '#VALUE!'],
    ['=FIND("z","abc")', '#VALUE!'],
    ['=SEARCH("a","abc",0)', '#VALUE!'],
    ['=SEARCH("a","abc",5)', '#VALUE!'],
    ['=SEARCH("z*","abc")', '#VALUE!'],
    ['=SEARCH("z","abc")', '#VALUE!'],
    ['=SEARCH("b*","abcb",3)', '4'],
    ['=TEXT("12","0.0")', '12.0'],
    ['=TEXT(TRUE,"0")', '1'],
    ['=TEXT("abc","0")', 'abc'],
    ['=VALUE(5)', '5'],
    ['=VALUE(TRUE)', '#VALUE!'],
    ['=REPT("a",-1)', '#VALUE!'],
    ['=REPT("abc",400000000)', '#VALUE!'],
  ],
  dates: [
    ['=DATE(10000,1,1)', '#NUM!'],
    ['=DATE(-1,1,1)', '#NUM!'],
    ['=DATE(0,1,-2)', '#NUM!'],
    ['=TIME(-1,0,0)', '#NUM!'],
    ['=TIME(36,0,0)', '0.5'],
    ['=DATEVALUE("nope")', '#VALUE!'],
    ['=WEEKDAY(45322,3)', '2'],
    ['=WEEKDAY(45322,5)', '#NUM!'],
    ['=DATEDIF(DATE(2024,2,1),DATE(2024,1,1),"D")', '#NUM!'],
    ['=DATEDIF(DATE(2024,1,20),DATE(2024,3,5),"MD")', '14'],
    ['=DATEDIF(DATE(2023,12,20),DATE(2024,1,5),"MD")', '16'],
    ['=DATEDIF(DATE(2024,1,5),DATE(2024,3,20),"MD")', '15'],
    ['=DATEDIF(DATE(2020,3,15),DATE(2024,1,20),"YM")', '10'],
    ['=DATEDIF(DATE(2020,3,15),DATE(2024,1,20),"YD")', '311'],
    ['=DATEDIF(DATE(2020,1,1),DATE(2024,3,1),"yd")', '60'],
    ['=DATEDIF(DATE(2020,1,1),DATE(2024,3,1),"X")', '#NUM!'],
    ['=NETWORKDAYS(DATE(2024,1,7),DATE(2024,1,1))', '-5'],
    ['=NETWORKDAYS(0,2000000)', '#NUM!'],
  ],
  arrays: [
    ['=FILTER({1;2},{TRUE;#N/A})', '#N/A'],
    ['=FILTER({1,2},{FALSE,FALSE})', '#N/A'],
    ['=FILTER({1;2},{TRUE;FALSE;TRUE})', '#VALUE!'],
    ['=SORT({2;1;2})', '{1;2;2}'],
    ['=SORT({3,1,2},1,1,TRUE)', '{1,2,3}'],
    ['=SORT({1;2},2)', '#VALUE!'],
    ['=SORT({1;2},0)', '#VALUE!'],
    ['=SORT({1;2},1,2)', '#VALUE!'],
    ['=SORTBY({1;2},{1;2;3})', '#VALUE!'],
    ['=SORTBY({1;2},{1,2;3,4})', '#VALUE!'],
    ['=SORTBY({1;2;3},{3,2,1})', '{3;2;1}'],
    ['=SORTBY({"a";"b"},{1;2},-1)', '{b;a}'],
    ['=SORTBY({"a";"b"},{2;1},)', '{b;a}'],
    ['=SORTBY({"a";"b";"c"},{1;1;0},1,{3;2;1},-1)', '{c;a;b}'],
    ['=UNIQUE({1,1,2},TRUE)', '{1,2}'],
    ['=UNIQUE({1;1},,TRUE)', '#N/A'],
    ['=UNIQUE({TRUE;TRUE;#N/A;#N/A})', '{TRUE;#N/A}'],
    ['=UNIQUE(A1:A5)', '{1;2;3;}'],
    ['=SEQUENCE(0)', '#VALUE!'],
    ['=SEQUENCE(1,0)', '#VALUE!'],
  ],
  financial: [
    ['=PV(0,10,-100)', '1000'],
    ['=PMT(0.1,0,1000)', '#NUM!'],
    ['=IRR({1,2})', '#NUM!'],
    ['=IRR({-1,-2})', '#NUM!'],
    ['=ROUND(IRR({-100,110},0.05),6)', '0.1'],
    ['=IRR({1,-1,1})', '#NUM!'],
    ['=RATE(10,-100,1000,0,0,0)', '0'],
    ['=RATE(10,100,800)', '#NUM!'],
    ['=ROUND(RATE(10,-100,800,0,1),4)', '0.0534'],
  ],
}

describe.each(Object.entries(cases))('%s', (_, list) => {
  test.each(list)('%s → %s', (formula, expected) => expect(show(formula)).toBe(expected))
})

test('a JavaScript RangeError inside a function becomes #NUM! naming the function', () => {
  const v = run('=TEXT(1,"0.' + '0'.repeat(150) + '")') as CalcError
  expect(v.code).toBe('#NUM!')
  expect(v.detail).toMatch(/^TEXT could not finish: /)
})

test('not-found messages quote text keys and show numbers plainly', () => {
  expect((run('=MATCH(99,{1,2},0)') as CalcError).detail).toBe('MATCH did not find 99.')
  expect((run('=MATCH("q",{"a"},0)') as CalcError).detail).toBe('MATCH did not find “q”.')
  expect((run('=HLOOKUP("a",{"a";1},3,FALSE)') as CalcError).detail).toMatch(/\(2 rows\)\.$/)
  expect((run('=VLOOKUP("a",{"a",1},3,FALSE)') as CalcError).detail).toMatch(/\(2 columns\)\.$/)
})

test('autocomplete ranks exact names first and returns nothing for an empty prefix', () => {
  expect(completeFunctions('')).toEqual([])
  expect(completeFunctions('sum')[0].name).toBe('SUM')
  expect(
    completeFunctions('IF')
      .map((f) => f.name)
      .slice(0, 1),
  ).toEqual(['IF'])
  expect(completeFunctions('zzz')).toEqual([])
  expect(completeFunctions('s', 3)).toHaveLength(3)
})
