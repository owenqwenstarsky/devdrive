import { describe, expect, test } from 'vitest'
import { parseRefToken, tokenize } from './lexer'
import { MAX_DEPTH, MAX_FORMULA_LENGTH, parseFormula, walk, type Node } from './parser'

const types = (f: string) => tokenize(f).map((t) => t.type + ':' + t.text)

describe('tokenize', () => {
  test('is lossless', () => {
    const f = ` SUM( 'My tab'!A1:B2 , "a""b", #N/A ) & {1;2} <> 3% `
    expect(
      tokenize(f)
        .map((t) => t.text)
        .join(''),
    ).toBe(f)
  })
  test('strings, including escaped quotes and a missing closing quote', () => {
    expect(types('"a""b"')).toEqual(['string:"a""b"'])
    expect(types('"abc')).toEqual(['invalid:"abc'])
    expect(types('"a""')).toEqual(['invalid:"a""'])
  })
  test('errors and stray #', () => {
    expect(types('#div/0!')).toEqual(['error:#div/0!'])
    expect(types('#x')).toEqual(['invalid:#', 'name:x'])
  })
  test('quoted sheet references', () => {
    expect(types("'It''s'!A1")).toEqual(["ref:'It''s'!A1"])
    expect(types("'Tab'!foo")).toEqual(["invalid:'Tab'!", 'name:foo'])
    expect(types("'unterminated")).toEqual(["invalid:'unterminated"])
  })
  test('plain sheet references, functions, names and booleans', () => {
    expect(types('Data!B2:C3')).toEqual(['ref:Data!B2:C3'])
    expect(types('Data!xyz')).toEqual(['invalid:Data!', 'name:xyz'])
    expect(types('sum(1)')).toEqual(['func:sum', 'lparen:(', 'number:1', 'rparen:)'])
    expect(types('true')).toEqual(['bool:true'])
    expect(types('Rate')).toEqual(['name:Rate'])
    expect(types('$A$1')).toEqual(['ref:$A$1'])
    expect(types('$')).toEqual(['invalid:$'])
    expect(types('$Rate')).toEqual(['invalid:$', 'name:Rate'])
    expect(types('A1B')).toEqual(['name:A1B'])
    expect(types('A1.x')).toEqual(['name:A1.x'])
  })
  test('whole rows, whole columns and numbers', () => {
    expect(types('1:3')).toEqual(['ref:1:3'])
    expect(types('$1:$3')).toEqual(['ref:$1:$3'])
    expect(types('$1')).toEqual(['invalid:$', 'number:1'])
    expect(types('A:C')).toEqual(['ref:A:C'])
    expect(types('1.5e3')).toEqual(['number:1.5e3'])
    expect(types('.5')).toEqual(['number:.5'])
    expect(types('.')).toEqual(['invalid:.'])
    expect(types('0:1')).toEqual(['number:0', 'op::', 'number:1'])
  })
  test('operators and punctuation', () => {
    expect(types('1<=2>=3<>4').filter((t) => t.startsWith('op'))).toEqual(['op:<=', 'op:>=', 'op:<>'])
    expect(types('{1,2;3}')).toEqual([
      'lbrace:{',
      'number:1',
      'comma:,',
      'number:2',
      'semicolon:;',
      'number:3',
      'rbrace:}',
    ])
    expect(types('@')).toEqual(['invalid:@'])
  })
  test('out-of-range references are not references', () => {
    expect(types('ZZZZ1')).toEqual(['name:ZZZZ1'])
    expect(types('ZZZ1')).toEqual(['ref:ZZZ1'])
    expect(types('A9999999')).toEqual(['name:A9999999'])
    expect(types('9999999:9999999')).toEqual(['number:9999999', 'op::', 'number:9999999'])
    expect(types('A0')).toEqual(['name:A0'])
    expect(types('0:2')).toEqual(['number:0', 'op::', 'number:2'])
  })
})

describe('parseRefToken', () => {
  test('quoted, plain and unqualified', () => {
    expect(parseRefToken("'It''s'!A1")).toMatchObject({
      sheet: "It's",
      prefix: "'It''s'!",
      kind: 'cell',
    })
    expect(parseRefToken('Data!A:B')).toMatchObject({ sheet: 'Data', kind: 'cols' })
    expect(parseRefToken('$2:3')).toMatchObject({ kind: 'rows', a: { r: 1, absR: true }, b: { r: 2 } })
    expect(parseRefToken('A1:B2')).toMatchObject({ kind: 'range', prefix: '' })
  })
  test('malformed', () => {
    expect(parseRefToken("'Tab")).toBeNull()
    expect(parseRefToken("'Tab'A1")).toBeNull()
    expect(parseRefToken('A1:B2:C3')).toBeNull()
    expect(parseRefToken('A1:B')).toBeNull()
    expect(parseRefToken('foo')).toBeNull()
    expect(parseRefToken('A0')).toBeNull()
    expect(parseRefToken('A9999999')).toBeNull()
    expect(parseRefToken('0:3')).toBeNull()
  })
})

const ok = (f: string) => {
  const r = parseFormula(f)
  if (!r.ok) throw new Error(r.error.detail)
  return r.ast
}
const fail = (f: string) => {
  const r = parseFormula(f)
  if (r.ok) throw new Error('parsed: ' + f)
  expect(r.error.code).toBe('#ERROR!')
  return r.error.detail!
}

describe('parseFormula', () => {
  test('precedence: comparison < & < +- < */ < ^ < unary < %', () => {
    expect(ok('1+2*3^-4%')).toEqual({
      k: 'bin',
      op: '+',
      a: { k: 'num', v: 1 },
      b: {
        k: 'bin',
        op: '*',
        a: { k: 'num', v: 2 },
        b: {
          k: 'bin',
          op: '^',
          a: { k: 'num', v: 3 },
          b: { k: 'unary', op: '-', a: { k: 'pct', a: { k: 'num', v: 4 } } },
        },
      },
    })
    expect(ok('"a"&"b"="ab"')).toMatchObject({ k: 'bin', op: '=', a: { k: 'bin', op: '&' } })
    expect(ok('(1)')).toEqual({ k: 'num', v: 1 })
    expect(ok('+TRUE')).toEqual({ k: 'unary', op: '+', a: { k: 'bool', v: true } })
    expect(ok('#REF!')).toMatchObject({ k: 'err', v: { code: '#REF!' } })
    expect(ok('"say ""hi"""')).toEqual({ k: 'str', v: 'say "hi"' })
  })
  test('function calls with empty arguments', () => {
    expect(ok('IF(,,)')).toMatchObject({
      k: 'call',
      name: 'IF',
      args: [{ k: 'empty' }, { k: 'empty' }, { k: 'empty' }],
    })
    expect(ok('now()')).toMatchObject({ k: 'call', name: 'NOW', args: [], start: 0, end: 5 })
  })
  test('array constants', () => {
    expect(ok('{1,-2;"x",TRUE}')).toEqual({
      k: 'array',
      rows: [
        [
          { k: 'num', v: 1 },
          { k: 'num', v: -2 },
        ],
        [
          { k: 'str', v: 'x' },
          { k: 'bool', v: true },
        ],
      ],
    })
    expect(ok('{#N/A}')).toMatchObject({ k: 'array', rows: [[{ k: 'err' }]] })
  })
  test.each([
    ['', /empty/],
    ['   ', /empty/],
    ['"abc', /closing quote/],
    ["'Tab'!x", /reference after 'Tab'!/],
    ['1 @ 2', /Unexpected “@” at position 4/],
    ['1+', /ends unexpectedly/],
    ['SUM(1', /Missing closing parenthesis for SUM/],
    ['SUM(1,', /Missing closing parenthesis for SUM/],
    ['SUM(1 2)', /Expected “,” or “\)”/],
    ['(1', /Missing closing parenthesis\./],
    ['1)', /extra closing parenthesis/],
    ['1 2', /Unexpected “2”/],
    ['{', /ends unexpectedly/],
    ['{1', /Missing “}”/],
    ['{1 2}', /Separate array values/],
    ['{-"a"}', /Only numbers can be negated/],
    ['{A1}', /Array constants may only contain/],
    ['{1,2;3}', /same length/],
    [')', /Unexpected “\)”/],
  ])('%j fails: %s', (f, msg) => expect(fail(f)).toMatch(msg))
  test('length, depth and argument limits', () => {
    expect(fail('1'.repeat(MAX_FORMULA_LENGTH + 1))).toMatch(/longer than 8192/)
    expect(fail('('.repeat(MAX_DEPTH + 1) + '1' + ')'.repeat(MAX_DEPTH + 1))).toMatch(
      /nested more than 100/,
    )
    expect(fail('-'.repeat(MAX_DEPTH + 1) + '1')).toMatch(/nested more than 100/)
    expect(fail('SUM(' + Array(256).fill('1').join(',') + ')')).toMatch(/more than 255 arguments/)
    expect(ok('SUM(' + Array(255).fill('1').join(',') + ')')).toMatchObject({ k: 'call' })
  })
})

test('walk visits nodes in pre-order', () => {
  const seen: string[] = []
  walk(ok('SUM(-A1%, 2*3, {1,2})'), (n: Node) => seen.push(n.k))
  expect(seen).toEqual(['call', 'unary', 'pct', 'ref', 'bin', 'num', 'num', 'array', 'num', 'num'])
})
