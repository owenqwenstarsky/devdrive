// Review anchors: capture a stable target for a selection and find it again after edits.
//
// Docs targets store the block ID and text offset at each end, the quoted text and up to 32
// characters of context either side. Resolution first trusts the stored block positions (verified
// against the quote), then searches for the quote using block identity, context and distance. When
// two places are equally plausible the target is treated as unplaced rather than guessing, so a
// duplicate phrase never steals an anchor. Sheets and Slides targets use stable axis, slide and
// object IDs.
import type { Node as PMNode } from '@tiptap/pm/model'
import type { CommentTarget, RelPos } from '../../../contracts/src/client'
import { elementId, type Op } from '../model/ops'
import { columnName } from '../model/migrate'
import type { NativeFile, SheetFile, SlidesFile } from '../model/v2'

export const CONTEXT = 32
/** Longest quote stored with a target (longer selections anchor but keep their first part). */
export const MAX_QUOTE = 5000
const LEAF = '￼'

export type DocTarget = Extract<CommentTarget, { kind: 'doc' }>
export type SheetTarget = Extract<CommentTarget, { kind: 'sheet' }>
export type SlidesTarget = Extract<CommentTarget, { kind: 'slides' }>

/* ───────────────────────── Flattened text ───────────────────────── */

type Segment = { id: string | null; start: number; size: number; index: number; leaf: boolean }
export type Flat = { text: string; segments: Segment[] }

/**
 * Document text with one segment per textblock (and block leaf), joined by newlines. Inline leaves
 * (images, hard breaks) count as one character so text offsets equal position offsets.
 */
export function flatten(doc: PMNode): Flat {
  const segments: Segment[] = []
  let text = ''
  doc.descendants((node, pos) => {
    if (node.isTextblock || (node.isBlock && node.isLeaf)) {
      if (segments.length) text += '\n'
      const start = node.isLeaf ? pos : pos + 1
      const content = node.isLeaf ? LEAF : node.textBetween(0, node.content.size, '', LEAF)
      segments.push({
        id: typeof node.attrs.id === 'string' && node.attrs.id ? node.attrs.id : null,
        start,
        size: content.length,
        index: text.length,
        leaf: node.isLeaf,
      })
      text += content
      return false
    }
    return true
  })
  return { text, segments }
}

function segmentAt(flat: Flat, pos: number, bias: 'start' | 'end') {
  for (const s of flat.segments) {
    if (pos >= s.start && pos <= s.start + s.size) return s
    if (bias === 'start' && pos < s.start) return s
  }
  if (bias === 'end')
    for (let i = flat.segments.length - 1; i >= 0; i--)
      if (flat.segments[i].start <= pos) return flat.segments[i]
  return undefined
}

/** Character index in the flattened text for a document position (clamped into a textblock). */
function indexOf(flat: Flat, pos: number, bias: 'start' | 'end') {
  const s = segmentAt(flat, pos, bias)
  if (!s) return -1
  return s.index + Math.min(Math.max(pos - s.start, 0), s.size)
}

/** Document position for a flattened index. */
function positionOf(flat: Flat, index: number) {
  for (const s of flat.segments)
    if (index >= s.index && index <= s.index + s.size) return s.start + index - s.index
  return -1
}

/* ───────────────────────── Relative positions ───────────────────────── */

/** Block ID and text offset for a position inside an identified textblock. */
export function toRelPos(doc: PMNode, pos: number): RelPos | null {
  const flat = flatten(doc)
  const s = segmentAt(flat, Math.max(0, Math.min(pos, doc.content.size)), 'start')
  if (!s?.id) return null
  return { block: s.id, offset: Math.min(Math.max(pos - s.start, 0), s.size) }
}

/** Position for a relative position, or null when the block is gone. */
export function fromRelPos(doc: PMNode, rel: RelPos): number | null {
  const s = flatten(doc).segments.find((x) => x.id === rel.block)
  return s ? s.start + Math.min(Math.max(rel.offset, 0), s.size) : null
}

/* ───────────────────────── Docs targets ───────────────────────── */

/**
 * Target for the selection `from`..`to` in a Docs tab, or null when the selection is empty or not
 * inside identified blocks.
 */
export function captureDocTarget(doc: PMNode, from: number, to: number, tab: string): DocTarget | null {
  if (from > to) [from, to] = [to, from]
  const flat = flatten(doc)
  const a = indexOf(flat, from, 'start'),
    b = indexOf(flat, to, 'end')
  if (a < 0 || b <= a) return null
  const quote = flat.text.slice(a, Math.min(b, a + MAX_QUOTE))
  if (!quote.trim()) return null
  const end = a + quote.length
  const start = segmentFor(flat, a),
    stop = segmentFor(flat, end)
  if (!start?.id || !stop?.id) return null
  return {
    v: 1,
    kind: 'doc',
    tab,
    from: { block: start.id, offset: a - start.index },
    to: { block: stop.id, offset: end - stop.index },
    quote,
    prefix: flat.text.slice(Math.max(0, a - CONTEXT), a),
    suffix: flat.text.slice(end, end + CONTEXT),
  }
}

function segmentFor(flat: Flat, index: number) {
  return flat.segments.find((s) => index >= s.index && index <= s.index + s.size)
}

const commonSuffix = (a: string, b: string) => {
  let n = 0
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++
  return n
}
const commonPrefix = (a: string, b: string) => {
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return n
}

/**
 * Find a Docs target in `doc`. Returns null when the quoted text is gone or cannot be told apart
 * from another identical passage.
 */
export function resolveDocTarget(doc: PMNode, target: DocTarget): { from: number; to: number } | null {
  if (!target.quote) return null
  const flat = flatten(doc)
  const fromSeg = flat.segments.find((s) => s.id === target.from.block)
  const toSeg = flat.segments.find((s) => s.id === target.to.block)
  // 1. Stored positions, verified against the quote.
  if (fromSeg && toSeg) {
    const a = fromSeg.index + target.from.offset,
      b = toSeg.index + target.to.offset
    if (
      target.from.offset <= fromSeg.size &&
      target.to.offset <= toSeg.size &&
      b > a &&
      flat.text.slice(a, b) === target.quote
    )
      return { from: positionOf(flat, a), to: positionOf(flat, b) }
  }
  // 2. Search for the quote and rank candidates.
  const candidates: { index: number; score: number }[] = []
  for (let i = flat.text.indexOf(target.quote); i >= 0 && candidates.length < 1000;) {
    const before = flat.text.slice(Math.max(0, i - CONTEXT), i)
    const after = flat.text.slice(i + target.quote.length, i + target.quote.length + CONTEXT)
    let score = commonSuffix(before, target.prefix) + commonPrefix(after, target.suffix)
    // Still in its original block: strongly preferred.
    if (fromSeg && segmentFor(flat, i) === fromSeg) score += 100
    candidates.push({ index: i, score })
    i = flat.text.indexOf(target.quote, i + 1)
  }
  if (!candidates.length) return null
  candidates.sort((x, y) => y.score - x.score)
  const [best, second] = candidates
  // Ties are ambiguous: leave the thread unplaced rather than attach it to another passage.
  if (second && second.score === best.score) return null
  // Outside its block, enough surrounding text must still match to be sure it is the same passage.
  const need = Math.min(8, Math.ceil((target.prefix.length + target.suffix.length) / 2))
  if (best.score < 100 && best.score < need) return null
  return { from: positionOf(flat, best.index), to: positionOf(flat, best.index + target.quote.length) }
}

/* ───────────────────────── Sheets ───────────────────────── */

export function captureSheetTarget(
  file: SheetFile,
  tab: string,
  rows: [number, number],
  cols: [number, number],
): SheetTarget | null {
  const t = file.tabs.find((x) => x.id === tab)
  if (!t) return null
  const [r0, r1] = rows[0] <= rows[1] ? rows : [rows[1], rows[0]]
  const [c0, c1] = cols[0] <= cols[1] ? cols : [cols[1], cols[0]]
  if (r0 < 0 || c0 < 0 || r1 >= t.rows.length || c1 >= t.cols.length) return null
  return {
    v: 1,
    kind: 'sheet',
    tab,
    range: { r0: t.rows[r0], c0: t.cols[c0], r1: t.rows[r1], c1: t.cols[c1] },
  }
}

export type SheetPlace = {
  tab: string
  tabName: string
  rows: [number, number]
  cols: [number, number]
  label: string
}

/** Current indices of a sheet target, or null when its tab, rows or columns are gone. */
export function resolveSheetTarget(file: SheetFile, target: SheetTarget): SheetPlace | null {
  const t = file.tabs.find((x) => x.id === target.tab)
  if (!t) return null
  const r0 = t.rows.indexOf(target.range.r0),
    r1 = t.rows.indexOf(target.range.r1)
  const c0 = t.cols.indexOf(target.range.c0),
    c1 = t.cols.indexOf(target.range.c1)
  if (r0 < 0 || r1 < 0 || c0 < 0 || c1 < 0) return null
  const rows: [number, number] = [Math.min(r0, r1), Math.max(r0, r1)]
  const cols: [number, number] = [Math.min(c0, c1), Math.max(c0, c1)]
  const a = columnName(cols[0]) + (rows[0] + 1),
    b = columnName(cols[1]) + (rows[1] + 1)
  return { tab: t.id, tabName: t.name, rows, cols, label: t.name + '!' + (a === b ? a : a + ':' + b) }
}

/* ───────────────────────── Slides ───────────────────────── */

export type SlidePlace = { slide: string; index: number; object?: string; label: string }

/** Current place of a slides target, or null when its slide (or object) is gone. */
export function resolveSlideTarget(file: SlidesFile, target: SlidesTarget): SlidePlace | null {
  const index = file.slides.findIndex((s) => s.id === target.slide)
  if (index < 0) return null
  const slide = file.slides[index]
  if (target.object === undefined) return { slide: slide.id, index, label: 'Slide ' + (index + 1) }
  const object = slide.objects.find((o) => o.id === target.object)
  if (!object) return null
  const name =
    object.name ||
    (object.placeholder
      ? object.placeholder[0].toUpperCase() + object.placeholder.slice(1)
      : object.type)
  return { slide: slide.id, index, object: object.id, label: 'Slide ' + (index + 1) + ' · ' + name }
}

/* ───────────────────────── Structured operations ───────────────────────── */

/**
 * Follow a Sheets or Slides target through structured operations applied to `before`. IDs survive
 * inserts and moves, so only deletions matter: a deleted range corner shrinks the range to the
 * nearest surviving row or column inside it; a deleted tab, slide or object (or a fully deleted
 * range) returns null so the thread is listed as unplaced.
 */
export function mapTargetThroughOps(
  target: CommentTarget,
  ops: readonly Op[],
  before: NativeFile,
): CommentTarget | null {
  const removed = (path: string[]) =>
    new Set(
      ops.flatMap((o) =>
        o.t === 'del' && o.p.length === path.length && o.p.every((s, i) => s === path[i]) ? [o.id] : [],
      ),
    )
  if (target.kind === 'doc') return removed(['tabs']).has(target.tab) ? null : target
  if (target.kind === 'slides') {
    if (removed(['slides']).has(target.slide)) return null
    if (target.object && removed(['slides', target.slide, 'objects']).has(target.object)) return null
    return target
  }
  if (removed(['tabs']).has(target.tab)) return null
  if (before.kind !== 'sheet') return target
  const tab = before.tabs.find((t) => t.id === target.tab)
  if (!tab) return target
  const shrink = (list: string[], gone: Set<string>, a: string, b: string): [string, string] | null => {
    if (!gone.has(a) && !gone.has(b)) return [a, b]
    let i = list.indexOf(a),
      j = list.indexOf(b)
    if (i < 0 || j < 0) return null
    if (i > j) [i, j] = [j, i]
    const kept = list.slice(i, j + 1).filter((id) => !gone.has(id))
    return kept.length ? [kept[0], kept[kept.length - 1]] : null
  }
  const rows = shrink(tab.rows, removed(['tabs', tab.id, 'rows']), target.range.r0, target.range.r1)
  const cols = shrink(tab.cols, removed(['tabs', tab.id, 'cols']), target.range.c0, target.range.c1)
  if (!rows || !cols) return null
  return { ...target, range: { r0: rows[0], r1: rows[1], c0: cols[0], c1: cols[1] } }
}

/** Element IDs in `list` (helper for adapters that resolve by ID). */
export const ids = (list: readonly unknown[]) => list.map((e) => elementId(e))
