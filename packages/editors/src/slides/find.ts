// Find and replace across slide text (matches may span runs), tables and speaker notes.
import { set, type Op } from '../model/ops'
import type { Paragraph, SlidesFile } from '../model/v2'
import type { FindOptions } from '../shell/slots'

export type FindMatch = {
  slide: string
  object?: string
  where: 'text' | 'table' | 'notes'
  /** Paragraph index (text) or [row, column] (table). */
  paragraph?: number
  cell?: [number, number]
  start: number
  end: number
  text: string
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A global regex for the query, or null when the query is empty or an invalid pattern. */
export function queryRegex(query: string, o: FindOptions): RegExp | null {
  if (!query) return null
  let src = o.regex ? query : escapeRegex(query)
  if (o.wholeWord) src = '(?<![\\p{L}\\p{N}_])(?:' + src + ')(?![\\p{L}\\p{N}_])'
  try {
    return new RegExp(src, 'gu' + (o.caseSensitive ? '' : 'i'))
  } catch {
    return null
  }
}

function scan(text: string, re: RegExp, push: (start: number, end: number, t: string) => void) {
  re.lastIndex = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!m[0]) {
      re.lastIndex++
      continue
    }
    push(m.index, m.index + m[0].length, m[0])
  }
}

/** Every match in deck order: per slide, objects in reading order, then notes. */
export function findMatches(file: SlidesFile, query: string, options: FindOptions): FindMatch[] {
  const re = queryRegex(query, options)
  if (!re) return []
  const out: FindMatch[] = []
  for (const slide of file.slides) {
    for (const o of slide.objects) {
      o.text?.paragraphs.forEach((p, pi) =>
        scan(p.runs.map((r) => r.text).join(''), re, (start, end, text) =>
          out.push({ slide: slide.id, object: o.id, where: 'text', paragraph: pi, start, end, text }),
        ),
      )
      o.table?.rows.forEach((row, r) =>
        row.forEach((cell, c) =>
          scan(cell, re, (start, end, text) =>
            out.push({ slide: slide.id, object: o.id, where: 'table', cell: [r, c], start, end, text }),
          ),
        ),
      )
    }
    scan(slide.notes, re, (start, end, text) =>
      out.push({ slide: slide.id, where: 'notes', start, end, text }),
    )
  }
  return out
}

/**
 * Replace [start, end) of a paragraph's text. The replacement takes the formatting of the run where
 * the match starts; runs emptied by the replacement are removed.
 */
export function replaceInParagraph(
  p: Paragraph,
  start: number,
  end: number,
  replacement: string,
): Paragraph {
  const runs: Paragraph['runs'] = []
  let pos = 0,
    inserted = false
  for (const r of p.runs) {
    const a = pos,
      b = pos + r.text.length
    pos = b
    if (b <= start || a >= end) {
      // Insert into an empty-width match located at a run boundary.
      if (!inserted && start === end && a === start) {
        runs.push({ ...r, text: replacement + r.text })
        inserted = true
        continue
      }
      runs.push(r)
      continue
    }
    const keepBefore = r.text.slice(0, Math.max(0, start - a))
    const keepAfter = r.text.slice(Math.max(0, end - a))
    const text = keepBefore + (inserted ? '' : replacement) + keepAfter
    inserted = true
    if (text) runs.push({ ...r, text })
  }
  if (!inserted && replacement) runs.push({ ...(p.runs[p.runs.length - 1] ?? {}), text: replacement })
  return { ...p, runs }
}

const replaceRange = (s: string, start: number, end: number, r: string) =>
  s.slice(0, start) + r + s.slice(end)

/** Ops replacing the given matches (one op per changed object or notes field). */
export function replaceMatches(file: SlidesFile, matches: FindMatch[], replacement: string): Op[] {
  const ops: Op[] = []
  // Apply from the end of each field so earlier offsets stay valid.
  const sorted = matches.slice().sort((a, b) => b.start - a.start)
  for (const slide of file.slides) {
    const mine = sorted.filter((m) => m.slide === slide.id)
    if (!mine.length) continue
    const notes = mine.filter((m) => m.where === 'notes')
    if (notes.length) {
      let text = slide.notes
      for (const m of notes) text = replaceRange(text, m.start, m.end, replacement)
      ops.push(set(['slides', slide.id, 'notes'], text))
    }
    for (const o of slide.objects) {
      const hits = mine.filter((m) => m.object === o.id)
      if (!hits.length) continue
      if (o.text) {
        const paragraphs = o.text.paragraphs.slice()
        for (const m of hits)
          if (m.where === 'text' && m.paragraph !== undefined && paragraphs[m.paragraph])
            paragraphs[m.paragraph] = replaceInParagraph(
              paragraphs[m.paragraph],
              m.start,
              m.end,
              replacement,
            )
        if (hits.some((m) => m.where === 'text'))
          ops.push(set(['slides', slide.id, 'objects', o.id, 'text', 'paragraphs'], paragraphs))
      }
      if (o.table && hits.some((m) => m.where === 'table')) {
        const rows = o.table.rows.map((r) => r.slice())
        for (const m of hits)
          if (m.cell && rows[m.cell[0]]?.[m.cell[1]] !== undefined)
            rows[m.cell[0]][m.cell[1]] = replaceRange(
              rows[m.cell[0]][m.cell[1]],
              m.start,
              m.end,
              replacement,
            )
        ops.push(set(['slides', slide.id, 'objects', o.id, 'table', 'rows'], rows))
      }
    }
  }
  return ops
}
