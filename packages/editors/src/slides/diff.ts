// Version comparison for presentations, by slide and object IDs: slides added, removed and moved;
// objects added, removed, reordered, with changed text, geometry or formatting; notes; slide settings
// and theme/layout changes.
import type { DiffChange, DiffResult } from '../session/diff'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { objectLabel, objectText, slideTitle } from './scene'

const json = (v: unknown) => JSON.stringify(v ?? null)
const short = (s: string, n = 120) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Elements of `b` (common with `a`) that changed relative order: not on a longest increasing run. */
function movedIds(a: string[], b: string[]): Set<string> {
  const pos = new Map(a.map((id, i) => [id, i]))
  const common = b.filter((id) => pos.has(id))
  const seq = common.map((id) => pos.get(id)!)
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
  const keep = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i)
  return new Set(common.filter((_, i) => !keep.has(i)))
}

const geometry = (o: SlideObject) => [o.x, o.y, o.w, o.h, o.rotation]
const describeBox = (o: SlideObject) =>
  Math.round(o.x) +
  ', ' +
  Math.round(o.y) +
  ' · ' +
  Math.round(o.w) +
  '×' +
  Math.round(o.h) +
  (o.rotation ? ' · ' + Math.round(o.rotation) + '°' : '')

function styleOf(o: SlideObject) {
  const { id: _i, x: _x, y: _y, w: _w, h: _h, rotation: _r, text, table, chart, ...rest } = o
  return json({
    rest,
    text: text && {
      ...text,
      paragraphs: text.paragraphs.map((p) => ({ ...p, runs: p.runs.map(({ text: _t, ...r }) => r) })),
    },
    table: table && { ...table, rows: undefined },
    chart: chart && { ...chart, title: undefined },
  })
}

function slideSettings(s: Slide) {
  return json({
    layout: s.layout,
    background: s.background,
    transition: s.transition,
    skip: s.skip,
    section: s.section,
    animations: s.animations,
  })
}

export function diffSlides(a: SlidesFile, b: SlidesFile): DiffResult {
  const changes: DiffChange[] = []
  const aIds = a.slides.map((s) => s.id),
    bIds = b.slides.map((s) => s.id)
  const aMap = new Map(a.slides.map((s) => [s.id, s])),
    bMap = new Map(b.slides.map((s) => [s.id, s]))
  const label = (file: SlidesFile, s: Slide) => {
    const n = file.slides.indexOf(s) + 1
    const t = slideTitle(s)
    return 'Slide ' + n + (t ? ' · ' + short(t, 40) : '')
  }
  let added = 0,
    removed = 0,
    moved = 0,
    changed = 0
  for (const s of a.slides)
    if (!bMap.has(s.id)) {
      removed++
      changes.push({
        kind: 'removed',
        label: label(a, s),
        before: short(s.objects.map(objectText).filter(Boolean).join(' · ')),
      })
    }
  const movedSet = movedIds(aIds, bIds)
  for (const s of b.slides) {
    const old = aMap.get(s.id)
    const loc = { slide: s.id }
    if (!old) {
      added++
      changes.push({
        kind: 'added',
        label: label(b, s),
        after: short(s.objects.map(objectText).filter(Boolean).join(' · ')),
        location: loc,
      })
      continue
    }
    if (movedSet.has(s.id)) {
      moved++
      changes.push({
        kind: 'moved',
        label: label(b, s),
        before: 'Position ' + (aIds.indexOf(s.id) + 1),
        after: 'Position ' + (bIds.indexOf(s.id) + 1),
        location: loc,
      })
    }
    if (old === s) continue
    let touched = false
    if (old.notes !== s.notes) {
      touched = true
      changes.push({
        kind: 'changed',
        label: label(b, s) + ' · Speaker notes',
        before: short(old.notes),
        after: short(s.notes),
        location: loc,
      })
    }
    if (slideSettings(old) !== slideSettings(s)) {
      touched = true
      changes.push({ kind: 'changed', label: label(b, s) + ' · Slide settings', location: loc })
    }
    const oa = new Map(old.objects.map((o) => [o.id, o]))
    const ob = new Map(s.objects.map((o) => [o.id, o]))
    for (const o of old.objects)
      if (!ob.has(o.id)) {
        touched = true
        changes.push({
          kind: 'removed',
          label: label(b, s) + ' · ' + objectLabel(o),
          before: short(objectText(o)) || undefined,
          location: loc,
        })
      }
    const zMoved = movedIds(
      old.objects.map((o) => o.id),
      s.objects.map((o) => o.id),
    )
    for (const o of s.objects) {
      const p = oa.get(o.id)
      const oloc = { slide: s.id, selection: { objects: [o.id] } }
      const name = label(b, s) + ' · ' + objectLabel(o)
      if (!p) {
        touched = true
        changes.push({
          kind: 'added',
          label: name,
          after: short(objectText(o)) || undefined,
          location: oloc,
        })
        continue
      }
      if (zMoved.has(o.id)) {
        touched = true
        changes.push({ kind: 'moved', label: name + ' · Order', location: oloc })
      }
      if (p === o) continue
      const ta = objectText(p),
        tb = objectText(o)
      if (ta !== tb || json(p.table?.rows) !== json(o.table?.rows)) {
        touched = true
        changes.push({
          kind: 'changed',
          label: name + ' · Text',
          before: short(ta),
          after: short(tb),
          location: oloc,
        })
      }
      if (json(geometry(p)) !== json(geometry(o))) {
        touched = true
        changes.push({
          kind: 'changed',
          label: name + ' · Position and size',
          before: describeBox(p),
          after: describeBox(o),
          location: oloc,
        })
      }
      if (styleOf(p) !== styleOf(o)) {
        touched = true
        changes.push({ kind: 'changed', label: name + ' · Formatting', location: oloc })
      }
    }
    if (touched) changed++
  }
  if (json(a.theme) !== json(b.theme))
    changes.push({ kind: 'changed', label: 'Theme', before: a.theme.name, after: b.theme.name })
  if (json(a.layouts) !== json(b.layouts)) changes.push({ kind: 'changed', label: 'Layouts' })
  if (json(a.size) !== json(b.size))
    changes.push({
      kind: 'changed',
      label: 'Slide size',
      before: a.size.width + '×' + a.size.height,
      after: b.size.width + '×' + b.size.height,
    })
  const parts: string[] = []
  const plural = (n: number, w: string) => n + ' slide' + (n === 1 ? '' : 's') + ' ' + w
  if (changed) parts.push(plural(changed, 'changed'))
  if (added) parts.push(plural(added, 'added'))
  if (removed) parts.push(plural(removed, 'removed'))
  if (moved) parts.push(plural(moved, 'moved'))
  if (!parts.length && changes.length) parts.push('Design changed')
  return { summary: parts.length ? parts.join(', ') : 'No changes', changes }
}
