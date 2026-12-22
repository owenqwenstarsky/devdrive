// A Markdown rule that keeps an embedded <svg> whole.
//
// CommonMark passes <style>, <script> and <pre> through untouched up to their closing tag, but not
// <svg>. An <svg> tag written over several lines starts a paragraph instead, whose </p> ends the
// drawing early, and a blank line inside a drawing makes the indented lines after it a code block.
// Diagrams exported from other tools have both, so a drawing that starts a line is treated here the way
// CommonMark treats <style>: everything up to the matching </svg> is HTML. As with <style>, a drawing
// that is never closed runs to the end of the document.
//
// A drawing that opens and closes on one line with text after it is part of a sentence, so it stays
// inline.
import type { Data, Processor } from 'unified'
import type {} from 'remark-parse'

type Extension = NonNullable<Data['micromarkExtensions']>[number]
type Construct = Extract<NonNullable<NonNullable<Extension['flow']>[number]>, { tokenize: unknown }>
type State = ReturnType<Construct['tokenize']>
type Code = Parameters<State>[0]

/** micromark reports line endings as codes below -2, and tabs and the spaces they fill as -2 and -1. */
const lineEnd = (code: Code) => code !== null && code < -2
const START = '<svg'
const startsDrawing = /^<svg(?=[\s/>]|$)/i
/** Tags that open or close a drawing. An opening tag that closes itself ends in `/>`. */
const tags = /<\/svg\s*>|<svg(?=[\s/>]|$)(?:[^<>]*\/>)?/gi

/** How many drawings are open after a line, and the text following the last <svg> or </svg> tag. */
function scan(line: string, depth: number) {
  let end = 0
  for (const m of line.matchAll(tags)) {
    end = m.index + m[0].length
    if (m[0].startsWith('</')) depth--
    else if (!m[0].endsWith('/>')) depth++
  }
  return { depth, rest: line.slice(end) }
}

/** A line ending, unless the next line is outside the block quote or list item the drawing is in. */
const nextLine: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const after: State = (code) => (this.parser.lazy[this.now().line] ? nok(code) : ok(code))
    return (code) => {
      if (code === null) return nok(code)
      effects.enter('lineEnding')
      effects.consume(code)
      effects.exit('lineEnding')
      return after
    }
  },
}

const svgBlock: Construct = {
  name: 'svgBlock',
  concrete: true,
  tokenize(effects, ok, nok) {
    const interrupting = this.interrupt
    let line = '',
      depth = 0,
      first = true
    const open: State = (code) => {
      effects.enter('htmlFlow')
      effects.enter('htmlFlowData')
      return inside(code)
    }
    const inside: State = (code) => {
      if (code === null || lineEnd(code)) return endOfLine(code)
      line += code < 0 ? ' ' : String.fromCharCode(code)
      // Give up early on other tags, so they get the standard rules.
      if (first && line.length === START.length && line.toLowerCase() !== START) return nok(code)
      effects.consume(code)
      return inside
    }
    const endOfLine: State = (code) => {
      effects.exit('htmlFlowData')
      if (first && !startsDrawing.test(line)) return nok(code)
      const now = scan(line, depth)
      depth = now.depth
      // Finished on its first line: inline when it's in the middle of a paragraph or has text after it.
      if (first && depth <= 0 && (interrupting || now.rest.trim())) return nok(code)
      first = false
      line = ''
      // In a paragraph, micromark only asks whether a block starts here.
      if (depth <= 0 || interrupting) return done(code)
      return more(code)
    }
    const more: State = (code) => effects.check(nextLine, newline, done)(code)
    const newline: State = (code) => {
      effects.enter('lineEnding')
      effects.consume(code)
      effects.exit('lineEnding')
      return startOfLine
    }
    const startOfLine: State = (code) => {
      if (code === null || lineEnd(code)) return more(code)
      effects.enter('htmlFlowData')
      return inside(code)
    }
    const done: State = (code) => {
      effects.exit('htmlFlow')
      return ok(code)
    }
    return open
  },
}

/** remark plugin that adds the rule. */
export default function remarkSvgBlock(this: Processor) {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push({ flow: { ['<'.charCodeAt(0)]: svgBlock } })
}
