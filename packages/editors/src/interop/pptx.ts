// PPTX ⇄ SlidesFile.
//
// Import scales the slide size so the width is 1920 logical px and maps shapes (preset geometry to
// shape kinds), text bodies with runs, paragraph alignment and bullets, fills, strokes, shadows,
// rotation, groups (flattened with a shared group ID), connectors, tables, charts (cached data as
// snapshots), notes, slide order, hidden slides, sections, backgrounds and transitions. Masters and
// layouts are approximated: placeholders become text objects with their inherited position, master
// artwork is not imported. Pictures become replaceable placeholders (DevDrive images are referenced by
// Drive ID, which an external file cannot carry), animations are reported as unsupported.
//
// Export writes one master, a layout per native layout, slides, notes slides and chart parts. Images
// referencing Drive assets are exported as labelled placeholder shapes whose name carries the asset ID
// and crop, so a round trip through PowerPoint restores them.
import { newId } from '../model/ids'
import { defaultLayouts, defaultTheme, placeholderSize } from '../model/defaults'
import { isSafeLink } from '../model/richtext'
import { shapeKinds } from '../model/v2'
import type {
  Layout,
  Paragraph,
  Slide,
  SlideObject,
  SlidesFile,
  TextBody,
  TextRun,
  Theme,
} from '../model/v2'
import { ReportBuilder, type ConversionReport } from './report'
import { chartPartXml, CHART_CT, drawingAlpha, drawingColor, readChart, type ChartModel } from './xlsx'
import {
  child,
  contentTypesXml,
  CORE_TYPE,
  corePropsXml,
  descendants,
  el,
  firstFont,
  kids,
  NS_URI,
  numAttr,
  ooxmlColor,
  OpcPackage,
  path,
  REL_TYPE,
  relKind,
  relsXml,
  textEl,
  textOf,
  themeColors,
  themeFonts,
  xmlDoc,
  type Rel,
  type XmlElement,
} from './xml'
import type { ZipInput } from './zip'

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const SLIDE_EMU_WIDTH = 12_192_000
const EMU_PER_PT = 12_700
const IMAGE_MARKER = 'devdrive:image:'

const GEOMETRY: Record<string, (typeof shapeKinds)[number]> = {
  rect: 'rect',
  roundRect: 'roundRect',
  snip1Rect: 'rect',
  ellipse: 'ellipse',
  triangle: 'triangle',
  rtTriangle: 'triangle',
  diamond: 'diamond',
  pentagon: 'pentagon',
  homePlate: 'pentagon',
  hexagon: 'hexagon',
  star4: 'star',
  star5: 'star',
  star6: 'star',
  star7: 'star',
  star8: 'star',
  star10: 'star',
  star12: 'star',
  star16: 'star',
  star24: 'star',
  star32: 'star',
  rightArrow: 'arrowRight',
  leftArrow: 'arrowLeft',
  wedgeRectCallout: 'callout',
  wedgeRoundRectCallout: 'callout',
  wedgeEllipseCallout: 'callout',
  cloudCallout: 'callout',
}
const EXACT_GEOMETRY = new Set([
  'rect',
  'roundRect',
  'ellipse',
  'triangle',
  'diamond',
  'pentagon',
  'hexagon',
  'star5',
  'rightArrow',
  'leftArrow',
  'wedgeRectCallout',
])
const LINE_GEOMETRY = /^(line|straightConnector1|bentConnector\d|curvedConnector\d)$/
const PRESET_OF: Record<(typeof shapeKinds)[number], string> = {
  rect: 'rect',
  roundRect: 'roundRect',
  ellipse: 'ellipse',
  triangle: 'triangle',
  diamond: 'diamond',
  pentagon: 'pentagon',
  hexagon: 'hexagon',
  star: 'star5',
  arrowRight: 'rightArrow',
  arrowLeft: 'leftArrow',
  callout: 'wedgeRectCallout',
}
const LAYOUT_TYPES: Record<string, string> = {
  title: 'layout-title',
  secHead: 'layout-section',
  obj: 'layout-title-body',
  tx: 'layout-title-body',
  twoObj: 'layout-comparison',
  twoTxTwoObj: 'layout-comparison',
  twoColTx: 'layout-comparison',
  picTx: 'layout-image',
  chart: 'layout-chart',
  chartAndTx: 'layout-chart',
  titleOnly: 'layout-title-only',
  blank: 'layout-blank',
}
const NATIVE_LAYOUT_TYPE: Record<Layout['kind'], string> = {
  title: 'title',
  section: 'secHead',
  'title-body': 'obj',
  comparison: 'twoObj',
  image: 'picTx',
  chart: 'chart',
  'title-only': 'titleOnly',
  blank: 'blank',
}

/* ───────────────────────── Import ───────────────────────── */

type Xform = { sx: number; sy: number; tx: number; ty: number }
type Ph = { type: string; idx?: string; xfrm?: XmlElement; anchor?: string }
type LayoutInfo = { native: string; placeholders: Ph[]; master: Ph[]; bg?: XmlElement }

class PptxReader {
  report = new ReportBuilder()
  colors: Record<string, string> = {}
  fonts: { major?: string; minor?: string } = {}
  scale = 1920 / SLIDE_EMU_WIDTH
  layouts = new Map<string, Promise<LayoutInfo>>()
  counts: Record<string, number> = {}
  constructor(private pkg: OpcPackage) {}
  count(k: string, n = 1) {
    this.counts[k] = (this.counts[k] ?? 0) + n
  }
  px = (emu: number | undefined) => (emu ?? 0) * this.scale

  async read(): Promise<{ file: SlidesFile; report: ConversionReport }> {
    const pkg = this.pkg
    const main = (await pkg.main()) ?? 'ppt/presentation.xml'
    const pres = await pkg.xml(main)
    if (!pres || pres.name !== 'p:presentation')
      throw new Error('This file does not contain a presentation.')
    const rels = await pkg.rels(main)
    const sz = child(pres, 'p:sldSz')
    const cx = numAttr(sz, 'cx') ?? SLIDE_EMU_WIDTH,
      cy = numAttr(sz, 'cy') ?? 6_858_000
    this.scale = 1920 / cx
    const height = clamp(Math.round(cy * this.scale), 90, 10_000)
    const masterPart = [...rels.values()].find((r) => relKind(r.type) === 'slideMaster')?.target
    const themePart =
      (masterPart && (await pkg.related(masterPart, 'theme'))) ??
      [...rels.values()].find((r) => relKind(r.type) === 'theme')?.target
    const themeRoot = await pkg.xml(themePart)
    this.colors = themeColors(themeRoot)
    this.fonts = themeFonts(themeRoot)
    const theme = this.nativeTheme(themeRoot)

    const sections = new Map<string, string>()
    for (const s of descendants(child(pres, 'p:extLst'), 'p14:section'))
      for (const id of descendants(s, 'p14:sldId'))
        sections.set(id.attrs.id ?? '', (s.attrs.name ?? '').slice(0, 200))
    if (sections.size) this.count('sections')

    const slides: Slide[] = []
    for (const sid of kids(child(pres, 'p:sldIdLst'), 'p:sldId')) {
      const rel = rels.get(sid.attrs['r:id'] ?? '')
      if (!rel || rel.external) continue
      const slide = await this.readSlide(rel.target)
      if (!slide) continue
      const section = sections.get(sid.attrs.id ?? '')
      if (section) slide.section = section
      slides.push(slide)
      this.pkg.budget.checkNow()
    }
    if (!slides.length) throw new Error('The presentation has no slides to import.')
    this.inventory()
    return {
      file: {
        version: 2,
        kind: 'slides',
        size: { width: 1920, height },
        theme,
        layouts: defaultLayouts(),
        slides,
      },
      report: this.report.build(),
    }
  }

  nativeTheme(root: XmlElement | null): Theme {
    const t = defaultTheme()
    if (!root) return t
    const c = this.colors
    this.report.approximated('Theme', 1, 'Theme colors and fonts mapped to the DevDrive theme.')
    return {
      id: newId('theme'),
      name: (root.attrs.name || 'Imported theme').slice(0, 200),
      fonts: { heading: this.fonts.major || t.fonts.heading, body: this.fonts.minor || t.fonts.body },
      colors: {
        background: c.lt1 ?? t.colors.background,
        text: c.dk1 ?? t.colors.text,
        heading: c.dk1 ?? t.colors.heading,
        accent: c.accent1 ?? t.colors.accent,
        accent2: c.accent2 ?? t.colors.accent2,
        accent3: c.accent3 ?? t.colors.accent3,
        muted: c.dk2 ?? t.colors.muted,
      },
    }
  }

  inventory() {
    const c = this.counts,
      r = this.report
    r.editable('Slides', c.slides ?? 0)
    r.editable('Text boxes and placeholders', c.text ?? 0)
    r.editable('Shapes', c.shapes ?? 0)
    r.editable('Lines and connectors', c.lines ?? 0)
    r.editable('Tables', c.tables ?? 0)
    r.editable('Speaker notes', c.notes ?? 0)
    r.editable('Hidden slides', c.hidden ?? 0, 'Kept and marked as skipped.')
    r.editable('Groups', c.groups ?? 0)
    r.editable('Sections', c.sections ?? 0)
    r.editable('Hyperlinks', c.links ?? 0)
    r.editable('Backgrounds', c.backgrounds ?? 0)
    r.editable('DevDrive images', c.restoredImages ?? 0, 'Restored from their Drive reference.')
    r.approximated(
      'Slide masters and layouts',
      c.slides ? 1 : 0,
      'Placeholders converted to text boxes; master artwork is not imported.',
    )
    r.approximated('Shape geometry', c.geometry ?? 0, 'Mapped to the closest DevDrive shape.')
    r.approximated('Charts', c.charts ?? 0, 'Converted to snapshots of their cached data.')
    r.approximated('Chart types', c.chartTypes ?? 0, 'Shown as the closest supported type.')
    r.approximated('Transitions', c.transitions ?? 0, 'Mapped to the closest DevDrive transition.')
    r.approximated('Gradient and pattern fills', c.gradients ?? 0, 'Use their main color.')
    r.approximated('Shadows and effects', c.effects ?? 0)
    r.approximated('Merged table cells', c.merged ?? 0, 'Text kept in the first cell.')
    r.approximated('Table formatting', c.tableStyle ?? 0, 'Uses DevDrive table styling.')
    r.approximated('Text fields', c.fields ?? 0, 'Shown as their current text.')
    r.approximated(
      'Inherited text styles',
      c.inherited ?? 0,
      'Bullets and sizes from masters approximated.',
    )
    r.approximated('Line spacing', c.spacing ?? 0)
    r.approximated('Flipped shapes', c.flips ?? 0, 'Shown unflipped.')
    r.approximated('Rotated groups', c.groupRotation ?? 0, 'Children keep their own rotation only.')
    r.unsupported(
      'Images',
      c.images ?? 0,
      'Replaced by placeholders. Upload the images to Drive and replace them.',
    )
    r.unsupported('Image cropping', c.crops ?? 0, 'Applies once the image is replaced from Drive.')
    r.unsupported('Picture fills', c.pictureFills ?? 0, 'Not imported.')
    r.unsupported('Animations', c.animations ?? 0, 'Not imported.')
    r.unsupported('Audio and video', c.media ?? 0, 'Not imported.')
    r.unsupported('SmartArt', c.smartArt ?? 0, 'Not imported.')
    r.unsupported('Comments', c.comments ?? 0, 'Not imported. The original upload keeps them.')
    r.unsupported('Ink', c.ink ?? 0, 'Not imported.')
    r.unsupported('Embedded objects', c.ole ?? 0, 'Not imported.')
    r.unsupported('Unsafe links', c.unsafeLinks ?? 0, 'Removed.')
    r.unsupported('Slide links and actions', c.actions ?? 0, 'Removed; the text is kept.')
    r.unsupported('Charts', c.unreadableCharts ?? 0, 'Could not be read and were not imported.')
    r.unsupported(
      'Table cells beyond the limit',
      c.tableOverflow ?? 0,
      'Tables are limited to 200 rows and 50 columns.',
    )
  }

  async layoutInfo(part: string | undefined): Promise<LayoutInfo> {
    const key = part ?? ''
    let p = this.layouts.get(key)
    if (!p) {
      p = (async () => {
        const root = await this.pkg.xml(part)
        const masterPart = part ? await this.pkg.related(part, 'slideMaster') : undefined
        const master = await this.pkg.xml(masterPart)
        const phs = (r: XmlElement | null): Ph[] =>
          kids(path(r, 'p:cSld', 'p:spTree')).flatMap((sp) => {
            const ph = path(sp, sp.name === 'p:pic' ? 'p:nvPicPr' : 'p:nvSpPr', 'p:nvPr', 'p:ph')
            if (!ph) return []
            return [
              {
                type: ph.attrs.type ?? 'obj',
                idx: ph.attrs.idx,
                xfrm: path(sp, 'p:spPr', 'a:xfrm'),
                anchor: path(sp, 'p:txBody', 'a:bodyPr')?.attrs.anchor,
              },
            ]
          })
        return {
          native: LAYOUT_TYPES[root?.attrs.type ?? ''] ?? 'layout-title-body',
          placeholders: phs(root),
          master: phs(master),
          // The master's theme-referenced background is the theme background itself; only explicit
          // layout or master fills become slide backgrounds.
          bg:
            path(root, 'p:cSld', 'p:bg') ??
            (path(master, 'p:cSld', 'p:bg', 'p:bgPr') ? path(master, 'p:cSld', 'p:bg') : undefined),
        }
      })()
      this.layouts.set(key, p)
    }
    return p
  }

  async readSlide(part: string): Promise<Slide | null> {
    const root = await this.pkg.xml(part)
    if (!root || root.name !== 'p:sld') return null
    this.count('slides')
    const rels = await this.pkg.rels(part)
    const relOf = (kind: string) =>
      [...rels.values()].find((r) => !r.external && relKind(r.type) === kind)?.target
    const layout = await this.layoutInfo(relOf('slideLayout'))
    const ctx: SlideCtx = { rels, layout, ids: new Map(), bodies: 0, part }
    const objects: SlideObject[] = []
    this.tree(path(root, 'p:cSld', 'p:spTree'), { sx: 1, sy: 1, tx: 0, ty: 0 }, undefined, ctx, objects)
    // Resolve connector endpoints recorded by shape ID.
    for (const o of objects) {
      if (!o.line) continue
      const from = (o.line as { _from?: string })._from,
        to = (o.line as { _to?: string })._to
      delete (o.line as { _from?: string })._from
      delete (o.line as { _to?: string })._to
      if (from && ctx.ids.get(from)) o.line.from = ctx.ids.get(from)
      if (to && ctx.ids.get(to)) o.line.to = ctx.ids.get(to)
    }
    // Chart frames found during the walk are parsed now (the walk itself is synchronous).
    for (const p of ctx.pendingCharts ?? []) {
      const idx = objects.findIndex((o) => o.id === p.id)
      if (idx < 0) continue
      const chartRoot = await this.pkg.xml(p.target)
      const model = chartRoot && readChart(chartRoot, this.colors)
      if (!model) {
        objects.splice(idx, 1)
        this.count('unreadableCharts')
        continue
      }
      objects[idx] = chartObject(objects[idx], model)
      this.count('charts')
      if (model.approximated) this.count('chartTypes')
    }
    const slide: Slide = {
      id: newId('sl'),
      layout: layout.native,
      objects: objects.slice(0, 1000),
      notes: '',
      animations: [],
    }
    if (objects.length > 1000)
      this.report.unsupported('Objects beyond 1,000 per slide', objects.length - 1000)
    if (root.attrs.show === '0' || root.attrs.show === 'false') {
      slide.skip = true
      this.count('hidden')
    }
    const bg = path(root, 'p:cSld', 'p:bg') ?? layout.bg
    const bgColor = this.background(bg)
    if (bgColor) {
      slide.background = { color: bgColor }
      this.count('backgrounds')
    }
    const notesPart = relOf('notesSlide')
    if (notesPart) {
      const notes = await this.pkg.xml(notesPart)
      const body = kids(path(notes, 'p:cSld', 'p:spTree'), 'p:sp').find((sp) => {
        const ph = path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph')
        return ph && (ph.attrs.type ?? 'body') === 'body'
      })
      const text = kids(child(body, 'p:txBody'), 'a:p')
        .map((p) =>
          kids(p)
            .map((r) => (r.name === 'a:br' ? '\n' : textOf(child(r, 'a:t'))))
            .join(''),
        )
        .join('\n')
        .trim()
      if (text) {
        slide.notes = text.slice(0, 1_000_000)
        this.count('notes')
      }
    }
    const tr = child(root, 'p:transition')
    if (tr) {
      const kind = kids(tr)[0]?.name.replace(/^p\d*:/, '') ?? ''
      const type =
        kind === 'fade'
          ? 'fade'
          : kind === 'push'
            ? 'push'
            : kind === 'cover' || kind === 'pull'
              ? 'slide'
              : kind === 'zoom'
                ? 'zoom'
                : kind === 'cut' || !kind
                  ? 'none'
                  : 'fade'
      const dur =
        numAttr(tr, 'p14:dur') ?? { slow: 1000, med: 750, fast: 500 }[tr.attrs.spd ?? 'med'] ?? 750
      slide.transition = { type, duration: clamp(dur, 0, 5000) }
      this.count('transitions')
    }
    const anim = descendants(child(root, 'p:timing'), 'p:cTn').filter((c) => c.attrs.presetClass).length
    if (anim) this.count('animations', anim)
    if (relOf('comments'))
      this.count('comments', kids(await this.pkg.xml(relOf('comments')), 'p:cm').length || 1)
    return slide
  }

  background(bg: XmlElement | undefined): string | undefined {
    if (!bg) return undefined
    const pr = child(bg, 'p:bgPr')
    if (pr) {
      if (child(pr, 'a:blipFill')) this.count('pictureFills')
      const fill = this.fill(pr)
      return fill && fill !== 'none' ? fill : undefined
    }
    const ref = child(bg, 'p:bgRef')
    if (ref) return drawingColor(ref, this.colors)
  }

  /** Fill of an spPr-like element: color, 'none', or undefined when unspecified. */
  fill(spPr: XmlElement | undefined): string | 'none' | undefined {
    if (!spPr) return undefined
    if (child(spPr, 'a:noFill')) return 'none'
    const solid = child(spPr, 'a:solidFill')
    if (solid) return drawingColor(solid, this.colors)
    const grad = child(spPr, 'a:gradFill')
    if (grad) {
      this.count('gradients')
      return drawingColor(descendants(grad, 'a:gs')[0], this.colors)
    }
    const patt = child(spPr, 'a:pattFill')
    if (patt) {
      this.count('gradients')
      return drawingColor(child(patt, 'a:fgClr'), this.colors)
    }
    if (child(spPr, 'a:blipFill')) {
      this.count('pictureFills')
      return undefined
    }
  }

  geometry(xfrm: XmlElement | undefined, t: Xform) {
    const off = child(xfrm, 'a:off'),
      ext = child(xfrm, 'a:ext')
    const x = t.tx + t.sx * (numAttr(off, 'x') ?? 0),
      y = t.ty + t.sy * (numAttr(off, 'y') ?? 0)
    const w = t.sx * (numAttr(ext, 'cx') ?? 0),
      h = t.sy * (numAttr(ext, 'cy') ?? 0)
    let rot = (numAttr(xfrm, 'rot') ?? 0) / 60000
    rot = ((rot % 360) + 360) % 360
    if (rot > 180) rot -= 360
    return {
      x: clamp(Math.round(this.px(x) * 100) / 100, -100_000, 100_000),
      y: clamp(Math.round(this.px(y) * 100) / 100, -100_000, 100_000),
      w: clamp(Math.round(this.px(w) * 100) / 100, 0, 100_000),
      h: clamp(Math.round(this.px(h) * 100) / 100, 0, 100_000),
      rotation: Math.round(rot * 100) / 100,
      flipX: xfrm?.attrs.flipH === '1',
      flipY: xfrm?.attrs.flipV === '1',
    }
  }

  /** Inherited placeholder geometry from the layout, then the master. */
  inherited(ph: XmlElement, layout: LayoutInfo): Ph | undefined {
    const type = ph.attrs.type ?? 'obj',
      idx = ph.attrs.idx
    const masterType =
      type === 'ctrTitle' ? 'title' : type === 'subTitle' || type === 'obj' ? 'body' : type
    const byIdx = idx !== undefined ? layout.placeholders.find((p) => p.idx === idx) : undefined
    const fromLayout = byIdx ?? layout.placeholders.find((p) => p.type === type)
    const layoutType = fromLayout
      ? fromLayout.type === 'ctrTitle'
        ? 'title'
        : fromLayout.type === 'subTitle' || fromLayout.type === 'obj'
          ? 'body'
          : fromLayout.type
      : masterType
    const fromMaster =
      layout.master.find((p) => p.type === layoutType) ??
      layout.master.find((p) => p.type === masterType) ??
      layout.master.find((p) => p.type === 'body')
    // A layout placeholder without its own position inherits the master's.
    if (fromLayout && fromMaster && !child(fromLayout.xfrm, 'a:off'))
      return { ...fromLayout, xfrm: fromMaster.xfrm, anchor: fromLayout.anchor ?? fromMaster.anchor }
    return fromLayout ?? fromMaster
  }

  tree(
    group: XmlElement | undefined,
    t: Xform,
    groupId: string | undefined,
    ctx: SlideCtx,
    out: SlideObject[],
  ) {
    for (const k of kids(group)) {
      this.pkg.budget.check()
      switch (k.name) {
        case 'p:sp':
          this.shape(k, t, groupId, ctx, out)
          break
        case 'p:cxnSp':
          this.connector(k, t, groupId, ctx, out)
          break
        case 'p:pic':
          this.picture(k, t, groupId, ctx, out)
          break
        case 'p:graphicFrame':
          this.frame(k, t, groupId, ctx, out)
          break
        case 'p:grpSp': {
          const xfrm = path(k, 'p:grpSpPr', 'a:xfrm')
          const off = child(xfrm, 'a:off'),
            ext = child(xfrm, 'a:ext'),
            chOff = child(xfrm, 'a:chOff'),
            chExt = child(xfrm, 'a:chExt')
          const sx =
            (numAttr(ext, 'cx') ?? 1) / Math.max(1, numAttr(chExt, 'cx') ?? numAttr(ext, 'cx') ?? 1)
          const sy =
            (numAttr(ext, 'cy') ?? 1) / Math.max(1, numAttr(chExt, 'cy') ?? numAttr(ext, 'cy') ?? 1)
          const local = {
            sx,
            sy,
            tx: (numAttr(off, 'x') ?? 0) - (numAttr(chOff, 'x') ?? 0) * sx,
            ty: (numAttr(off, 'y') ?? 0) - (numAttr(chOff, 'y') ?? 0) * sy,
          }
          if (numAttr(xfrm, 'rot')) this.count('groupRotation')
          const combined = {
            sx: t.sx * local.sx,
            sy: t.sy * local.sy,
            tx: t.tx + t.sx * local.tx,
            ty: t.ty + t.sy * local.ty,
          }
          const id = groupId ?? newId('g')
          if (!groupId) this.count('groups')
          this.tree(k, combined, id, ctx, out)
          break
        }
        case 'p:contentPart':
          this.count('ink')
          break
      }
    }
  }

  base(nv: XmlElement | undefined, geo: ReturnType<PptxReader['geometry']>, groupId?: string) {
    const c = child(nv, 'p:cNvPr')
    const o: SlideObject = {
      id: newId('o'),
      type: 'shape',
      x: geo.x,
      y: geo.y,
      w: geo.w,
      h: geo.h,
      rotation: geo.rotation,
    }
    const name = c?.attrs.name
    if (name) o.name = name.slice(0, 200)
    const descr = c?.attrs.descr
    if (descr) o.alt = descr.slice(0, 2000)
    if (groupId) o.group = groupId
    return { o, shapeId: c?.attrs.id }
  }

  shape(k: XmlElement, t: Xform, groupId: string | undefined, ctx: SlideCtx, out: SlideObject[]) {
    const nv = child(k, 'p:nvSpPr')
    const spPr = child(k, 'p:spPr')
    const ph = path(nv, 'p:nvPr', 'p:ph')
    let xfrm = child(spPr, 'a:xfrm')
    let inherited: Ph | undefined
    if (ph) {
      inherited = this.inherited(ph, ctx.layout)
      if (!child(xfrm, 'a:off')) xfrm = inherited?.xfrm
    }
    const geo = this.geometry(xfrm, t)
    const { o, shapeId } = this.base(nv, geo, groupId)
    if (shapeId) ctx.ids.set(shapeId, o.id)
    const name = child(nv, 'p:cNvPr')?.attrs.name ?? ''
    if (name.startsWith(IMAGE_MARKER)) {
      // A DevDrive image exported as a placeholder: restore the Drive reference.
      const [item, crop, mask] = name.slice(IMAGE_MARKER.length).split(':')
      if (/^[0-9a-f-]{36}$/i.test(item ?? '')) {
        const [l, tt, r, b] = (crop ?? '0,0,0,0').split(',').map((n) => clamp(Number(n) || 0, 0, 1))
        out.push({
          id: o.id,
          type: 'image',
          x: o.x,
          y: o.y,
          w: o.w,
          h: o.h,
          rotation: o.rotation,
          ...(groupId ? { group: groupId } : {}),
          ...(o.alt ? { alt: o.alt } : {}),
          image: {
            item,
            crop: { l, t: tt, r, b },
            mask: mask === 'circle' || mask === 'rounded' ? mask : 'none',
          },
        })
        this.count('restoredImages')
        return
      }
    }
    const prst = child(spPr, 'a:prstGeom')?.attrs.prst
    if (prst && LINE_GEOMETRY.test(prst)) return this.connector(k, t, groupId, ctx, out)
    if (geo.flipX || geo.flipY) this.count('flips')
    const style = child(k, 'p:style')
    let fill = this.fill(spPr)
    if (fill === undefined && style && (numAttr(child(style, 'p:fillRef'), 'idx') ?? 0) > 0)
      fill = drawingColor(child(style, 'p:fillRef'), this.colors)
    const alpha = drawingAlpha(child(spPr, 'a:solidFill'))
    if (alpha !== undefined && alpha < 1) o.opacity = Math.round(alpha * 100) / 100
    const stroke = this.stroke(child(spPr, 'a:ln'), style)
    const shadow = this.shadow(child(spPr, 'a:effectLst'))
    if (shadow) o.shadow = shadow
    const body = this.textBody(child(k, 'p:txBody'), ctx, ph, inherited)
    const hasText = !!body?.paragraphs.some((p) => p.runs.some((r) => r.text.trim()))
    if (ph) {
      o.type = 'text'
      const type = ph.attrs.type ?? 'obj'
      const role: SlideObject['placeholder'] =
        type === 'title' || type === 'ctrTitle'
          ? 'title'
          : type === 'subTitle'
            ? 'subtitle'
            : type === 'pic'
              ? 'image'
              : type === 'chart'
                ? 'chart'
                : type === 'ftr'
                  ? 'footer'
                  : type === 'dt' || type === 'sldNum' || type === 'hdr'
                    ? undefined
                    : ctx.bodies++ === 0
                      ? 'body'
                      : 'body2'
      if (role) o.placeholder = role
      else if (!hasText) return
    } else {
      const kind = prst ? GEOMETRY[prst] : 'rect'
      if (prst && !EXACT_GEOMETRY.has(prst)) this.count('geometry')
      if (!prst) this.count('geometry')
      const isTextBox = child(nv, 'p:cNvSpPr')?.attrs.txBox === '1'
      const visible = (fill && fill !== 'none') || !!stroke
      if (isTextBox || (!visible && hasText && (kind ?? 'rect') === 'rect')) o.type = 'text'
      else {
        o.type = 'shape'
        o.shape = kind ?? 'rect'
        if (o.shape === 'roundRect') {
          const gd = descendants(child(spPr, 'a:prstGeom'), 'a:gd')[0]?.attrs.fmla
          const v = gd ? Number(gd.replace(/^val\s+/, '')) : 16667
          o.radius = clamp(
            Math.round((Math.min(o.w, o.h) * (Number.isFinite(v) ? v : 16667)) / 100000),
            0,
            5000,
          )
        }
      }
    }
    if (fill !== undefined && !(o.type === 'text' && fill === 'none')) o.fill = fill
    if (stroke) o.stroke = stroke
    if (body && (hasText || o.type === 'text')) o.text = body
    this.count(o.type === 'text' ? 'text' : 'shapes')
    out.push(o)
  }

  stroke(ln: XmlElement | undefined, style?: XmlElement): SlideObject['stroke'] | undefined {
    if (ln && child(ln, 'a:noFill')) return undefined
    let color = drawingColor(child(ln, 'a:solidFill'), this.colors)
    if (!color && ln && child(ln, 'a:gradFill'))
      color = drawingColor(descendants(child(ln, 'a:gradFill'), 'a:gs')[0], this.colors)
    if (
      !color &&
      style &&
      (numAttr(child(style, 'p:lnRef'), 'idx') ?? 0) > 0 &&
      !(ln && kids(ln).length && !child(ln, 'a:solidFill'))
    )
      color = drawingColor(child(style, 'p:lnRef'), this.colors)
    if (!color) return undefined
    const w = numAttr(ln, 'w') ?? 12700
    const dash = child(ln, 'a:prstDash')?.attrs.val
    return {
      color,
      width: clamp(Math.round(this.px(w) * 100) / 100, 0, 100),
      ...(dash && dash !== 'solid' ? { dash: true } : {}),
    }
  }

  shadow(effects: XmlElement | undefined): SlideObject['shadow'] | undefined {
    const s = child(effects, 'a:outerShdw')
    if (effects && kids(effects).some((e) => e.name !== 'a:outerShdw')) this.count('effects')
    if (!s) return undefined
    this.count('effects')
    const dist = this.px(numAttr(s, 'distd') ?? numAttr(s, 'dist') ?? 0)
    const dir = ((numAttr(s, 'dir') ?? 0) / 60000) * (Math.PI / 180)
    const color = drawingColor(s, this.colors) ?? '#000000'
    return {
      x: Math.round(dist * Math.cos(dir) * 100) / 100,
      y: Math.round(dist * Math.sin(dir) * 100) / 100,
      blur: clamp(Math.round(this.px(numAttr(s, 'blurRad') ?? 0) * 100) / 100, 0, 500),
      color,
    }
  }

  textBody(
    tx: XmlElement | undefined,
    ctx: SlideCtx,
    ph?: XmlElement,
    inherited?: Ph,
  ): TextBody | undefined {
    if (!tx) return undefined
    const pr = child(tx, 'a:bodyPr')
    const anchor = pr?.attrs.anchor ?? inherited?.anchor
    const body: TextBody = {
      paragraphs: [],
      autoHeight: !!child(pr, 'a:spAutoFit'),
      valign: anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top',
    }
    if (child(pr, 'a:normAutofit')) body.fit = 'shrink'
    const lIns = numAttr(pr, 'lIns')
    if (lIns !== undefined) body.padding = clamp(Math.round(this.px(lIns) * 100) / 100, 0, 500)
    const phType = ph?.attrs.type ?? (ph ? 'obj' : undefined)
    const bulletDefault = phType === 'body' || phType === 'obj'
    for (const p of kids(tx, 'a:p')) {
      const pPr = child(p, 'a:pPr')
      const para: Paragraph = { runs: [] }
      const algn = pPr?.attrs.algn
      if (algn === 'ctr') para.align = 'center'
      else if (algn === 'r') para.align = 'right'
      else if (algn === 'just' || algn === 'dist') para.align = 'justify'
      else if (algn === 'l') para.align = 'left'
      const lvl = numAttr(pPr, 'lvl')
      if (lvl) para.level = clamp(lvl, 0, 8)
      if (child(pPr, 'a:buNone')) para.bullet = 'none'
      else if (child(pPr, 'a:buAutoNum')) para.bullet = 'number'
      else if (child(pPr, 'a:buChar'))
        para.bullet = /^[-–—]$/.test(child(pPr, 'a:buChar')!.attrs.char ?? '') ? 'dash' : 'disc'
      else if (bulletDefault) {
        para.bullet = 'disc'
        this.count('inherited')
      }
      const pct = numAttr(path(pPr, 'a:lnSpc', 'a:spcPct'), 'val')
      if (pct) para.lineHeight = clamp(Math.round((pct / 100000) * 100) / 100, 0.5, 5)
      else if (path(pPr, 'a:lnSpc', 'a:spcPts')) this.count('spacing')
      const aft = numAttr(path(pPr, 'a:spcAft', 'a:spcPts'), 'val')
      if (aft !== undefined)
        para.spaceAfter = clamp(Math.round(this.px((aft / 100) * EMU_PER_PT) * 100) / 100, 0, 1000)
      const paras: Paragraph[] = [para]
      for (const r of kids(p)) {
        if (r.name === 'a:br') {
          paras.push({ ...para, runs: [] })
          continue
        }
        if (r.name !== 'a:r' && r.name !== 'a:fld') continue
        if (r.name === 'a:fld') this.count('fields')
        const text = textOf(child(r, 'a:t'))
        if (!text) continue
        paras[paras.length - 1].runs.push(this.run(text, child(r, 'a:rPr'), ctx))
      }
      body.paragraphs.push(...paras)
    }
    body.paragraphs = body.paragraphs.slice(0, 5000)
    return body
  }

  run(text: string, rPr: XmlElement | undefined, ctx: SlideCtx): TextRun {
    const run: TextRun = { text: text.slice(0, 100_000) }
    if (!rPr) return run
    if (rPr.attrs.b === '1' || rPr.attrs.b === 'true') run.bold = true
    if (rPr.attrs.i === '1' || rPr.attrs.i === 'true') run.italic = true
    if (rPr.attrs.u && rPr.attrs.u !== 'none') run.underline = true
    if (rPr.attrs.strike && rPr.attrs.strike !== 'noStrike') run.strike = true
    const base = numAttr(rPr, 'baseline')
    if (base) run.baseline = base > 0 ? 'super' : 'sub'
    const sz = numAttr(rPr, 'sz')
    if (sz) run.size = clamp(Math.round(this.px((sz / 100) * EMU_PER_PT) * 100) / 100, 1, 1000)
    const color = drawingColor(child(rPr, 'a:solidFill'), this.colors)
    if (color) run.color = color
    const hl = drawingColor(child(rPr, 'a:highlight'), this.colors)
    if (hl) run.highlight = hl
    let font = child(rPr, 'a:latin')?.attrs.typeface
    if (font === '+mj-lt') font = this.fonts.major
    else if (font === '+mn-lt') font = this.fonts.minor
    if (font && !font.startsWith('+')) run.font = font.slice(0, 200)
    const click = child(rPr, 'a:hlinkClick')
    if (click) {
      const rel = ctx.rels.get(click.attrs['r:id'] ?? '')
      if (rel?.external && isSafeLink(rel.target)) {
        run.link = rel.target.slice(0, 2000)
        this.count('links')
      } else if (rel?.external) this.count('unsafeLinks')
      else this.count('actions')
    }
    return run
  }

  connector(k: XmlElement, t: Xform, groupId: string | undefined, ctx: SlideCtx, out: SlideObject[]) {
    const nv = child(k, 'p:nvCxnSpPr') ?? child(k, 'p:nvSpPr')
    const spPr = child(k, 'p:spPr')
    const geo = this.geometry(child(spPr, 'a:xfrm'), t)
    const { o, shapeId } = this.base(nv, geo, groupId)
    if (shapeId) ctx.ids.set(shapeId, o.id)
    const ln = child(spPr, 'a:ln')
    const end = (e: XmlElement | undefined) => {
      const type = e?.attrs.type
      return !type || type === 'none' ? 'none' : type === 'oval' || type === 'diamond' ? 'dot' : 'arrow'
    }
    o.type = 'line'
    o.stroke = this.stroke(ln, child(k, 'p:style')) ?? { color: this.colors.dk1 ?? '#000000', width: 2 }
    const line: NonNullable<SlideObject['line']> & { _from?: string; _to?: string } = {
      start: end(child(ln, 'a:headEnd')),
      end: end(child(ln, 'a:tailEnd')),
    }
    if (geo.flipX) line.flipX = true
    if (geo.flipY) line.flipY = true
    const cnv = child(nv, 'p:cNvCxnSpPr')
    if (child(cnv, 'a:stCxn')) line._from = child(cnv, 'a:stCxn')!.attrs.id
    if (child(cnv, 'a:endCxn')) line._to = child(cnv, 'a:endCxn')!.attrs.id
    o.line = line
    const prst = child(spPr, 'a:prstGeom')?.attrs.prst
    if (prst && prst !== 'line' && prst !== 'straightConnector1') this.count('geometry')
    this.count('lines')
    out.push(o)
  }

  picture(k: XmlElement, t: Xform, groupId: string | undefined, ctx: SlideCtx, out: SlideObject[]) {
    const nv = child(k, 'p:nvPicPr')
    if (
      descendants(child(nv, 'p:nvPr'), 'a:videoFile').length ||
      descendants(child(nv, 'p:nvPr'), 'a:audioFile').length
    ) {
      this.count('media')
      return
    }
    const geo = this.geometry(path(k, 'p:spPr', 'a:xfrm'), t)
    const { o, shapeId } = this.base(nv, geo, groupId)
    if (shapeId) ctx.ids.set(shapeId, o.id)
    this.count('images')
    if (
      child(child(k, 'p:blipFill'), 'a:srcRect') &&
      Object.keys(child(child(k, 'p:blipFill'), 'a:srcRect')!.attrs).length
    )
      this.count('crops')
    const label = 'Image' + (o.alt ? ': ' + o.alt.slice(0, 200) : '')
    out.push({
      ...o,
      type: 'shape',
      shape: 'rect',
      name: 'Image placeholder',
      fill: '#eeeeee',
      stroke: { color: '#999999', width: 2, dash: true },
      text: {
        paragraphs: [{ runs: [{ text: label, color: '#666666', italic: true }], align: 'center' }],
        autoHeight: false,
        valign: 'middle',
      },
    })
  }

  frame(k: XmlElement, t: Xform, groupId: string | undefined, ctx: SlideCtx, out: SlideObject[]) {
    const nv = child(k, 'p:nvGraphicFramePr')
    const geo = this.geometry(child(k, 'p:xfrm'), t)
    const { o, shapeId } = this.base(nv, geo, groupId)
    if (shapeId) ctx.ids.set(shapeId, o.id)
    const data = path(k, 'a:graphic', 'a:graphicData')
    const tbl = child(data, 'a:tbl')
    if (tbl) {
      const grid = kids(child(tbl, 'a:tblGrid'), 'a:gridCol').map((g) => this.px(numAttr(g, 'w') ?? 0))
      const rows: string[][] = []
      let overflow = false
      for (const tr of kids(tbl, 'a:tr')) {
        if (rows.length >= 200) {
          overflow = true
          break
        }
        const row: string[] = []
        for (const tc of kids(tr, 'a:tc')) {
          if (row.length >= 50) {
            overflow = true
            break
          }
          if (
            tc.attrs.hMerge === '1' ||
            tc.attrs.vMerge === '1' ||
            tc.attrs.gridSpan ||
            tc.attrs.rowSpan
          )
            this.count('merged')
          const text =
            tc.attrs.hMerge === '1' || tc.attrs.vMerge === '1'
              ? ''
              : kids(child(tc, 'a:txBody'), 'a:p')
                  .map((p) =>
                    kids(p)
                      .map((r) => (r.name === 'a:br' ? '\n' : textOf(child(r, 'a:t'))))
                      .join(''),
                  )
                  .join('\n')
          row.push(text.slice(0, 10_000))
        }
        rows.push(row)
      }
      if (overflow) this.count('tableOverflow')
      const width = Math.max(1, ...rows.map((r) => r.length))
      for (const r of rows) while (r.length < width) r.push('')
      if (child(child(tbl, 'a:tblPr'), 'a:tableStyleId') || descendants(tbl, 'a:solidFill').length)
        this.count('tableStyle')
      out.push({
        ...o,
        type: 'table',
        table: {
          rows: rows.length ? rows : [['']],
          header: child(tbl, 'a:tblPr')?.attrs.firstRow === '1',
          colWidths: grid.slice(0, width).map((w) => clamp(Math.round(w * 100) / 100, 0, 100_000)),
        },
      })
      this.count('tables')
      return
    }
    const chartRef = child(data, 'c:chart')
    if (chartRef) return this.chart(chartRef, o, ctx, out)
    if (descendants(data, 'dgm:relIds').length || (data?.attrs.uri ?? '').includes('diagram'))
      this.count('smartArt')
    else this.count('ole')
  }

  chart(ref: XmlElement, o: SlideObject, ctx: SlideCtx, out: SlideObject[]) {
    const rel = ctx.rels.get(ref.attrs['r:id'] ?? '')
    if (!rel || rel.external) return void this.count('unreadableCharts')
    ;(ctx.pendingCharts ??= []).push({ target: rel.target, id: o.id })
    out.push(o)
  }
}

type SlideCtx = {
  rels: Map<string, Rel>
  layout: LayoutInfo
  ids: Map<string, string>
  bodies: number
  part: string
  pendingCharts?: { target: string; id: string }[]
}

function chartObject(o: SlideObject, m: ChartModel): SlideObject {
  const labels = (m.series[0]?.labels ?? []).slice(0, 10_000).map((l) => l.slice(0, 500))
  return {
    ...o,
    type: 'chart',
    chart: {
      type: m.type,
      title: m.title.slice(0, 500),
      labels,
      series: m.series.slice(0, 50).map((s) => ({
        name: s.name.slice(0, 500),
        values: s.values.slice(0, 10_000),
        ...(s.color ? { color: s.color } : {}),
      })),
    },
  }
}

/** Convert an opened PPTX package to a native presentation. */
export async function readPptx(
  pkg: OpcPackage,
): Promise<{ file: SlidesFile; report: ConversionReport }> {
  return new PptxReader(pkg).read()
}

/* ───────────────────────── Export ───────────────────────── */

const P_NS = { 'xmlns:a': NS_URI.a, 'xmlns:r': NS_URI.r, 'xmlns:p': NS_URI.p }
const PML = 'application/vnd.openxmlformats-officedocument.presentationml.'
const TABLE_STYLE = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}'

function guid() {
  const hex = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  )
    .join('')
    .toUpperCase()
  return (
    '{' +
    hex.slice(0, 8) +
    '-' +
    hex.slice(8, 12) +
    '-' +
    hex.slice(12, 16) +
    '-' +
    hex.slice(16, 20) +
    '-' +
    hex.slice(20) +
    '}'
  )
}

function themeXml(theme: Theme, name = 'DevDrive') {
  const c = theme.colors
  const clr = (tag: string, hex: string) =>
    el('a:' + tag, null, el('a:srgbClr', { val: ooxmlColor(hex) }))
  const major = firstFont(theme.fonts.heading) ?? 'Calibri',
    minor = firstFont(theme.fonts.body) ?? 'Calibri'
  const solid = el('a:solidFill', null, el('a:schemeClr', { val: 'phClr' }))
  const ln = (w: number) =>
    el('a:ln', { w, cap: 'flat', cmpd: 'sng', algn: 'ctr' }, solid, el('a:prstDash', { val: 'solid' }))
  return xmlDoc(
    el(
      'a:theme',
      { 'xmlns:a': NS_URI.a, name: theme.name || name },
      el(
        'a:themeElements',
        null,
        el(
          'a:clrScheme',
          { name: theme.name || name },
          clr('dk1', c.text),
          clr('lt1', c.background),
          clr('dk2', c.muted),
          clr('lt2', '#f2f2f2'),
          clr('accent1', c.accent),
          clr('accent2', c.accent2),
          clr('accent3', c.accent3),
          clr('accent4', c.heading),
          clr('accent5', c.muted),
          clr('accent6', c.accent),
          clr('hlink', c.accent2),
          clr('folHlink', c.muted),
        ),
        el(
          'a:fontScheme',
          { name: theme.name || name },
          el(
            'a:majorFont',
            null,
            el('a:latin', { typeface: major }),
            el('a:ea', { typeface: '' }),
            el('a:cs', { typeface: '' }),
          ),
          el(
            'a:minorFont',
            null,
            el('a:latin', { typeface: minor }),
            el('a:ea', { typeface: '' }),
            el('a:cs', { typeface: '' }),
          ),
        ),
        el(
          'a:fmtScheme',
          { name: theme.name || name },
          el('a:fillStyleLst', null, solid, solid, solid),
          el('a:lnStyleLst', null, ln(6350), ln(12700), ln(19050)),
          el(
            'a:effectStyleLst',
            null,
            [1, 2, 3].map(() => el('a:effectStyle', null, el('a:effectLst'))),
          ),
          el('a:bgFillStyleLst', null, solid, solid, solid),
        ),
      ),
      el('a:objectDefaults'),
      el('a:extraClrSchemeLst'),
    ),
  )
}

type ExportCtx = {
  emu: number
  report: ReportBuilder
  counts: Record<string, number>
  rels: { id: string; type: string; target: string; external?: boolean }[]
  /** Object ID → shape ID on the slide being written (for connector attachments). */
  shapeIds?: Map<string, number>
}
const cnt = (ctx: ExportCtx, k: string, n = 1) => (ctx.counts[k] = (ctx.counts[k] ?? 0) + n)
const E = (ctx: ExportCtx, px: number) => Math.round(px * ctx.emu)

function relId(ctx: ExportCtx, type: string, target: string, external = false) {
  const found = ctx.rels.find((r) => r.type === type && r.target === target)
  if (found) return found.id
  const id = 'rId' + (ctx.rels.length + 1)
  ctx.rels.push({ id, type, target, external })
  return id
}

function xfrmXml(ctx: ExportCtx, o: SlideObject, tag = 'a:xfrm') {
  const rot = Math.round((((o.rotation % 360) + 360) % 360) * 60000)
  return el(
    tag,
    {
      rot: rot || undefined,
      flipH: o.line?.flipX ? 1 : undefined,
      flipV: o.line?.flipY ? 1 : undefined,
    },
    el('a:off', { x: E(ctx, o.x), y: E(ctx, o.y) }),
    el('a:ext', { cx: Math.max(0, E(ctx, o.w)), cy: Math.max(0, E(ctx, o.h)) }),
  )
}

function solidXml(color: string, opacity?: number) {
  return el(
    'a:solidFill',
    null,
    el(
      'a:srgbClr',
      { val: ooxmlColor(color) },
      opacity !== undefined && opacity < 1 ? el('a:alpha', { val: Math.round(opacity * 100000) }) : '',
    ),
  )
}

function runXml(ctx: ExportCtx, r: TextRun): string {
  const sz = r.size ? clamp(Math.round(((r.size * ctx.emu) / EMU_PER_PT) * 100), 100, 400000) : undefined
  const link =
    r.link && isSafeLink(r.link) && !r.link.startsWith('#')
      ? relId(ctx, REL_TYPE.hyperlink, r.link, true)
      : undefined
  if (r.link && !link) cnt(ctx, 'droppedLinks')
  const font = firstFont(r.font)
  const rPr = el(
    'a:rPr',
    {
      lang: 'en-US',
      sz,
      b: r.bold ? 1 : undefined,
      i: r.italic ? 1 : undefined,
      u: r.underline ? 'sng' : undefined,
      strike: r.strike ? 'sngStrike' : undefined,
      baseline: r.baseline === 'super' ? 30000 : r.baseline === 'sub' ? -25000 : undefined,
      dirty: 0,
    },
    r.color ? solidXml(r.color) : '',
    r.highlight ? el('a:highlight', null, el('a:srgbClr', { val: ooxmlColor(r.highlight) })) : '',
    font ? el('a:latin', { typeface: font }) : '',
    link ? el('a:hlinkClick', { 'r:id': link }) : '',
  )
  return r.text
    .split('\n')
    .map((t, i) => (i ? el('a:br', null, rPr) : '') + (t ? el('a:r', null, rPr, textEl('a:t', t)) : ''))
    .join('')
}

function paragraphXml(ctx: ExportCtx, p: Paragraph): string {
  const lvl = p.level ?? 0
  const bullet = p.bullet ?? 'none'
  const bu =
    bullet === 'disc'
      ? el('a:buChar', { char: '•' })
      : bullet === 'dash'
        ? el('a:buChar', { char: '–' })
        : bullet === 'number'
          ? el('a:buAutoNum', { type: 'arabicPeriod' })
          : el('a:buNone')
  const indent = bullet !== 'none'
  const pPr = el(
    'a:pPr',
    {
      marL: indent ? (lvl + 1) * 342900 : lvl ? lvl * 342900 : undefined,
      indent: indent ? -342900 : undefined,
      lvl: lvl || undefined,
      algn:
        p.align === 'center'
          ? 'ctr'
          : p.align === 'right'
            ? 'r'
            : p.align === 'justify'
              ? 'just'
              : p.align === 'left'
                ? 'l'
                : undefined,
    },
    p.lineHeight ? el('a:lnSpc', null, el('a:spcPct', { val: Math.round(p.lineHeight * 100000) })) : '',
    p.spaceAfter !== undefined
      ? el(
          'a:spcAft',
          null,
          el('a:spcPts', { val: Math.round(((p.spaceAfter * ctx.emu) / EMU_PER_PT) * 100) }),
        )
      : '',
    bu,
  )
  return el(
    'a:p',
    null,
    pPr,
    p.runs.map((r) => runXml(ctx, r)).join(''),
    el('a:endParaRPr', { lang: 'en-US', dirty: 0 }),
  )
}

function textBodyXml(ctx: ExportCtx, body: TextBody | undefined, tag = 'p:txBody'): string {
  const pad = body?.padding !== undefined ? E(ctx, body.padding) : undefined
  const bodyPr = el(
    'a:bodyPr',
    {
      wrap: 'square',
      lIns: pad,
      tIns: pad,
      rIns: pad,
      bIns: pad,
      rtlCol: 0,
      anchor: body?.valign === 'middle' ? 'ctr' : body?.valign === 'bottom' ? 'b' : 't',
    },
    body?.autoHeight
      ? el('a:spAutoFit')
      : body?.fit === 'shrink'
        ? el('a:normAutofit')
        : el('a:noAutofit'),
  )
  const paras = body?.paragraphs.length ? body.paragraphs : [{ runs: [] }]
  return el(
    tag,
    null,
    bodyPr,
    el('a:lstStyle'),
    paras.map((p) => paragraphXml(ctx, p as Paragraph)),
  )
}

const PH_TYPE: Record<NonNullable<SlideObject['placeholder']>, { type?: string; idx?: number }> = {
  title: { type: 'title' },
  subtitle: { type: 'subTitle', idx: 1 },
  body: { idx: 1 },
  body2: { idx: 2 },
  image: { type: 'pic', idx: 3 },
  chart: { type: 'chart', idx: 4 },
  footer: { type: 'ftr', idx: 5 },
}

function objectXml(
  ctx: ExportCtx,
  o: SlideObject,
  id: number,
  files: ZipInput[],
  overrides: Record<string, string>,
  chartNo: { n: number },
): string {
  const name = o.name ?? (o.placeholder ? o.placeholder : o.type) + ' ' + id
  const geom = (prst: string, radius?: number) =>
    el(
      'a:prstGeom',
      { prst },
      el(
        'a:avLst',
        null,
        prst === 'roundRect' && radius !== undefined && Math.min(o.w, o.h) > 0
          ? el('a:gd', {
              name: 'adj',
              fmla: 'val ' + Math.round(clamp(radius / Math.min(o.w, o.h), 0, 0.5) * 100000),
            })
          : '',
      ),
    )
  const shadow = o.shadow
    ? el(
        'a:effectLst',
        null,
        el(
          'a:outerShdw',
          {
            blurRad: E(ctx, o.shadow.blur),
            dist: E(ctx, Math.hypot(o.shadow.x, o.shadow.y)),
            dir: Math.round(
              (((Math.atan2(o.shadow.y, o.shadow.x) * 180) / Math.PI + 360) % 360) * 60000,
            ),
            algn: 'ctr',
            rotWithShape: 0,
          },
          el('a:srgbClr', { val: ooxmlColor(o.shadow.color) }, el('a:alpha', { val: 40000 })),
        ),
      )
    : ''
  const lnXml = (stroke: SlideObject['stroke'], ends = '') =>
    stroke
      ? el(
          'a:ln',
          { w: E(ctx, stroke.width) },
          solidXml(stroke.color),
          stroke.dash ? el('a:prstDash', { val: 'dash' }) : '',
          ends,
        )
      : el('a:ln', null, el('a:noFill'))
  if (o.group) cnt(ctx, 'groups')
  if (o.type === 'line') {
    cnt(ctx, 'lines')
    const end = (v: string) =>
      v === 'arrow' ? { type: 'triangle' } : v === 'dot' ? { type: 'oval' } : null
    const head = end(o.line?.start ?? 'none'),
      tail = end(o.line?.end ?? 'none')
    if (o.line?.from || o.line?.to) cnt(ctx, 'connections')
    return el(
      'p:cxnSp',
      null,
      el(
        'p:nvCxnSpPr',
        null,
        el('p:cNvPr', { id, name }),
        el(
          'p:cNvCxnSpPr',
          null,
          o.line?.from && ctx.shapeIds?.has(o.line.from)
            ? el('a:stCxn', { id: ctx.shapeIds.get(o.line.from), idx: 0 })
            : '',
          o.line?.to && ctx.shapeIds?.has(o.line.to)
            ? el('a:endCxn', { id: ctx.shapeIds.get(o.line.to), idx: 0 })
            : '',
        ),
        el('p:nvPr'),
      ),
      el(
        'p:spPr',
        null,
        xfrmXml(ctx, o),
        geom('straightConnector1'),
        el('a:noFill'),
        lnXml(
          o.stroke ?? { color: '#000000', width: 2 },
          (head ? el('a:headEnd', head) : '') + (tail ? el('a:tailEnd', tail) : ''),
        ),
      ),
    )
  }
  if (o.type === 'table' && o.table) {
    cnt(ctx, 'tables')
    const cols = Math.max(1, ...o.table.rows.map((r) => r.length))
    const widths = Array.from({ length: cols }, (_, i) => o.table!.colWidths?.[i] ?? o.w / cols)
    const rowH = o.table.rows.length ? o.h / o.table.rows.length : o.h
    const cell = (text: string) =>
      el(
        'a:tc',
        null,
        el(
          'a:txBody',
          null,
          el('a:bodyPr'),
          el('a:lstStyle'),
          (text ? text.split('\n') : ['']).map((line) =>
            el(
              'a:p',
              null,
              line ? el('a:r', null, el('a:rPr', { lang: 'en-US', dirty: 0 }), textEl('a:t', line)) : '',
              el('a:endParaRPr', { lang: 'en-US', dirty: 0 }),
            ),
          ),
        ),
        el('a:tcPr'),
      )
    return el(
      'p:graphicFrame',
      null,
      el(
        'p:nvGraphicFramePr',
        null,
        el('p:cNvPr', { id, name, descr: o.alt }),
        el('p:cNvGraphicFramePr', null, el('a:graphicFrameLocks', { noGrp: 1 })),
        el('p:nvPr'),
      ),
      xfrmXml(ctx, o, 'p:xfrm'),
      el(
        'a:graphic',
        null,
        el(
          'a:graphicData',
          { uri: 'http://schemas.openxmlformats.org/drawingml/2006/table' },
          el(
            'a:tbl',
            null,
            el(
              'a:tblPr',
              { firstRow: o.table.header ? 1 : undefined, bandRow: 1 },
              el('a:tableStyleId', null, TABLE_STYLE),
            ),
            el(
              'a:tblGrid',
              null,
              widths.map((w) => el('a:gridCol', { w: E(ctx, w) })),
            ),
            o.table.rows.map((r) =>
              el(
                'a:tr',
                { h: E(ctx, rowH) },
                Array.from({ length: cols }, (_, i) => cell(r[i] ?? '')),
              ),
            ),
          ),
        ),
      ),
    )
  }
  if (o.type === 'chart' && o.chart) {
    cnt(ctx, 'charts')
    if (o.chart.source) cnt(ctx, 'liveCharts')
    chartNo.n++
    const part = 'ppt/charts/chart' + chartNo.n + '.xml'
    const model: ChartModel = {
      type: o.chart.type,
      title: o.chart.title,
      legend: o.chart.series.length > 1 || o.chart.type === 'pie' ? 'right' : 'none',
      series: o.chart.series.map((s) => ({
        name: s.name,
        labels: o.chart!.labels,
        values: s.values,
        color: s.color,
      })),
    }
    files.push({ name: part, data: chartPartXml(model) })
    overrides[part] = CHART_CT
    const rid = relId(ctx, REL_TYPE.chart, '../charts/chart' + chartNo.n + '.xml')
    return el(
      'p:graphicFrame',
      null,
      el(
        'p:nvGraphicFramePr',
        null,
        el('p:cNvPr', { id, name, descr: o.alt }),
        el('p:cNvGraphicFramePr'),
        el('p:nvPr'),
      ),
      xfrmXml(ctx, o, 'p:xfrm'),
      el(
        'a:graphic',
        null,
        el('a:graphicData', { uri: NS_URI.c }, el('c:chart', { 'xmlns:c': NS_URI.c, 'r:id': rid })),
      ),
    )
  }
  if (o.type === 'image' && o.image) {
    cnt(ctx, 'images')
    const c = o.image.crop
    if (c.l || c.t || c.r || c.b) cnt(ctx, 'crops')
    const marker =
      IMAGE_MARKER + o.image.item + ':' + [c.l, c.t, c.r, c.b].join(',') + ':' + o.image.mask
    return el(
      'p:sp',
      null,
      el(
        'p:nvSpPr',
        null,
        el('p:cNvPr', { id, name: marker, descr: o.alt }),
        el('p:cNvSpPr'),
        el('p:nvPr'),
      ),
      el(
        'p:spPr',
        null,
        xfrmXml(ctx, o),
        geom(o.image.mask === 'circle' ? 'ellipse' : o.image.mask === 'rounded' ? 'roundRect' : 'rect'),
        solidXml('#eeeeee'),
        lnXml({ color: '#999999', width: 2, dash: true }),
      ),
      textBodyXml(ctx, {
        paragraphs: [
          {
            runs: [
              {
                text: 'Image stored in DevDrive' + (o.alt ? ': ' + o.alt : ''),
                italic: true,
                color: '#666666',
              },
            ],
            align: 'center',
          },
        ],
        autoHeight: false,
        valign: 'middle',
      }),
    )
  }
  // Text, shapes and placeholders.
  const isShape = o.type === 'shape'
  cnt(ctx, isShape ? 'shapes' : 'text')
  const ph = o.placeholder ? PH_TYPE[o.placeholder] : undefined
  if (o.opacity !== undefined && o.opacity < 1 && (!o.fill || o.fill === 'none')) cnt(ctx, 'opacity')
  const fill = o.fill && o.fill !== 'none' ? solidXml(o.fill, o.opacity) : el('a:noFill')
  return el(
    'p:sp',
    null,
    el(
      'p:nvSpPr',
      null,
      el('p:cNvPr', { id, name, descr: o.alt }),
      el(
        'p:cNvSpPr',
        { txBox: !isShape && !ph ? 1 : undefined },
        ph ? el('a:spLocks', { noGrp: 1 }) : '',
      ),
      el('p:nvPr', null, ph ? el('p:ph', { type: ph.type, idx: ph.idx }) : ''),
    ),
    el(
      'p:spPr',
      null,
      xfrmXml(ctx, o),
      geom(isShape ? PRESET_OF[o.shape ?? 'rect'] : 'rect', o.radius),
      fill,
      lnXml(o.stroke),
      shadow,
    ),
    textBodyXml(ctx, o.text),
  )
}

function slideXml(
  ctx: ExportCtx,
  slide: Slide,
  files: ZipInput[],
  overrides: Record<string, string>,
  chartNo: { n: number },
) {
  ctx.shapeIds = new Map(slide.objects.map((o, i) => [o.id, i + 2]))
  const objs = slide.objects.map((o, i) => objectXml(ctx, o, i + 2, files, overrides, chartNo)).join('')
  const bg = slide.background?.color
    ? el('p:bg', null, el('p:bgPr', null, solidXml(slide.background.color), el('a:effectLst')))
    : ''
  if (slide.background?.image) cnt(ctx, 'bgImages')
  const tr = slide.transition && slide.transition.type !== 'none' ? slide.transition : undefined
  const spd = tr ? (tr.duration <= 500 ? 'fast' : tr.duration <= 750 ? 'med' : 'slow') : undefined
  const trXml = tr
    ? el(
        'p:transition',
        { spd },
        tr.type === 'fade'
          ? el('p:fade')
          : tr.type === 'push'
            ? el('p:push')
            : tr.type === 'zoom'
              ? el('p:zoom')
              : el('p:cover'),
      )
    : ''
  if (tr) cnt(ctx, 'transitions')
  if (slide.animations.length) cnt(ctx, 'animations', slide.animations.length)
  return xmlDoc(
    el(
      'p:sld',
      { ...P_NS, show: slide.skip ? 0 : undefined },
      el(
        'p:cSld',
        null,
        bg,
        el(
          'p:spTree',
          null,
          el('p:nvGrpSpPr', null, el('p:cNvPr', { id: 1, name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')),
          el(
            'p:grpSpPr',
            null,
            el(
              'a:xfrm',
              null,
              el('a:off', { x: 0, y: 0 }),
              el('a:ext', { cx: 0, cy: 0 }),
              el('a:chOff', { x: 0, y: 0 }),
              el('a:chExt', { cx: 0, cy: 0 }),
            ),
          ),
          objs,
        ),
      ),
      el('p:clrMapOvr', null, el('a:masterClrMapping')),
      trXml,
    ),
  )
}

const CLR_MAP = {
  bg1: 'lt1',
  tx1: 'dk1',
  bg2: 'lt2',
  tx2: 'dk2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
  hlink: 'hlink',
  folHlink: 'folHlink',
}
const emptyTree = (extra = '') =>
  el(
    'p:spTree',
    null,
    el('p:nvGrpSpPr', null, el('p:cNvPr', { id: 1, name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')),
    el(
      'p:grpSpPr',
      null,
      el(
        'a:xfrm',
        null,
        el('a:off', { x: 0, y: 0 }),
        el('a:ext', { cx: 0, cy: 0 }),
        el('a:chOff', { x: 0, y: 0 }),
        el('a:chExt', { cx: 0, cy: 0 }),
      ),
    ),
    extra,
  )

function placeholderSp(ctx: ExportCtx, o: SlideObject, id: number) {
  const ph = o.placeholder ? PH_TYPE[o.placeholder] : { idx: id }
  return el(
    'p:sp',
    null,
    el(
      'p:nvSpPr',
      null,
      el('p:cNvPr', { id, name: o.name ?? 'Placeholder ' + id }),
      el('p:cNvSpPr', null, el('a:spLocks', { noGrp: 1 })),
      el('p:nvPr', null, el('p:ph', { type: ph.type, idx: ph.idx })),
    ),
    el('p:spPr', null, xfrmXml(ctx, o)),
    textBodyXml(ctx, { paragraphs: [{ runs: [] }], autoHeight: false, valign: o.text?.valign ?? 'top' }),
  )
}

function levelStyles(sizePt: number, bullet: boolean) {
  return Array.from({ length: 9 }, (_, l) =>
    el(
      'a:lvl' + (l + 1) + 'pPr',
      { marL: bullet ? (l + 1) * 342900 : 0, indent: bullet ? -342900 : 0, algn: 'l' },
      bullet ? el('a:buChar', { char: '•' }) : el('a:buNone'),
      el(
        'a:defRPr',
        { sz: Math.round(sizePt * 100) },
        el('a:solidFill', null, el('a:schemeClr', { val: 'tx1' })),
        el('a:latin', { typeface: bullet ? '+mn-lt' : '+mj-lt' }),
      ),
    ),
  )
}

/** Convert a native presentation to PPTX parts. */
export function writePptx(
  file: SlidesFile,
  title = '',
): { files: ZipInput[]; report: ConversionReport } {
  const report = new ReportBuilder()
  const emu = SLIDE_EMU_WIDTH / file.size.width
  const cx = SLIDE_EMU_WIDTH,
    cy = clamp(Math.round(file.size.height * emu), 914400, 51206400)
  const counts: Record<string, number> = {}
  const files: ZipInput[] = []
  const overrides: Record<string, string> = {
    'ppt/presentation.xml': PML + 'presentation.main+xml',
    'ppt/presProps.xml': PML + 'presProps+xml',
    'ppt/viewProps.xml': PML + 'viewProps+xml',
    'ppt/tableStyles.xml': PML + 'tableStyles+xml',
    'ppt/theme/theme1.xml': 'application/vnd.openxmlformats-officedocument.theme+xml',
    'ppt/theme/theme2.xml': 'application/vnd.openxmlformats-officedocument.theme+xml',
    'ppt/slideMasters/slideMaster1.xml': PML + 'slideMaster+xml',
    'ppt/notesMasters/notesMaster1.xml': PML + 'notesMaster+xml',
    'docProps/core.xml': CORE_TYPE,
  }
  const base: ExportCtx = { emu, report, counts, rels: [] }
  const pxToPt = (px: number) => (px * emu) / EMU_PER_PT

  // Layouts: one per native layout (at least one).
  const layouts = file.layouts.length ? file.layouts : defaultLayouts().filter((l) => l.kind === 'blank')
  const layoutIndex = new Map<string, number>()
  layouts.forEach((layout, i) => {
    layoutIndex.set(layout.id, i + 1)
    const ctx: ExportCtx = { ...base, rels: [] }
    const phs = layout.objects
      .filter((o) => o.placeholder)
      .map((o, j) => placeholderSp(ctx, o, j + 2))
      .join('')
    files.push({
      name: 'ppt/slideLayouts/slideLayout' + (i + 1) + '.xml',
      data: xmlDoc(
        el(
          'p:sldLayout',
          { ...P_NS, type: NATIVE_LAYOUT_TYPE[layout.kind], preserve: 1 },
          el('p:cSld', { name: layout.name }, emptyTree(phs)),
          el('p:clrMapOvr', null, el('a:masterClrMapping')),
        ),
      ),
    })
    files.push({
      name: 'ppt/slideLayouts/_rels/slideLayout' + (i + 1) + '.xml.rels',
      data: relsXml([
        { id: 'rId1', type: REL_TYPE.slideMaster, target: '../slideMasters/slideMaster1.xml' },
      ]),
    })
    overrides['ppt/slideLayouts/slideLayout' + (i + 1) + '.xml'] = PML + 'slideLayout+xml'
  })

  // Master with text styles matching DevDrive's placeholder defaults.
  const masterCtx: ExportCtx = { ...base, rels: [] }
  const W = file.size.width,
    H = file.size.height
  const masterPhs =
    placeholderSp(
      masterCtx,
      { id: 'm1', type: 'text', placeholder: 'title', x: 120, y: 80, w: W - 240, h: 160, rotation: 0 },
      2,
    ) +
    placeholderSp(
      masterCtx,
      {
        id: 'm2',
        type: 'text',
        placeholder: 'body',
        x: 120,
        y: 280,
        w: W - 240,
        h: H - 380,
        rotation: 0,
      },
      3,
    )
  files.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    data: xmlDoc(
      el(
        'p:sldMaster',
        P_NS,
        el(
          'p:cSld',
          null,
          el('p:bg', null, el('p:bgRef', { idx: 1001 }, el('a:schemeClr', { val: 'bg1' }))),
          emptyTree(masterPhs),
        ),
        el('p:clrMap', CLR_MAP),
        el(
          'p:sldLayoutIdLst',
          null,
          layouts.map((_, i) => el('p:sldLayoutId', { id: 2147483649 + i, 'r:id': 'rId' + (i + 1) })),
        ),
        el(
          'p:txStyles',
          null,
          el('p:titleStyle', null, levelStyles(pxToPt(placeholderSize.title), false)),
          el('p:bodyStyle', null, levelStyles(pxToPt(placeholderSize.body), true)),
          el('p:otherStyle', null, levelStyles(pxToPt(placeholderSize.body), false)),
        ),
      ),
    ),
  })
  files.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    data: relsXml([
      ...layouts.map((_, i) => ({
        id: 'rId' + (i + 1),
        type: REL_TYPE.slideLayout,
        target: '../slideLayouts/slideLayout' + (i + 1) + '.xml',
      })),
      { id: 'rId' + (layouts.length + 1), type: REL_TYPE.theme, target: '../theme/theme1.xml' },
    ]),
  })
  files.push({ name: 'ppt/theme/theme1.xml', data: themeXml(file.theme) })
  files.push({ name: 'ppt/theme/theme2.xml', data: themeXml(file.theme, 'Notes') })
  // Notes master.
  const notesCtx: ExportCtx = { ...base, emu: 6858000 / 960, rels: [] }
  files.push({
    name: 'ppt/notesMasters/notesMaster1.xml',
    data: xmlDoc(
      el(
        'p:notesMaster',
        P_NS,
        el(
          'p:cSld',
          null,
          emptyTree(
            el(
              'p:sp',
              null,
              el(
                'p:nvSpPr',
                null,
                el('p:cNvPr', { id: 2, name: 'Slide Image' }),
                el('p:cNvSpPr', null, el('a:spLocks', { noGrp: 1, noRot: 1, noChangeAspect: 1 })),
                el('p:nvPr', null, el('p:ph', { type: 'sldImg', idx: 2 })),
              ),
              el(
                'p:spPr',
                null,
                xfrmXml(notesCtx, { id: 'n', type: 'shape', x: 60, y: 60, w: 840, h: 473, rotation: 0 }),
              ),
            ) +
              el(
                'p:sp',
                null,
                el(
                  'p:nvSpPr',
                  null,
                  el('p:cNvPr', { id: 3, name: 'Notes' }),
                  el('p:cNvSpPr', null, el('a:spLocks', { noGrp: 1 })),
                  el('p:nvPr', null, el('p:ph', { type: 'body', idx: 3 })),
                ),
                el(
                  'p:spPr',
                  null,
                  xfrmXml(notesCtx, {
                    id: 'n',
                    type: 'shape',
                    x: 60,
                    y: 580,
                    w: 840,
                    h: 600,
                    rotation: 0,
                  }),
                ),
                textBodyXml(notesCtx, { paragraphs: [{ runs: [] }], autoHeight: false, valign: 'top' }),
              ),
          ),
        ),
        el('p:clrMap', CLR_MAP),
      ),
    ),
  })
  files.push({
    name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
    data: relsXml([{ id: 'rId1', type: REL_TYPE.theme, target: '../theme/theme2.xml' }]),
  })

  // Slides.
  const chartNo = { n: 0 }
  const blankLayout = layouts.findIndex((l) => l.kind === 'blank') + 1 || 1
  file.slides.forEach((slide, i) => {
    const n = i + 1
    const ctx: ExportCtx = { ...base, rels: [] }
    relId(
      ctx,
      REL_TYPE.slideLayout,
      '../slideLayouts/slideLayout' + (layoutIndex.get(slide.layout ?? '') ?? blankLayout) + '.xml',
    )
    relId(ctx, REL_TYPE.notesSlide, '../notesSlides/notesSlide' + n + '.xml')
    files.push({
      name: 'ppt/slides/slide' + n + '.xml',
      data: slideXml(ctx, slide, files, overrides, chartNo),
    })
    files.push({ name: 'ppt/slides/_rels/slide' + n + '.xml.rels', data: relsXml(ctx.rels) })
    overrides['ppt/slides/slide' + n + '.xml'] = PML + 'slide+xml'
    // Notes slide (always present so PowerPoint shows an editable notes pane).
    const lines = slide.notes ? slide.notes.split('\n') : ['']
    if (slide.notes) cnt(ctx, 'notes')
    files.push({
      name: 'ppt/notesSlides/notesSlide' + n + '.xml',
      data: xmlDoc(
        el(
          'p:notes',
          P_NS,
          el(
            'p:cSld',
            null,
            emptyTree(
              el(
                'p:sp',
                null,
                el(
                  'p:nvSpPr',
                  null,
                  el('p:cNvPr', { id: 2, name: 'Slide Image' }),
                  el('p:cNvSpPr', null, el('a:spLocks', { noGrp: 1, noRot: 1, noChangeAspect: 1 })),
                  el('p:nvPr', null, el('p:ph', { type: 'sldImg' })),
                ),
                el('p:spPr'),
              ) +
                el(
                  'p:sp',
                  null,
                  el(
                    'p:nvSpPr',
                    null,
                    el('p:cNvPr', { id: 3, name: 'Notes' }),
                    el('p:cNvSpPr', null, el('a:spLocks', { noGrp: 1 })),
                    el('p:nvPr', null, el('p:ph', { type: 'body', idx: 1 })),
                  ),
                  el('p:spPr'),
                  el(
                    'p:txBody',
                    null,
                    el('a:bodyPr'),
                    el('a:lstStyle'),
                    lines.map((l) =>
                      el(
                        'a:p',
                        null,
                        l
                          ? el('a:r', null, el('a:rPr', { lang: 'en-US', dirty: 0 }), textEl('a:t', l))
                          : '',
                        el('a:endParaRPr', { lang: 'en-US' }),
                      ),
                    ),
                  ),
                ),
            ),
          ),
          el('p:clrMapOvr', null, el('a:masterClrMapping')),
        ),
      ),
    })
    files.push({
      name: 'ppt/notesSlides/_rels/notesSlide' + n + '.xml.rels',
      data: relsXml([
        { id: 'rId1', type: REL_TYPE.notesMaster, target: '../notesMasters/notesMaster1.xml' },
        { id: 'rId2', type: REL_TYPE.slide, target: '../slides/slide' + n + '.xml' },
      ]),
    })
    overrides['ppt/notesSlides/notesSlide' + n + '.xml'] = PML + 'notesSlide+xml'
  })

  // Presentation.
  const presRels: { id: string; type: string; target: string }[] = [
    { id: 'rId1', type: REL_TYPE.slideMaster, target: 'slideMasters/slideMaster1.xml' },
  ]
  file.slides.forEach((_, i) =>
    presRels.push({
      id: 'rId' + (i + 2),
      type: REL_TYPE.slide,
      target: 'slides/slide' + (i + 1) + '.xml',
    }),
  )
  const k = file.slides.length + 2
  presRels.push(
    { id: 'rId' + k, type: REL_TYPE.notesMaster, target: 'notesMasters/notesMaster1.xml' },
    { id: 'rId' + (k + 1), type: REL_TYPE.theme, target: 'theme/theme1.xml' },
    { id: 'rId' + (k + 2), type: REL_TYPE.presProps, target: 'presProps.xml' },
    { id: 'rId' + (k + 3), type: REL_TYPE.viewProps, target: 'viewProps.xml' },
    { id: 'rId' + (k + 4), type: REL_TYPE.tableStyles, target: 'tableStyles.xml' },
  )
  const sections: { name: string; ids: number[] }[] = []
  file.slides.forEach((s, i) => {
    if (s.section && (i === 0 || s.section !== file.slides[i - 1].section))
      sections.push({ name: s.section, ids: [] })
    else if (!sections.length && file.slides.some((x) => x.section))
      sections.push({ name: 'Default Section', ids: [] })
    sections[sections.length - 1]?.ids.push(256 + i)
  })
  if (sections.length) counts.sections = sections.length
  const sectionXml = sections.length
    ? el(
        'p:extLst',
        null,
        el(
          'p:ext',
          { uri: '{521415D9-36F7-43E2-AB2F-B90AF26B5E84}' },
          el(
            'p14:sectionLst',
            { 'xmlns:p14': NS_URI.p14 },
            sections.map((s) =>
              el(
                'p14:section',
                { name: s.name, id: guid() },
                el(
                  'p14:sldIdLst',
                  null,
                  s.ids.map((id) => el('p14:sldId', { id })),
                ),
              ),
            ),
          ),
        ),
      )
    : ''
  files.unshift(
    { name: '[Content_Types].xml', data: '' },
    {
      name: '_rels/.rels',
      data: relsXml([
        { id: 'rId1', type: REL_TYPE.officeDocument, target: 'ppt/presentation.xml' },
        { id: 'rId2', type: REL_TYPE.coreProps, target: 'docProps/core.xml' },
      ]),
    },
    {
      name: 'ppt/presentation.xml',
      data: xmlDoc(
        el(
          'p:presentation',
          { ...P_NS, saveSubsetFonts: 1 },
          el('p:sldMasterIdLst', null, el('p:sldMasterId', { id: 2147483648, 'r:id': 'rId1' })),
          el('p:notesMasterIdLst', null, el('p:notesMasterId', { 'r:id': 'rId' + k })),
          el(
            'p:sldIdLst',
            null,
            file.slides.map((_, i) => el('p:sldId', { id: 256 + i, 'r:id': 'rId' + (i + 2) })),
          ),
          el('p:sldSz', { cx, cy }),
          el('p:notesSz', { cx: 6858000, cy: 9144000 }),
          el('p:defaultTextStyle'),
          sectionXml,
        ),
      ),
    },
    { name: 'ppt/_rels/presentation.xml.rels', data: relsXml(presRels) },
    { name: 'ppt/presProps.xml', data: xmlDoc(el('p:presentationPr', P_NS)) },
    {
      name: 'ppt/viewProps.xml',
      data: xmlDoc(
        el('p:viewPr', P_NS, el('p:normalViewPr'), el('p:gridSpacing', { cx: 76200, cy: 76200 })),
      ),
    },
    {
      name: 'ppt/tableStyles.xml',
      data: xmlDoc(el('a:tblStyleLst', { 'xmlns:a': NS_URI.a, def: TABLE_STYLE })),
    },
    { name: 'docProps/core.xml', data: corePropsXml(title) },
  )
  files[0] = { name: '[Content_Types].xml', data: contentTypesXml(overrides) }

  const c = counts
  report.editable('Slides', file.slides.length)
  report.editable('Text boxes and placeholders', c.text ?? 0)
  report.editable('Shapes', c.shapes ?? 0)
  report.editable('Lines and connectors', c.lines ?? 0)
  report.editable('Tables', c.tables ?? 0)
  report.editable('Speaker notes', c.notes ?? 0)
  report.editable('Hidden slides', file.slides.filter((s) => s.skip).length)
  report.editable('Sections', c.sections ?? 0)
  report.approximated(
    'Charts',
    c.charts ?? 0,
    'Exported with their current values; PowerPoint cannot edit the data.',
  )
  report.approximated(
    'Linked charts',
    c.liveCharts ?? 0,
    'Exported as snapshots; the link to the spreadsheet stays in DevDrive.',
  )
  report.approximated('Transitions', c.transitions ?? 0, 'Mapped to the closest PowerPoint transition.')
  report.approximated('Groups', c.groups ?? 0, 'Exported as separate objects.')
  report.approximated(
    'Connections between shapes',
    c.connections ?? 0,
    'Lines stay attached; PowerPoint may move their ends to the nearest connection point.',
  )
  report.approximated('Theme', 1, 'Theme colors and fonts exported; fallback fonts are not.')
  report.approximated(
    'Transparent outlines and text',
    c.opacity ?? 0,
    'Transparency applies to fills only.',
  )
  report.unsupported(
    'Images',
    c.images ?? 0,
    'Not embedded; exported as labelled placeholders. DevDrive keeps the images and restores them on re-import.',
  )
  report.unsupported('Image cropping', c.crops ?? 0, 'Kept in the placeholder for re-import only.')
  report.unsupported('Background images', c.bgImages ?? 0, 'Not exported.')
  report.unsupported('Animations', c.animations ?? 0, 'Not exported.')
  report.unsupported('Links to other slides', c.droppedLinks ?? 0, 'Removed; the text is kept.')
  return { files, report: report.build() }
}

export { readPptx as importPptx }
