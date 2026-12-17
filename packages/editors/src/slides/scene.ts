// One renderer data model for every surface: thumbnails, the editing stage, the audience screen,
// presenter previews, print and SVG/PNG export. A scene resolves theme fonts and colors, inherits
// placeholder styling from the slide's layout (explicit values always win), computes automatic text
// height, shrink-to-fit and overflow, natural image height, connector endpoints and markers.
// Scenes never contain speaker notes.
import { placeholderSize } from '../model/defaults'
import type { Layout, Paragraph, Slide, SlideObject, SlidesFile, TextRun, Theme } from '../model/v2'
import {
  boundsOf,
  boxOf,
  center,
  edgePoint,
  lineEndpoints,
  boxFromEndpoints,
  naturalHeight,
  type Crop,
  type Point,
  type Size,
} from './geometry'
import { layoutText, shrinkToFit, type MeasureParagraph } from './text'
import type { ShapeKind } from './shapes'

export type Role = NonNullable<SlideObject['placeholder']>
export type SceneMode = 'edit' | 'thumbnail' | 'present' | 'export'

export const DEFAULT_TEXT_SIZE = 32
export const DEFAULT_PADDING = 12
export const INDENT = 48

export const hints: Record<Role, string> = {
  title: 'Click to add title',
  subtitle: 'Click to add subtitle',
  body: 'Click to add text',
  body2: 'Click to add text',
  image: 'Click to add an image',
  chart: 'Paste or insert a chart',
  footer: 'Footer',
}

export type SceneRun = {
  text: string
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  color: string
  size: number
  font: string
  highlight?: string
  link?: string
  baseline?: 'sub' | 'super'
}
export type SceneParagraph = {
  runs: SceneRun[]
  align: 'left' | 'center' | 'right' | 'justify'
  bullet: 'none' | 'disc' | 'number' | 'dash'
  level: number
  marker?: string
  /** Left indent including the marker gutter (logical px, before shrink). */
  indent: number
  /** Marker position (logical px, before shrink). */
  markerX: number
  lineHeight: number
  spaceAfter: number
  /** Resolved defaults (for empty paragraphs and new text). */
  size: number
  font: string
  color: string
  bold: boolean
}
export type SceneText = {
  paragraphs: SceneParagraph[]
  valign: 'top' | 'middle' | 'bottom'
  padding: number
  /** Shrink-to-fit font scale (1 = no shrink). */
  scale: number
  contentHeight: number
  /** Text does not fit its box (autoHeight off). */
  overflow: boolean
  autoHeight: boolean
  empty: boolean
  /** Placeholder prompt shown on the editing stage only. */
  hint?: string
}
export type SceneObject = {
  id: string
  type: SlideObject['type']
  name?: string
  x: number
  y: number
  w: number
  h: number
  rotation: number
  opacity: number
  locked: boolean
  group?: string
  placeholder?: Role
  alt: string
  fill?: string
  stroke?: { color: string; width: number; dash: boolean }
  shadow?: { x: number; y: number; blur: number; color: string }
  radius: number
  shape?: ShapeKind
  text?: SceneText
  image?: { item: string; crop: Crop; mask: 'none' | 'circle' | 'rounded'; src?: string }
  line?: {
    a: Point
    b: Point
    start: 'none' | 'arrow' | 'dot'
    end: 'none' | 'arrow' | 'dot'
    color: string
    width: number
    dash: boolean
    from?: string
    to?: string
  }
  table?: {
    rows: string[][]
    header: boolean
    colWidths: number[]
    rowHeight: number
    size: number
    font: string
    color: string
    headerFill: string
    headerColor: string
    border: string
    fill?: string
  }
  chart?: NonNullable<SlideObject['chart']> & {
    font: string
    color: string
    muted: string
    palette: string[]
  }
  /** Empty placeholder (rendered on the editing stage only). */
  empty?: boolean
}
export type Scene = {
  slide: string
  width: number
  height: number
  background: string
  backgroundImage?: string
  objects: SceneObject[]
  fonts: Theme['fonts']
}

/** Session-local information that scenes need but files do not store. */
export type SceneEnv = {
  /** Natural pixel size of a Drive image, when known (for legacy `natural` images). */
  natural?: (item: string) => Size | undefined
  /** URL for a Drive image ID, or undefined when it cannot be resolved (rendered as missing). */
  src?: (item: string) => string | undefined
  /** Bump when natural sizes or sources change so cached scenes are rebuilt. */
  version?: number
}

/* ───────────────────────── Resolution helpers ───────────────────────── */

export function layoutOf(file: SlidesFile, slide: Pick<Slide, 'layout'>): Layout | undefined {
  return slide.layout ? file.layouts.find((l) => l.id === slide.layout) : undefined
}

/** The layout placeholder an object inherits from (same role on the slide's layout). */
export function templateFor(file: SlidesFile, slide: Pick<Slide, 'layout'>, o: SlideObject) {
  if (!o.placeholder) return undefined
  return layoutOf(file, slide)?.objects.find((t) => t.placeholder === o.placeholder)
}

/** Default run style a layout placeholder defines (its first run, edited in the master). */
export function templateStyle(t: SlideObject | undefined): Partial<TextRun> {
  const run = t?.text?.paragraphs[0]?.runs[0]
  if (!run) return {}
  const { text: _text, ...style } = run
  return style
}

const headingRole = (r?: Role) => r === 'title' || r === 'subtitle'

function hex(c: string) {
  const m = /^#?([0-9a-f]{6})/i.exec(c)
  return m ? parseInt(m[1], 16) : 0
}
/** Relative luminance (0 dark … 1 light). */
export function luminance(c: string) {
  const v = hex(c)
  const ch = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((x) => {
    const s = x / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

type Defaults = { font: string; size: number; color: string; bold: boolean }

function roleDefaults(theme: Theme, o: SlideObject, fill: string | undefined, bg: string): Defaults {
  const role = o.placeholder
  const surface = fill ?? bg
  const dark = luminance(surface) < 0.35
  const color = dark
    ? '#ffffff'
    : role === 'title'
      ? theme.colors.heading
      : role === 'subtitle'
        ? theme.colors.muted
        : theme.colors.text
  return {
    font: headingRole(role) ? theme.fonts.heading : theme.fonts.body,
    size: role ? placeholderSize[role] : DEFAULT_TEXT_SIZE,
    color,
    bold: role === 'title',
  }
}

const discs = ['•', '◦', '▪']

function resolveParagraphs(
  paras: Paragraph[],
  tpl: SlideObject | undefined,
  d: Defaults,
): SceneParagraph[] {
  const style = templateStyle(tpl)
  const tplPara = tpl?.text?.paragraphs[0]
  const counters: number[] = []
  return paras.map((p) => {
    const level = p.level ?? 0
    const bullet = p.bullet ?? tplPara?.bullet ?? 'none'
    const size = style.size ?? d.size
    let marker: string | undefined
    if (bullet === 'number') {
      counters.length = level + 1
      counters[level] = (counters[level] ?? 0) + 1
      marker = counters[level] + '.'
    } else {
      counters.length = Math.min(counters.length, level)
      if (bullet === 'disc') marker = discs[level % discs.length]
      else if (bullet === 'dash') marker = '–'
    }
    const runs = p.runs.map((r): SceneRun => ({
      text: r.text,
      bold: r.bold ?? style.bold ?? d.bold,
      italic: r.italic ?? style.italic ?? false,
      underline: r.underline ?? style.underline ?? false,
      strike: r.strike ?? style.strike ?? false,
      color: r.color ?? style.color ?? d.color,
      size: r.size ?? size,
      font: r.font ?? style.font ?? d.font,
      highlight: r.highlight ?? style.highlight,
      link: r.link,
      baseline: r.baseline,
    }))
    const first = runs.find((r) => r.text) ?? runs[0]
    const psize = first?.size ?? size
    const markerX = level * INDENT
    return {
      runs,
      align: p.align ?? tplPara?.align ?? 'left',
      bullet,
      level,
      marker,
      markerX,
      indent: markerX + (marker ? psize * 1.2 : 0),
      lineHeight: p.lineHeight ?? tplPara?.lineHeight ?? 1.2,
      spaceAfter: p.spaceAfter ?? tplPara?.spaceAfter ?? 0,
      size: psize,
      font: first?.font ?? style.font ?? d.font,
      color: first?.color ?? style.color ?? d.color,
      bold: first?.bold ?? style.bold ?? d.bold,
    }
  })
}

export const measureParagraphs = (paras: SceneParagraph[]): MeasureParagraph[] =>
  paras.map((p) => ({
    runs: p.runs.map((r) => ({
      text: r.text,
      size: r.size,
      bold: r.bold,
      italic: r.italic,
      font: r.font,
    })),
    size: p.size,
    lineHeight: p.lineHeight,
    spaceAfter: p.spaceAfter,
    indent: p.indent,
    align: p.align,
  }))

export const paragraphsText = (paras: Pick<Paragraph, 'runs'>[]) =>
  paras.map((p) => p.runs.map((r) => r.text).join('')).join('\n')

export const isEmptyText = (paras: Pick<Paragraph, 'runs'>[] | undefined) =>
  !paras || paras.every((p) => p.runs.every((r) => !r.text))

/** Text of an object (text body, table cells or chart title) for labels, search and copy. */
export function objectText(o: SlideObject): string {
  if (o.text) return paragraphsText(o.text.paragraphs)
  if (o.table) return o.table.rows.map((r) => r.join('\t')).join('\n')
  if (o.chart) return o.chart.title
  return ''
}

/** A short human label: "Title", "Text box", "Image", plus a text excerpt. */
export function objectLabel(o: SlideObject): string {
  const kind =
    o.name && !o.placeholder
      ? o.name
      : o.placeholder
        ? {
            title: 'Title',
            subtitle: 'Subtitle',
            body: 'Body',
            body2: 'Body',
            image: 'Image placeholder',
            chart: 'Chart placeholder',
            footer: 'Footer',
          }[o.placeholder]
        : {
            text: 'Text box',
            shape: 'Shape',
            image: 'Image',
            line: o.line?.from || o.line?.to ? 'Connector' : 'Line',
            table: 'Table',
            chart: 'Chart',
          }[o.type]
  const t = objectText(o).trim().split('\n')[0]
  return t ? kind + ' “' + (t.length > 32 ? t.slice(0, 31) + '…' : t) + '”' : kind
}

/** The slide's title text (title placeholder, else first text). */
export function slideTitle(slide: Slide): string {
  const title = slide.objects.find((o) => o.placeholder === 'title' && !isEmptyText(o.text?.paragraphs))
  const any = title ?? slide.objects.find((o) => o.text && !isEmptyText(o.text.paragraphs))
  return any ? objectText(any).trim().split('\n')[0].slice(0, 80) : ''
}

/* ───────────────────────── Scene building ───────────────────────── */

export const palette = (t: Theme) => [
  t.colors.accent,
  t.colors.accent2,
  t.colors.accent3,
  t.colors.muted,
  '#c2410c',
  '#7c3aed',
  '#0891b2',
  '#be123c',
]

function resolveObject(file: SlidesFile, slide: Slide, o: SlideObject, bg: string, env: SceneEnv) {
  const theme = file.theme
  const tpl = templateFor(file, slide, o)
  const pick = <K extends keyof SlideObject>(k: K): SlideObject[K] | undefined =>
    o[k] !== undefined ? o[k] : tpl?.[k]
  const rawFill = pick('fill')
  const fill =
    rawFill === 'none' ? undefined : (rawFill ?? (o.type === 'shape' ? theme.colors.accent : undefined))
  const stroke = pick('stroke')
  const s: SceneObject = {
    id: o.id,
    type: o.type,
    name: o.name,
    x: o.x,
    y: o.y,
    w: o.w,
    h: o.h,
    rotation: o.rotation || 0,
    opacity: pick('opacity') ?? 1,
    locked: !!o.locked,
    group: o.group,
    placeholder: o.placeholder,
    alt: o.alt ?? '',
    fill,
    stroke: stroke && { color: stroke.color, width: stroke.width, dash: !!stroke.dash },
    shadow: pick('shadow'),
    radius: pick('radius') ?? 0,
    shape: o.type === 'shape' ? (o.shape ?? 'rect') : undefined,
  }
  if (o.text && o.type !== 'image') {
    const d = roleDefaults(theme, o, fill, bg)
    const paragraphs = resolveParagraphs(
      o.text.paragraphs.length ? o.text.paragraphs : [{ runs: [] }],
      tpl,
      d,
    )
    const padding = o.text.padding ?? tpl?.text?.padding ?? DEFAULT_PADDING
    const empty = isEmptyText(o.text.paragraphs)
    const inner = Math.max(1, s.w - padding * 2)
    const measure = measureParagraphs(paragraphs)
    const content = layoutText(measure, inner).height + padding * 2
    let scale = 1,
      overflow = false
    if (o.text.autoHeight)
      s.h = Math.max(content, paragraphs[0].size * paragraphs[0].lineHeight + padding * 2)
    else if (!empty) {
      if ((o.text.fit ?? tpl?.text?.fit) === 'shrink') {
        const r = shrinkToFit(measure, inner, Math.max(1, s.h - padding * 2))
        scale = r.scale
        overflow = !r.fits
      } else overflow = content > s.h + 0.5
    }
    s.text = {
      paragraphs,
      valign: o.text.valign,
      padding,
      scale,
      contentHeight: content,
      overflow,
      autoHeight: o.text.autoHeight,
      empty,
      hint: empty && o.placeholder && o.type === 'text' ? hints[o.placeholder] : undefined,
    }
    if (empty && o.placeholder && o.type === 'text') s.empty = true
  } else if (o.type === 'text' && o.placeholder) s.empty = true
  if (o.image) {
    const natural = o.image.natural ? env.natural?.(o.image.item) : undefined
    if (natural) s.h = naturalHeight(s.w, natural, o.image.crop)
    s.image = {
      item: o.image.item,
      crop: o.image.crop,
      mask: o.image.mask,
      src: env.src?.(o.image.item),
    }
  }
  if (o.type === 'line') {
    const { a, b } = lineEndpoints(o)
    s.line = {
      a,
      b,
      start: o.line?.start ?? 'none',
      end: o.line?.end ?? 'none',
      color: stroke?.color ?? theme.colors.text,
      width: stroke?.width ?? 4,
      dash: !!stroke?.dash,
      from: o.line?.from,
      to: o.line?.to,
    }
  }
  if (o.table) {
    const cols = Math.max(1, ...o.table.rows.map((r) => r.length))
    const widths = o.table.colWidths?.length === cols ? o.table.colWidths : undefined
    const total = widths ? widths.reduce((a, b) => a + b, 0) || 1 : cols
    s.table = {
      rows: o.table.rows,
      header: o.table.header,
      colWidths: Array.from({ length: cols }, (_, i) => (s.w * (widths ? widths[i] : 1)) / total),
      rowHeight: s.h / Math.max(1, o.table.rows.length),
      size: Math.max(10, Math.min(28, (s.h / Math.max(1, o.table.rows.length)) * 0.42)),
      font: theme.fonts.body,
      color: theme.colors.text,
      headerFill: theme.colors.accent,
      headerColor: luminance(theme.colors.accent) < 0.4 ? '#ffffff' : theme.colors.heading,
      border: theme.colors.muted,
      fill: fill,
    }
  }
  if (o.chart)
    s.chart = {
      ...o.chart,
      font: theme.fonts.body,
      color: theme.colors.heading,
      muted: theme.colors.muted,
      palette: palette(theme),
    }
  return s
}

/** Recompute attached connector endpoints from the objects they join. */
function attachConnectors(objects: SceneObject[]) {
  const byId = new Map(objects.map((o) => [o.id, o]))
  for (const o of objects) {
    const l = o.line
    if (!l || (!l.from && !l.to)) continue
    const from = l.from ? byId.get(l.from) : undefined
    const to = l.to ? byId.get(l.to) : undefined
    if (from === o || to === o) continue
    const fb = from && boundsOf(boxOf(from)),
      tb = to && boundsOf(boxOf(to))
    const aRef = fb ? center(fb) : l.a,
      bRef = tb ? center(tb) : l.b
    const a = fb ? edgePoint(fb, bRef) : l.a
    const b = tb ? edgePoint(tb, aRef) : l.b
    const box = boxFromEndpoints(a, b)
    Object.assign(o, { x: box.x, y: box.y, w: box.w, h: box.h, rotation: 0 })
    o.line = { ...l, a, b }
  }
}

type CacheEntry = { key: unknown[]; scene: Scene }
const cache = new WeakMap<Slide, CacheEntry[]>()

/**
 * Build the scene for a slide. `edit` keeps empty placeholders (with hints); other modes omit them.
 * Results are cached per slide object (structural sharing keeps unchanged slides identical).
 */
export function buildScene(
  file: SlidesFile,
  slide: Slide,
  mode: SceneMode = 'edit',
  env: SceneEnv = {},
): Scene {
  const key = [file.theme, file.layouts, file.size, mode, env.natural, env.src, env.version ?? 0]
  const list = cache.get(slide)
  const hit = list?.find((e) => e.key.every((k, i) => k === key[i]))
  if (hit) return hit.scene
  const bg = slide.background?.color ?? file.theme.colors.background
  const objects = slide.objects
    .map((o) => resolveObject(file, slide, o, bg, env))
    .filter((o) => mode === 'edit' || !o.empty)
  attachConnectors(objects)
  const scene: Scene = {
    slide: slide.id,
    width: file.size.width,
    height: file.size.height,
    background: bg,
    backgroundImage: slide.background?.image ? env.src?.(slide.background.image) : undefined,
    objects,
    fonts: file.theme.fonts,
  }
  const next = [...(list ?? []).slice(-5), { key, scene }]
  cache.set(slide, next)
  return scene
}

/** A layout presented as a slide (master editing and layout previews). */
export function layoutAsSlide(layout: Layout): Slide {
  return { id: layout.id, layout: layout.id, objects: layout.objects, notes: '', animations: [] }
}

export type OverflowIssue = { slide: string; object: string; index: number; label: string }

/** Text that does not fit its box (autoHeight off), across the deck. Shown before export. */
export function overflowIssues(file: SlidesFile, env: SceneEnv = {}): OverflowIssue[] {
  const out: OverflowIssue[] = []
  file.slides.forEach((slide, index) => {
    const scene = buildScene(file, slide, 'export', env)
    for (const o of scene.objects)
      if (o.text?.overflow) {
        const src = slide.objects.find((x) => x.id === o.id)
        out.push({
          slide: slide.id,
          object: o.id,
          index,
          label: 'Slide ' + (index + 1) + ' · ' + (src ? objectLabel(src) : 'Text'),
        })
      }
  })
  return out
}

/** Effective geometry of an object as rendered (automatic height, natural images, connectors). */
export function effectiveBox(scene: Scene, id: string) {
  const o = scene.objects.find((x) => x.id === id)
  return o ? { x: o.x, y: o.y, w: o.w, h: o.h, rotation: o.rotation } : undefined
}
