// Deterministic text measurement and line layout in logical slide pixels. The same estimate drives
// automatic text height, shrink-to-fit, overflow warnings and SVG export, so every surface (stage,
// thumbnails, audience, export) derives identical geometry from the model without touching the DOM.

export type MeasureRun = {
  text: string
  size: number
  bold?: boolean
  italic?: boolean
  font?: string
}
export type MeasureParagraph = {
  runs: MeasureRun[]
  /** Size used for empty paragraphs and markers. */
  size: number
  lineHeight: number
  spaceAfter: number
  /** Left indent including the marker gutter. */
  indent: number
  align: 'left' | 'center' | 'right' | 'justify'
}
export type Segment = { text: string; run: number; x: number; width: number }
export type Line = {
  paragraph: number
  y: number
  height: number
  baseline: number
  width: number
  x: number
  segments: Segment[]
}
export type TextLayout = { lines: Line[]; height: number; width: number }

const NARROW = new Set("ilI.,:;|!'`’ ()[]{}fjrt1".split(''))
const WIDE = new Set('MWmw@%&#'.split(''))

/** Approximate advance width of one character as a fraction of the font size. */
export function charFactor(ch: string) {
  const code = ch.codePointAt(0) ?? 0
  if (ch === ' ' || ch === ' ') return 0.28
  if (ch === '\t') return 1.12
  if (code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xffdc))) return 1
  if (NARROW.has(ch)) return 0.3
  if (WIDE.has(ch)) return 0.86
  if (ch >= 'A' && ch <= 'Z') return 0.66
  if (ch >= '0' && ch <= '9') return 0.56
  return 0.52
}

export function textWidth(text: string, size: number, bold = false) {
  let w = 0
  for (const ch of text) w += charFactor(ch)
  return w * size * (bold ? 1.06 : 1)
}

type Token = { text: string; run: number; width: number; space: boolean; br: boolean }

function tokens(p: MeasureParagraph, scale: number): Token[] {
  const out: Token[] = []
  p.runs.forEach((r, i) => {
    const size = r.size * scale
    for (const piece of r.text.split(/(\n|[ \t]+)/)) {
      if (!piece) continue
      if (piece === '\n') out.push({ text: '', run: i, width: 0, space: false, br: true })
      else
        out.push({
          text: piece,
          run: i,
          width: textWidth(piece, size, r.bold),
          space: /^[ \t]+$/.test(piece),
          br: false,
        })
    }
  })
  return out
}

/** Split a token that is wider than a whole line into pieces that fit. */
function splitLong(t: Token, max: number, size: number, bold?: boolean): Token[] {
  const out: Token[] = []
  let cur = '',
    w = 0
  for (const ch of t.text) {
    const cw = charFactor(ch) * size * (bold ? 1.06 : 1)
    if (cur && w + cw > max) {
      out.push({ ...t, text: cur, width: w })
      cur = ''
      w = 0
    }
    cur += ch
    w += cw
  }
  if (cur) out.push({ ...t, text: cur, width: w })
  return out
}

/**
 * Lay out paragraphs inside a box of inner width `width` (padding already removed). `scale` shrinks
 * every font size (shrink-to-fit).
 */
export function layoutText(paragraphs: MeasureParagraph[], width: number, scale = 1): TextLayout {
  const lines: Line[] = []
  let y = 0
  paragraphs.forEach((p, pi) => {
    const avail = Math.max(1, width - p.indent * scale)
    let line: Token[] = [],
      lineW = 0
    const flush = () => {
      // Trailing spaces do not count toward alignment.
      while (line.length && line[line.length - 1].space) {
        lineW -= line[line.length - 1].width
        line.pop()
      }
      const sizes = line.map((t) => p.runs[t.run]?.size ?? p.size)
      const size = (sizes.length ? Math.max(...sizes) : p.size) * scale
      const height = size * p.lineHeight
      const x0 = p.indent * scale
      const offset = p.align === 'center' ? (avail - lineW) / 2 : p.align === 'right' ? avail - lineW : 0
      let x = x0 + Math.max(0, offset)
      const segments: Segment[] = []
      for (const t of line) {
        const last = segments[segments.length - 1]
        if (last && last.run === t.run) {
          last.text += t.text
          last.width += t.width
        } else segments.push({ text: t.text, run: t.run, x, width: t.width })
        x += t.width
      }
      lines.push({
        paragraph: pi,
        y,
        height,
        baseline: y + height * 0.8,
        width: lineW,
        x: x0 + Math.max(0, offset),
        segments,
      })
      y += height
      line = []
      lineW = 0
    }
    for (const tok of tokens(p, scale)) {
      if (tok.br) {
        flush()
        continue
      }
      if (tok.space && !line.length) continue
      const run = p.runs[tok.run]
      const parts =
        !tok.space && tok.width > avail
          ? splitLong(tok, avail, (run?.size ?? p.size) * scale, run?.bold)
          : [tok]
      for (const part of parts) {
        if (line.length && !part.space && lineW + part.width > avail + 1e-6) flush()
        if (part.space && !line.length) continue
        line.push(part)
        lineW += part.width
      }
    }
    flush()
    y += p.spaceAfter * scale
  })
  // The last paragraph's spacing after does not add height.
  if (paragraphs.length) y -= paragraphs[paragraphs.length - 1].spaceAfter * scale
  return { lines, height: Math.max(0, y), width }
}

export const measureHeight = (paragraphs: MeasureParagraph[], width: number, scale = 1) =>
  layoutText(paragraphs, width, scale).height

/**
 * Largest font scale in [min, 1] whose content fits `height`. Returns `fits: false` when even the
 * minimum scale overflows.
 */
export function shrinkToFit(paragraphs: MeasureParagraph[], width: number, height: number, min = 0.3) {
  if (measureHeight(paragraphs, width, 1) <= height) return { scale: 1, fits: true }
  if (measureHeight(paragraphs, width, min) > height) return { scale: min, fits: false }
  let lo = min,
    hi = 1
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2
    if (measureHeight(paragraphs, width, mid) <= height) lo = mid
    else hi = mid
  }
  return { scale: Math.floor(lo * 1000) / 1000, fits: true }
}
