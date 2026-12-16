// In-memory v1 → v2 migration. Deterministic: the same file, revision and content always produce the
// same IDs, so reopening (or two clients opening) a legacy file agree. v1 snapshots are never rewritten;
// the result is persisted only by an explicit successful write.
import { legacyId } from './ids'
import {
  defaultLayouts,
  defaultPage,
  defaultStyles,
  defaultTheme,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  SLIDE_SIZE,
} from './defaults'
import type { V1File, V1Node, V1Sheet } from './v1'
import type { DocFile, RichNode, SheetFile, SheetTab, Slide, SlideObject, SlidesFile } from './v2'
import { blockTypesWithId } from './blocks'

export type MigrationContext = { file: string; revision: number }

/** Column letters for a zero-based index (0 → A, 25 → Z, 26 → AA). */
export function columnName(index: number) {
  let n = index + 1,
    s = ''
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}
/** Zero-based column index from letters (A → 0, AA → 26). */
export function columnIndex(letters: string) {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function withBlockIds(node: RichNode, ctx: MigrationContext, path: string): RichNode {
  const out: RichNode = { ...node }
  if (
    blockTypesWithId.has(node.type) &&
    !(node.attrs && typeof node.attrs.id === 'string' && node.attrs.id)
  )
    out.attrs = { ...node.attrs, id: legacyId('b', ctx.file, ctx.revision, path) }
  if (node.content) out.content = node.content.map((c, i) => withBlockIds(c, ctx, path + '.' + i))
  return out
}

export function migrateDoc(v1: V1File, ctx: MigrationContext): DocFile {
  const source = (v1.doc as RichNode | undefined) ?? { type: 'doc', content: [{ type: 'paragraph' }] }
  const doc = withBlockIds(
    { ...source, content: source.content?.length ? source.content : [{ type: 'paragraph' }] },
    ctx,
    'd',
  )
  return {
    version: 2,
    kind: 'doc',
    tabs: [{ id: legacyId('t', ctx.file, ctx.revision, 'tab', 0), title: 'Tab 1', doc }],
    // Legacy documents rendered without pages; keep that until the author opts in.
    page: defaultPage('pageless'),
    styles: defaultStyles(),
  }
}

function uniqueName(name: string, taken: Set<string>) {
  const base = name.trim().slice(0, 90) || 'Sheet'
  let out = base,
    n = 2
  while (taken.has(out.toLowerCase())) out = base + ' (' + n++ + ')'
  taken.add(out.toLowerCase())
  return out
}

function migrateTab(
  sheet: V1Sheet,
  index: number,
  ctx: MigrationContext,
  taken: Set<string>,
  boldStyle: string,
): SheetTab {
  let maxRow = 0
  for (const key of Object.keys(sheet.cells)) maxRow = Math.max(maxRow, Number(key.slice(1)))
  for (const key of sheet.bold) {
    const m = /^[A-Z]([1-9]\d{0,2})$/.exec(key)
    if (m) maxRow = Math.max(maxRow, Number(m[1]))
  }
  const rowCount = Math.max(DEFAULT_ROWS, maxRow)
  const rows = Array.from({ length: rowCount }, (_, r) =>
    legacyId('r', ctx.file, ctx.revision, index, r),
  )
  const cols = Array.from({ length: DEFAULT_COLS }, (_, c) =>
    legacyId('c', ctx.file, ctx.revision, index, c),
  )
  const cells: SheetTab['cells'] = {}
  const keyOf = (a1: string) => {
    const c = a1.charCodeAt(0) - 65,
      r = Number(a1.slice(1)) - 1
    return rows[r] + ':' + cols[c]
  }
  for (const [a1, v] of Object.entries(sheet.cells)) if (v !== '') cells[keyOf(a1)] = { v }
  for (const a1 of sheet.bold) {
    if (!/^[A-Z][1-9]\d{0,2}$/.test(a1)) continue
    const k = keyOf(a1)
    cells[k] = { ...cells[k], s: boldStyle }
  }
  const tab: SheetTab = {
    id: legacyId('s', ctx.file, ctx.revision, 'tab', index),
    name: uniqueName(sheet.name, taken),
    rows,
    cols,
    rowProps: {},
    colProps: {},
    cells,
    frozen: { rows: 0, cols: 0 },
    merges: [],
    filterViews: [],
    validations: [],
    conditional: [],
    protected: [],
    charts: [],
    pivots: [],
  }
  if (sheet.chart) {
    // v1 charted whichever column was selected. Pin it to the first column holding numbers so moving
    // the selection never changes the source again.
    let col = 0
    for (let c = 0; c < DEFAULT_COLS; c++) {
      const letter = String.fromCharCode(65 + c)
      if (
        Object.entries(sheet.cells).some(
          ([k, v]) => k[0] === letter && v.trim() !== '' && (v.startsWith('=') || Number.isFinite(+v)),
        )
      ) {
        col = c
        break
      }
    }
    tab.charts.push({
      id: legacyId('ch', ctx.file, ctx.revision, index),
      type: 'line',
      source: {
        range: { r0: rows[0], c0: cols[col], r1: rows[Math.max(99, maxRow - 1)], c1: cols[col] },
        headers: false,
        series: 'columns',
      },
      title: 'Column ' + String.fromCharCode(65 + col),
      colors: ['#ff6729'],
      legend: 'none',
      position: {
        row: rows[0],
        col: cols[Math.min(DEFAULT_COLS - 1, col + 2)],
        dx: 0,
        dy: 0,
        w: 600,
        h: 260,
      },
    })
  }
  return tab
}

export function migrateSheet(v1: V1File, ctx: MigrationContext): SheetFile {
  const taken = new Set<string>()
  const boldStyle = legacyId('st', ctx.file, ctx.revision, 'bold')
  const usesBold = v1.sheets.some((s) => s.bold.length)
  return {
    version: 2,
    kind: 'sheet',
    tabs: v1.sheets.map((s, i) => migrateTab(s, i, ctx, taken, boldStyle)),
    names: [],
    styles: usesBold ? [{ id: boldStyle, bold: true }] : [],
    settings: { locale: 'en-US', iterative: false },
  }
}

const W = SLIDE_SIZE.width,
  H = SLIDE_SIZE.height

/** Convert one v1 node. Percentages → logical px; container-relative font size (cqw) → px of width. */
export function migrateNode(n: V1Node, id: string): SlideObject {
  const x = (n.x / 100) * W,
    y = (n.y / 100) * H,
    w = (n.width / 100) * W,
    size = (n.size / 100) * W
  const lines = n.text.split('\n')
  const text = {
    paragraphs: lines.map((line) => ({ runs: line ? [{ text: line, color: n.color, size }] : [] })),
    autoHeight: true,
    valign: 'top' as const,
  }
  if (n.image)
    return {
      id,
      type: 'image',
      x,
      y,
      w,
      // Legacy images kept their natural proportions; `natural` preserves that until resized.
      h: w * 0.5625,
      rotation: 0,
      image: { item: n.image, crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none', natural: true },
      alt: '',
      ...(n.text ? { name: n.text.slice(0, 200) } : {}),
    }
  if (n.box)
    return {
      id,
      type: 'shape',
      shape: 'rect',
      x,
      y,
      w,
      h: 0.25 * H,
      rotation: 0,
      fill: n.color,
      ...(n.text ? { text: { ...text, autoHeight: false } } : {}),
    }
  return {
    id,
    type: 'text',
    x,
    y,
    w,
    h: Math.max(1, lines.length) * size * 1.2,
    rotation: 0,
    text,
  }
}

export function migrateSlides(v1: V1File, ctx: MigrationContext): SlidesFile {
  const slides: Slide[] = v1.slides.map((s, i) => ({
    id: legacyId('sl', ctx.file, ctx.revision, i),
    objects: s.nodes.map((n, j) => migrateNode(n, legacyId('o', ctx.file, ctx.revision, i, j))),
    notes: s.notes,
    background: { color: s.bg },
    transition: s.fade ? { type: 'fade', duration: 400 } : { type: 'none', duration: 0 },
    animations: [],
  }))
  return {
    version: 2,
    kind: 'slides',
    size: { width: W, height: H },
    theme: defaultTheme(),
    layouts: defaultLayouts(),
    slides,
  }
}

export function migrateV1(v1: V1File, kind: string, ctx: MigrationContext) {
  if (kind === 'doc') return migrateDoc(v1, ctx)
  if (kind === 'sheet') return migrateSheet(v1, ctx)
  return migrateSlides(v1, ctx)
}
