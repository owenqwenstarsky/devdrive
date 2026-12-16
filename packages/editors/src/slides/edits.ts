// Edits expressed as ID-addressed operations (model/ops.ts). Every function is pure: it reads the
// current model and returns the ops for session.apply, which records undo and broadcasts them.
// Lists are always addressed by element ID, never by index.
import { newId } from '../model/ids'
import { applyOps, del, ins, mov, set, type Op } from '../model/ops'
import type {
  Animation,
  Layout,
  Paragraph,
  Slide,
  SlideObject,
  SlidesFile,
  TextRun,
  Theme,
} from '../model/v2'
import { boundsOf, boxOf, round, unionRects, type Box, type Rect } from './geometry'
import { buildScene, layoutAsSlide, layoutOf, type Scene, type SceneEnv } from './scene'
import { expandSelection, units } from './selection'
import { alignOffsets, distributeOffsets, type AlignMode } from './transforms'

/** The object list an edit addresses: a slide's objects, or a layout's placeholders (master). */
export type Target = { path: string[]; objects: SlideObject[]; slide?: Slide; layout?: Layout }
export const slideTarget = (slide: Slide): Target => ({
  path: ['slides', slide.id, 'objects'],
  objects: slide.objects,
  slide,
})
export const layoutTarget = (layout: Layout): Target => ({
  path: ['layouts', layout.id, 'objects'],
  objects: layout.objects,
  layout,
})
const at = (t: Target, id: string, ...keys: string[]) => [...t.path, id, ...keys]
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Re-read a target from a (possibly newer) model. */
export function retarget(file: SlidesFile, t: Target): Target | undefined {
  if (t.path[0] === 'slides') {
    const s = file.slides.find((x) => x.id === t.path[1])
    return s && slideTarget(s)
  }
  const l = file.layouts.find((x) => x.id === t.path[1])
  return l && layoutTarget(l)
}

/** The scene for a target (slide or layout-as-slide). */
export function targetScene(file: SlidesFile, t: Target, env: SceneEnv = {}): Scene {
  return buildScene(file, t.slide ?? layoutAsSlide(t.layout!), 'edit', env)
}

/* ───────────────────────── Objects ───────────────────────── */

/** Set properties of one object. `undefined` removes a property. Unchanged values are skipped. */
export function setProps(t: Target, id: string, patch: Partial<SlideObject>): Op[] {
  const o = t.objects.find((x) => x.id === id)
  if (!o) return []
  const ops: Op[] = []
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id') continue
    if (same(o[k as keyof SlideObject], v)) continue
    ops.push(set(at(t, id, k), v))
  }
  return ops
}

export type Geometry = Partial<Box>

/**
 * Commit geometry for objects. Values are rounded for storage. Resizing a legacy natural image ends
 * natural sizing; changing the height of automatic-height text turns automatic height off.
 */
export function setGeometry(
  t: Target,
  patches: Record<string, Geometry>,
  opts: { resized?: boolean } = {},
): Op[] {
  const ops: Op[] = []
  for (const [id, g] of Object.entries(patches)) {
    const o = t.objects.find((x) => x.id === id)
    if (!o) continue
    for (const k of ['x', 'y', 'w', 'h', 'rotation'] as const) {
      const v = g[k]
      if (v === undefined) continue
      const r =
        k === 'rotation'
          ? round(((v % 360) + 360) % 360)
          : k === 'w' || k === 'h'
            ? Math.max(0, round(v))
            : round(v)
      if (!same(o[k] ?? 0, r)) ops.push(set(at(t, id, k), r))
    }
    if (opts.resized && o.image?.natural && (g.w !== undefined || g.h !== undefined))
      ops.push(set(at(t, id, 'image', 'natural'), false))
    if (opts.resized && o.text?.autoHeight && g.h !== undefined && Math.abs(g.h - o.h) > 0.5)
      ops.push(set(at(t, id, 'text', 'autoHeight'), false))
  }
  return ops
}

/** Insert objects on top (end of the list), in order. */
export function insertObjects(t: Target, objs: SlideObject[], after?: string | null): Op[] {
  let prev = after !== undefined ? after : (t.objects[t.objects.length - 1]?.id ?? null)
  return objs.map((o) => {
    const op = ins(t.path, o, prev)
    prev = o.id
    return op
  })
}

/**
 * Delete objects. Animations of deleted objects go too, and connectors attached to them detach in
 * place (keeping their current rendered geometry from `scene`).
 */
export function deleteObjects(t: Target, ids: string[], scene?: Scene): Op[] {
  const gone = new Set(ids)
  const ops: Op[] = ids.filter((id) => t.objects.some((o) => o.id === id)).map((id) => del(t.path, id))
  for (const o of t.objects) {
    if (gone.has(o.id) || !o.line) continue
    const from = o.line.from && gone.has(o.line.from),
      to = o.line.to && gone.has(o.line.to)
    if (!from && !to) continue
    const s = scene?.objects.find((x) => x.id === o.id)
    if (s?.line) {
      const flipX = s.line.b.x < s.line.a.x,
        flipY = s.line.b.y < s.line.a.y
      ops.push(...setGeometry(t, { [o.id]: { x: s.x, y: s.y, w: s.w, h: s.h } }))
      ops.push(
        set(at(t, o.id, 'line'), {
          ...o.line,
          from: from ? undefined : o.line.from,
          to: to ? undefined : o.line.to,
          flipX,
          flipY,
        }),
      )
    } else
      ops.push(
        set(at(t, o.id, 'line'), {
          ...o.line,
          from: from ? undefined : o.line.from,
          to: to ? undefined : o.line.to,
        }),
      )
  }
  if (t.slide)
    for (const a of t.slide.animations)
      if (gone.has(a.object)) ops.push(del(['slides', t.slide.id, 'animations'], a.id))
  return ops
}

/**
 * Copies of objects with fresh IDs. Groups copied whole get a new group ID; connectors keep their
 * attachment when the attached object is copied too, otherwise they detach. `taken` avoids collisions.
 */
export function cloneObjects(
  objs: SlideObject[],
  offset = 0,
  taken: Iterable<string> = [],
): SlideObject[] {
  const used = new Set(taken)
  const fresh = () => {
    let id = newId('o')
    while (used.has(id)) id = newId('o')
    used.add(id)
    return id
  }
  const ids = new Map(objs.map((o) => [o.id, fresh()]))
  const groups = new Map<string, string>()
  for (const o of objs) if (o.group && !groups.has(o.group)) groups.set(o.group, newId('g'))
  const groupCount = new Map<string, number>()
  for (const o of objs) if (o.group) groupCount.set(o.group, (groupCount.get(o.group) ?? 0) + 1)
  return objs.map((o) => {
    const c: SlideObject = structuredClone(o)
    c.id = ids.get(o.id)!
    c.x = round(o.x + offset)
    c.y = round(o.y + offset)
    if (o.group) {
      if ((groupCount.get(o.group) ?? 0) > 1) c.group = groups.get(o.group)
      else delete c.group
    }
    if (c.line) {
      if (c.line.from) c.line.from = ids.get(c.line.from)
      if (c.line.to) c.line.to = ids.get(c.line.to)
      if (!c.line.from) delete c.line.from
      if (!c.line.to) delete c.line.to
    }
    return c
  })
}

/** Duplicate objects (with their groups) on top, offset slightly. Returns ops and the new IDs. */
export function duplicateObjects(t: Target, ids: string[], offset = 20) {
  const all = expandSelection(t.objects, ids)
  const src = t.objects.filter((o) => all.includes(o.id))
  const copies = cloneObjects(
    src,
    offset,
    t.objects.map((o) => o.id),
  )
  return { ops: insertObjects(t, copies), ids: copies.map((c) => c.id), objects: copies }
}

/**
 * Ops that turn list order `before` into `after` with the fewest moves: elements on a longest
 * increasing subsequence stay, the rest move after their new predecessor.
 */
export function reorderOps(path: string[], before: string[], after: string[]): Op[] {
  const pos = new Map(before.map((id, i) => [id, i]))
  const seq = after.map((id) => pos.get(id) ?? -1)
  const keep = lis(seq)
  const ops: Op[] = []
  after.forEach((id, i) => {
    if (!keep.has(i)) ops.push(mov(path, id, i ? after[i - 1] : null, after[i + 1] ?? null))
  })
  return ops
}

/** Indices of one longest strictly increasing subsequence. */
function lis(seq: number[]): Set<number> {
  const tails: number[] = [],
    prev = new Array<number>(seq.length).fill(-1)
  for (let i = 0; i < seq.length; i++) {
    let lo = 0,
      hi = tails.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (seq[tails[m]] < seq[i]) lo = m + 1
      else hi = m
    }
    if (lo) prev[i] = tails[lo - 1]
    tails[lo] = i
  }
  const out = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i)
  return out
}

export type OrderMove = 'front' | 'back' | 'forward' | 'backward'

/** New z-order for moving the selection. Groups move as blocks. */
export function reorderList(
  objects: Pick<SlideObject, 'id' | 'group'>[],
  ids: string[],
  how: OrderMove,
): string[] {
  const sel = new Set(expandSelection(objects, ids))
  const order = objects.map((o) => o.id)
  if (how === 'front') return [...order.filter((i) => !sel.has(i)), ...order.filter((i) => sel.has(i))]
  if (how === 'back') return [...order.filter((i) => sel.has(i)), ...order.filter((i) => !sel.has(i))]
  // Blocks: consecutive members of one group, or single objects.
  const groupOf = new Map(objects.map((o) => [o.id, o.group]))
  const blocks: string[][] = []
  for (const id of order) {
    const g = groupOf.get(id)
    const last = blocks[blocks.length - 1]
    if (g && last && groupOf.get(last[0]) === g) last.push(id)
    else blocks.push([id])
  }
  const picked = (b: string[]) => b.some((i) => sel.has(i))
  if (how === 'forward')
    for (let i = blocks.length - 2; i >= 0; i--) {
      if (picked(blocks[i]) && !picked(blocks[i + 1]))
        [blocks[i], blocks[i + 1]] = [blocks[i + 1], blocks[i]]
    }
  else
    for (let i = 1; i < blocks.length; i++) {
      if (picked(blocks[i]) && !picked(blocks[i - 1]))
        [blocks[i], blocks[i - 1]] = [blocks[i - 1], blocks[i]]
    }
  return blocks.flat()
}

export function orderObjects(t: Target, ids: string[], how: OrderMove): Op[] {
  return reorderOps(
    t.path,
    t.objects.map((o) => o.id),
    reorderList(t.objects, ids, how),
  )
}

/** Group objects into one flat group, made contiguous just below the topmost member. */
export function groupObjects(t: Target, ids: string[]) {
  const members = expandSelection(t.objects, ids)
  if (units(t.objects, members).length < 2) return { ops: [] as Op[], group: undefined }
  const group = newId('g')
  const ops: Op[] = members.map((id) => set(at(t, id, 'group'), group))
  const order = t.objects.map((o) => o.id)
  const top = order.reduce((m, id, i) => (members.includes(id) ? i : m), -1)
  const rest = order.filter((id) => !members.includes(id))
  const below = order.slice(0, top + 1).filter((id) => !members.includes(id)).length
  const next = [...rest.slice(0, below), ...members, ...rest.slice(below)]
  ops.push(...reorderOps(t.path, order, next))
  return { ops, group }
}

export function ungroupObjects(t: Target, ids: string[]): Op[] {
  return expandSelection(t.objects, ids)
    .filter((id) => t.objects.find((o) => o.id === id)?.group)
    .map((id) => set(at(t, id, 'group'), undefined))
}

/** Rendered bounds per selection unit (group or object). */
function unitBounds(scene: Scene, groups: string[][]): Rect[] {
  return groups.map((g) =>
    unionRects(scene.objects.filter((o) => g.includes(o.id)).map((o) => boundsOf(boxOf(o))))!,
  )
}

function moveUnits(
  t: Target,
  scene: Scene,
  groups: string[][],
  offsets: { x: number; y: number }[],
): Op[] {
  const patches: Record<string, Geometry> = {}
  groups.forEach((g, i) => {
    const d = offsets[i]
    if (!d.x && !d.y) return
    for (const id of g) {
      const o = t.objects.find((x) => x.id === id)
      if (!o || o.locked) continue
      patches[id] = { x: o.x + d.x, y: o.y + d.y }
    }
  })
  return setGeometry(t, patches)
}

/** Align selection units to each other (2+ units) or to the slide (1 unit). */
export function alignObjects(t: Target, scene: Scene, ids: string[], mode: AlignMode): Op[] {
  const groups = units(t.objects, expandSelection(t.objects, ids))
  if (!groups.length) return []
  const bounds = unitBounds(scene, groups)
  const ref = groups.length > 1 ? unionRects(bounds)! : { x: 0, y: 0, w: scene.width, h: scene.height }
  return moveUnits(t, scene, groups, alignOffsets(bounds, mode, ref))
}

/** Equal gaps between three or more selection units. */
export function distributeObjects(t: Target, scene: Scene, ids: string[], axis: 'x' | 'y'): Op[] {
  const groups = units(t.objects, expandSelection(t.objects, ids))
  if (groups.length < 3) return []
  return moveUnits(t, scene, groups, distributeOffsets(unitBounds(scene, groups), axis))
}

/** Move objects by a logical offset (keyboard nudge). Locked objects stay. */
export function nudgeObjects(t: Target, ids: string[], dx: number, dy: number): Op[] {
  const patches: Record<string, Geometry> = {}
  for (const id of expandSelection(t.objects, ids)) {
    const o = t.objects.find((x) => x.id === id)
    if (o && !o.locked) patches[id] = { x: o.x + dx, y: o.y + dy }
  }
  return setGeometry(t, patches)
}

/**
 * Keep stored geometry in step with what renders after an edit: attached connectors, automatic
 * height text and natural images. `after` is the model with the edit applied.
 */
export function derivedOps(after: SlidesFile, t: Target, env: SceneEnv = {}): Op[] {
  const next = retarget(after, t)
  if (!next) return []
  const scene = targetScene(after, next, env)
  const ops: Op[] = []
  for (const o of next.objects) {
    const s = scene.objects.find((x) => x.id === o.id)
    if (!s) continue
    if (o.line && (o.line.from || o.line.to) && s.line) {
      ops.push(...setGeometry(next, { [o.id]: { x: s.x, y: s.y, w: s.w, h: s.h } }))
      const flipX = s.line.b.x < s.line.a.x,
        flipY = s.line.b.y < s.line.a.y
      if (!!o.line.flipX !== flipX) ops.push(set(at(next, o.id, 'line', 'flipX'), flipX || undefined))
      if (!!o.line.flipY !== flipY) ops.push(set(at(next, o.id, 'line', 'flipY'), flipY || undefined))
    } else if ((o.text?.autoHeight || o.image?.natural) && Math.abs(s.h - o.h) > 0.5)
      ops.push(...setGeometry(next, { [o.id]: { h: s.h } }))
  }
  return ops
}

/** Ops plus their derived follow-ups (connectors, automatic heights) as one list. */
export function withDerived(file: SlidesFile, t: Target, ops: Op[], env: SceneEnv = {}): Op[] {
  if (!ops.length) return ops
  const after = applyOps(file, ops).root
  return [...ops, ...derivedOps(after, t, env)]
}

/* ───────────────────────── Text ───────────────────────── */

export function setParagraphs(t: Target, id: string, paragraphs: Paragraph[]): Op[] {
  const o = t.objects.find((x) => x.id === id)
  if (!o) return []
  if (!o.text) return [set(at(t, id, 'text'), { paragraphs, autoHeight: false, valign: 'middle' })]
  if (same(o.text.paragraphs, paragraphs)) return []
  return [set(at(t, id, 'text', 'paragraphs'), paragraphs)]
}

/** Apply a run patch to every run of the selected text-bearing objects. */
export function formatRuns(t: Target, ids: string[], patch: (r: TextRun) => Partial<TextRun>): Op[] {
  const ops: Op[] = []
  for (const id of ids) {
    const o = t.objects.find((x) => x.id === id)
    if (!o?.text) continue
    const paragraphs = o.text.paragraphs.map((p) => ({
      ...p,
      runs: p.runs.map((r) => clean({ ...r, ...patch(r) })),
    }))
    ops.push(...setParagraphs(t, id, paragraphs))
  }
  return ops
}

/** Apply a paragraph patch to every paragraph of the selected objects. */
export function formatParagraphs(
  t: Target,
  ids: string[],
  patch: (p: Paragraph) => Partial<Paragraph>,
): Op[] {
  const ops: Op[] = []
  for (const id of ids) {
    const o = t.objects.find((x) => x.id === id)
    if (!o?.text) continue
    const paragraphs = o.text.paragraphs.map((p) => clean({ ...p, ...patch(p) }))
    ops.push(...setParagraphs(t, id, paragraphs))
  }
  return ops
}

function clean<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]
  return o
}

/* ───────────────────────── Slides ───────────────────────── */

/** A layout placeholder copied onto a slide: fresh ID, no content, styling inherited. */
export function fromTemplate(t: SlideObject, id = newId('o')): SlideObject {
  const o: SlideObject = structuredClone(t)
  o.id = id
  if (o.text) o.text = { ...o.text, paragraphs: [{ runs: [] }] }
  return o
}

/** A new slide from a layout (placeholders inherit the layout's styling). */
export function instantiateLayout(layout: Layout | undefined): Slide {
  return {
    id: newId('sl'),
    ...(layout ? { layout: layout.id } : {}),
    objects: (layout?.objects ?? []).map((o) => fromTemplate(o)),
    notes: '',
    animations: [],
  }
}

/** The layout a new slide after `slide` should use: title slides are followed by title-and-body. */
export function nextLayout(file: SlidesFile, slide: Slide | undefined): Layout | undefined {
  const current = slide && layoutOf(file, slide)
  if (current?.kind === 'title' || !current)
    return file.layouts.find((l) => l.kind === 'title-body') ?? current ?? file.layouts[0]
  return current
}

export function insertSlide(file: SlidesFile, after: string | null, layoutId?: string) {
  const ref = file.slides.find((s) => s.id === after)
  const layout = layoutId ? file.layouts.find((l) => l.id === layoutId) : nextLayout(file, ref)
  const slide = instantiateLayout(layout)
  if (ref?.section) slide.section = ref.section
  return { ops: [ins(['slides'], slide, after)], slide }
}

/** Copy a slide with fresh slide, object and animation IDs (attachments and groups remapped). */
export function cloneSlide(slide: Slide): Slide {
  const objects = cloneObjects(slide.objects)
  const ids = new Map(slide.objects.map((o, i) => [o.id, objects[i].id]))
  const animations: Animation[] = slide.animations
    .filter((a) => ids.has(a.object))
    .map((a) => ({ ...a, id: newId('a'), object: ids.get(a.object)! }))
  return { ...structuredClone(slide), id: newId('sl'), objects, animations }
}

/** Duplicate slides as a block after the last one. Returns the new slide IDs in order. */
export function duplicateSlides(file: SlidesFile, ids: string[]) {
  const picked = file.slides.filter((s) => ids.includes(s.id))
  if (!picked.length) return { ops: [] as Op[], ids: [] as string[] }
  let after = picked[picked.length - 1].id
  const ops: Op[] = []
  const out: string[] = []
  for (const s of picked) {
    const c = cloneSlide(s)
    ops.push(ins(['slides'], c, after))
    after = c.id
    out.push(c.id)
  }
  return { ops, ids: out }
}

/** Insert copied slides (fresh IDs) after `after`. */
export function pasteSlides(slides: Slide[], after: string | null) {
  const ops: Op[] = []
  const out: string[] = []
  let prev = after
  for (const s of slides) {
    const c = cloneSlide(s)
    ops.push(ins(['slides'], c, prev))
    prev = c.id
    out.push(c.id)
  }
  return { ops, ids: out }
}

/** Delete slides. A deck always keeps one slide: deleting everything leaves a fresh title slide. */
export function deleteSlides(file: SlidesFile, ids: string[]) {
  const gone = file.slides.filter((s) => ids.includes(s.id)).map((s) => s.id)
  const ops: Op[] = []
  let replacement: Slide | undefined
  if (gone.length >= file.slides.length) {
    replacement = instantiateLayout(file.layouts.find((l) => l.kind === 'title') ?? file.layouts[0])
    ops.push(ins(['slides'], replacement, file.slides[file.slides.length - 1].id))
  }
  for (const id of gone) ops.push(del(['slides'], id))
  // The slide that becomes active: the one after the first deleted, else the one before.
  const first = file.slides.findIndex((s) => gone.includes(s.id))
  const remaining = file.slides.filter((s) => !gone.includes(s.id))
  const next =
    replacement?.id ??
    file.slides.slice(first).find((s) => !gone.includes(s.id))?.id ??
    remaining[remaining.length - 1]?.id
  return { ops, next }
}

/** New order with `ids` moved as a block to insertion index `to` (0…n, in the original list). */
export function moveSlidesOrder(order: string[], ids: string[], to: number): string[] {
  const sel = new Set(ids)
  const moving = order.filter((id) => sel.has(id))
  const before = order
    .slice(0, Math.max(0, Math.min(order.length, to)))
    .filter((id) => !sel.has(id)).length
  const rest = order.filter((id) => !sel.has(id))
  return [...rest.slice(0, before), ...moving, ...rest.slice(before)]
}

export function moveSlides(file: SlidesFile, ids: string[], to: number): Op[] {
  const order = file.slides.map((s) => s.id)
  return reorderOps(['slides'], order, moveSlidesOrder(order, ids, to))
}

/** Keyboard reorder: one step up/down, or to the start/end. */
export function shiftSlides(
  file: SlidesFile,
  ids: string[],
  where: 'up' | 'down' | 'start' | 'end',
): Op[] {
  const order = file.slides.map((s) => s.id)
  const idx = order.map((id, i) => (ids.includes(id) ? i : -1)).filter((i) => i >= 0)
  if (!idx.length) return []
  const to =
    where === 'start'
      ? 0
      : where === 'end'
        ? order.length
        : where === 'up'
          ? Math.max(0, idx[0] - 1)
          : Math.min(order.length, idx[idx.length - 1] + 2)
  return moveSlides(file, ids, to)
}

export function setSkip(file: SlidesFile, ids: string[], skip: boolean): Op[] {
  return file.slides
    .filter((s) => ids.includes(s.id) && !!s.skip !== skip)
    .map((s) => set(['slides', s.id, 'skip'], skip || undefined))
}

/* ───────────────────────── Theme and layouts ───────────────────────── */

/**
 * Apply a theme. Styling is inherited at render time, so runs and objects with explicit colors or
 * fonts keep them; everything else follows the new theme.
 */
export function applyTheme(file: SlidesFile, theme: Theme): Op[] {
  return same(file.theme, theme) ? [] : [set(['theme'], theme)]
}

/**
 * Switch a slide's layout. Placeholders with a matching role take the new geometry (keeping their
 * content); missing roles are added empty; empty placeholders the new layout lacks are removed.
 */
export function applyLayout(file: SlidesFile, slideId: string, layoutId: string): Op[] {
  const slide = file.slides.find((s) => s.id === slideId)
  const layout = file.layouts.find((l) => l.id === layoutId)
  if (!slide || !layout) return []
  const t = slideTarget(slide)
  const ops: Op[] = []
  const matched = new Set<string>()
  const added: SlideObject[] = []
  for (const tpl of layout.objects) {
    if (!tpl.placeholder) continue
    const existing = slide.objects.find((o) => o.placeholder === tpl.placeholder && !matched.has(o.id))
    if (existing) {
      matched.add(existing.id)
      ops.push(
        ...setGeometry(t, {
          [existing.id]: { x: tpl.x, y: tpl.y, w: tpl.w, h: tpl.h, rotation: tpl.rotation },
        }),
      )
      if (existing.text && tpl.text)
        ops.push(
          ...setProps(t, existing.id, {
            text: {
              ...existing.text,
              valign: tpl.text.valign,
              autoHeight: tpl.text.autoHeight,
              ...(tpl.text.fit ? { fit: tpl.text.fit } : {}),
            },
          }),
        )
    } else added.push(fromTemplate(tpl))
  }
  for (const o of slide.objects)
    if (
      o.placeholder &&
      !matched.has(o.id) &&
      o.type === 'text' &&
      !o.text?.paragraphs.some((p) => p.runs.some((r) => r.text))
    )
      ops.push(del(t.path, o.id))
  ops.push(...insertObjects(t, added, null))
  if (slide.layout !== layoutId) ops.push(set(['slides', slideId, 'layout'], layoutId))
  return ops
}

const OBJECT_STYLE = ['fill', 'stroke', 'shadow', 'opacity', 'radius'] as const
const RUN_STYLE = ['size', 'font', 'color'] as const
const PARA_STYLE = ['align', 'lineHeight', 'spaceAfter'] as const

/**
 * Restore placeholder geometry and styling from the layout without losing content: position, size,
 * rotation, fills, borders, alignment, font, size and color return to the layout's; text and
 * emphasis (bold, italic, links) stay.
 */
export function resetLayout(file: SlidesFile, slideId: string): Op[] {
  const slide = file.slides.find((s) => s.id === slideId)
  const layout = slide && layoutOf(file, slide)
  if (!slide || !layout) return []
  const t = slideTarget(slide)
  const ops: Op[] = []
  const used = new Set<string>()
  for (const o of slide.objects) {
    if (!o.placeholder || used.has(o.placeholder)) continue
    const tpl = layout.objects.find((x) => x.placeholder === o.placeholder)
    if (!tpl) continue
    used.add(o.placeholder)
    ops.push(
      ...setGeometry(t, { [o.id]: { x: tpl.x, y: tpl.y, w: tpl.w, h: tpl.h, rotation: tpl.rotation } }),
    )
    const patch: Partial<SlideObject> = {}
    for (const k of OBJECT_STYLE)
      if (o[k] !== undefined) (patch as Record<string, unknown>)[k] = undefined
    ops.push(...setProps(t, o.id, patch))
    if (o.text && tpl.text) {
      const paragraphs = o.text.paragraphs.map((p) => {
        const q: Paragraph = {
          ...p,
          runs: p.runs.map((r) => {
            const c = { ...r }
            for (const k of RUN_STYLE) delete c[k]
            return c
          }),
        }
        for (const k of PARA_STYLE) delete q[k]
        return q
      })
      const text = { ...o.text, paragraphs, valign: tpl.text.valign, autoHeight: tpl.text.autoHeight }
      delete text.padding
      if (tpl.text.fit) text.fit = tpl.text.fit
      else delete text.fit
      ops.push(...setProps(t, o.id, { text }))
    }
  }
  return ops
}

/** Set the default run style of a layout placeholder (master editing). */
export function setTemplateStyle(layout: Layout, id: string, style: Partial<TextRun>): Op[] {
  const o = layout.objects.find((x) => x.id === id)
  if (!o?.text) return []
  const [first, ...rest] = o.text.paragraphs.length ? o.text.paragraphs : [{ runs: [] }]
  const current = first.runs[0] ?? { text: '' }
  const run = clean({ ...current, ...style, text: '' })
  const paragraphs = [{ ...first, runs: [run, ...first.runs.slice(1)] }, ...rest]
  return [set(['layouts', layout.id, 'objects', id, 'text', 'paragraphs'], paragraphs)]
}

/* ───────────────────────── Animations ───────────────────────── */

export function addAnimation(slide: Slide, a: Omit<Animation, 'id'>, after?: string | null) {
  const anim: Animation = { ...a, id: newId('a') }
  const prev = after !== undefined ? after : (slide.animations[slide.animations.length - 1]?.id ?? null)
  return { ops: [ins(['slides', slide.id, 'animations'], anim, prev)], id: anim.id }
}

export function updateAnimation(slide: Slide, id: string, patch: Partial<Animation>): Op[] {
  const a = slide.animations.find((x) => x.id === id)
  if (!a) return []
  return Object.entries(patch)
    .filter(([k, v]) => k !== 'id' && !same(a[k as keyof Animation], v))
    .map(([k, v]) => set(['slides', slide.id, 'animations', id, k], v))
}

export const removeAnimation = (slide: Slide, id: string): Op[] =>
  slide.animations.some((a) => a.id === id) ? [del(['slides', slide.id, 'animations'], id)] : []

export function moveAnimation(slide: Slide, id: string, delta: -1 | 1): Op[] {
  const order = slide.animations.map((a) => a.id)
  const i = order.indexOf(id),
    j = i + delta
  if (i < 0 || j < 0 || j >= order.length) return []
  const next = order.slice()
  ;[next[i], next[j]] = [next[j], next[i]]
  return reorderOps(['slides', slide.id, 'animations'], order, next)
}

/**
 * Master geometry edits reach slides: placeholders still sitting exactly where the layout had them
 * (never moved on the slide) follow the layout's new position and size.
 */
export function propagateTemplateGeometry(
  before: SlidesFile,
  after: SlidesFile,
  layoutId: string,
): Op[] {
  const old = before.layouts.find((l) => l.id === layoutId)
  const next = after.layouts.find((l) => l.id === layoutId)
  if (!old || !next) return []
  const ops: Op[] = []
  const keys = ['x', 'y', 'w', 'h', 'rotation'] as const
  for (const tpl of next.objects) {
    const prev = old.objects.find((o) => o.id === tpl.id)
    if (!prev?.placeholder || keys.every((k) => prev[k] === tpl[k])) continue
    for (const s of after.slides) {
      if (s.layout !== layoutId) continue
      const o = s.objects.find((x) => x.placeholder === prev.placeholder)
      if (!o || !keys.every((k) => Math.abs((o[k] ?? 0) - (prev[k] ?? 0)) < 0.01)) continue
      ops.push(
        ...setGeometry(slideTarget(s), {
          [o.id]: { x: tpl.x, y: tpl.y, w: tpl.w, h: tpl.h, rotation: tpl.rotation },
        }),
      )
    }
  }
  return ops
}
