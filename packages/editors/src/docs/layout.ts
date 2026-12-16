// Pure pagination for paged documents. The editor keeps one logical text stream; PageView measures
// each top-level block (height and the offsets of its line boxes or table rows) and this function
// decides where pages start. Page gaps are then drawn as decorations without splitting the
// ProseMirror document. Print preview and printing use the same result.
//
// Rules: forced breaks start a new page; a heading is kept with the start of the following block;
// text keeps at least `orphans` lines at the bottom and `widows` lines at the top of a page when it
// can; a block taller than a page splits at its line/row offsets, or overflows on its own page when
// it cannot split (for example a tall image). The loop always advances, so it always terminates.

export type LayoutBlock = {
  /** Height in CSS px, including the block's own spacing. */
  height: number
  /** Offsets from the block's top where a new page may start (line or row tops), ascending. */
  splits?: number[]
  /** Start a new page before this block (page break, next-page section break). */
  breakBefore?: boolean
  /** Keep with the start of the following block (headings, titles). */
  keepWithNext?: boolean
  /** Text lines: apply widow and orphan control. */
  text?: boolean
}

/** A page start: block index and offset into that block (0 = the block's top). */
export type PagePoint = { block: number; offset: number }
export type LayoutPage = {
  start: PagePoint
  end: PagePoint
  /** Content height used on the page. */
  used: number
  /** True when content taller than the page had to overflow it. */
  overflow: boolean
}
export type LayoutResult = { pages: LayoutPage[]; breaks: PagePoint[] }
export type LayoutOptions = { orphans?: number; widows?: number }

const EPS = 0.5

/** Splits strictly inside the block, sorted and de-duplicated. */
function cleanSplits(b: LayoutBlock) {
  const out: number[] = []
  for (const s of [...(b.splits ?? [])].sort((x, y) => x - y))
    if (s > EPS && s < b.height - EPS && (!out.length || s - out[out.length - 1] > EPS)) out.push(s)
  return out
}

export function paginate(
  blocks: LayoutBlock[],
  pageHeight: number,
  opts: LayoutOptions = {},
): LayoutResult {
  const orphans = Math.max(1, opts.orphans ?? 2)
  const widows = Math.max(1, opts.widows ?? 2)
  const height = Math.max(1, pageHeight)
  const splits = blocks.map(cleanSplits)
  const pages: LayoutPage[] = []
  let page: LayoutPage = {
    start: { block: 0, offset: 0 },
    end: { block: 0, offset: 0 },
    used: 0,
    overflow: false,
  }
  let i = 0,
    off = 0
  const newPage = (block: number, offset: number) => {
    page.end = { block, offset }
    pages.push(page)
    page = { start: { block, offset }, end: { block, offset }, used: 0, overflow: false }
  }
  /** Height of the smallest piece of block `j` that may end a page (orphan-aware). */
  const firstChunk = (j: number) => {
    const b = blocks[j],
      s = splits[j]
    if (!s.length) return b.height
    const k = b.text ? Math.min(orphans, s.length) - 1 : 0
    return s[k] ?? b.height
  }
  /** Best split offset for block i starting at `off` with `space` left, or null. */
  const chooseSplit = (strict: boolean, space: number) => {
    const b = blocks[i],
      s = splits[i]
    const lines = s.length + 1
    let best: number | null = null
    for (let j = 0; j < s.length; j++) {
      if (s[j] <= off + EPS) continue
      if (s[j] - off > space + EPS) break
      if (strict && b.text) {
        const startLine = off === 0 ? 0 : s.indexOf(off) + 1
        const onPage = j + 1 - startLine
        const remaining = lines - (j + 1)
        if ((off === 0 && onPage < Math.min(orphans, lines)) || remaining < Math.min(widows, lines))
          continue
      }
      best = s[j]
    }
    return best
  }
  const limit = 20 + 4 * (blocks.length + splits.reduce((n, s) => n + s.length, 0))
  for (let guard = 0; i < blocks.length && guard < limit; guard++) {
    const b = blocks[i]
    if (b.breakBefore && off === 0 && page.used > 0) {
      newPage(i, 0)
      continue
    }
    const remaining = b.height - off
    const space = height - page.used
    if (remaining <= space + EPS) {
      if (
        b.keepWithNext &&
        off === 0 &&
        page.used > 0 &&
        i + 1 < blocks.length &&
        !blocks[i + 1].breakBefore
      ) {
        const need = remaining + firstChunk(i + 1)
        if (need > space + EPS && need <= height + EPS) {
          newPage(i, 0)
          continue
        }
      }
      page.used += remaining
      i++
      off = 0
      continue
    }
    const split = chooseSplit(true, space) ?? (page.used === 0 ? chooseSplit(false, space) : null)
    if (split !== null) {
      page.used += split - off
      off = split
      newPage(i, off)
      continue
    }
    if (page.used > 0) {
      newPage(i, off)
      continue
    }
    // Empty page and nothing fits: overflow. Split at the next possible offset, else the whole block.
    const next = splits[i].find((s) => s > off + EPS)
    page.overflow = true
    if (next !== undefined) {
      page.used = next - off
      off = next
      newPage(i, off)
    } else {
      page.used = remaining
      i++
      off = 0
      if (i < blocks.length) newPage(i, 0)
    }
  }
  page.end = { block: blocks.length, offset: 0 }
  pages.push(page)
  return { pages, breaks: pages.slice(1).map((p) => p.start) }
}

/** Index of the page on which block `index` starts. */
export function pageOfBlock(result: LayoutResult, index: number) {
  let n = 0
  for (let k = 0; k < result.pages.length; k++) {
    const s = result.pages[k].start
    if (s.block < index || (s.block === index && s.offset === 0)) n = k
    else break
  }
  return n
}

/** Points to CSS pixels at 96 dpi. */
export const ptToPx = (pt: number) => (pt * 96) / 72

export type PageGeometry = {
  width: number
  height: number
  margins: { top: number; right: number; bottom: number; left: number }
  /** Content box height in px. */
  content: number
}

/** Page size and margins in CSS px for a page setup. */
export function pageGeometry(
  size: [number, number] | readonly [number, number],
  orientation: 'portrait' | 'landscape',
  margins: { top: number; right: number; bottom: number; left: number },
): PageGeometry {
  const [w, h] = orientation === 'landscape' ? [size[1], size[0]] : [size[0], size[1]]
  const m = {
    top: ptToPx(margins.top),
    right: ptToPx(margins.right),
    bottom: ptToPx(margins.bottom),
    left: ptToPx(margins.left),
  }
  const height = ptToPx(h)
  return { width: ptToPx(w), height, margins: m, content: Math.max(48, height - m.top - m.bottom) }
}
