// Recursive-descent parser from tokens to an expression tree with source offsets.
// Precedence (low → high): comparison, &, + -, * /, ^, unary + -, postfix %.
// Bounded: formula length ≤ 8,192 characters, nesting depth ≤ 100.
import { parseRefToken, tokenize, type RefParts, type Token } from './lexer'
import { CalcError, errorFromText } from './values'

export const MAX_FORMULA_LENGTH = 8192
export const MAX_DEPTH = 100

export type Node =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'err'; v: CalcError }
  /** Omitted function argument, e.g. IF(A1,,2). */
  | { k: 'empty' }
  | { k: 'ref'; ref: RefParts; start: number; end: number; text: string }
  | { k: 'name'; name: string; start: number; end: number }
  | { k: 'call'; name: string; args: Node[]; start: number; end: number }
  | { k: 'unary'; op: '-' | '+'; a: Node }
  | { k: 'pct'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'array'; rows: Node[][] }

export type ParseResult = { ok: true; ast: Node } | { ok: false; error: CalcError }

class ParseFail extends Error {}

/** Parse formula text without the leading '='. Offsets in nodes are relative to that text. */
export function parseFormula(text: string): ParseResult {
  if (text.length > MAX_FORMULA_LENGTH)
    return {
      ok: false,
      error: new CalcError(
        '#ERROR!',
        'The formula is longer than ' + MAX_FORMULA_LENGTH + ' characters.',
      ),
    }
  const all = tokenize(text)
  const bad = all.find((t) => t.type === 'invalid')
  if (bad) {
    const detail = bad.text.startsWith('"')
      ? 'A text value is missing its closing quote (").'
      : bad.text.endsWith('!')
        ? 'The reference after ' + bad.text + ' is not valid.'
        : 'Unexpected “' + bad.text.slice(0, 20) + '” at position ' + (bad.start + 2) + '.'
    return { ok: false, error: new CalcError('#ERROR!', detail) }
  }
  const tokens = all.filter((t) => t.type !== 'space')
  if (!tokens.length) return { ok: false, error: new CalcError('#ERROR!', 'The formula is empty.') }
  let i = 0,
    depth = 0
  const peek = (): Token | undefined => tokens[i]
  const fail = (msg: string): never => {
    throw new ParseFail(msg)
  }
  const isOp = (t: Token | undefined, ...ops: string[]) => !!t && t.type === 'op' && ops.includes(t.text)
  const enter = () => {
    if (++depth > MAX_DEPTH) fail('The formula is nested more than ' + MAX_DEPTH + ' levels deep.')
  }

  function expr(): Node {
    enter()
    let a = concat()
    while (isOp(peek(), '=', '<>', '<', '>', '<=', '>=')) {
      const op = tokens[i++].text
      a = { k: 'bin', op, a, b: concat() }
    }
    depth--
    return a
  }
  function concat(): Node {
    let a = additive()
    while (isOp(peek(), '&')) {
      i++
      a = { k: 'bin', op: '&', a, b: additive() }
    }
    return a
  }
  function additive(): Node {
    let a = multiplicative()
    while (isOp(peek(), '+', '-')) {
      const op = tokens[i++].text
      a = { k: 'bin', op, a, b: multiplicative() }
    }
    return a
  }
  function multiplicative(): Node {
    let a = power()
    while (isOp(peek(), '*', '/')) {
      const op = tokens[i++].text
      a = { k: 'bin', op, a, b: power() }
    }
    return a
  }
  function power(): Node {
    let a = unary()
    while (isOp(peek(), '^')) {
      i++
      a = { k: 'bin', op: '^', a, b: unary() }
    }
    return a
  }
  function unary(): Node {
    if (isOp(peek(), '-', '+')) {
      const op = tokens[i++].text as '-' | '+'
      enter()
      const a = unary()
      depth--
      return { k: 'unary', op, a }
    }
    let a = primary()
    while (isOp(peek(), '%')) {
      i++
      a = { k: 'pct', a }
    }
    return a
  }
  function constant(): Node {
    const t = peek()
    if (!t) return fail('The formula ends unexpectedly.')
    if (isOp(t, '-')) {
      i++
      const n = constant()
      if (n.k !== 'num') fail('Only numbers can be negated in an array constant.')
      return { k: 'num', v: -(n as { v: number }).v }
    }
    i++
    if (t.type === 'number') return { k: 'num', v: Number(t.text) }
    if (t.type === 'string') return { k: 'str', v: t.text.slice(1, -1).replace(/""/g, '"') }
    if (t.type === 'bool') return { k: 'bool', v: t.text.toUpperCase() === 'TRUE' }
    if (t.type === 'error') return { k: 'err', v: errorFromText(t.text)! }
    return fail('Array constants may only contain numbers, text, TRUE/FALSE or errors.')
  }
  function primary(): Node {
    const t = peek()
    if (!t) return fail('The formula ends unexpectedly.')
    switch (t.type) {
      case 'number':
        i++
        return { k: 'num', v: Number(t.text) }
      case 'string':
        i++
        return { k: 'str', v: t.text.slice(1, -1).replace(/""/g, '"') }
      case 'bool':
        i++
        return { k: 'bool', v: t.text.toUpperCase() === 'TRUE' }
      case 'error':
        i++
        return { k: 'err', v: errorFromText(t.text)! }
      case 'ref': {
        i++
        const ref = parseRefToken(t.text)
        if (!ref) return fail('The reference ' + t.text + ' is not valid.')
        return { k: 'ref', ref, start: t.start, end: t.end, text: t.text }
      }
      case 'name':
        i++
        return { k: 'name', name: t.text, start: t.start, end: t.end }
      case 'func': {
        i++
        enter()
        const name = t.text.toUpperCase()
        i++ // '(' always follows a func token
        const args: Node[] = []
        if (peek()?.type === 'rparen') i++
        else {
          for (;;) {
            const n = peek()
            if (!n) fail('Missing closing parenthesis for ' + name + '.')
            if (n!.type === 'comma' || n!.type === 'rparen') args.push({ k: 'empty' })
            else args.push(expr())
            const sep = peek()
            if (!sep) fail('Missing closing parenthesis for ' + name + '.')
            i++
            if (sep!.type === 'rparen') break
            if (sep!.type !== 'comma') fail('Expected “,” or “)” after an argument of ' + name + '.')
          }
        }
        depth--
        const end = tokens[i - 1].end
        if (args.length > 255) fail(name + ' has more than 255 arguments.')
        return { k: 'call', name, args, start: t.start, end }
      }
      case 'lparen': {
        i++
        const a = expr()
        if (peek()?.type !== 'rparen') fail('Missing closing parenthesis.')
        i++
        return a
      }
      case 'lbrace': {
        i++
        const rows: Node[][] = [[]]
        for (;;) {
          rows[rows.length - 1].push(constant())
          const sep = peek()
          if (!sep) fail('Missing “}” at the end of the array constant.')
          i++
          if (sep!.type === 'rbrace') break
          if (sep!.type === 'semicolon') rows.push([])
          else if (sep!.type !== 'comma') fail('Separate array values with “,” and rows with “;”.')
        }
        if (rows.some((r) => r.length !== rows[0].length))
          fail('Every row of an array constant needs the same length.')
        return { k: 'array', rows }
      }
      default:
        return fail('Unexpected “' + t.text + '” at position ' + (t.start + 2) + '.')
    }
  }

  try {
    const ast = expr()
    if (i < tokens.length) {
      const t = tokens[i]
      if (t.type === 'rparen') fail('There is an extra closing parenthesis.')
      fail('Unexpected “' + t.text + '” at position ' + (t.start + 2) + '.')
    }
    return { ok: true, ast }
  } catch (e) {
    if (e instanceof ParseFail) return { ok: false, error: new CalcError('#ERROR!', e.message) }
    throw e
  }
}

/** Walk an expression tree (pre-order). */
export function walk(node: Node, fn: (n: Node) => void) {
  const stack: Node[] = [node]
  while (stack.length) {
    const n = stack.pop()!
    fn(n)
    if (n.k === 'call') for (let j = n.args.length - 1; j >= 0; j--) stack.push(n.args[j])
    else if (n.k === 'unary' || n.k === 'pct') stack.push(n.a)
    else if (n.k === 'bin') stack.push(n.b, n.a)
    else if (n.k === 'array') for (const r of n.rows) stack.push(...r)
  }
}
