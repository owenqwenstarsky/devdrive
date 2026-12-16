// Tree-walking evaluator. Pure with respect to its context: no script execution, no I/O.
import { formatCell } from '../addresses'
import { getDefinition, type Args } from './functions'
import { walk, type Node } from './parser'
import {
  CalcAbort,
  dims,
  fail,
  guard,
  isMulti,
  lift,
  RefValue,
  scalarOf,
  toValue,
  type EvalContext,
  type EvalValue,
} from './runtime'
import {
  CalcError,
  compareValues,
  err,
  isError,
  toNumber,
  toText,
  valuesEqual,
  type Matrix,
  type Scalar,
  type Value,
} from './values'

export function evaluateNode(node: Node, ctx: EvalContext): EvalValue {
  ctx.tick()
  switch (node.k) {
    case 'num':
      return node.v
    case 'str':
      return node.v
    case 'bool':
      return node.v
    case 'err':
      return node.v
    case 'empty':
      return null
    case 'array':
      return node.rows.map((row) => row.map((n) => scalarOf(evaluateNode(n, ctx), ctx)))
    case 'ref': {
      const p = node.ref
      const tab = p.sheet === undefined ? ctx.tab : ctx.sheet(p.sheet)
      if (tab === undefined)
        return err(
          '#REF!',
          'The tab “' + p.sheet + '” does not exist. Check the tab name in ' + node.text + '.',
        )
      const b = ctx.bounds(tab)
      if (p.kind === 'cols')
        return new RefValue(
          tab,
          0,
          Math.min(p.a.c, p.b.c),
          Math.max(0, b.rows - 1),
          Math.max(p.a.c, p.b.c),
        )
      if (p.kind === 'rows')
        return new RefValue(
          tab,
          Math.min(p.a.r, p.b.r),
          0,
          Math.max(p.a.r, p.b.r),
          Math.max(0, b.cols - 1),
        )
      return new RefValue(
        tab,
        Math.min(p.a.r, p.b.r),
        Math.min(p.a.c, p.b.c),
        Math.max(p.a.r, p.b.r),
        Math.max(p.a.c, p.b.c),
      )
    }
    case 'name': {
      const ref = ctx.name(node.name)
      return (
        ref ??
        err(
          '#NAME?',
          'Unknown name “' +
            node.name +
            '”. Check the spelling, put text in quotes, or define it in Data › Named ranges.',
        )
      )
    }
    case 'unary': {
      const a = evaluateNode(node.a, ctx)
      return lift([a], ctx, ([x]) => {
        const n = toNumber(x!)
        if (isError(n)) return n
        return node.op === '-' ? -n : n
      })
    }
    case 'pct': {
      const a = evaluateNode(node.a, ctx)
      return lift([a], ctx, ([x]) => {
        const n = toNumber(x!)
        return isError(n) ? n : n / 100
      })
    }
    case 'bin': {
      const a = evaluateNode(node.a, ctx)
      const b = evaluateNode(node.b, ctx)
      const divisor = node.op === '/' && node.b.k === 'ref' ? node.b.text : undefined
      return lift([a, b], ctx, ([x, y]) => binary(node.op, x!, y!, divisor))
    }
    case 'call':
      return call(node, ctx)
  }
}

function finite(n: number): Scalar {
  return Number.isFinite(n) ? n : err('#NUM!', 'The result is too large or not a number.')
}

export function binary(op: string, x: Scalar, y: Scalar, divisor?: string): Scalar {
  if (op === '&') {
    const a = toText(x)
    if (isError(a)) return a
    const b = toText(y)
    if (isError(b)) return b
    return a + b
  }
  if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
    if (isError(x)) return x
    if (isError(y)) return y
    if (op === '=') return valuesEqual(x, y)
    if (op === '<>') return !valuesEqual(x, y)
    const c = compareValues(x, y)
    return op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0
  }
  const a = toNumber(x)
  if (isError(a)) return a
  const b = toNumber(y)
  if (isError(b)) return b
  switch (op) {
    case '+':
      return finite(a + b)
    case '-':
      return finite(a - b)
    case '*':
      return finite(a * b)
    case '/':
      if (b === 0)
        return err(
          '#DIV/0!',
          divisor
            ? 'Division by zero: ' + divisor + (y === null ? ' is empty.' : ' is 0.')
            : 'Division by zero. Check the divisor or wrap the formula in IFERROR.',
        )
      return finite(a / b)
    case '^':
      if (a === 0 && b < 0) return err('#DIV/0!', 'Zero raised to a negative power divides by zero.')
      return finite(Math.pow(a, b))
  }
  return err('#ERROR!', 'Unknown operator ' + op + '.')
}

function call(node: Extract<Node, { k: 'call' }>, ctx: EvalContext): EvalValue {
  const def = getDefinition(node.name)
  if (!def)
    return err(
      '#NAME?',
      'Unknown function ' +
        node.name +
        '. Check the spelling; see the function list for what is supported.',
    )
  const n = node.args.length
  if (n < def.min || n > def.max) {
    const expect =
      def.min === def.max
        ? def.min + (def.min === 1 ? ' argument' : ' arguments')
        : n < def.min
          ? 'at least ' + def.min + (def.min === 1 ? ' argument' : ' arguments')
          : 'at most ' + def.max + ' arguments'
    return err(
      '#N/A',
      'Wrong number of arguments to ' +
        node.name +
        '. Expected ' +
        expect +
        ', got ' +
        n +
        '. Syntax: ' +
        def.syntax,
    )
  }
  const cache: (EvalValue | undefined)[] = new Array(n)
  const args: Args = {
    n,
    ctx,
    node: (i) => node.args[i],
    has: (i) => i < n && node.args[i].k !== 'empty',
    get: (i) => {
      if (i >= n) return null
      let v = cache[i]
      if (v === undefined) v = cache[i] = evaluateNode(node.args[i], ctx)
      return v
    },
  }
  try {
    return def.impl(args)
  } catch (e) {
    if (e instanceof CalcError) return e
    if (e instanceof CalcAbort) throw e
    if (e instanceof RangeError) return err('#NUM!', node.name + ' could not finish: ' + e.message)
    throw e
  }
}

/** Evaluate a parsed formula to a final cell value (scalar or matrix). */
export function evaluateFormula(ast: Node, ctx: EvalContext): Value {
  const v = guard(() => evaluateNode(ast, ctx))
  return toValue(v as EvalValue, ctx)
}

/** Whether a tree calls a volatile function (TODAY, NOW). */
export function isVolatile(ast: Node) {
  let found = false
  walk(ast, (n) => {
    if (n.k === 'call' && getDefinition(n.name)?.volatile) found = true
  })
  return found
}

/** Static references of a formula: cells/ranges (with optional sheet) and names. */
export type StaticDep =
  { kind: 'ref'; node: Extract<Node, { k: 'ref' }> } | { kind: 'name'; name: string }
export function staticDeps(ast: Node): StaticDep[] {
  const out: StaticDep[] = []
  walk(ast, (n) => {
    if (n.k === 'ref') out.push({ kind: 'ref', node: n })
    else if (n.k === 'name') out.push({ kind: 'name', name: n.name })
  })
  return out
}

export type Hint = 'date' | 'datetime' | 'time' | 'percent' | undefined
const DATE_FNS = new Set(['DATE', 'EDATE', 'EOMONTH', 'TODAY', 'DATEVALUE', 'WORKDAY'])

/** Display hint from the top of the tree: date functions, date ± number, references to dates. */
export function inferHint(ast: Node, refHint: (node: Extract<Node, { k: 'ref' }>) => Hint): Hint {
  switch (ast.k) {
    case 'call':
      if (DATE_FNS.has(ast.name)) return 'date'
      if (ast.name === 'NOW') return 'datetime'
      if (ast.name === 'TIME') return 'time'
      if (ast.name === 'MIN' || ast.name === 'MAX' || ast.name === 'IF' || ast.name === 'IFERROR') {
        for (const a of ast.name === 'IF' ? ast.args.slice(1) : ast.args) {
          const h = inferHint(a, refHint)
          if (h) return h
        }
      }
      return undefined
    case 'ref':
      return ast.ref.kind === 'cell' ? refHint(ast) : undefined
    case 'bin': {
      if (ast.op !== '+' && ast.op !== '-') return undefined
      const a = inferHint(ast.a, refHint),
        b = inferHint(ast.b, refHint)
      const isDate = (h: Hint) => h === 'date' || h === 'datetime'
      if (isDate(a) && isDate(b)) return ast.op === '-' ? undefined : a
      if (isDate(a)) return a
      if (isDate(b) && ast.op === '+') return b
      return undefined
    }
    case 'pct':
      return 'percent'
    default:
      return undefined
  }
}

export { dims, isMulti }
export type { Matrix }
export const labelOf = (r: number, c: number) => formatCell(r, c)
export { fail }
