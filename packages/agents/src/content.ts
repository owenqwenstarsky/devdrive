// File content for agents: telling text from binary, paging text by lines, and turning native
// Docs and Slides into text, and exact text edits. Everything here is pure.
import type { SlidesFile, TextBody } from '../../editors/src/model/v2'
import { Fault } from '../../domain/src/policy'

/** Text files are read by line from at most this much of the start of the file. */
export const TEXT_LIMIT = 8 * 1024 * 1024
/** Lines and bytes returned by one read. */
export const PAGE_LINES = 2000
export const PAGE_BYTES = 256 * 1024
/** Images up to this size come back as image content. */
export const IMAGE_LIMIT = 5 * 1024 * 1024

export const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}
const TYPES: Record<string, string> = {
  ...IMAGE_TYPES,
  pdf: 'application/pdf',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  svg: 'image/svg+xml',
  json: 'application/json',
  md: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  txt: 'text/plain',
}
export const extension = (name: string) =>
  name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
export const mimeType = (name: string) => TYPES[extension(name)] ?? 'application/octet-stream'

/**
 * The bytes as text, or null when they look binary: a NUL byte near the start, or invalid UTF-8.
 * When the bytes were cut off, a character split at the end is dropped rather than counted as invalid.
 */
export function decodeText(data: Buffer, truncated = false): string | null {
  if (data.subarray(0, 8000).includes(0)) return null
  let bytes = data
  if (truncated) {
    // Drop an incomplete UTF-8 sequence at the cut (at most 3 bytes).
    let i = bytes.length - 1
    while (i >= 0 && i >= bytes.length - 4 && (bytes[i] & 0xc0) === 0x80) i--
    if (i >= 0 && bytes[i] >= 0xc0) {
      const need = bytes[i] >= 0xf0 ? 4 : bytes[i] >= 0xe0 ? 3 : 2
      if (bytes.length - i < need) bytes = bytes.subarray(0, i)
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    return null
  }
}

/** Lines of text, without the empty line after a final newline. */
export function splitLines(text: string) {
  const lines = text.split('\n')
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  return lines
}

export type TextPage = {
  text: string
  /** Zero-based index of the first line returned. */
  offset: number
  lines: number
  /** All lines in the content read, or null when only the start of a larger file was read. */
  total_lines: number | null
  /** Offset to pass to read the next lines, or null at the end. */
  next_offset: number | null
  /** Set when a single line was longer than a page and was cut. */
  cut_lines?: number
}
/** A page of lines starting at `offset`, at most `limit` lines and PAGE_BYTES bytes. */
export function pageLines(all: string[], offset: number, limit: number, complete: boolean): TextPage {
  const out: string[] = []
  let bytes = 0,
    cut = 0
  for (let i = offset; i < all.length && out.length < limit; i++) {
    let line = all[i]
    const size = Buffer.byteLength(line) + 1
    if (bytes + size > PAGE_BYTES) {
      if (out.length) break
      // One line longer than a page: return its start so progress is always made.
      line =
        Buffer.from(line)
          .subarray(0, PAGE_BYTES)
          .toString()
          .replace(/\uFFFD$/, '') + ' […]'
      cut++
    }
    out.push(line)
    bytes += size
  }
  const end = offset + out.length
  return {
    text: out.join('\n'),
    offset,
    lines: out.length,
    total_lines: complete ? all.length : null,
    next_offset: end < all.length ? end : null,
    ...(cut && { cut_lines: cut }),
  }
}

/* ───────────────────────── Edits ───────────────────────── */

export type TextEdit = { old: string; new: string; replace_all: boolean }
/**
 * Applies exact replacements in order, each to the result of the one before. Each old text must
 * appear exactly once unless replace_all is set. Nothing is applied when any edit fails.
 */
export function applyEdits(text: string, edits: TextEdit[]) {
  let after = text
  let replacements = 0
  edits.forEach((e, i) => {
    const count = after.split(e.old).length - 1
    if (!count)
      throw new Fault(`Edit ${i + 1}: the old text wasn’t found`, 400, 'invalid', { edit: i + 1 })
    if (count > 1 && !e.replace_all)
      throw new Fault(
        `Edit ${i + 1}: the old text appears ${count} times. Include more context, or set replace_all.`,
        400,
        'invalid',
        { edit: i + 1, count },
      )
    after = after.split(e.old).join(e.new)
    replacements += count
  })
  return { text: after, replacements }
}

/* ───────────────────────── Slides ───────────────────────── */

const paragraphs = (t: TextBody | undefined) =>
  (t?.paragraphs ?? []).map((p) => ({
    text: p.runs.map((r) => r.text).join(''),
    bullet: p.bullet && p.bullet !== 'none' ? p.bullet : null,
    level: p.level ?? 0,
  }))
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ')

/** A Markdown outline of a presentation: each slide's title, text, tables, charts, images and notes. */
export function slidesOutline(file: SlidesFile): string {
  const out: string[] = []
  file.slides.forEach((s, n) => {
    const title = s.objects.find((o) => o.placeholder === 'title')
    const heading = paragraphs(title?.text)
      .map((p) => p.text)
      .join(' ')
      .trim()
    out.push(`## Slide ${n + 1}${heading ? ': ' + heading : ''}${s.skip ? ' (hidden)' : ''}`)
    if (s.section) out.push(`Section: ${s.section}`)
    for (const o of s.objects) {
      if (o === title) continue
      for (const p of paragraphs(o.text))
        if (p.text.trim())
          out.push(
            p.bullet ? '  '.repeat(p.level) + (p.bullet === 'number' ? '1. ' : '- ') + p.text : p.text,
          )
      if (o.table?.rows.length) {
        const [head, ...body] = o.table.rows
        const width = Math.max(...o.table.rows.map((r) => r.length))
        const row = (r: string[]) =>
          '| ' + Array.from({ length: width }, (_, i) => cell(r[i] ?? '')).join(' | ') + ' |'
        out.push(row(head), '|' + ' --- |'.repeat(width), ...body.map(row))
      }
      if (o.chart) out.push(`[Chart: ${o.chart.title || o.chart.type}]`)
      if (o.type === 'image') out.push(`[Image${o.alt ? ': ' + o.alt : ''}]`)
    }
    if (s.notes.trim()) out.push('Notes: ' + s.notes.trim())
    out.push('')
  })
  return out.join('\n').trim()
}

/* ───────────────────────── Diffs ───────────────────────── */

/**
 * A unified diff (3 lines of context) between two texts, or null when more than MAX_EDITS lines
 * differ. Myers' algorithm, so the output is a shortest edit script.
 */
export function unifiedDiff(a: string, b: string, from = 'a', to = 'b'): string | null {
  const x = splitLines(a),
    y = splitLines(b)
  const ops = editScript(x, y)
  if (!ops) return null
  if (ops.every((o) => o.op === ' ')) return ''
  const out = [`--- ${from}`, `+++ ${to}`]
  // Group changes with 3 lines of context into hunks.
  const changed = ops.map((o, i) => (o.op !== ' ' ? i : -1)).filter((i) => i >= 0)
  let i = 0
  while (i < changed.length) {
    const start = Math.max(0, changed[i] - 3)
    let end = Math.min(ops.length, changed[i] + 4)
    while (i + 1 < changed.length && changed[i + 1] - 3 <= end)
      end = Math.min(ops.length, changed[++i] + 4)
    i++
    const hunk = ops.slice(start, end)
    const aStart = ops.slice(0, start).filter((o) => o.op !== '+').length,
      bStart = ops.slice(0, start).filter((o) => o.op !== '-').length
    const aLen = hunk.filter((o) => o.op !== '+').length,
      bLen = hunk.filter((o) => o.op !== '-').length
    out.push(`@@ -${aStart + (aLen ? 1 : 0)},${aLen} +${bStart + (bLen ? 1 : 0)},${bLen} @@`)
    for (const o of hunk) out.push(o.op + o.line)
  }
  return out.join('\n')
}

type Op = { op: ' ' | '-' | '+'; line: string }
/** Most changed lines a diff will work out; more than this and the texts are reported as too different. */
export const MAX_EDITS = 2000
/** Myers' greedy algorithm, keeping only each round's band of diagonals (memory grows with edits²). */
function editScript(a: string[], b: string[]): Op[] | null {
  const n = a.length,
    m = b.length,
    offset = n + m + 1
  const v = new Int32Array(2 * offset + 1)
  // trace[d] holds diagonals -(d-1)..d-1 as they were before round d.
  const trace: Int32Array[] = []
  for (let d = 0; d <= Math.min(n + m, MAX_EDITS); d++) {
    trace.push(v.slice(offset - d + 1, offset + d))
    for (let k = -d; k <= d; k += 2) {
      let xi =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          ? v[offset + k + 1]
          : v[offset + k - 1] + 1
      let yi = xi - k
      while (xi < n && yi < m && a[xi] === b[yi]) {
        xi++
        yi++
      }
      v[offset + k] = xi
      if (xi >= n && yi >= m) return backtrack(trace, a, b)
    }
  }
  return null
}
function backtrack(trace: Int32Array[], a: string[], b: string[]): Op[] {
  const ops: Op[] = []
  let xi = a.length,
    yi = b.length
  for (let d = trace.length - 1; d >= 0; d--) {
    const band = trace[d],
      at = (k: number) => band[k + d - 1],
      k = xi - yi
    if (d === 0) {
      while (xi > 0) ops.push({ op: ' ', line: a[--xi] })
      break
    }
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const prevX = at(prevK),
      prevY = prevX - prevK
    while (xi > prevX && yi > prevY) {
      ops.push({ op: ' ', line: a[--xi] })
      yi--
    }
    if (xi === prevX) ops.push({ op: '+', line: b[--yi] })
    else ops.push({ op: '-', line: a[--xi] })
  }
  return ops.reverse()
}
