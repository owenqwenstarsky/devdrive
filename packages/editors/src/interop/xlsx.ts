// XLSX ⇄ SheetFile, plus DrawingML chart parts shared with PPTX.
//
// Import maps SpreadsheetML onto the Sheets model: tabs (including hidden ones), shared and inline
// strings, numbers, booleans, error values, formulas (stored as '=' + formula; shared formulas are
// expanded), cell styles (font, fill, borders, alignment, number formats; deduplicated), column widths,
// row heights, hidden and grouped axes, merged cells, frozen panes, defined names, hyperlinks, notes,
// filters, data validation, conditional formatting, print settings and charts. Pivot tables,
// sparklines, images, shapes and other features without a native equivalent are reported.
//
// Raw input convention: a text cell whose content would otherwise be read as a number, boolean or
// formula (for example "00123" or "=x") is stored with a leading apostrophe ("'00123"), the usual
// spreadsheet escape for literal text. Export strips it again.
import { newId } from '../model/ids'
import { columnIndex, columnName } from '../model/migrate'
import { DEFAULT_COLS, DEFAULT_ROWS } from '../model/defaults'
import { isSafeLink } from '../model/richtext'
import type {
  CellStyle,
  ChartSpec,
  ConditionalRule,
  NamedRange,
  NumberFormat,
  PrintSetup,
  RangeRef,
  SheetFile,
  SheetTab,
  Validation,
} from '../model/v2'
import { ReportBuilder, type ConversionReport } from './report'
import {
  adjustColor,
  child,
  contentTypesXml,
  CORE_TYPE,
  corePropsXml,
  descendants,
  el,
  esc,
  hexColor,
  kids,
  NS_URI,
  numAttr,
  onOff,
  ooxmlColor,
  OpcPackage,
  path,
  REL_TYPE,
  relKind,
  relsXml,
  textEl,
  textOf,
  themeColors,
  xmlDoc,
  type XmlElement,
} from './xml'
import type { ZipInput } from './zip'
import { createEngine, type SheetEngine } from '../sheets/calc/graph'
import { isError, type Scalar } from '../sheets/calc/values'

/** OOXML boolean attribute. */
const isTrue = (v: string | undefined) => v === '1' || v === 'true' || v === 'on'

export const MAX_ROWS = 200_000
export const MAX_COLS = 18_278
const EMU_PER_PX = 9525
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/* ───────────────────────── A1 references ───────────────────────── */

export type CellPos = { r: number; c: number }
/** `A1` / `$B$12` → zero-based position, or null. */
export function parseA1(ref: string): CellPos | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim())
  if (!m) return null
  const r = Number(m[2]) - 1,
    c = columnIndex(m[1])
  return r >= 0 && c >= 0 ? { r, c } : null
}
export const a1 = (r: number, c: number) => columnName(c) + (r + 1)
/** `Sheet 1!$A$1:$B$3` → sheet name (unquoted) and zero-based bounds. Single cells allowed. */
export function parseRangeRef(
  ref: string,
): { sheet?: string; r0: number; c0: number; r1: number; c1: number } | null {
  let s = ref.trim().replace(/^=/, '')
  let sheet: string | undefined
  const bang = s.lastIndexOf('!')
  if (bang >= 0) {
    sheet = s.slice(0, bang)
    if (sheet.startsWith("'") && sheet.endsWith("'")) sheet = sheet.slice(1, -1).replace(/''/g, "'")
    s = s.slice(bang + 1)
  }
  const [a, b = a] = s.split(':')
  const p = parseA1(a),
    q = parseA1(b)
  if (!p || !q) return null
  return {
    sheet,
    r0: Math.min(p.r, q.r),
    c0: Math.min(p.c, q.c),
    r1: Math.max(p.r, q.r),
    c1: Math.max(p.c, q.c),
  }
}
export const quoteSheet = (name: string) => "'" + name.replace(/'/g, "''") + "'"
const absRange = (r0: number, c0: number, r1: number, c1: number) =>
  '$' +
  columnName(c0) +
  '$' +
  (r0 + 1) +
  (r0 === r1 && c0 === c1 ? '' : ':$' + columnName(c1) + '$' + (r1 + 1))

/** Shift relative A1 references in a formula by (dr, dc), leaving strings and absolute parts alone. */
export function shiftFormula(f: string, dr: number, dc: number): string {
  if (!dr && !dc) return f
  return f.replace(
    /("(?:[^"]|"")*")|(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/g,
    (m, str, cAbs: string, col: string, rAbs: string, row: string) => {
      if (str) return m
      const c = cAbs ? columnIndex(col) : columnIndex(col) + dc
      const r = rAbs ? Number(row) - 1 : Number(row) - 1 + dr
      if (c < 0 || r < 0) return '#REF!'
      return cAbs + columnName(c) + rAbs + (r + 1)
    },
  )
}

/* ───────────────────────── Number formats ───────────────────────── */

const BUILTIN_FORMATS: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '"$"#,##0_);\\("$"#,##0\\)',
  6: '"$"#,##0_);[Red]\\("$"#,##0\\)',
  7: '"$"#,##0.00_);\\("$"#,##0.00\\)',
  8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'm/d/yyyy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yyyy h:mm',
  37: '#,##0 ;(#,##0)',
  38: '#,##0 ;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mmss.0',
  48: '##0.0E+0',
  49: '@',
}

/** Classify an Excel number format code. Returns undefined for General. */
export function numberFormatFrom(code: string): NumberFormat | undefined {
  if (!code || code === 'General') return undefined
  const section = code.split(';')[0]
  const bare = section
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[(?!\$)[^\]]*\]/g, '')
  const symbol =
    /\[\$([^\]-]+)/.exec(section)?.[1] ||
    /"([$€£¥])/.exec(section)?.[1] ||
    /\\([$€£¥])/.exec(section)?.[1] ||
    /([$€£¥])/.exec(bare)?.[1]
  const decimals = (() => {
    const m = /\.([0#?]+)/.exec(bare)
    return m ? m[1].length : 0
  })()
  const pattern = code.length <= 100 ? code : undefined
  if (code.trim() === '@') return { type: 'text', pattern: '@' }
  const letters = bare.replace(/\[\$[^\]]*\]/g, '').replace(/AM\/PM|A\/P/gi, 'h')
  const digits = /[#?]/.test(letters) || /0/.test(letters.replace(/s+\.0+/gi, 's'))
  if (/[dmyhs]/i.test(letters) && !digits && !/E[+-]/i.test(letters)) {
    const time = /[hs]/i.test(letters)
    const date = /[dy]/i.test(letters) || (/m/i.test(letters) && !time)
    return { type: date && time ? 'datetime' : date ? 'date' : 'time', pattern }
  }
  if (bare.includes('%')) return { type: 'percent', decimals, pattern }
  if (/E[+-]/i.test(bare)) return { type: 'scientific', decimals, pattern }
  if (symbol) {
    const accounting = /_\(|\*\s/.test(section)
    return {
      type: accounting ? 'accounting' : 'currency',
      decimals,
      currency: symbol.slice(0, 8),
      thousands: bare.includes(','),
      pattern,
    }
  }
  if (/[0#]/.test(bare)) return { type: 'number', decimals, thousands: /[0#],[0#]/.test(bare), pattern }
  return pattern ? { type: 'custom', pattern } : undefined
}

/** Excel format code for a native number format. */
export function formatCode(f: NumberFormat): string {
  if (f.pattern) return f.pattern
  const d = f.decimals ?? 2
  const frac = d ? '.' + '0'.repeat(d) : ''
  const int = f.thousands || f.type === 'currency' || f.type === 'accounting' ? '#,##0' : '0'
  switch (f.type) {
    case 'number':
      return int + frac
    case 'currency':
      return '"' + (f.currency ?? '$') + '"' + int + frac
    case 'accounting':
      return '_("' + (f.currency ?? '$') + '"* ' + int + frac + '_)'
    case 'percent':
      return '0' + (f.decimals ? '.' + '0'.repeat(f.decimals) : '') + '%'
    case 'scientific':
      return '0' + frac + 'E+00'
    case 'date':
      return 'yyyy-mm-dd'
    case 'time':
      return 'h:mm:ss'
    case 'datetime':
      return 'yyyy-mm-dd h:mm'
    case 'text':
      return '@'
    default:
      return 'General'
  }
}

/* ───────────────────────── Colors ───────────────────────── */

const INDEXED = [
  '000000',
  'FFFFFF',
  'FF0000',
  '00FF00',
  '0000FF',
  'FFFF00',
  'FF00FF',
  '00FFFF',
  '000000',
  'FFFFFF',
  'FF0000',
  '00FF00',
  '0000FF',
  'FFFF00',
  'FF00FF',
  '00FFFF',
  '800000',
  '008000',
  '000080',
  '808000',
  '800080',
  '008080',
  'C0C0C0',
  '808080',
  '9999FF',
  '993366',
  'FFFFCC',
  'CCFFFF',
  '660066',
  'FF8080',
  '0066CC',
  'CCCCFF',
  '000080',
  'FF00FF',
  'FFFF00',
  '00FFFF',
  '800080',
  '800000',
  '008080',
  '0000FF',
  '00CCFF',
  'CCFFFF',
  'CCFFCC',
  'FFFF99',
  '99CCFF',
  'FF99CC',
  'CC99FF',
  'FFCC99',
  '3366FF',
  '33CCCC',
  '99CC00',
  'FFCC00',
  'FF9900',
  'FF6600',
  '666699',
  '969696',
  '003366',
  '339966',
  '003300',
  '333300',
  '993300',
  '993366',
  '333399',
  '333333',
]
const THEME_ORDER = [
  'lt1',
  'dk1',
  'lt2',
  'dk2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
]

function sheetColor(e: XmlElement | undefined, theme: Record<string, string>): string | undefined {
  if (!e || e.attrs.auto === '1') return undefined
  let c = hexColor(e.attrs.rgb)
  const t = numAttr(e, 'theme')
  if (!c && t !== undefined) c = theme[THEME_ORDER[t]]
  const i = numAttr(e, 'indexed')
  if (!c && i !== undefined && i < INDEXED.length) c = '#' + INDEXED[i].toLowerCase()
  const tint = numAttr(e, 'tint')
  if (c && tint) c = adjustColor(c, { xlTint: tint })
  return c
}

/* ───────────────────────── Charts (DrawingML) ───────────────────────── */

export type ChartType = ChartSpec['type']
export type ChartSeries = {
  name: string
  nameRef?: string
  catRef?: string
  valRef?: string
  labels: string[]
  values: (number | null)[]
  color?: string
}
export type ChartModel = {
  type: ChartType
  title: string
  legend: ChartSpec['legend']
  stacked?: boolean
  axisTitles?: { x?: string; y?: string }
  series: ChartSeries[]
  /** Source chart type name when it had to be approximated. */
  approximated?: string
}

const CHART_TAGS: Record<string, ChartType> = {
  'c:lineChart': 'line',
  'c:line3DChart': 'line',
  'c:pieChart': 'pie',
  'c:pie3DChart': 'pie',
  'c:doughnutChart': 'pie',
  'c:ofPieChart': 'pie',
  'c:scatterChart': 'scatter',
  'c:areaChart': 'area',
  'c:area3DChart': 'area',
  'c:barChart': 'column',
  'c:bar3DChart': 'column',
}

function richText(e: XmlElement | undefined): string {
  if (!e) return ''
  const rich = path(e, 'c:tx', 'c:rich')
  if (rich)
    return kids(rich, 'a:p')
      .map((p) => descendants(p, 'a:t').map(textOf).join(''))
      .join('\n')
  const ref = path(e, 'c:tx', 'c:strRef')
  if (ref) return descendants(child(ref, 'c:strCache'), 'c:v').map(textOf).join(' ')
  return ''
}

function cachePoints(cache: XmlElement | undefined): string[] {
  const n = numAttr(child(cache, 'c:ptCount'), 'val') ?? 0
  const out: string[] = Array(Math.min(n, 10_000)).fill('')
  for (const pt of kids(cache, 'c:pt')) {
    const i = numAttr(pt, 'idx') ?? 0
    if (i < 10_000) out[i] = textOf(child(pt, 'c:v'))
  }
  return out
}

function dataSource(e: XmlElement | undefined): { ref?: string; points: string[] } {
  if (!e) return { points: [] }
  const ref = child(e, 'c:strRef') ?? child(e, 'c:numRef') ?? child(e, 'c:multiLvlStrRef')
  if (ref) {
    const cache =
      child(ref, 'c:strCache') ?? child(ref, 'c:numCache') ?? child(ref, 'c:multiLvlStrCache')
    return { ref: textOf(child(ref, 'c:f')) || undefined, points: cachePoints(cache) }
  }
  const lit = child(e, 'c:strLit') ?? child(e, 'c:numLit')
  return { points: cachePoints(lit) }
}

const num = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s))

/** Parse a chart part. */
export function readChart(root: XmlElement, theme: Record<string, string> = {}): ChartModel | null {
  const chart = child(root, 'c:chart')
  const plot = child(chart, 'c:plotArea')
  if (!plot) return null
  const groups = kids(plot).filter((k) => k.name.endsWith('Chart'))
  if (!groups.length) return null
  const g = groups[0]
  let type: ChartType = CHART_TAGS[g.name] ?? 'column'
  let approximated: string | undefined = CHART_TAGS[g.name] ? undefined : g.name.replace('c:', '')
  if (type === 'column' && child(g, 'c:barDir')?.attrs.val === 'bar') type = 'bar'
  if (/3D|doughnut|ofPie/.test(g.name)) approximated = g.name.replace('c:', '')
  if (groups.length > 1) approximated = 'combination chart'
  const grouping = child(g, 'c:grouping')?.attrs.val
  const series: ChartSeries[] = []
  for (const ser of kids(g, 'c:ser')) {
    const tx = child(ser, 'c:tx')
    const nameRef = textOf(path(tx, 'c:strRef', 'c:f')) || undefined
    const name =
      (nameRef ? cachePoints(path(tx, 'c:strRef', 'c:strCache'))[0] : textOf(child(tx, 'c:v'))) ?? ''
    const cat = dataSource(child(ser, 'c:cat') ?? child(ser, 'c:xVal'))
    const val = dataSource(child(ser, 'c:val') ?? child(ser, 'c:yVal'))
    const sp = child(ser, 'c:spPr')
    const fill = child(sp, 'a:solidFill') ?? path(sp, 'a:ln', 'a:solidFill')
    series.push({
      name: name || 'Series ' + (series.length + 1),
      nameRef,
      catRef: cat.ref,
      valRef: val.ref,
      labels: cat.points,
      values: val.points.map(num),
      color: drawingColor(fill, theme),
    })
  }
  const deleted = onOff(child(chart, 'c:autoTitleDeleted'), 'val')
  const title = deleted ? '' : richText(child(chart, 'c:title'))
  const pos =
    path(chart, 'c:legend', 'c:legendPos')?.attrs.val ?? (child(chart, 'c:legend') ? 'r' : undefined)
  const legend: ChartSpec['legend'] = !pos
    ? 'none'
    : pos === 't'
      ? 'top'
      : pos === 'b'
        ? 'bottom'
        : 'right'
  const axisTitle = (tag: string) => richText(child(kids(plot, tag)[0], 'c:title')) || undefined
  const x = axisTitle(type === 'scatter' ? 'c:valAx' : 'c:catAx'),
    y = axisTitle('c:valAx')
  return {
    type,
    title,
    legend,
    ...(grouping === 'stacked' || grouping === 'percentStacked' ? { stacked: true } : {}),
    ...(x || y
      ? { axisTitles: { ...(x && type !== 'scatter' ? { x } : {}), ...(y ? { y } : {}) } }
      : {}),
    series,
    ...(approximated ? { approximated } : {}),
  }
}

/** A DrawingML color element's container (solidFill etc.) → #rrggbb. */
export function drawingColor(
  fill: XmlElement | undefined,
  theme: Record<string, string>,
): string | undefined {
  if (!fill) return undefined
  const c = kids(fill)[0]
  if (!c) return undefined
  let base: string | undefined
  if (c.name === 'a:srgbClr') base = hexColor(c.attrs.val)
  else if (c.name === 'a:schemeClr') {
    const key = c.attrs.val
    const mapped =
      key === 'tx1' ? 'dk1' : key === 'bg1' ? 'lt1' : key === 'tx2' ? 'dk2' : key === 'bg2' ? 'lt2' : key
    base = theme[mapped]
  } else if (c.name === 'a:sysClr')
    base = hexColor(c.attrs.lastClr) ?? (c.attrs.val === 'window' ? '#ffffff' : '#000000')
  else if (c.name === 'a:prstClr') base = PRESET_COLORS[c.attrs.val] ?? undefined
  else if (c.name === 'a:scrgbClr')
    base =
      '#' +
      ['r', 'g', 'b']
        .map((k) =>
          Math.round(clamp((numAttr(c, k) ?? 0) / 100000, 0, 1) * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')
  if (!base) return undefined
  const mod = (n: string) => {
    const v = numAttr(child(c, 'a:' + n), 'val')
    return v === undefined ? undefined : v / 100000
  }
  const lumMod = mod('lumMod'),
    lumOff = mod('lumOff'),
    tint = mod('tint'),
    shade = mod('shade')
  return lumMod !== undefined || lumOff !== undefined || tint !== undefined || shade !== undefined
    ? adjustColor(base, { lumMod, lumOff, tint, shade })
    : base
}
const PRESET_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  gray: '#808080',
  orange: '#ffa500',
  purple: '#800080',
}

/** Alpha (0–1) of a DrawingML color, when specified. */
export function drawingAlpha(fill: XmlElement | undefined): number | undefined {
  const c = kids(fill)[0]
  const a = numAttr(child(c, 'a:alpha'), 'val')
  return a === undefined ? undefined : clamp(a / 100000, 0, 1)
}

const C_NS = { 'xmlns:c': NS_URI.c, 'xmlns:a': NS_URI.a, 'xmlns:r': NS_URI.r }

function strData(tag: string, ref: string | undefined, points: string[]) {
  const cache = [
    el('c:ptCount', { val: points.length }),
    points.map((p, i) => el('c:pt', { idx: i }, el('c:v', null, esc(p)))),
  ]
  return el(
    tag,
    null,
    ref
      ? el('c:strRef', null, el('c:f', null, esc(ref)), el('c:strCache', null, cache))
      : el('c:strLit', null, cache),
  )
}
function numData(tag: string, ref: string | undefined, values: (number | null)[]) {
  const cache = [
    el('c:formatCode', null, 'General'),
    el('c:ptCount', { val: values.length }),
    values.map((v, i) => (v === null ? '' : el('c:pt', { idx: i }, el('c:v', null, String(v))))),
  ]
  return el(
    tag,
    null,
    ref
      ? el('c:numRef', null, el('c:f', null, esc(ref)), el('c:numCache', null, cache))
      : el('c:numLit', null, cache),
  )
}
function richTitle(text: string) {
  return el(
    'c:title',
    null,
    el(
      'c:tx',
      null,
      el('c:rich', null, el('a:bodyPr'), el('a:p', null, el('a:r', null, textEl('a:t', text)))),
    ),
    el('c:overlay', { val: 0 }),
  )
}

/** Serialize a chart part (with cell references when the series carry them). */
export function chartPartXml(m: ChartModel): string {
  const axes = m.type !== 'pie'
  const sers = m.series.map((s, i) => {
    const color = s.color ? el('a:solidFill', null, el('a:srgbClr', { val: ooxmlColor(s.color) })) : ''
    const spPr = color
      ? el(
          'c:spPr',
          null,
          m.type === 'line' || m.type === 'scatter' ? el('a:ln', { w: 28575 }, color) : color,
        )
      : ''
    const tx = s.nameRef
      ? el(
          'c:tx',
          null,
          el(
            'c:strRef',
            null,
            el('c:f', null, esc(s.nameRef)),
            el(
              'c:strCache',
              null,
              el('c:ptCount', { val: 1 }),
              el('c:pt', { idx: 0 }, el('c:v', null, esc(s.name))),
            ),
          ),
        )
      : el('c:tx', null, el('c:v', null, esc(s.name)))
    const head = [el('c:idx', { val: i }), el('c:order', { val: i }), tx, spPr]
    if (m.type === 'scatter')
      return el(
        'c:ser',
        null,
        head,
        el('c:marker', null, el('c:symbol', { val: 'circle' })),
        s.catRef || s.labels.some((l) => num(l) !== null)
          ? numData('c:xVal', s.catRef, s.labels.map(num))
          : '',
        numData('c:yVal', s.valRef, s.values),
        el('c:smooth', { val: 0 }),
      )
    return el(
      'c:ser',
      null,
      head,
      m.type === 'column' || m.type === 'bar' ? el('c:invertIfNegative', { val: 0 }) : '',
      m.type === 'line' ? el('c:marker', null, el('c:symbol', { val: 'none' })) : '',
      s.catRef || s.labels.length ? strData('c:cat', s.catRef, s.labels) : '',
      numData('c:val', s.valRef, s.values),
      m.type === 'line' ? el('c:smooth', { val: 0 }) : '',
    )
  })
  const axIds = [el('c:axId', { val: 111 }), el('c:axId', { val: 222 })]
  const grouping = m.stacked
    ? 'stacked'
    : m.type === 'column' || m.type === 'bar'
      ? 'clustered'
      : 'standard'
  let group: string
  switch (m.type) {
    case 'pie':
      group = el(
        'c:pieChart',
        null,
        el('c:varyColors', { val: 1 }),
        sers,
        el('c:firstSliceAng', { val: 0 }),
      )
      break
    case 'scatter':
      group = el(
        'c:scatterChart',
        null,
        el('c:scatterStyle', { val: 'lineMarker' }),
        el('c:varyColors', { val: 0 }),
        sers,
        axIds,
      )
      break
    case 'line':
      group = el(
        'c:lineChart',
        null,
        el('c:grouping', { val: grouping }),
        el('c:varyColors', { val: 0 }),
        sers,
        el('c:marker', { val: 1 }),
        axIds,
      )
      break
    case 'area':
      group = el(
        'c:areaChart',
        null,
        el('c:grouping', { val: grouping }),
        el('c:varyColors', { val: 0 }),
        sers,
        axIds,
      )
      break
    default:
      group = el(
        'c:barChart',
        null,
        el('c:barDir', { val: m.type === 'bar' ? 'bar' : 'col' }),
        el('c:grouping', { val: grouping }),
        el('c:varyColors', { val: 0 }),
        sers,
        el('c:gapWidth', { val: 150 }),
        m.stacked ? el('c:overlap', { val: 100 }) : '',
        axIds,
      )
  }
  const axis = (tag: string, id: number, cross: number, pos: string, title?: string) =>
    el(
      tag,
      null,
      el('c:axId', { val: id }),
      el('c:scaling', null, el('c:orientation', { val: 'minMax' })),
      el('c:delete', { val: 0 }),
      el('c:axPos', { val: pos }),
      tag === 'c:valAx' ? el('c:majorGridlines') : '',
      title ? richTitle(title) : '',
      el('c:numFmt', { formatCode: 'General', sourceLinked: 1 }),
      el('c:majorTickMark', { val: 'out' }),
      el('c:minorTickMark', { val: 'none' }),
      el('c:tickLblPos', { val: 'nextTo' }),
      el('c:crossAx', { val: cross }),
      el('c:crosses', { val: 'autoZero' }),
      tag === 'c:valAx' ? el('c:crossBetween', { val: 'between' }) : '',
    )
  const horizontal = m.type === 'bar'
  const axesXml = !axes
    ? ''
    : m.type === 'scatter'
      ? axis('c:valAx', 111, 222, 'b', m.axisTitles?.x) + axis('c:valAx', 222, 111, 'l', m.axisTitles?.y)
      : axis('c:catAx', 111, 222, horizontal ? 'l' : 'b', m.axisTitles?.x) +
        axis('c:valAx', 222, 111, horizontal ? 'b' : 'l', m.axisTitles?.y)
  const legend =
    m.legend === 'none'
      ? ''
      : el(
          'c:legend',
          null,
          el('c:legendPos', { val: m.legend === 'top' ? 't' : m.legend === 'bottom' ? 'b' : 'r' }),
          el('c:overlay', { val: 0 }),
        )
  return xmlDoc(
    el(
      'c:chartSpace',
      C_NS,
      el('c:roundedCorners', { val: 0 }),
      el(
        'c:chart',
        null,
        m.title ? richTitle(m.title) : el('c:autoTitleDeleted', { val: 1 }),
        el('c:plotArea', null, el('c:layout'), group, axesXml),
        legend,
        el('c:plotVisOnly', { val: 1 }),
        el('c:dispBlanksAs', { val: 'gap' }),
      ),
    ),
  )
}
export const CHART_CT = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml'

/* ───────────────────────── Import ───────────────────────── */

type Font = {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  size?: number
  name?: string
}
type Border = NonNullable<CellStyle['borders']>
const BORDER_STYLES: Record<string, NonNullable<Border['top']>['style']> = {
  thin: 'thin',
  hair: 'thin',
  medium: 'medium',
  thick: 'thick',
  dashed: 'dashed',
  mediumDashed: 'dashed',
  dashDot: 'dashed',
  mediumDashDot: 'dashed',
  dashDotDot: 'dashed',
  mediumDashDotDot: 'dashed',
  slantDashDot: 'dashed',
  dotted: 'dotted',
  double: 'double',
}
const EXACT_BORDERS = new Set(['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'])
const ERRORS = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA|SPILL!|CALC!)$/

/** Raw input for literal text: escape what would otherwise be read as a number, boolean or formula. */
export function textInput(s: string): string {
  const t = s.trim()
  if (s.startsWith("'") || (s.startsWith('=') && s.length > 1)) return "'" + s
  if (
    t &&
    (Number.isFinite(Number(t)) ||
      /^(true|false)$/i.test(t) ||
      ERRORS.test(t) ||
      /^-?\d+(\.\d+)?%$/.test(t))
  )
    return "'" + s
  return s
}

class XlsxReader {
  report = new ReportBuilder()
  theme: Record<string, string> = {}
  strings: string[] = []
  numFmts = new Map<number, string>()
  fonts: Font[] = []
  fills: (string | undefined)[] = []
  borders: (Border | undefined)[] = []
  xfs: XmlElement[] = []
  dxfs: XmlElement[] = []
  styleIds = new Map<string, string>()
  xfCache = new Map<number, string | null>()
  styles: CellStyle[] = []
  date1904 = false
  counts: Record<string, number> = {}

  constructor(private pkg: OpcPackage) {}
  count(k: string, n = 1) {
    this.counts[k] = (this.counts[k] ?? 0) + n
  }

  async read(): Promise<{ file: SheetFile; report: ConversionReport }> {
    const pkg = this.pkg
    const main = (await pkg.main()) ?? 'xl/workbook.xml'
    const wb = await pkg.xml(main)
    if (!wb || wb.name !== 'workbook') throw new Error('This file does not contain a workbook.')
    const rels = await pkg.rels(main)
    const relOf = (kind: string) =>
      [...rels.values()].find((r) => !r.external && relKind(r.type) === kind)?.target
    this.theme = themeColors(await pkg.xml(relOf('theme')))
    this.readStyles(await pkg.xml(relOf('styles')))
    this.readStrings(await pkg.xml(relOf('sharedStrings')))
    const props = child(wb, 'workbookPr')
    this.date1904 = isTrue(props?.attrs.date1904)
    if (this.date1904)
      this.report.approximated('1904 date system', 1, 'Dates converted to the 1900 date system.')
    if ([...rels.values()].some((r) => relKind(r.type) === 'externalLink'))
      this.report.unsupported(
        'Links to other workbooks',
        [...rels.values()].filter((r) => relKind(r.type) === 'externalLink').length,
        'Not followed. Formulas keep their last values.',
      )
    if (relOf('connections'))
      this.report.unsupported('Data connections', 1, 'Never refreshed or contacted.')

    const tabs: SheetTab[] = []
    const tabNames = new Map<string, SheetTab>()
    const tabByIndex: SheetTab[] = []
    const sheetEls = kids(child(wb, 'sheets'), 'sheet')
    const pending: { tab: SheetTab; part: string; root: XmlElement }[] = []
    for (const s of sheetEls) {
      const rel = rels.get(s.attrs['r:id'] ?? '')
      const kind = rel ? relKind(rel.type) : ''
      if (!rel || rel.external || kind !== 'worksheet') {
        if (kind === 'chartsheet') this.report.unsupported('Chart sheets', 1, 'Not imported.')
        else if (kind) this.report.unsupported('Macro and dialog sheets', 1, 'Not imported.')
        tabByIndex.push(undefined as unknown as SheetTab)
        continue
      }
      const root = await pkg.xml(rel.target)
      if (!root) continue
      const tab = this.readSheet(root, s.attrs.name ?? 'Sheet ' + (tabs.length + 1))
      if (s.attrs.state === 'hidden' || s.attrs.state === 'veryHidden') {
        tab.hidden = true
        this.count('hiddenTabs')
      }
      tabs.push(tab)
      tabByIndex.push(tab)
      tabNames.set(tab.name.toLowerCase(), tab)
      pending.push({ tab, part: rel.target, root })
    }
    if (!tabs.length) throw new Error('The workbook has no worksheets to import.')
    if (tabs.every((t) => t.hidden)) {
      delete tabs[0].hidden
      this.report.approximated(
        'Hidden sheets',
        1,
        'The first sheet was unhidden because every sheet was hidden.',
      )
    }
    // Second pass: parts that refer to other tabs (charts, comments, links).
    for (const { tab, part, root } of pending) await this.readSheetParts(tab, part, root, tabNames)

    const names: NamedRange[] = []
    for (const d of kids(child(wb, 'definedNames'), 'definedName'))
      this.definedName(d, names, tabNames, tabByIndex)
    this.inventory()
    return {
      file: {
        version: 2,
        kind: 'sheet',
        tabs,
        names,
        styles: this.styles,
        settings: {
          locale: 'en-US',
          iterative:
            child(wb, 'calcPr')?.attrs.iterate === '1' || child(wb, 'calcPr')?.attrs.iterate === 'true',
        },
      },
      report: this.report.build(),
    }
  }

  inventory() {
    const c = this.counts,
      r = this.report
    r.editable('Cell values', c.values ?? 0)
    r.editable(
      'Formulas',
      c.formulas ?? 0,
      'Recalculated by DevDrive. Functions DevDrive does not support show an error.',
    )
    r.editable('Cell styles', this.styles.length)
    r.editable('Merged cells', c.merges ?? 0)
    r.editable('Frozen panes', c.frozen ?? 0)
    r.editable('Column widths and row heights', c.sizes ?? 0)
    r.editable('Hidden rows and columns', c.hiddenAxes ?? 0)
    r.editable('Hidden sheets', c.hiddenTabs ?? 0)
    r.editable('Hyperlinks', c.links ?? 0)
    r.editable('Notes', c.notes ?? 0)
    r.editable('Named ranges', c.names ?? 0)
    r.editable('Data validation', c.validations ?? 0)
    r.editable('Conditional formatting', c.conditional ?? 0)
    r.editable('Filters', c.filters ?? 0)
    r.approximated('Shared formulas', c.shared ?? 0, 'Expanded into individual formulas.')
    r.approximated(
      'Array formulas',
      c.arrays ?? 0,
      'The formula is kept in the first cell; other cells keep their last values.',
    )
    r.approximated(
      'Formula error values',
      c.errors ?? 0,
      'Error values without a formula are kept as text.',
    )
    r.approximated('External references', c.external ?? 0, 'Replaced by their last values.')
    r.approximated(
      'Rich text in cells',
      c.rich ?? 0,
      'Formatting inside a cell is reduced to the cell’s style.',
    )
    r.approximated('Number formats', c.customFormats ?? 0, 'Custom codes are kept; display may differ.')
    r.approximated('Border and fill patterns', c.patterns ?? 0, 'Mapped to the closest supported style.')
    r.approximated('Charts', c.charts ?? 0, 'Converted to DevDrive charts; styling may differ.')
    r.approximated(
      'Filter criteria',
      c.criteria ?? 0,
      'The filter range is kept; criteria were cleared.',
    )
    r.approximated('Print settings', c.print ?? 0)
    r.approximated('Outline groups', c.outline ?? 0, 'Grouping levels kept; collapsed state may differ.')
    r.approximated('Formatted tables', c.tables ?? 0, 'Kept as plain cells.')
    r.approximated('Threaded comments', c.threaded ?? 0, 'Imported as notes.')
    r.approximated(
      'Workbook-scoped names',
      c.scopedNames ?? 0,
      'Sheet-level names were made workbook-wide.',
    )
    r.approximated('Row and column formatting', c.axisStyles ?? 0, 'Applied to cells with content only.')
    r.approximated('Split panes', c.split ?? 0, 'Not frozen; shown as a normal view.')
    r.approximated(
      'Conditional formatting',
      c.conditionalApprox ?? 0,
      'Some rules use the closest supported condition.',
    )
    r.unsupported(
      'Conditional formatting',
      c.conditionalUnsupported ?? 0,
      'Data bars, icon sets and ranking rules are not imported.',
    )
    r.unsupported('Data validation', c.validationUnsupported ?? 0, 'Not imported.')
    r.unsupported('Pivot tables', c.pivots ?? 0, 'Their current values are kept as cells.')
    r.unsupported('Images', c.images ?? 0, 'Not imported.')
    r.unsupported('Shapes and text boxes', c.shapes ?? 0, 'Not imported.')
    r.unsupported('Sparklines', c.sparklines ?? 0, 'Not imported.')
    r.unsupported(
      'Sheet protection',
      c.protection ?? 0,
      'Not imported. Use DevDrive protected ranges and sharing.',
    )
    r.unsupported('What-if data tables', c.dataTables ?? 0, 'Their last values are kept.')
    r.unsupported('Named formulas and constants', c.namedFormulas ?? 0, 'Not imported.')
    r.unsupported(
      'Cells beyond the grid limits',
      c.beyond ?? 0,
      'DevDrive sheets hold up to 200,000 rows.',
    )
    r.unsupported('Unsafe links', c.unsafeLinks ?? 0, 'Removed.')
    r.unsupported(
      'Charts',
      c.chartsUnsupported ?? 0,
      'Charts referring to other sheets or non-contiguous data were not imported.',
    )
  }

  /* Styles and strings */

  readStyles(root: XmlElement | null) {
    if (!root) return
    for (const n of kids(child(root, 'numFmts'), 'numFmt')) {
      const id = numAttr(n, 'numFmtId')
      if (id !== undefined) this.numFmts.set(id, n.attrs.formatCode ?? 'General')
    }
    this.fonts = kids(child(root, 'fonts'), 'font').map((f) => ({
      bold: onOff(child(f, 'b')),
      italic: onOff(child(f, 'i')),
      underline: child(f, 'u') ? child(f, 'u')!.attrs.val !== 'none' : undefined,
      strike: onOff(child(f, 'strike')),
      color: sheetColor(child(f, 'color'), this.theme),
      size: numAttr(child(f, 'sz'), 'val'),
      name: child(f, 'name')?.attrs.val,
    }))
    this.fills = kids(child(root, 'fills'), 'fill').map((f) => {
      const p = child(f, 'patternFill')
      const type = p?.attrs.patternType
      if (!p || !type || type === 'none')
        return child(f, 'gradientFill') ? this.patternFill(child(f, 'gradientFill')) : undefined
      const fg = sheetColor(child(p, 'fgColor'), this.theme)
      if (type !== 'solid') {
        this.count('patternsDeclared')
        return fg ? '~' + fg : undefined
      }
      return fg
    })
    this.borders = kids(child(root, 'borders'), 'border').map((b) => {
      const out: Border = {}
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        const e =
          child(b, side) ??
          (side === 'left' ? child(b, 'start') : side === 'right' ? child(b, 'end') : undefined)
        const st = e?.attrs.style
        if (!st || st === 'none') continue
        out[side] = {
          style: BORDER_STYLES[st] ?? 'thin',
          color: sheetColor(child(e, 'color'), this.theme) ?? '#000000',
        }
        if (!EXACT_BORDERS.has(st)) this.count('patternsDeclared')
      }
      return Object.keys(out).length ? out : undefined
    })
    this.xfs = kids(child(root, 'cellXfs'), 'xf')
    this.dxfs = kids(child(root, 'dxfs'), 'dxf')
  }
  patternFill(g: XmlElement | undefined) {
    const stop = kids(g, 'stop')[0]
    const c = sheetColor(child(stop, 'color'), this.theme)
    return c ? '~' + c : undefined
  }

  readStrings(root: XmlElement | null) {
    if (!root) return
    for (const si of kids(root, 'si')) {
      const t = child(si, 't')
      if (t) this.strings.push(textOf(t))
      else {
        const runs = kids(si, 'r')
        if (runs.length > 1) this.count('richDeclared')
        this.strings.push(runs.map((r) => textOf(child(r, 't'))).join(''))
      }
      this.pkg.budget.check()
    }
  }

  /** Native style ID for a cellXfs index, deduplicated; null for the default look. */
  styleFor(index: number): string | null {
    const cached = this.xfCache.get(index)
    if (cached !== undefined) return cached
    const xf = this.xfs[index]
    let id: string | null = null
    if (xf) {
      const s = this.xfToStyle(xf)
      if (Object.keys(s).length) {
        const key = JSON.stringify(s)
        id = this.styleIds.get(key) ?? null
        if (!id) {
          id = newId('st')
          this.styleIds.set(key, id)
          this.styles.push({ id, ...s })
        }
      }
    }
    this.xfCache.set(index, id)
    return id
  }

  xfToStyle(xf: XmlElement): Omit<CellStyle, 'id'> {
    const s: Omit<CellStyle, 'id'> = {}
    const base = this.fonts[0] ?? {}
    const font = this.fonts[numAttr(xf, 'fontId') ?? 0]
    if (font) {
      if (font.bold) s.bold = true
      if (font.italic) s.italic = true
      if (font.underline) s.underline = true
      if (font.strike) s.strike = true
      if (font.color && font.color !== base.color && font.color !== '#000000') s.color = font.color
      if (font.size && font.size !== base.size) s.size = clamp(font.size, 4, 400)
      if (font.name && font.name !== base.name) s.font = font.name.slice(0, 200)
    }
    const fill = this.fills[numAttr(xf, 'fillId') ?? 0]
    if (fill) {
      if (fill.startsWith('~')) this.count('patterns')
      s.fill = fill.replace('~', '')
    }
    const border = this.borders[numAttr(xf, 'borderId') ?? 0]
    if (border) s.borders = border
    const al = child(xf, 'alignment')
    if (al) {
      const h = al.attrs.horizontal
      if (h === 'left' || h === 'center' || h === 'right') s.align = h
      else if (h === 'centerContinuous' || h === 'justify' || h === 'distributed' || h === 'fill') {
        s.align = h === 'centerContinuous' ? 'center' : 'left'
        this.count('patterns')
      }
      const v = al.attrs.vertical
      if (v === 'top' || v === 'bottom') s.valign = v
      else if (v === 'center') s.valign = 'middle'
      if (isTrue(al.attrs.wrapText)) s.wrap = 'wrap'
      const indent = numAttr(al, 'indent')
      if (indent) s.indent = clamp(Math.round(indent), 0, 15)
      const rot = numAttr(al, 'textRotation')
      if (rot) s.rotation = rot <= 90 ? rot : rot <= 180 ? -(rot - 90) : 90
    }
    const fmtId = numAttr(xf, 'numFmtId') ?? 0
    if (fmtId) {
      const code = this.numFmts.get(fmtId) ?? BUILTIN_FORMATS[fmtId]
      const f = code ? numberFormatFrom(code) : undefined
      if (f) {
        s.format = f
        if (f.type === 'custom') this.count('customFormats')
      }
    }
    return s
  }

  dxfStyle(i: number | undefined): ConditionalRule['style'] {
    const d = i === undefined ? undefined : this.dxfs[i]
    const out: ConditionalRule['style'] = {}
    if (!d) return out
    const f = child(d, 'font')
    if (onOff(child(f, 'b'))) out.bold = true
    if (onOff(child(f, 'i'))) out.italic = true
    if (onOff(child(f, 'strike'))) out.strike = true
    const color = sheetColor(child(f, 'color'), this.theme)
    if (color) out.color = color
    const p = path(d, 'fill', 'patternFill')
    const fill =
      sheetColor(child(p, 'bgColor'), this.theme) ?? sheetColor(child(p, 'fgColor'), this.theme)
    if (fill) out.fill = fill
    return out
  }

  /* Worksheets */

  readSheet(root: XmlElement, name: string): SheetTab {
    const budget = this.pkg.budget
    const data = child(root, 'sheetData')
    type Raw = { r: number; c: number; el: XmlElement }
    const raws: Raw[] = []
    const rowInfo: { r: number; el: XmlElement }[] = []
    let maxR = 0,
      maxC = 0,
      nextRow = 0
    for (const row of kids(data, 'row')) {
      const r = (numAttr(row, 'r') ?? nextRow + 1) - 1
      nextRow = r + 1
      rowInfo.push({ r, el: row })
      let nextCol = 0
      for (const c of kids(row, 'c')) {
        const pos = c.attrs.r ? parseA1(c.attrs.r) : { r, c: nextCol }
        if (!pos) continue
        nextCol = pos.c + 1
        raws.push({ r: pos.r, c: pos.c, el: c })
        budget.check()
      }
    }
    for (const x of raws) {
      if (x.r < MAX_ROWS) maxR = Math.max(maxR, x.r + 1)
      if (x.c < MAX_COLS) maxC = Math.max(maxC, x.c + 1)
    }
    for (const ri of rowInfo) if (ri.r < MAX_ROWS && ri.el.attrs.hidden) maxR = Math.max(maxR, ri.r + 1)
    const colEls = kids(child(root, 'cols'), 'col')
    const merges = kids(child(root, 'mergeCells'), 'mergeCell')
    for (const m of merges) {
      const p = parseRangeRef(m.attrs.ref ?? '')
      if (p) {
        maxR = Math.max(maxR, Math.min(MAX_ROWS, p.r1 + 1))
        maxC = Math.max(maxC, Math.min(MAX_COLS, p.c1 + 1))
      }
    }
    const nRows = clamp(Math.max(DEFAULT_ROWS, maxR), 1, MAX_ROWS)
    const nCols = clamp(Math.max(DEFAULT_COLS, maxC), 1, MAX_COLS)
    const tab: SheetTab = {
      id: newId('s'),
      name: name.slice(0, 100) || 'Sheet',
      rows: Array.from({ length: nRows }, () => newId('r')),
      cols: Array.from({ length: nCols }, () => newId('c')),
      rowProps: {},
      colProps: {},
      cells: {},
      frozen: { rows: 0, cols: 0 },
      merges: [],
      filterViews: [],
      validations: [],
      conditional: [],
      protected: [],
      charts: [],
      pivots: [],
    }
    const key = (r: number, c: number) => tab.rows[r] + ':' + tab.cols[c]

    // Sheet properties and view.
    const tabColor = sheetColor(path(root, 'sheetPr', 'tabColor'), this.theme)
    if (tabColor) tab.color = tabColor
    const view = path(root, 'sheetViews', 'sheetView')
    if (view?.attrs.showGridLines === '0' || view?.attrs.showGridLines === 'false') tab.gridlines = false
    const pane = child(view, 'pane')
    if (pane) {
      const xs = numAttr(pane, 'xSplit') ?? 0,
        ys = numAttr(pane, 'ySplit') ?? 0
      if (pane.attrs.state === 'frozen' || pane.attrs.state === 'frozenSplit') {
        tab.frozen = { rows: clamp(Math.round(ys), 0, 1000), cols: clamp(Math.round(xs), 0, 100) }
        this.count('frozen')
      } else if (xs || ys) this.count('split')
    }
    if (view?.attrs.rightToLeft === '1')
      this.report.approximated('Right-to-left sheets', 1, 'Shown left to right.')

    // Columns and rows.
    const fmt = child(root, 'sheetFormatPr')
    const defaultHeight = numAttr(fmt, 'defaultRowHeight')
    for (const col of colEls) {
      const min = (numAttr(col, 'min') ?? 1) - 1,
        max = Math.min(nCols, numAttr(col, 'max') ?? min + 1) - 1
      if (max - min > 16_384) continue
      const width = numAttr(col, 'width')
      const hidden = isTrue(col.attrs.hidden)
      const level = numAttr(col, 'outlineLevel')
      const custom = col.attrs.customWidth === '1' || col.attrs.customWidth === 'true'
      if (col.attrs.style && col.attrs.style !== '0') this.count('axisStyles')
      for (let c = min; c <= max && c < nCols; c++) {
        const p: SheetTab['colProps'][string] = {}
        if (width !== undefined && (custom || !hidden))
          p.size = clamp(Math.round(width * 7 + 5), 0, 5000)
        if (hidden) p.hidden = true
        if (level) p.level = clamp(level, 0, 7)
        if (Object.keys(p).length) tab.colProps[tab.cols[c]] = p
      }
      if (width !== undefined) this.count('sizes')
      if (hidden) this.count('hiddenAxes')
      if (level) this.count('outline')
    }
    for (const { r, el: row } of rowInfo) {
      if (r >= nRows) continue
      const p: SheetTab['rowProps'][string] = {}
      const ht = numAttr(row, 'ht')
      if (
        ht !== undefined &&
        (row.attrs.customHeight === '1' || row.attrs.customHeight === 'true' || ht !== defaultHeight)
      ) {
        p.size = clamp(Math.round((ht * 4) / 3), 0, 5000)
        this.count('sizes')
      }
      if (row.attrs.hidden === '1' || row.attrs.hidden === 'true') {
        p.hidden = true
        this.count('hiddenAxes')
      }
      const level = numAttr(row, 'outlineLevel')
      if (level) {
        p.level = clamp(level, 0, 7)
        this.count('outline')
      }
      if (row.attrs.customFormat === '1') this.count('axisStyles')
      if (Object.keys(p).length) tab.rowProps[tab.rows[r]] = p
    }

    // Cells.
    const shared = new Map<string, { f: string; r: number; c: number }>()
    let beyond = 0
    for (const { r, c, el: cel } of raws) {
      if (r >= nRows || c >= nCols) {
        beyond++
        continue
      }
      budget.check()
      const t = cel.attrs.t ?? 'n'
      const fEl = child(cel, 'f')
      const vText = textOf(child(cel, 'v'))
      const style = cel.attrs.s ? this.styleFor(Number(cel.attrs.s)) : null
      let formula: string | undefined
      if (fEl) {
        const ft = fEl.attrs.t
        const text = textOf(fEl)
        if (ft === 'shared') {
          const si = fEl.attrs.si ?? ''
          if (text) shared.set(si, { f: text, r, c })
          const master = shared.get(si)
          if (master) {
            formula = text || shiftFormula(master.f, r - master.r, c - master.c)
            if (!text) this.count('shared')
          }
        } else if (ft === 'array') {
          formula = text
          this.count('arrays')
        } else if (ft === 'dataTable') this.count('dataTables')
        else formula = text
      }
      let v: string | undefined
      if (formula && /\[\d+\]/.test(formula)) {
        this.count('external')
        formula = undefined
      }
      if (formula) {
        v = '=' + formula
        this.count('formulas')
      } else if (t === 's') v = textInput(this.strings[Number(vText)] ?? '')
      else if (t === 'inlineStr') v = textInput(descendants(child(cel, 'is'), 't').map(textOf).join(''))
      else if (t === 'str') v = textInput(vText)
      else if (t === 'b') v = vText === '1' || vText === 'true' ? 'TRUE' : 'FALSE'
      else if (t === 'e') {
        v = vText
        this.count('errors')
      } else if (t === 'd') {
        const ms = Date.parse(vText)
        v = Number.isFinite(ms) ? String((ms - Date.UTC(1899, 11, 30)) / 86_400_000) : textInput(vText)
      } else if (vText !== '') {
        const n = Number(vText)
        if (Number.isFinite(n)) {
          let value = n
          const fmt = style ? this.styles.find((s) => s.id === style)?.format : undefined
          if (this.date1904 && fmt && /date|time/.test(fmt.type)) value += 1462
          v = String(value)
        } else v = textInput(vText)
      }
      if (v !== undefined && v !== '') this.count('values')
      if ((v === undefined || v === '') && !style) continue
      tab.cells[key(r, c)] = {
        ...(v !== undefined && v !== '' ? { v } : {}),
        ...(style ? { s: style } : {}),
      }
    }
    if (beyond) this.count('beyond', beyond)
    if (this.counts.richDeclared && !this.counts.rich) this.count('rich', this.counts.richDeclared)

    // Merges.
    for (const m of merges) {
      const p = parseRangeRef(m.attrs.ref ?? '')
      if (!p || p.r1 >= nRows || p.c1 >= nCols) continue
      tab.merges.push({
        id: newId('m'),
        r0: tab.rows[p.r0],
        c0: tab.cols[p.c0],
        r1: tab.rows[p.r1],
        c1: tab.cols[p.c1],
      })
      this.count('merges')
    }
    const range = (ref: string): RangeRef | null => {
      const p = parseRangeRef(ref)
      if (!p || p.r1 >= nRows || p.c1 >= nCols) return null
      return { r0: tab.rows[p.r0], c0: tab.cols[p.c0], r1: tab.rows[p.r1], c1: tab.cols[p.c1] }
    }

    // Filter.
    const af = child(root, 'autoFilter')
    const afRange = af && range(af.attrs.ref ?? '')
    if (afRange) {
      tab.filter = { range: afRange, criteria: {} }
      this.count('filters')
      if (kids(af, 'filterColumn').length) this.count('criteria')
    }

    // Data validation.
    for (const dv of kids(child(root, 'dataValidations'), 'dataValidation'))
      this.validation(dv, tab, range)
    // Conditional formatting.
    let priority = 0
    const cfs = kids(root, 'conditionalFormatting')
      .flatMap((cf) => kids(cf, 'cfRule').map((rule) => ({ sqref: cf.attrs.sqref ?? '', rule })))
      .sort(
        (a, b) =>
          (numAttr(a.rule, 'priority') ?? ++priority) - (numAttr(b.rule, 'priority') ?? priority),
      )
    for (const { sqref, rule } of cfs) this.conditional(rule, sqref, tab, range)
    if (child(root, 'sheetProtection')) this.count('protection')
    const ext = descendants(child(root, 'extLst'), 'x14:sparklineGroup').length
    if (ext) this.count('sparklines', ext)
    if (descendants(child(root, 'extLst'), 'x14:conditionalFormatting').length)
      this.count('conditionalUnsupported')
    if (descendants(child(root, 'extLst'), 'x14:dataValidation').length)
      this.count('validationUnsupported')

    // Print settings.
    const ps = child(root, 'pageSetup')
    const breaks = kids(child(root, 'rowBreaks'), 'brk')
    const fitToPage = path(root, 'sheetPr', 'pageSetUpPr')?.attrs.fitToPage === '1'
    if (ps || breaks.length || fitToPage) {
      const paper = numAttr(ps, 'paperSize') ?? 1
      const fw = numAttr(ps, 'fitToWidth') ?? 1,
        fh = numAttr(ps, 'fitToHeight') ?? 1
      const scale = numAttr(ps, 'scale')
      const print: PrintSetup = {
        repeatRows: 0,
        scale: fitToPage
          ? fw === 1 && fh === 0
            ? 'fit-width'
            : fw === 0 && fh === 1
              ? 'fit-height'
              : 'fit-page'
          : scale && scale !== 100
            ? clamp(scale, 10, 400)
            : 'actual',
        orientation: ps?.attrs.orientation === 'landscape' ? 'landscape' : 'portrait',
        size:
          paper === 5
            ? 'legal'
            : paper === 9
              ? 'a4'
              : paper === 11
                ? 'a5'
                : paper === 3
                  ? 'tabloid'
                  : 'letter',
        gridlines: child(root, 'printOptions')?.attrs.gridLines === '1',
        breaks: breaks
          .map((b) => numAttr(b, 'id'))
          .filter((n): n is number => n !== undefined && n > 0 && n < nRows)
          .map((n) => tab.rows[n]),
      }
      tab.print = print
      this.count('print')
    }
    return tab
  }

  validation(dv: XmlElement, tab: SheetTab, range: (ref: string) => RangeRef | null) {
    const type = dv.attrs.type ?? 'none'
    const op = dv.attrs.operator ?? 'between'
    const f1 = textOf(child(dv, 'formula1')),
      f2 = textOf(child(dv, 'formula2'))
    const ops: Record<string, Validation['rule']['op']> = {
      between: 'between',
      notBetween: 'notBetween',
      equal: 'eq',
      notEqual: 'ne',
      greaterThan: 'gt',
      greaterThanOrEqual: 'gte',
      lessThan: 'lt',
      lessThanOrEqual: 'lte',
    }
    let rule: Validation['rule'] | null = null
    if (type === 'list') {
      if (/^".*"$/.test(f1))
        rule = {
          type: 'list',
          values: f1
            .slice(1, -1)
            .split(',')
            .map((s) => s.trim())
            .slice(0, 1000),
        }
      else rule = { type: 'range', formula: '=' + f1.replace(/^=/, '') }
    } else if (type === 'whole' || type === 'decimal' || type === 'date' || type === 'textLength')
      rule = {
        type: type === 'date' ? 'date' : type === 'textLength' ? 'text' : 'number',
        op: ops[op] ?? 'between',
        values: [f1, f2].filter((x) => x !== '').map(unquote),
      }
    else if (type === 'custom') rule = { type: 'custom', formula: '=' + f1.replace(/^=/, '') }
    if (!rule) {
      if (type !== 'none') this.count('validationUnsupported')
      return
    }
    for (const ref of (dv.attrs.sqref ?? '').split(/\s+/).filter(Boolean)) {
      const r = range(ref)
      if (!r) continue
      tab.validations.push({
        id: newId('v'),
        range: r,
        rule,
        strict: (dv.attrs.errorStyle ?? 'stop') === 'stop' && dv.attrs.showErrorMessage !== '0',
        ...(type === 'list' ? { dropdown: dv.attrs.showDropDown !== '1' } : {}),
        ...(dv.attrs.prompt || dv.attrs.error
          ? { message: (dv.attrs.prompt || dv.attrs.error || '').slice(0, 1000) }
          : {}),
      })
      this.count('validations')
    }
  }

  conditional(rule: XmlElement, sqref: string, tab: SheetTab, range: (ref: string) => RangeRef | null) {
    const type = rule.attrs.type ?? ''
    const formulas = kids(rule, 'formula').map(textOf)
    const style = this.dxfStyle(numAttr(rule, 'dxfId'))
    let r: ConditionalRule['rule'] | null = null
    let scale: string[] | undefined
    let approx = false
    const ops: Record<string, ConditionalRule['rule']['type']> = {
      greaterThan: 'gt',
      greaterThanOrEqual: 'gte',
      lessThan: 'lt',
      lessThanOrEqual: 'lte',
      equal: 'eq',
      notEqual: 'ne',
      between: 'between',
      notBetween: 'between',
      containsText: 'contains',
      beginsWith: 'startsWith',
      endsWith: 'endsWith',
    }
    switch (type) {
      case 'cellIs': {
        const t = ops[rule.attrs.operator ?? ''] ?? 'eq'
        if (rule.attrs.operator === 'notBetween') approx = true
        r = { type: t, values: formulas.slice(0, 2).map(unquote) }
        break
      }
      case 'containsText':
      case 'beginsWith':
      case 'endsWith':
        r = { type: ops[type], values: [rule.attrs.text ?? ''] }
        break
      case 'notContainsText':
        r = { type: 'formula', values: ['=' + (formulas[0] ?? '')] }
        break
      case 'containsBlanks':
        r = { type: 'empty', values: [] }
        break
      case 'notContainsBlanks':
        r = { type: 'notEmpty', values: [] }
        break
      case 'duplicateValues':
        r = { type: 'duplicate', values: [] }
        break
      case 'uniqueValues':
        r = { type: 'unique', values: [] }
        break
      case 'expression':
        r = { type: 'formula', values: ['=' + (formulas[0] ?? '')] }
        break
      case 'colorScale': {
        const cs = child(rule, 'colorScale')
        scale = kids(cs, 'color')
          .map((c) => sheetColor(c, this.theme))
          .filter((c): c is string => !!c)
          .slice(0, 3)
        r = {
          type: 'scale',
          values: kids(cs, 'cfvo')
            .map((v) => v.attrs.type + (v.attrs.val ? ':' + v.attrs.val : ''))
            .slice(0, 3),
        }
        break
      }
    }
    if (!r) {
      this.count('conditionalUnsupported')
      return
    }
    for (const ref of sqref.split(/\s+/).filter(Boolean)) {
      const rr = range(ref)
      if (!rr) continue
      tab.conditional.push({
        id: newId('cf'),
        range: rr,
        rule: r,
        style,
        ...(scale && scale.length >= 2 ? { scale } : {}),
        ...(isTrue(rule.attrs.stopIfTrue) ? { stop: true } : {}),
      })
      this.count(approx ? 'conditionalApprox' : 'conditional')
    }
  }

  async readSheetParts(tab: SheetTab, part: string, root: XmlElement, tabs: Map<string, SheetTab>) {
    const rels = await this.pkg.rels(part)
    const cellAt = (r: number, c: number) => {
      if (r >= tab.rows.length || c >= tab.cols.length) return null
      const k = tab.rows[r] + ':' + tab.cols[c]
      return (tab.cells[k] ??= {})
    }
    // Hyperlinks.
    for (const h of kids(child(root, 'hyperlinks'), 'hyperlink')) {
      const p = parseRangeRef(h.attrs.ref ?? '')
      if (!p) continue
      const rel = rels.get(h.attrs['r:id'] ?? '')
      let href = rel?.external
        ? rel.target + (h.attrs.location ? '#' + h.attrs.location : '')
        : h.attrs.location
          ? '#' + h.attrs.location
          : undefined
      if (href && !isSafeLink(href)) {
        this.count('unsafeLinks')
        href = undefined
      }
      if (!href) continue
      const cell = cellAt(p.r0, p.c0)
      if (cell) {
        cell.link = href.slice(0, 2000)
        this.count('links')
      }
    }
    for (const rel of rels.values()) {
      const kind = relKind(rel.type)
      if (rel.external) continue
      if (kind === 'comments') {
        const c = await this.pkg.xml(rel.target)
        for (const cm of kids(child(c, 'commentList'), 'comment')) {
          const p = parseA1(cm.attrs.ref ?? '')
          const cell = p && cellAt(p.r, p.c)
          if (!cell) continue
          const text = kids(child(cm, 'text'), 'r').length
            ? kids(child(cm, 'text'), 'r')
                .map((r) => textOf(child(r, 't')))
                .join('')
            : textOf(child(child(cm, 'text'), 't'))
          cell.note = text.trim().slice(0, 5000)
          this.count('notes')
        }
      } else if (kind === 'threadedComment') {
        const c = await this.pkg.xml(rel.target)
        this.count('threaded', kids(c, 'threadedComment').length)
      } else if (kind === 'pivotTable') this.count('pivots')
      else if (kind === 'table') this.count('tables')
      else if (kind === 'drawing') await this.readDrawing(tab, rel.target, tabs)
    }
    // Defined cell-less note/link entries are fine; drop empty placeholders.
    for (const [k, v] of Object.entries(tab.cells)) if (!Object.keys(v).length) delete tab.cells[k]
  }

  async readDrawing(tab: SheetTab, part: string, tabs: Map<string, SheetTab>) {
    const root = await this.pkg.xml(part)
    if (!root) return
    const rels = await this.pkg.rels(part)
    for (const anchor of kids(root)) {
      if (!/Anchor$/.test(anchor.name)) continue
      const from = child(anchor, 'xdr:from')
      const col = Number(textOf(child(from, 'xdr:col')) || 0)
      const row = Number(textOf(child(from, 'xdr:row')) || 0)
      const dx = Number(textOf(child(from, 'xdr:colOff')) || 0) / EMU_PER_PX,
        dy = Number(textOf(child(from, 'xdr:rowOff')) || 0) / EMU_PER_PX
      const ext = child(anchor, 'xdr:ext')
      let w = (numAttr(ext, 'cx') ?? 0) / EMU_PER_PX,
        h = (numAttr(ext, 'cy') ?? 0) / EMU_PER_PX
      const to = child(anchor, 'xdr:to')
      if (to && (!w || !h)) {
        const c1 = Number(textOf(child(to, 'xdr:col')) || 0),
          r1 = Number(textOf(child(to, 'xdr:row')) || 0)
        const colW = (c: number) => tab.colProps[tab.cols[c]]?.size ?? 64
        const rowH = (r: number) => tab.rowProps[tab.rows[r]]?.size ?? 20
        w = 0
        for (let c = col; c < c1 && c < tab.cols.length; c++) w += colW(c)
        w += Number(textOf(child(to, 'xdr:colOff')) || 0) / EMU_PER_PX - dx
        h = 0
        for (let r = row; r < r1 && r < tab.rows.length; r++) h += rowH(r)
        h += Number(textOf(child(to, 'xdr:rowOff')) || 0) / EMU_PER_PX - dy
      }
      for (const k of kids(anchor)) {
        if (k.name === 'xdr:pic') this.count('images')
        else if (k.name === 'xdr:sp' || k.name === 'xdr:cxnSp' || k.name === 'xdr:grpSp')
          this.count('shapes')
        else if (k.name === 'xdr:graphicFrame') {
          const chartRef = descendants(k, 'c:chart')[0]
          const rel = chartRef && rels.get(chartRef.attrs['r:id'] ?? '')
          if (!rel || rel.external) {
            this.count('shapes')
            continue
          }
          const chartRoot = await this.pkg.xml(rel.target)
          const model = chartRoot && readChart(chartRoot, this.theme)
          if (!model) {
            this.count('chartsUnsupported')
            continue
          }
          const spec = this.chartSpec(model, tab, tabs, {
            row: clamp(row, 0, tab.rows.length - 1),
            col: clamp(col, 0, tab.cols.length - 1),
            dx,
            dy,
            w: clamp(w || 480, 40, 5000),
            h: clamp(h || 300, 40, 5000),
          })
          if (spec) {
            spec.tab.charts.push(spec.spec)
            this.count('charts')
            if (model.approximated)
              this.report.approximated(
                'Chart types',
                1,
                model.approximated + ' shown as ' + model.type + '.',
              )
          } else this.count('chartsUnsupported')
        }
      }
    }
  }

  chartSpec(
    m: ChartModel,
    host: SheetTab,
    tabs: Map<string, SheetTab>,
    pos: { row: number; col: number; dx: number; dy: number; w: number; h: number },
  ): { tab: SheetTab; spec: ChartSpec } | null {
    const refs = m.series.flatMap((s) => [s.nameRef, s.catRef, s.valRef]).filter((r): r is string => !!r)
    if (!refs.length) return null
    const parsed = refs.map((r) => parseRangeRef(r))
    if (parsed.some((p) => !p)) return null
    const sheets = new Set(parsed.map((p) => (p!.sheet ?? host.name).toLowerCase()))
    if (sheets.size !== 1) return null
    const tab = tabs.get([...sheets][0])
    if (!tab) return null
    const r0 = Math.min(...parsed.map((p) => p!.r0)),
      r1 = Math.max(...parsed.map((p) => p!.r1)),
      c0 = Math.min(...parsed.map((p) => p!.c0)),
      c1 = Math.max(...parsed.map((p) => p!.c1))
    if (r1 >= tab.rows.length || c1 >= tab.cols.length) return null
    const firstVal = parseRangeRef(m.series[0].valRef ?? '')
    const series =
      firstVal && firstVal.c0 === firstVal.c1 && firstVal.r1 > firstVal.r0
        ? 'columns'
        : firstVal && firstVal.r0 === firstVal.r1 && firstVal.c1 > firstVal.c0
          ? 'rows'
          : 'columns'
    if (tab !== host)
      this.report.approximated(
        'Charts on another sheet’s data',
        1,
        'Placed on the sheet that holds their data.',
      )
    const p =
      tab === host ? pos : { ...pos, row: 0, col: Math.min(tab.cols.length - 1, c1 + 2), dx: 0, dy: 0 }
    return {
      tab,
      spec: {
        id: newId('ch'),
        type: m.type,
        source: {
          range: { r0: tab.rows[r0], c0: tab.cols[c0], r1: tab.rows[r1], c1: tab.cols[c1] },
          headers: m.series.some((s) => !!s.nameRef),
          series,
        },
        title: m.title.slice(0, 500),
        colors: m.series
          .map((s) => s.color)
          .filter((c): c is string => !!c)
          .slice(0, 50),
        legend: m.legend,
        ...(m.axisTitles ? { axisTitles: m.axisTitles } : {}),
        ...(m.stacked ? { stacked: true } : {}),
        position: {
          row: tab.rows[p.row],
          col: tab.cols[p.col],
          dx: Math.round(p.dx),
          dy: Math.round(p.dy),
          w: Math.round(p.w),
          h: Math.round(p.h),
        },
      },
    }
  }

  definedName(d: XmlElement, names: NamedRange[], tabs: Map<string, SheetTab>, byIndex: SheetTab[]) {
    const name = d.attrs.name ?? ''
    const value = textOf(d).trim()
    const local = numAttr(d, 'localSheetId')
    if (name.startsWith('_xlnm.')) {
      const tab = local !== undefined ? byIndex[local] : undefined
      if (!tab) return
      if (name === '_xlnm.Print_Area') {
        const p = parseRangeRef(value.split(',')[0])
        if (p && p.r1 < tab.rows.length && p.c1 < tab.cols.length) {
          tab.print ??= {
            repeatRows: 0,
            scale: 'actual',
            orientation: 'portrait',
            size: 'letter',
            gridlines: false,
            breaks: [],
          }
          tab.print.range = {
            r0: tab.rows[p.r0],
            c0: tab.cols[p.c0],
            r1: tab.rows[p.r1],
            c1: tab.cols[p.c1],
          }
        }
      } else if (name === '_xlnm.Print_Titles') {
        const m = /\$?(\d+):\$?(\d+)/.exec(value)
        if (m && tab.print) tab.print.repeatRows = clamp(Number(m[2]), 0, 100)
        else if (m)
          tab.print = {
            repeatRows: clamp(Number(m[2]), 0, 100),
            scale: 'actual',
            orientation: 'portrait',
            size: 'letter',
            gridlines: false,
            breaks: [],
          }
      }
      return
    }
    const p = value.includes(',') ? null : parseRangeRef(value)
    const tab = p ? tabs.get((p.sheet ?? '').toLowerCase()) : undefined
    if (
      !p ||
      !tab ||
      !/^[A-Za-z_][A-Za-z0-9_.]{0,254}$/.test(name) ||
      p.r1 >= tab.rows.length ||
      p.c1 >= tab.cols.length
    ) {
      this.count('namedFormulas')
      return
    }
    if (names.some((n) => n.name.toLowerCase() === name.toLowerCase())) {
      this.count('namedFormulas')
      return
    }
    if (local !== undefined) this.count('scopedNames')
    names.push({
      id: newId('n'),
      name,
      tab: tab.id,
      range: { r0: tab.rows[p.r0], c0: tab.cols[p.c0], r1: tab.rows[p.r1], c1: tab.cols[p.c1] },
    })
    this.count('names')
  }
}

function unquote(f: string) {
  if (/^".*"$/.test(f)) return f.slice(1, -1).replace(/""/g, '"')
  if (Number.isFinite(Number(f))) return f
  return '=' + f
}

/** Convert an opened XLSX package to a native spreadsheet. */
export async function readXlsx(pkg: OpcPackage): Promise<{ file: SheetFile; report: ConversionReport }> {
  return new XlsxReader(pkg).read()
}

/* ───────────────────────── Export ───────────────────────── */

const X_NS = { xmlns: NS_URI.x, 'xmlns:r': NS_URI.r }
const SML = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'

class StyleTable {
  fonts = ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>']
  fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  ]
  borders = ['<border><left/><right/><bottom/><top/><diagonal/></border>']
  numFmts = new Map<string, number>()
  xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
  dxfs: string[] = []
  byStyle = new Map<string, number>()
  private index(list: string[], xml: string) {
    const i = list.indexOf(xml)
    if (i >= 0) return i
    list.push(xml)
    return list.length - 1
  }
  fmtId(f: NumberFormat): number {
    const code = formatCode(f)
    for (const [id, c] of Object.entries(BUILTIN_FORMATS)) if (c === code) return Number(id)
    let id = this.numFmts.get(code)
    if (id === undefined) {
      id = 164 + this.numFmts.size
      this.numFmts.set(code, id)
    }
    return id
  }
  add(s: CellStyle): number {
    const font = el(
      'font',
      null,
      s.bold ? el('b') : '',
      s.italic ? el('i') : '',
      s.strike ? el('strike') : '',
      s.underline ? el('u') : '',
      el('sz', { val: s.size ?? 11 }),
      s.color ? el('color', { rgb: 'FF' + ooxmlColor(s.color) }) : '',
      el('name', { val: s.font ?? 'Calibri' }),
      s.font ? '' : el('family', { val: 2 }),
    )
    const fontId = this.index(this.fonts, font)
    const fillId = s.fill
      ? this.index(
          this.fills,
          el(
            'fill',
            null,
            el(
              'patternFill',
              { patternType: 'solid' },
              el('fgColor', { rgb: 'FF' + ooxmlColor(s.fill) }),
              el('bgColor', { indexed: 64 }),
            ),
          ),
        )
      : 0
    const side = (name: string, b: { style: string; color: string } | undefined) =>
      b ? el(name, { style: b.style }, el('color', { rgb: 'FF' + ooxmlColor(b.color) })) : el(name)
    const borderId = s.borders
      ? this.index(
          this.borders,
          el(
            'border',
            null,
            side('left', s.borders.left),
            side('right', s.borders.right),
            side('top', s.borders.top),
            side('bottom', s.borders.bottom),
            el('diagonal'),
          ),
        )
      : 0
    const numFmtId = s.format ? this.fmtId(s.format) : 0
    const align =
      s.align || s.valign || s.wrap === 'wrap' || s.indent || s.rotation
        ? el('alignment', {
            horizontal: s.align,
            vertical: s.valign === 'middle' ? 'center' : s.valign,
            wrapText: s.wrap === 'wrap' ? 1 : undefined,
            indent: s.indent || undefined,
            textRotation: s.rotation
              ? s.rotation > 0
                ? Math.round(s.rotation)
                : 90 - Math.round(s.rotation)
              : undefined,
          })
        : ''
    const xf = el(
      'xf',
      {
        numFmtId,
        fontId,
        fillId,
        borderId,
        xfId: 0,
        applyNumberFormat: numFmtId ? 1 : undefined,
        applyFont: fontId ? 1 : undefined,
        applyFill: fillId ? 1 : undefined,
        applyBorder: borderId ? 1 : undefined,
        applyAlignment: align ? 1 : undefined,
      },
      align,
    )
    const i = this.index(this.xfs, xf)
    this.byStyle.set(s.id, i)
    return i
  }
  dxf(style: ConditionalRule['style']): number {
    this.dxfs.push(
      el(
        'dxf',
        null,
        style.bold || style.italic || style.strike || style.color
          ? el(
              'font',
              null,
              style.bold ? el('b') : '',
              style.italic ? el('i') : '',
              style.strike ? el('strike') : '',
              style.color ? el('color', { rgb: 'FF' + ooxmlColor(style.color) }) : '',
            )
          : '',
        style.fill
          ? el(
              'fill',
              null,
              el('patternFill', null, el('bgColor', { rgb: 'FF' + ooxmlColor(style.fill) })),
            )
          : '',
      ),
    )
    return this.dxfs.length - 1
  }
  xml() {
    return xmlDoc(
      el(
        'styleSheet',
        { xmlns: NS_URI.x },
        this.numFmts.size
          ? el(
              'numFmts',
              { count: this.numFmts.size },
              [...this.numFmts].map(([code, id]) => el('numFmt', { numFmtId: id, formatCode: code })),
            )
          : '',
        el('fonts', { count: this.fonts.length }, this.fonts),
        el('fills', { count: this.fills.length }, this.fills),
        el('borders', { count: this.borders.length }, this.borders),
        el('cellStyleXfs', { count: 1 }, el('xf', { numFmtId: 0, fontId: 0, fillId: 0, borderId: 0 })),
        el('cellXfs', { count: this.xfs.length }, this.xfs),
        el('cellStyles', { count: 1 }, el('cellStyle', { name: 'Normal', xfId: 0, builtinId: 0 })),
        el('dxfs', { count: this.dxfs.length }, this.dxfs),
      ),
    )
  }
}

/** How a raw native input is written to a cell. */
export function cellValue(raw: string): {
  f?: string
  t?: 's' | 'b' | 'e' | 'n'
  v?: string
  s?: string
} {
  if (raw.startsWith('=') && raw.length > 1) return { f: raw.slice(1) }
  if (raw.startsWith("'")) return { t: 's', s: raw.slice(1) }
  const t = raw.trim()
  if (
    /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t) &&
    !/^[+-]?0\d/.test(t) &&
    Number.isFinite(Number(t))
  )
    return { t: 'n', v: String(Number(t)) }
  if (/^(true|false)$/i.test(t)) return { t: 'b', v: /^true$/i.test(t) ? '1' : '0' }
  if (ERRORS.test(t)) return { t: 'e', v: t }
  return { t: 's', s: raw }
}

const CF_OPS: Partial<Record<ConditionalRule['rule']['type'], string>> = {
  gt: 'greaterThan',
  gte: 'greaterThanOrEqual',
  lt: 'lessThan',
  lte: 'lessThanOrEqual',
  eq: 'equal',
  ne: 'notEqual',
  between: 'between',
}
const DV_OPS: Record<string, string> = {
  between: 'between',
  notBetween: 'notBetween',
  eq: 'equal',
  ne: 'notEqual',
  gt: 'greaterThan',
  gte: 'greaterThanOrEqual',
  lt: 'lessThan',
  lte: 'lessThanOrEqual',
}
/** A native condition value as an Excel formula operand. */
function operand(v: string) {
  if (v.startsWith('=')) return v.slice(1)
  if (v.trim() !== '' && Number.isFinite(Number(v))) return v.trim()
  return '"' + v.replace(/"/g, '""') + '"'
}

/** Convert a native spreadsheet to XLSX parts. */
export function writeXlsx(file: SheetFile, title = ''): { files: ZipInput[]; report: ConversionReport } {
  const report = new ReportBuilder()
  // Cached results let viewers that do not recalculate show values; Excel recalculates on open.
  let engine: SheetEngine | null = null
  try {
    engine = createEngine(file)
  } catch {
    engine = null
  }
  const computed = (tab: string, r: number, c: number): Scalar => {
    try {
      return engine ? engine.valueAt(tab, r, c) : null
    } catch {
      return null
    }
  }
  const styles = new StyleTable()
  for (const s of file.styles) styles.add(s)
  const strings: string[] = []
  const stringIndex = new Map<string, number>()
  const sst = (s: string) => {
    let i = stringIndex.get(s)
    if (i === undefined) {
      i = strings.length
      strings.push(s)
      stringIndex.set(s, i)
    }
    return i
  }
  const files: ZipInput[] = []
  const overrides: Record<string, string> = {
    'xl/workbook.xml': SML + 'sheet.main+xml',
    'xl/styles.xml': SML + 'styles+xml',
    'xl/sharedStrings.xml': SML + 'sharedStrings+xml',
    'docProps/core.xml': CORE_TYPE,
  }
  const defaults: Record<string, string> = {}
  const wbRels: { id: string; type: string; target: string }[] = []
  const counts: Record<string, number> = {}
  const count = (k: string, n = 1) => (counts[k] = (counts[k] ?? 0) + n)
  let chartNo = 0,
    drawingNo = 0,
    commentNo = 0
  const definedNames: string[] = []
  const tabIndex = new Map(file.tabs.map((t, i) => [t.id, i]))

  file.tabs.forEach((tab, ti) => {
    const n = ti + 1
    const part = 'xl/worksheets/sheet' + n + '.xml'
    const rels: { id: string; type: string; target: string; external?: boolean }[] = []
    const rel = (type: string, target: string, external = false) => {
      const id = 'rId' + (rels.length + 1)
      rels.push({ id, type, target, external })
      return id
    }
    const rowAt = new Map(tab.rows.map((id, i) => [id, i]))
    const colAt = new Map(tab.cols.map((id, i) => [id, i]))
    const ref = (r: RangeRef) => {
      const r0 = rowAt.get(r.r0),
        c0 = colAt.get(r.c0),
        r1 = rowAt.get(r.r1),
        c1 = colAt.get(r.c1)
      if (r0 === undefined || c0 === undefined || r1 === undefined || c1 === undefined) return null
      const [a, b] = [Math.min(r0, r1), Math.max(r0, r1)],
        [c, d] = [Math.min(c0, c1), Math.max(c0, c1)]
      return { r0: a, c0: c, r1: b, c1: d, ref: a1(a, c) + (a === b && c === d ? '' : ':' + a1(b, d)) }
    }
    // Cells by row.
    const byRow = new Map<number, { c: number; xml: string }[]>()
    const notes: { ref: string; text: string; r: number; c: number }[] = []
    const links: string[] = []
    let maxR = 0,
      maxC = 0
    for (const [k, cell] of Object.entries(tab.cells)) {
      const [rid, cid] = k.split(':')
      const r = rowAt.get(rid),
        c = colAt.get(cid)
      if (r === undefined || c === undefined) {
        count('orphans')
        continue
      }
      maxR = Math.max(maxR, r)
      maxC = Math.max(maxC, c)
      const at = a1(r, c)
      const xf = cell.s ? styles.byStyle.get(cell.s) : undefined
      const raw = cell.v ?? ''
      let xml = ''
      if (raw !== '') {
        const v = cellValue(raw)
        if (v.f !== undefined) {
          count('formulas')
          const cached = scalarXml(computed(tab.id, r, c))
          xml = el(
            'c',
            { r: at, s: xf, t: cached?.t },
            el('f', null, esc(v.f)),
            cached ? el('v', null, esc(cached.v)) : '',
          )
        } else if (v.t === 's')
          xml = el('c', { r: at, s: xf, t: 's' }, el('v', null, String(sst(v.s ?? ''))))
        else
          xml = el(
            'c',
            { r: at, s: xf, t: v.t === 'n' ? undefined : v.t },
            el('v', null, esc(v.v ?? '')),
          )
        count('values')
      } else if (xf !== undefined) xml = el('c', { r: at, s: xf })
      if (xml) {
        const list = byRow.get(r) ?? []
        list.push({ c, xml })
        byRow.set(r, list)
      }
      if (cell.note) notes.push({ ref: at, text: cell.note, r, c })
      if (cell.link) {
        if (!isSafeLink(cell.link)) count('unsafeLinks')
        else if (cell.link.startsWith('#'))
          links.push(el('hyperlink', { ref: at, location: cell.link.slice(1) }))
        else links.push(el('hyperlink', { ref: at, 'r:id': rel(REL_TYPE.hyperlink, cell.link, true) }))
        if (isSafeLink(cell.link)) count('links')
      }
    }
    // Pivot tables are exported as their current values (cells that hold no content of their own).
    for (const pv of tab.pivots) {
      const result = (() => {
        try {
          return engine?.pivot(tab.id, pv.id)
        } catch {
          return undefined
        }
      })()
      const r0 = rowAt.get(pv.target.row),
        c0 = colAt.get(pv.target.col)
      if (!result?.cells?.length || r0 === undefined || c0 === undefined) continue
      result.cells.forEach((row, dr) =>
        row.forEach((value, dc) => {
          const r = r0 + dr,
            c = c0 + dc
          if (
            r >= tab.rows.length ||
            c >= tab.cols.length ||
            tab.cells[tab.rows[r] + ':' + tab.cols[c]]?.v
          )
            return
          const sv = scalarXml(value)
          if (!sv) return
          const list = byRow.get(r) ?? []
          if (list.some((x) => x.c === c)) return
          list.push({
            c,
            xml: el(
              'c',
              { r: a1(r, c), t: sv.t === 'str' ? 's' : sv.t },
              el('v', null, esc(sv.t === 'str' ? String(sst(sv.v)) : sv.v)),
            ),
          })
          byRow.set(r, list)
          maxR = Math.max(maxR, r)
          maxC = Math.max(maxC, c)
        }),
      )
      count('pivotValues')
    }
    const rowNums = new Set<number>([...byRow.keys()])
    for (const [rid, p] of Object.entries(tab.rowProps)) {
      const r = rowAt.get(rid)
      if (r !== undefined && (p.size !== undefined || p.hidden || p.level)) rowNums.add(r)
    }
    const sheetData = [...rowNums]
      .sort((a, b) => a - b)
      .map((r) => {
        const p = tab.rowProps[tab.rows[r]] ?? {}
        const cells = (byRow.get(r) ?? []).sort((a, b) => a.c - b.c).map((x) => x.xml)
        return el(
          'row',
          {
            r: r + 1,
            ht: p.size !== undefined ? Math.round(p.size * 0.75 * 100) / 100 : undefined,
            customHeight: p.size !== undefined ? 1 : undefined,
            hidden: p.hidden ? 1 : undefined,
            outlineLevel: p.level || undefined,
          },
          cells,
        )
      })
    const cols: string[] = []
    tab.cols.forEach((cid, c) => {
      const p = tab.colProps[cid]
      if (!p || (p.size === undefined && !p.hidden && !p.level)) return
      const width =
        p.size !== undefined ? Math.max(0, Math.round(((p.size - 5) / 7) * 256) / 256) : undefined
      cols.push(
        el('col', {
          min: c + 1,
          max: c + 1,
          width: width ?? 13.57,
          customWidth: 1,
          hidden: p.hidden ? 1 : undefined,
          outlineLevel: p.level || undefined,
        }),
      )
      if (p.hidden) count('hiddenAxes')
    })
    const frozen = tab.frozen.rows || tab.frozen.cols
    if (frozen) count('frozen')
    const pane = frozen
      ? el('pane', {
          xSplit: tab.frozen.cols || undefined,
          ySplit: tab.frozen.rows || undefined,
          topLeftCell: a1(tab.frozen.rows, tab.frozen.cols),
          activePane:
            tab.frozen.rows && tab.frozen.cols
              ? 'bottomRight'
              : tab.frozen.rows
                ? 'bottomLeft'
                : 'topRight',
          state: 'frozen',
        })
      : ''
    const merges = tab.merges.map((m) => ref(m)).filter((m): m is NonNullable<typeof m> => !!m)
    count('merges', merges.length)
    const filterRef = tab.filter ? ref(tab.filter.range) : null
    if (tab.filter) {
      count('filters')
      if (Object.keys(tab.filter.criteria).length || tab.filter.sort?.length) count('criteria')
    }
    if (tab.filterViews.length) count('filterViews', tab.filterViews.length)
    if (tab.protected.length) count('protected', tab.protected.length)
    if (tab.pivots.length) count('pivots', tab.pivots.length)
    // Conditional formatting.
    let priority = 1
    const cf = tab.conditional
      .map((rule) => {
        const rr = ref(rule.range)
        if (!rr) return ''
        const top = a1(rr.r0, rr.c0)
        const t = rule.rule.type
        const vals = rule.rule.values
        let x = ''
        if (CF_OPS[t]) {
          const dxf = styles.dxf(rule.style)
          x = el(
            'cfRule',
            {
              type: 'cellIs',
              dxfId: dxf,
              priority: priority++,
              operator: CF_OPS[t],
              stopIfTrue: rule.stop ? 1 : undefined,
            },
            vals.slice(0, t === 'between' ? 2 : 1).map((v) => el('formula', null, esc(operand(v)))),
          )
        } else if (t === 'contains' || t === 'startsWith' || t === 'endsWith') {
          const dxf = styles.dxf(rule.style)
          const text = vals[0] ?? ''
          const q = '"' + text.replace(/"/g, '""') + '"'
          const formula =
            t === 'contains'
              ? 'NOT(ISERROR(SEARCH(' + q + ',' + top + ')))'
              : t === 'startsWith'
                ? 'LEFT(' + top + ',LEN(' + q + '))=' + q
                : 'RIGHT(' + top + ',LEN(' + q + '))=' + q
          x = el(
            'cfRule',
            {
              type: t === 'contains' ? 'containsText' : t === 'startsWith' ? 'beginsWith' : 'endsWith',
              dxfId: dxf,
              priority: priority++,
              operator:
                t === 'contains' ? 'containsText' : t === 'startsWith' ? 'beginsWith' : 'endsWith',
              text,
            },
            el('formula', null, esc(formula)),
          )
        } else if (t === 'empty' || t === 'notEmpty') {
          const dxf = styles.dxf(rule.style)
          x = el(
            'cfRule',
            {
              type: t === 'empty' ? 'containsBlanks' : 'notContainsBlanks',
              dxfId: dxf,
              priority: priority++,
            },
            el(
              'formula',
              null,
              esc(t === 'empty' ? 'LEN(TRIM(' + top + '))=0' : 'LEN(TRIM(' + top + '))>0'),
            ),
          )
        } else if (t === 'duplicate' || t === 'unique') {
          const dxf = styles.dxf(rule.style)
          x = el('cfRule', {
            type: t === 'duplicate' ? 'duplicateValues' : 'uniqueValues',
            dxfId: dxf,
            priority: priority++,
          })
        } else if (t === 'formula') {
          const dxf = styles.dxf(rule.style)
          x = el(
            'cfRule',
            { type: 'expression', dxfId: dxf, priority: priority++ },
            el('formula', null, esc((vals[0] ?? '').replace(/^=/, ''))),
          )
        } else if (t === 'scale') {
          const colors = rule.scale ?? []
          if (colors.length < 2) return ''
          const cfvo = colors.map((_, i) => {
            const [type, val] = (
              vals[i] ?? (i === 0 ? 'min' : i === colors.length - 1 ? 'max' : 'percentile:50')
            ).split(':')
            return el('cfvo', { type, val })
          })
          x = el(
            'cfRule',
            { type: 'colorScale', priority: priority++ },
            el(
              'colorScale',
              null,
              cfvo,
              colors.map((c) => el('color', { rgb: 'FF' + ooxmlColor(c) })),
            ),
          )
        }
        if (!x) return ''
        count('conditional')
        return el('conditionalFormatting', { sqref: rr.ref }, x)
      })
      .join('')
    // Validation.
    const dvs = tab.validations
      .map((v) => {
        const rr = ref(v.range)
        if (!rr) return ''
        const rule = v.rule
        let attrs: Record<string, string | number | undefined> = {}
        let f1 = '',
          f2 = ''
        if (rule.type === 'list') {
          const list = (rule.values ?? []).join(',')
          if (list.length > 255) {
            count('validationApprox')
          }
          attrs = { type: 'list' }
          f1 = '"' + list.slice(0, 255).replace(/"/g, '""') + '"'
        } else if (rule.type === 'range') {
          attrs = { type: 'list' }
          f1 = (rule.formula ?? '').replace(/^=/, '')
        } else if (rule.type === 'checkbox') {
          attrs = { type: 'list' }
          f1 = '"TRUE,FALSE"'
          count('validationApprox')
        } else if (rule.type === 'custom') {
          attrs = { type: 'custom' }
          f1 = (rule.formula ?? '').replace(/^=/, '')
        } else {
          const op = rule.op && DV_OPS[rule.op]
          if (!op) {
            count('validationApprox')
            return ''
          }
          attrs = {
            type: rule.type === 'date' ? 'date' : rule.type === 'text' ? 'textLength' : 'decimal',
            operator: op,
          }
          f1 = operand(rule.values?.[0] ?? '0')
          f2 = rule.values?.[1] !== undefined ? operand(rule.values[1]) : ''
        }
        count('validations')
        return el(
          'dataValidation',
          {
            ...attrs,
            allowBlank: 1,
            showDropDown: attrs.type === 'list' && v.dropdown === false ? 1 : undefined,
            showErrorMessage: 1,
            showInputMessage: v.message ? 1 : undefined,
            errorStyle: v.strict ? undefined : 'warning',
            prompt: v.message,
            sqref: rr.ref,
          },
          el('formula1', null, esc(f1)),
          f2 ? el('formula2', null, esc(f2)) : '',
        )
      })
      .filter(Boolean)
    // Print.
    const print = tab.print
    if (print) {
      count('print')
      if (print.range) {
        const rr = ref(print.range)
        if (rr)
          definedNames.push(
            el(
              'definedName',
              { name: '_xlnm.Print_Area', localSheetId: ti },
              esc(quoteSheet(tab.name) + '!' + absRange(rr.r0, rr.c0, rr.r1, rr.c1)),
            ),
          )
      }
      if (print.repeatRows > 0)
        definedNames.push(
          el(
            'definedName',
            { name: '_xlnm.Print_Titles', localSheetId: ti },
            esc(quoteSheet(tab.name) + '!$1:$' + print.repeatRows),
          ),
        )
    }
    if (filterRef)
      definedNames.push(
        el(
          'definedName',
          { name: '_xlnm._FilterDatabase', localSheetId: ti, hidden: 1 },
          esc(
            quoteSheet(tab.name) +
              '!' +
              absRange(filterRef.r0, filterRef.c0, filterRef.r1, filterRef.c1),
          ),
        ),
      )
    const fit = print && typeof print.scale === 'string' && print.scale !== 'actual'
    const pageSetup = print
      ? el('pageSetup', {
          paperSize: { letter: 1, legal: 5, a4: 9, a5: 11, tabloid: 3 }[print.size],
          scale: typeof print.scale === 'number' ? Math.round(print.scale) : undefined,
          fitToWidth: fit ? (print.scale === 'fit-height' ? 0 : 1) : undefined,
          fitToHeight: fit ? (print.scale === 'fit-width' ? 0 : 1) : undefined,
          orientation: print.orientation,
        })
      : ''
    const breaks = (print?.breaks ?? [])
      .map((id) => rowAt.get(id))
      .filter((r): r is number => r !== undefined && r > 0)
    // Charts.
    let drawing = ''
    if (tab.charts.length) {
      drawingNo++
      const drawingPart = 'xl/drawings/drawing' + drawingNo + '.xml'
      const dRels: { id: string; type: string; target: string }[] = []
      const anchors = tab.charts.map((ch, i) => {
        chartNo++
        const chartPart = 'xl/charts/chart' + chartNo + '.xml'
        const rr = ref(ch.source.range)
        const model = rr ? chartModelFromTab(tab, ch, rr, (r, c) => computed(tab.id, r, c)) : null
        files.push({
          name: chartPart,
          data: chartPartXml(model ?? { type: ch.type, title: ch.title, legend: ch.legend, series: [] }),
        })
        overrides[chartPart] = CHART_CT
        const rid = 'rId' + (dRels.length + 1)
        dRels.push({ id: rid, type: REL_TYPE.chart, target: '../charts/chart' + chartNo + '.xml' })
        count('charts')
        const r = rowAt.get(ch.position.row) ?? 0,
          c = colAt.get(ch.position.col) ?? 0
        return el(
          'xdr:oneCellAnchor',
          null,
          el(
            'xdr:from',
            null,
            el('xdr:col', null, String(c)),
            el('xdr:colOff', null, String(Math.round(ch.position.dx * EMU_PER_PX))),
            el('xdr:row', null, String(r)),
            el('xdr:rowOff', null, String(Math.round(ch.position.dy * EMU_PER_PX))),
          ),
          el('xdr:ext', {
            cx: Math.round(ch.position.w * EMU_PER_PX),
            cy: Math.round(ch.position.h * EMU_PER_PX),
          }),
          el(
            'xdr:graphicFrame',
            { macro: '' },
            el(
              'xdr:nvGraphicFramePr',
              null,
              el('xdr:cNvPr', { id: i + 2, name: ch.title || 'Chart ' + (i + 1) }),
              el('xdr:cNvGraphicFramePr'),
            ),
            el('xdr:xfrm', null, el('a:off', { x: 0, y: 0 }), el('a:ext', { cx: 0, cy: 0 })),
            el(
              'a:graphic',
              null,
              el(
                'a:graphicData',
                { uri: NS_URI.c },
                el('c:chart', { 'xmlns:c': NS_URI.c, 'r:id': rid }),
              ),
            ),
          ),
          el('xdr:clientData'),
        )
      })
      files.push({
        name: drawingPart,
        data: xmlDoc(
          el('xdr:wsDr', { 'xmlns:xdr': NS_URI.xdr, 'xmlns:a': NS_URI.a, 'xmlns:r': NS_URI.r }, anchors),
        ),
      })
      files.push({ name: 'xl/drawings/_rels/drawing' + drawingNo + '.xml.rels', data: relsXml(dRels) })
      overrides[drawingPart] = 'application/vnd.openxmlformats-officedocument.drawing+xml'
      drawing = el('drawing', {
        'r:id': rel(REL_TYPE.drawing, '../drawings/drawing' + drawingNo + '.xml'),
      })
    }
    // Notes (legacy comments need a VML drawing to display in Excel).
    let legacy = ''
    if (notes.length) {
      commentNo++
      const cPart = 'xl/comments' + commentNo + '.xml'
      files.push({
        name: cPart,
        data: xmlDoc(
          el(
            'comments',
            { xmlns: NS_URI.x },
            el('authors', null, el('author', null, 'DevDrive')),
            el(
              'commentList',
              null,
              notes.map((nt) =>
                el(
                  'comment',
                  { ref: nt.ref, authorId: 0 },
                  el('text', null, el('r', null, textEl('t', nt.text))),
                ),
              ),
            ),
          ),
        ),
      })
      overrides[cPart] = SML + 'comments+xml'
      rel(REL_TYPE.comments, '../comments' + commentNo + '.xml')
      const vml = 'xl/drawings/vmlDrawing' + commentNo + '.vml'
      files.push({ name: vml, data: vmlNotes(notes) })
      defaults.vml = 'application/vnd.openxmlformats-officedocument.vmlDrawing'
      legacy = el('legacyDrawing', {
        'r:id': rel(REL_TYPE.vmlDrawing, '../drawings/vmlDrawing' + commentNo + '.vml'),
      })
      count('notes', notes.length)
    }
    const dim = maxR || maxC ? 'A1:' + a1(maxR, maxC) : 'A1'
    const xml = xmlDoc(
      el(
        'worksheet',
        X_NS,
        tab.color || fit
          ? el(
              'sheetPr',
              null,
              tab.color ? el('tabColor', { rgb: 'FF' + ooxmlColor(tab.color) }) : '',
              fit ? el('pageSetUpPr', { fitToPage: 1 }) : '',
            )
          : '',
        el('dimension', { ref: dim }),
        el(
          'sheetViews',
          null,
          el(
            'sheetView',
            {
              showGridLines: tab.gridlines === false ? 0 : undefined,
              tabSelected: ti === 0 ? 1 : undefined,
              workbookViewId: 0,
            },
            pane,
          ),
        ),
        el('sheetFormatPr', { defaultColWidth: 13.57, defaultRowHeight: 18, customHeight: 1 }),
        cols.length ? el('cols', null, cols) : '',
        el('sheetData', null, sheetData),
        filterRef ? el('autoFilter', { ref: filterRef.ref }) : '',
        merges.length
          ? el(
              'mergeCells',
              { count: merges.length },
              merges.map((m) => el('mergeCell', { ref: m.ref })),
            )
          : '',
        cf,
        dvs.length ? el('dataValidations', { count: dvs.length }, dvs) : '',
        links.length ? el('hyperlinks', null, links) : '',
        print?.gridlines ? el('printOptions', { gridLines: 1 }) : '',
        el('pageMargins', { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 }),
        pageSetup,
        breaks.length
          ? el(
              'rowBreaks',
              { count: breaks.length, manualBreakCount: breaks.length },
              breaks.map((b) => el('brk', { id: b, max: 16383, man: 1 })),
            )
          : '',
        drawing,
        legacy,
      ),
    )
    files.push({ name: part, data: xml })
    if (rels.length)
      files.push({ name: 'xl/worksheets/_rels/sheet' + n + '.xml.rels', data: relsXml(rels) })
    overrides[part] = SML + 'worksheet+xml'
    wbRels.push({ id: 'rId' + n, type: REL_TYPE.worksheet, target: 'worksheets/sheet' + n + '.xml' })
  })

  for (const nm of file.names) {
    const ti = tabIndex.get(nm.tab)
    const tab = ti === undefined ? undefined : file.tabs[ti]
    if (!tab) continue
    const rowAt = new Map(tab.rows.map((id, i) => [id, i]))
    const colAt = new Map(tab.cols.map((id, i) => [id, i]))
    const r0 = rowAt.get(nm.range.r0),
      c0 = colAt.get(nm.range.c0),
      r1 = rowAt.get(nm.range.r1),
      c1 = colAt.get(nm.range.c1)
    if (r0 === undefined || c0 === undefined || r1 === undefined || c1 === undefined) continue
    definedNames.push(
      el(
        'definedName',
        { name: nm.name },
        esc(
          quoteSheet(tab.name) +
            '!' +
            absRange(Math.min(r0, r1), Math.min(c0, c1), Math.max(r0, r1), Math.max(c0, c1)),
        ),
      ),
    )
    count('names')
  }
  const n = file.tabs.length
  wbRels.push({ id: 'rId' + (n + 1), type: REL_TYPE.styles, target: 'styles.xml' })
  wbRels.push({ id: 'rId' + (n + 2), type: REL_TYPE.sharedStrings, target: 'sharedStrings.xml' })
  const firstVisible = Math.max(
    0,
    file.tabs.findIndex((t) => !t.hidden),
  )
  const workbook = xmlDoc(
    el(
      'workbook',
      X_NS,
      el('workbookPr', { defaultThemeVersion: 164011 }),
      el('bookViews', null, el('workbookView', { activeTab: firstVisible })),
      el(
        'sheets',
        null,
        file.tabs.map((t, i) =>
          el('sheet', {
            name: t.name.slice(0, 31),
            sheetId: i + 1,
            state: t.hidden ? 'hidden' : undefined,
            'r:id': 'rId' + (i + 1),
          }),
        ),
      ),
      definedNames.length ? el('definedNames', null, definedNames) : '',
      el('calcPr', {
        calcId: 191029,
        fullCalcOnLoad: 1,
        iterate: file.settings.iterative ? 1 : undefined,
      }),
    ),
  )
  files.unshift(
    { name: '[Content_Types].xml', data: '' },
    {
      name: '_rels/.rels',
      data: relsXml([
        { id: 'rId1', type: REL_TYPE.officeDocument, target: 'xl/workbook.xml' },
        { id: 'rId2', type: REL_TYPE.coreProps, target: 'docProps/core.xml' },
      ]),
    },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: relsXml(wbRels) },
    { name: 'xl/styles.xml', data: styles.xml() },
    {
      name: 'xl/sharedStrings.xml',
      data: xmlDoc(
        el(
          'sst',
          { xmlns: NS_URI.x, count: strings.length, uniqueCount: strings.length },
          strings.map((s) => el('si', null, textEl('t', s))),
        ),
      ),
    },
    { name: 'docProps/core.xml', data: corePropsXml(title) },
  )
  files[0] = { name: '[Content_Types].xml', data: contentTypesXml(overrides, defaults) }

  if (file.tabs.some((t) => t.name.length > 31))
    report.approximated('Long sheet names', 1, 'Shortened to 31 characters.')
  report.editable('Cell values', counts.values ?? 0)
  report.editable(
    'Formulas',
    counts.formulas ?? 0,
    'Excel recalculates them on open; DevDrive-only functions show an error.',
  )
  report.editable('Cell styles', file.styles.length)
  report.editable('Merged cells', counts.merges ?? 0)
  report.editable('Frozen panes', counts.frozen ?? 0)
  report.editable('Hidden rows and columns', counts.hiddenAxes ?? 0)
  report.editable('Hyperlinks', counts.links ?? 0)
  report.editable('Notes', counts.notes ?? 0)
  report.editable('Named ranges', counts.names ?? 0)
  report.editable('Data validation', counts.validations ?? 0)
  report.editable('Conditional formatting', counts.conditional ?? 0)
  report.editable('Filters', counts.filters ?? 0)
  report.approximated(
    'Charts',
    counts.charts ?? 0,
    'Exported as Excel charts linked to the same cells; styling may differ.',
  )
  report.approximated(
    'Filter criteria and sorting',
    counts.criteria ?? 0,
    'The filter range is kept; criteria are not.',
  )
  report.approximated(
    'Data validation',
    counts.validationApprox ?? 0,
    'Some rules use the closest Excel equivalent.',
  )
  report.approximated('Print settings', counts.print ?? 0)
  report.unsupported('Filter views', counts.filterViews ?? 0, 'Personal filter views stay in DevDrive.')
  report.unsupported(
    'Protected ranges',
    counts.protected ?? 0,
    'Not exported. Protection is enforced by DevDrive only.',
  )
  report.approximated(
    'Pivot tables',
    counts.pivotValues ?? 0,
    'Exported as their current values; Excel cannot regroup them.',
  )
  report.unsupported(
    'Pivot tables',
    Math.max(0, (counts.pivots ?? 0) - (counts.pivotValues ?? 0)),
    'Not exported.',
  )
  report.unsupported('Unsafe links', counts.unsafeLinks ?? 0, 'Removed.')
  report.unsupported('Cells outside the grid', counts.orphans ?? 0, 'Not exported.')
  return { files, report: report.build() }
}

function vmlNotes(notes: { r: number; c: number }[]) {
  const shapes = notes
    .map(
      (n, i) =>
        '<v:shape id="_x0000_s' +
        (1025 + i) +
        '" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:' +
        (i + 1) +
        ';visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto">' +
        '<v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/>' +
        '<v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox>' +
        '<x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/>' +
        '<x:Anchor>' +
        (n.c + 1) +
        ', 15, ' +
        n.r +
        ', 2, ' +
        (n.c + 3) +
        ', 15, ' +
        (n.r + 4) +
        ', 16</x:Anchor>' +
        '<x:AutoFill>False</x:AutoFill><x:Row>' +
        n.r +
        '</x:Row><x:Column>' +
        n.c +
        '</x:Column></x:ClientData></v:shape>',
    )
    .join('')
  return (
    '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">' +
    '<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout>' +
    '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>' +
    shapes +
    '</xml>'
  )
}

/** Excel cell type and cached value for a computed scalar. */
function scalarXml(v: Scalar): { t?: 'str' | 'b' | 'e'; v: string } | null {
  if (v === null || v === undefined) return null
  if (isError(v))
    return {
      t: 'e',
      v: ['#DIV/0!', '#REF!', '#NAME?', '#VALUE!', '#N/A', '#NUM!', '#SPILL!'].includes(v.code)
        ? v.code
        : '#VALUE!',
    }
  if (typeof v === 'number') return Number.isFinite(v) ? { v: String(v) } : { t: 'e', v: '#NUM!' }
  if (typeof v === 'boolean') return { t: 'b', v: v ? '1' : '0' }
  return { t: 'str', v: String(v) }
}

/** Series, labels and cached values for a native chart. */
function chartModelFromTab(
  tab: SheetTab,
  ch: ChartSpec,
  rr: { r0: number; c0: number; r1: number; c1: number },
  value: (r: number, c: number) => Scalar,
): ChartModel {
  const at = (r: number, c: number) => {
    const raw = tab.cells[tab.rows[r] + ':' + tab.cols[c]]?.v ?? ''
    if (!raw.startsWith('=')) return raw.replace(/^'/, '')
    const v = value(r, c)
    return v === null || isError(v) ? '' : String(v)
  }
  const sheet = quoteSheet(tab.name)
  const cell = (r: number, c: number) => sheet + '!' + absRange(r, c, r, c)
  const range = (r0: number, c0: number, r1: number, c1: number) =>
    sheet + '!' + absRange(r0, c0, r1, c1)
  const byCols = ch.source.series !== 'rows'
  const headers = ch.source.headers
  const series: ChartSeries[] = []
  if (byCols) {
    const labelCol = rr.c1 > rr.c0 ? rr.c0 : -1
    const d0 = headers ? rr.r0 + 1 : rr.r0
    const labels =
      labelCol >= 0
        ? Array.from({ length: Math.max(0, rr.r1 - d0 + 1) }, (_, i) => at(d0 + i, labelCol))
        : []
    for (let c = labelCol >= 0 ? labelCol + 1 : rr.c0; c <= rr.c1; c++) {
      const values = Array.from({ length: Math.max(0, rr.r1 - d0 + 1) }, (_, i) => num(at(d0 + i, c)))
      series.push({
        name: headers
          ? at(rr.r0, c) || 'Series ' + (series.length + 1)
          : 'Series ' + (series.length + 1),
        nameRef: headers ? cell(rr.r0, c) : undefined,
        catRef: labelCol >= 0 && d0 <= rr.r1 ? range(d0, labelCol, rr.r1, labelCol) : undefined,
        valRef: d0 <= rr.r1 ? range(d0, c, rr.r1, c) : undefined,
        labels,
        values,
        color: ch.colors[series.length],
      })
    }
  } else {
    const labelRow = rr.r1 > rr.r0 ? rr.r0 : -1
    const d0 = headers ? rr.c0 + 1 : rr.c0
    const labels =
      labelRow >= 0
        ? Array.from({ length: Math.max(0, rr.c1 - d0 + 1) }, (_, i) => at(labelRow, d0 + i))
        : []
    for (let r = labelRow >= 0 ? labelRow + 1 : rr.r0; r <= rr.r1; r++) {
      series.push({
        name: headers
          ? at(r, rr.c0) || 'Series ' + (series.length + 1)
          : 'Series ' + (series.length + 1),
        nameRef: headers ? cell(r, rr.c0) : undefined,
        catRef: labelRow >= 0 && d0 <= rr.c1 ? range(labelRow, d0, labelRow, rr.c1) : undefined,
        valRef: d0 <= rr.c1 ? range(r, d0, r, rr.c1) : undefined,
        labels,
        values: Array.from({ length: Math.max(0, rr.c1 - d0 + 1) }, (_, i) => num(at(r, d0 + i))),
        color: ch.colors[series.length],
      })
    }
  }
  return {
    type: ch.type,
    title: ch.title,
    legend: ch.legend,
    stacked: ch.stacked,
    axisTitles: ch.axisTitles,
    series,
  }
}

export { readXlsx as importXlsx }
