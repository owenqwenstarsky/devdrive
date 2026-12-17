// Object and slide selection: hit testing (rotation aware, topmost first), marquee, groups as units,
// Tab order, and filmstrip range selection.
import type { SlideObject } from '../model/v2'
import {
  boundsOf,
  boxOf,
  distanceToSegment,
  intersects,
  pointInBox,
  unionRects,
  type Box,
  type Point,
  type Rect,
} from './geometry'
import type { Scene, SceneObject } from './scene'

/** IDs of every object in the same group as `id` (or just `id`). */
export function groupOf(objects: Pick<SlideObject, 'id' | 'group'>[], id: string): string[] {
  const o = objects.find((x) => x.id === id)
  if (!o?.group) return o ? [id] : []
  return objects.filter((x) => x.group === o.group).map((x) => x.id)
}

/** Add group members and order by z (array order). Unknown IDs are dropped. */
export function expandSelection(objects: Pick<SlideObject, 'id' | 'group'>[], ids: string[]): string[] {
  const want = new Set<string>()
  for (const id of ids) for (const m of groupOf(objects, id)) want.add(m)
  return objects.filter((o) => want.has(o.id)).map((o) => o.id)
}

/** Keep only IDs that still exist, in z order. */
export function pruneSelection(objects: Pick<SlideObject, 'id'>[], ids: string[]) {
  const want = new Set(ids)
  return objects.filter((o) => want.has(o.id)).map((o) => o.id)
}

const HIT_LINE = 10

/** Whether a scene object is under a logical point. Lines use distance to the segment. */
export function hits(o: SceneObject, p: Point, tolerance = 0): boolean {
  if (o.line)
    return distanceToSegment(p, o.line.a, o.line.b) <= Math.max(HIT_LINE, o.line.width) + tolerance
  return pointInBox(boxOf(o), p, tolerance)
}

/** The topmost object under a point, or null. */
export function hitTest(scene: Scene, p: Point, tolerance = 0): string | null {
  for (let i = scene.objects.length - 1; i >= 0; i--)
    if (hits(scene.objects[i], p, tolerance)) return scene.objects[i].id
  return null
}

/** Objects whose bounds intersect the marquee rectangle (z order). */
export function marqueeSelect(scene: Scene, r: Rect): string[] {
  return scene.objects.filter((o) => intersects(r, boundsOf(boxOf(o)))).map((o) => o.id)
}

/**
 * The frame handles attach to: the object's own rotated box for one object (or one group's single
 * member), otherwise the axis-aligned bounds of everything selected.
 */
export function selectionFrame(scene: Scene, ids: string[]): Box | null {
  const objs = scene.objects.filter((o) => ids.includes(o.id))
  if (!objs.length) return null
  if (objs.length === 1) return boxOf(objs[0])
  const r = unionRects(objs.map((o) => boundsOf(boxOf(o))))!
  return { ...r, rotation: 0 }
}

/** Click selection: plain click selects the unit (group), additive click toggles it. */
export function clickSelect(
  objects: Pick<SlideObject, 'id' | 'group'>[],
  current: string[],
  id: string,
  additive: boolean,
): string[] {
  const unit = groupOf(objects, id)
  if (!additive) return current.includes(id) && unit.every((u) => current.includes(u)) ? current : unit
  const has = unit.every((u) => current.includes(u))
  return expandSelection(objects, has ? current.filter((c) => !unit.includes(c)) : [...current, ...unit])
}

/** Tab order through objects (reading order = array order), wrapping. Groups count as one stop. */
export function nextInOrder(
  objects: Pick<SlideObject, 'id' | 'group'>[],
  current: string[],
  backwards: boolean,
) {
  if (!objects.length) return []
  const stops: string[] = []
  const seen = new Set<string>()
  for (const o of objects) {
    const key = o.group ?? o.id
    if (seen.has(key)) continue
    seen.add(key)
    stops.push(o.id)
  }
  const at = stops.findIndex((s) => groupOf(objects, s).some((m) => current.includes(m)))
  const i =
    at < 0
      ? backwards
        ? stops.length - 1
        : 0
      : (at + (backwards ? -1 : 1) + stops.length) % stops.length
  return groupOf(objects, stops[i])
}

/** Shift-click range in an ordered list (filmstrip). */
export function rangeSelect(order: string[], anchor: string, target: string): string[] {
  const a = order.indexOf(anchor),
    b = order.indexOf(target)
  if (a < 0 || b < 0) return [target]
  const [lo, hi] = a < b ? [a, b] : [b, a]
  return order.slice(lo, hi + 1)
}

/** Selection units: groups and loose objects, each with its member IDs. */
export function units(objects: Pick<SlideObject, 'id' | 'group'>[], ids: string[]): string[][] {
  const out: string[][] = []
  const byGroup = new Map<string, string[]>()
  for (const id of ids) {
    const o = objects.find((x) => x.id === id)
    if (!o) continue
    if (o.group) {
      let g = byGroup.get(o.group)
      if (!g) {
        g = []
        byGroup.set(o.group, g)
        out.push(g)
      }
      g.push(id)
    } else out.push([id])
  }
  return out
}
