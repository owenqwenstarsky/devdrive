// Version 2 native format: a discriminated payload per kind with stable IDs, explicit units and
// shared style references. Types are inferred from the schemas. Validation checks a value without
// transforming it (see validate.ts) so unknown fields written by newer clients survive a save.
import { z } from 'zod'
import { ID_PATTERN } from './ids'
import { richTextIssues, type RichNode } from './richtext'

export const FORMAT_VERSION = 2

export const id = z.string().regex(ID_PATTERN)
export const color = z.string().regex(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i)
const short = z.string().max(200)
const text = z.string().max(1_000_000)
const coord = z.number().finite().min(-100_000).max(100_000)
const flag = z.boolean().optional()

function bounded<T extends z.ZodType>(value: T, max: number, label: string) {
  return z.record(z.string().max(100), value).refine((r) => Object.keys(r).length <= max, {
    message: label + ' exceeds ' + max + ' entries',
  })
}

/* ───────────────────────── Documents ───────────────────────── */

export const richDoc = z.custom<RichNode>((v) => richTextIssues(v).length === 0, {
  message: 'Invalid rich text',
})
export const paragraphStyle = z.object({
  font: short.optional(),
  size: z.number().min(1).max(400).optional(),
  bold: flag,
  italic: flag,
  underline: flag,
  color: color.optional(),
  lineHeight: z.number().min(0.5).max(5).optional(),
  spaceBefore: z.number().min(0).max(500).optional(),
  spaceAfter: z.number().min(0).max(500).optional(),
  align: z.enum(['left', 'center', 'right', 'justify']).optional(),
})
export const styleKeys = ['normal', 'title', 'subtitle', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const
export const pageSizes = {
  letter: [612, 792],
  legal: [612, 1008],
  a4: [595, 842],
  a5: [420, 595],
  tabloid: [792, 1224],
} as const
export const pageSetup = z.object({
  mode: z.enum(['pageless', 'paged']),
  size: z.enum(['letter', 'legal', 'a4', 'a5', 'tabloid']),
  orientation: z.enum(['portrait', 'landscape']),
  /** Points (1/72 inch). */
  margins: z.object({
    top: z.number().min(0).max(300),
    right: z.number().min(0).max(300),
    bottom: z.number().min(0).max(300),
    left: z.number().min(0).max(300),
  }),
  columns: z.int().min(1).max(3),
  header: z.string().max(5000),
  footer: z.string().max(5000),
  pageNumbers: z.enum(['none', 'header', 'footer']),
  differentFirst: z.boolean(),
  background: color.optional(),
})
export const docTab = z.object({ id, title: short, doc: richDoc })
export const docFile = z.object({
  version: z.literal(2),
  kind: z.literal('doc'),
  tabs: z.array(docTab).min(1).max(100),
  page: pageSetup,
  styles: z.partialRecord(z.enum(styleKeys), paragraphStyle),
})

/* ───────────────────────── Spreadsheets ───────────────────────── */

export const numberFormat = z.object({
  type: z.enum([
    'auto',
    'number',
    'currency',
    'accounting',
    'percent',
    'scientific',
    'date',
    'time',
    'datetime',
    'text',
    'custom',
  ]),
  decimals: z.int().min(0).max(15).optional(),
  currency: z.string().max(8).optional(),
  thousands: flag,
  pattern: z.string().max(100).optional(),
})
const border = z.object({
  style: z.enum(['thin', 'medium', 'thick', 'dashed', 'dotted', 'double']),
  color,
})
export const cellStyle = z.object({
  id,
  bold: flag,
  italic: flag,
  underline: flag,
  strike: flag,
  color: color.optional(),
  fill: color.optional(),
  font: short.optional(),
  size: z.number().min(4).max(400).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  wrap: z.enum(['overflow', 'wrap', 'clip']).optional(),
  indent: z.int().min(0).max(15).optional(),
  rotation: z.number().min(-90).max(90).optional(),
  format: numberFormat.optional(),
  borders: z.object({ top: border, right: border, bottom: border, left: border }).partial().optional(),
})
export const cell = z.object({
  /** Raw input exactly as typed: a literal or a formula beginning with '='. */
  v: text.optional(),
  /** Shared style reference. */
  s: id.optional(),
  note: z.string().max(5000).optional(),
  link: z.string().max(2000).optional(),
})
export const axisProps = z.object({
  size: z.number().min(0).max(5000).optional(),
  hidden: flag,
  /** Outline grouping depth. */
  level: z.int().min(0).max(7).optional(),
})
/** A rectangle anchored to stable axis IDs, so it moves with structural edits. */
export const rangeRef = z.object({ r0: id, c0: id, r1: id, c1: id })
export const filterCriteria = z.object({
  hidden: z.array(z.string().max(1000)).max(10000).optional(),
  condition: z
    .object({
      op: z.enum([
        'eq',
        'ne',
        'gt',
        'gte',
        'lt',
        'lte',
        'contains',
        'notContains',
        'empty',
        'notEmpty',
        'between',
      ]),
      values: z.array(z.string().max(1000)).max(2),
    })
    .optional(),
})
export const filter = z.object({
  range: rangeRef,
  criteria: bounded(filterCriteria, 18278, 'Filter criteria'),
  sort: z
    .array(z.object({ col: id, desc: z.boolean() }))
    .max(20)
    .optional(),
})
export const filterView = filter.extend({ id, name: short, owner: z.string().max(100) })
export const validation = z.object({
  id,
  range: rangeRef,
  rule: z.object({
    type: z.enum(['list', 'number', 'date', 'text', 'checkbox', 'custom', 'range']),
    values: z.array(z.string().max(1000)).max(1000).optional(),
    op: z
      .enum(['between', 'notBetween', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'email', 'url'])
      .optional(),
    formula: z.string().max(2000).optional(),
  }),
  strict: z.boolean(),
  dropdown: flag,
  message: z.string().max(1000).optional(),
})
export const conditionalRule = z.object({
  id,
  range: rangeRef,
  rule: z.object({
    type: z.enum([
      'gt',
      'gte',
      'lt',
      'lte',
      'eq',
      'ne',
      'between',
      'contains',
      'startsWith',
      'endsWith',
      'empty',
      'notEmpty',
      'duplicate',
      'unique',
      'formula',
      'scale',
    ]),
    values: z.array(z.string().max(1000)).max(3),
  }),
  style: z.object({
    color: color.optional(),
    fill: color.optional(),
    bold: flag,
    italic: flag,
    strike: flag,
  }),
  scale: z.array(color).max(3).optional(),
  stop: flag,
})
export const protectedRange = z.object({
  id,
  /** Omitted range protects the whole tab. */
  range: rangeRef.optional(),
  /** User IDs allowed to edit. The file owner can always edit. */
  editors: z.array(z.string().max(100)).max(500),
  description: z.string().max(500),
  warningOnly: flag,
})
export const chartSpec = z.object({
  id,
  type: z.enum(['line', 'bar', 'column', 'pie', 'scatter', 'area']),
  source: z.object({ range: rangeRef, headers: z.boolean(), series: z.enum(['columns', 'rows']) }),
  title: z.string().max(500),
  colors: z.array(color).max(50),
  legend: z.enum(['none', 'top', 'bottom', 'right']),
  axisTitles: z
    .object({ x: z.string().max(200), y: z.string().max(200) })
    .partial()
    .optional(),
  stacked: flag,
  /** Anchor on the grid in stable axis IDs plus pixel offset and size. */
  position: z.object({
    row: id,
    col: id,
    dx: coord,
    dy: coord,
    w: z.number().min(40).max(5000),
    h: z.number().min(40).max(5000),
  }),
})
export const pivotSpec = z.object({
  id,
  source: z.object({ tab: id, range: rangeRef }),
  target: z.object({ row: id, col: id }),
  rows: z.array(id).max(10),
  cols: z.array(id).max(10),
  values: z
    .array(z.object({ col: id, fn: z.enum(['SUM', 'COUNT', 'COUNTA', 'AVERAGE', 'MIN', 'MAX']) }))
    .max(20),
  filters: z.array(z.object({ col: id, hidden: z.array(z.string().max(1000)).max(10000) })).max(20),
})
export const printSetup = z.object({
  range: rangeRef.optional(),
  repeatRows: z.int().min(0).max(100),
  scale: z.union([
    z.enum(['actual', 'fit-width', 'fit-height', 'fit-page']),
    z.number().min(10).max(400),
  ]),
  orientation: z.enum(['portrait', 'landscape']),
  size: z.enum(['letter', 'legal', 'a4', 'a5', 'tabloid']),
  gridlines: z.boolean(),
  breaks: z.array(id).max(10000),
})
export const sheetTab = z.object({
  id,
  name: z.string().min(1).max(100),
  color: color.optional(),
  hidden: flag,
  /** Ordered stable row IDs. Display row n is rows[n - 1]. */
  rows: z.array(id).min(1).max(200_000),
  /** Ordered stable column IDs. Display column A is cols[0]. */
  cols: z.array(id).min(1).max(18_278),
  rowProps: bounded(axisProps, 200_000, 'Row properties'),
  colProps: bounded(axisProps, 18_278, 'Column properties'),
  /** Sparse cells keyed `${rowId}:${colId}`. */
  cells: z
    .record(z.string().max(90), cell)
    .refine((r) => Object.keys(r).length <= 1_000_000, { message: 'Too many cells' }),
  frozen: z.object({ rows: z.int().min(0).max(1000), cols: z.int().min(0).max(100) }),
  merges: z.array(rangeRef.extend({ id })).max(100_000),
  filter: filter.optional(),
  filterViews: z.array(filterView).max(500),
  validations: z.array(validation).max(5000),
  conditional: z.array(conditionalRule).max(5000),
  protected: z.array(protectedRange).max(1000),
  charts: z.array(chartSpec).max(500),
  pivots: z.array(pivotSpec).max(100),
  print: printSetup.optional(),
  gridlines: flag,
})
export const namedRange = z.object({
  id,
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.]{0,254}$/),
  tab: id,
  range: rangeRef,
})
export const sheetFile = z.object({
  version: z.literal(2),
  kind: z.literal('sheet'),
  tabs: z.array(sheetTab).min(1).max(200),
  names: z.array(namedRange).max(5000),
  styles: z.array(cellStyle).max(50_000),
  settings: z.object({ locale: z.string().max(20), iterative: z.boolean() }),
})

/* ───────────────────────── Presentations ───────────────────────── */

export const textRun = z.object({
  text: z.string().max(100_000),
  bold: flag,
  italic: flag,
  underline: flag,
  strike: flag,
  color: color.optional(),
  highlight: color.optional(),
  /** Logical slide pixels. */
  size: z.number().min(1).max(1000).optional(),
  font: short.optional(),
  link: z.string().max(2000).optional(),
  baseline: z.enum(['sub', 'super']).optional(),
})
export const paragraph = z.object({
  runs: z.array(textRun).max(2000),
  align: z.enum(['left', 'center', 'right', 'justify']).optional(),
  bullet: z.enum(['none', 'disc', 'number', 'dash']).optional(),
  level: z.int().min(0).max(8).optional(),
  lineHeight: z.number().min(0.5).max(5).optional(),
  spaceAfter: z.number().min(0).max(1000).optional(),
})
export const textBody = z.object({
  paragraphs: z.array(paragraph).max(5000),
  /** Height follows content (legacy text boxes and new text boxes by default). */
  autoHeight: z.boolean(),
  valign: z.enum(['top', 'middle', 'bottom']),
  padding: z.number().min(0).max(500).optional(),
  fit: z.enum(['none', 'shrink']).optional(),
})
export const objectTypes = ['text', 'shape', 'image', 'line', 'table', 'chart'] as const
export const shapeKinds = [
  'rect',
  'roundRect',
  'ellipse',
  'triangle',
  'diamond',
  'pentagon',
  'hexagon',
  'star',
  'arrowRight',
  'arrowLeft',
  'callout',
] as const
export const slideObject = z.object({
  id,
  type: z.enum(objectTypes),
  name: short.optional(),
  x: coord,
  y: coord,
  w: z.number().min(0).max(100_000),
  h: z.number().min(0).max(100_000),
  rotation: z.number().min(-360).max(360),
  locked: flag,
  group: id.optional(),
  /** Placeholder role inherited from the layout. */
  placeholder: z.enum(['title', 'subtitle', 'body', 'body2', 'image', 'chart', 'footer']).optional(),
  text: textBody.optional(),
  shape: z.enum(shapeKinds).optional(),
  fill: z.union([color, z.literal('none')]).optional(),
  stroke: z.object({ color, width: z.number().min(0).max(100), dash: flag }).optional(),
  opacity: z.number().min(0).max(1).optional(),
  shadow: z.object({ x: coord, y: coord, blur: z.number().min(0).max(500), color }).optional(),
  radius: z.number().min(0).max(5000).optional(),
  image: z
    .object({
      item: z.uuid(),
      /** Fractions of the source image trimmed from each edge. */
      crop: z.object({
        l: z.number().min(0).max(1),
        t: z.number().min(0).max(1),
        r: z.number().min(0).max(1),
        b: z.number().min(0).max(1),
      }),
      mask: z.enum(['none', 'circle', 'rounded']),
      /** Height follows the image's natural aspect ratio until resized (legacy images). */
      natural: flag,
    })
    .optional(),
  alt: z.string().max(2000).optional(),
  line: z
    .object({
      start: z.enum(['none', 'arrow', 'dot']),
      end: z.enum(['none', 'arrow', 'dot']),
      flipX: flag,
      flipY: flag,
      from: id.optional(),
      to: id.optional(),
    })
    .optional(),
  table: z
    .object({
      rows: z.array(z.array(z.string().max(10_000)).max(50)).max(200),
      header: z.boolean(),
      colWidths: z.array(z.number().min(0).max(100_000)).max(50).optional(),
    })
    .optional(),
  chart: z
    .object({
      type: z.enum(['line', 'bar', 'column', 'pie', 'scatter', 'area']),
      title: z.string().max(500),
      labels: z.array(z.string().max(500)).max(10_000),
      series: z
        .array(
          z.object({
            name: z.string().max(500),
            values: z.array(z.number().nullable()).max(10_000),
            color: color.optional(),
          }),
        )
        .max(50),
      /** Present only for an explicit live link. Snapshots omit it. */
      source: z
        .object({
          item: z.uuid(),
          tab: id,
          range: rangeRef,
          chart: id.optional(),
          refreshed: z.string().max(40),
        })
        .optional(),
    })
    .optional(),
})
export const animation = z.object({
  id,
  object: id,
  kind: z.enum(['entrance', 'emphasis', 'exit']),
  effect: z.enum(['appear', 'fade', 'fly', 'zoom', 'spin', 'pulse', 'wipe']),
  trigger: z.enum(['click', 'with', 'after']),
  delay: z.number().min(0).max(60_000),
  duration: z.number().min(0).max(60_000),
  direction: z.enum(['left', 'right', 'up', 'down']).optional(),
})
export const slide = z.object({
  id,
  layout: id.optional(),
  objects: z.array(slideObject).max(1000),
  notes: text,
  background: z.object({ color: color.optional(), image: z.uuid().optional() }).optional(),
  transition: z
    .object({
      type: z.enum(['none', 'fade', 'slide', 'push', 'zoom']),
      duration: z.number().min(0).max(5000),
      /** Advance automatically after this many ms when presenting (saved rehearsal timings). */
      advance: z.number().min(0).max(3_600_000).optional(),
    })
    .optional(),
  skip: flag,
  animations: z.array(animation).max(2000),
  section: short.optional(),
})
export const theme = z.object({
  id,
  name: short,
  fonts: z.object({ heading: short, body: short }),
  colors: z.object({
    background: color,
    text: color,
    heading: color,
    accent: color,
    accent2: color,
    accent3: color,
    muted: color,
  }),
})
export const layout = z.object({
  id,
  name: short,
  kind: z.enum([
    'title',
    'section',
    'title-body',
    'comparison',
    'image',
    'chart',
    'title-only',
    'blank',
  ]),
  objects: z.array(slideObject).max(100),
})
export const slidesFile = z.object({
  version: z.literal(2),
  kind: z.literal('slides'),
  /** Logical slide coordinates. Objects use these units regardless of display size. */
  size: z.object({ width: z.number().min(160).max(10_000), height: z.number().min(90).max(10_000) }),
  theme,
  layouts: z.array(layout).max(100),
  slides: z.array(slide).min(1).max(2000),
})

export const v2Schemas = { doc: docFile, sheet: sheetFile, slides: slidesFile } as const

export type PageSetup = z.infer<typeof pageSetup>
export type ParagraphStyle = z.infer<typeof paragraphStyle>
export type DocTab = z.infer<typeof docTab>
export type DocFile = z.infer<typeof docFile>
export type NumberFormat = z.infer<typeof numberFormat>
export type CellStyle = z.infer<typeof cellStyle>
export type Cell = z.infer<typeof cell>
export type AxisProps = z.infer<typeof axisProps>
export type RangeRef = z.infer<typeof rangeRef>
export type Filter = z.infer<typeof filter>
export type FilterView = z.infer<typeof filterView>
export type Validation = z.infer<typeof validation>
export type ConditionalRule = z.infer<typeof conditionalRule>
export type ProtectedRange = z.infer<typeof protectedRange>
export type ChartSpec = z.infer<typeof chartSpec>
export type PivotSpec = z.infer<typeof pivotSpec>
export type PrintSetup = z.infer<typeof printSetup>
export type SheetTab = z.infer<typeof sheetTab>
export type NamedRange = z.infer<typeof namedRange>
export type SheetFile = z.infer<typeof sheetFile>
export type TextRun = z.infer<typeof textRun>
export type Paragraph = z.infer<typeof paragraph>
export type TextBody = z.infer<typeof textBody>
export type SlideObject = z.infer<typeof slideObject>
export type Animation = z.infer<typeof animation>
export type Slide = z.infer<typeof slide>
export type Theme = z.infer<typeof theme>
export type Layout = z.infer<typeof layout>
export type SlidesFile = z.infer<typeof slidesFile>
export type NativeFile = DocFile | SheetFile | SlidesFile
export type { RichNode }
