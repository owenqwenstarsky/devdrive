// Comment anchors for slides: a slide, optionally one object, with a short quote of its text.
import type { SlidesFile } from '../model/v2'
import type { CommentTarget } from '../session/types'
import { objectLabel, objectText, slideTitle } from './scene'

export type SlidesTarget = Extract<CommentTarget, { kind: 'slides' }>

/** Target for the current selection: the slide, plus the first selected object when there is one. */
export function captureTarget(
  file: SlidesFile,
  slideId: string | undefined,
  objects: string[],
): SlidesTarget | null {
  const slide = file.slides.find((s) => s.id === slideId)
  if (!slide) return null
  const o = slide.objects.find((x) => objects.includes(x.id))
  const quote = o ? objectText(o).trim().slice(0, 200) : ''
  return {
    v: 1,
    kind: 'slides',
    slide: slide.id,
    ...(o ? { object: o.id } : {}),
    ...(quote ? { quote } : {}),
  }
}

/** Whether the target still exists, and a label like "Slide 3 · Title “Plan”". */
export function resolveTarget(
  file: SlidesFile,
  target: CommentTarget,
): { placed: boolean; label: string } {
  if (target.kind !== 'slides') return { placed: false, label: 'Elsewhere' }
  const index = file.slides.findIndex((s) => s.id === target.slide)
  if (index < 0)
    return {
      placed: false,
      label: target.quote ? 'Deleted slide · “' + target.quote.slice(0, 40) + '”' : 'Deleted slide',
    }
  const slide = file.slides[index]
  const base = 'Slide ' + (index + 1)
  if (!target.object) {
    const title = slideTitle(slide)
    return { placed: true, label: title ? base + ' · ' + title : base }
  }
  const o = slide.objects.find((x) => x.id === target.object)
  if (!o)
    return {
      placed: false,
      label: base + ' · deleted object' + (target.quote ? ' “' + target.quote.slice(0, 40) + '”' : ''),
    }
  return { placed: true, label: base + ' · ' + objectLabel(o) }
}

/** Comment counts per slide and per object, for badges. */
export function badgeCounts(targets: { target: CommentTarget; active: boolean }[]) {
  const slides = new Map<string, { count: number; active: boolean }>()
  const objects = new Map<string, { count: number; active: boolean }>()
  for (const { target, active } of targets) {
    if (target.kind !== 'slides') continue
    const s = slides.get(target.slide) ?? { count: 0, active: false }
    slides.set(target.slide, { count: s.count + 1, active: s.active || active })
    if (target.object) {
      const o = objects.get(target.object) ?? { count: 0, active: false }
      objects.set(target.object, { count: o.count + 1, active: o.active || active })
    }
  }
  return { slides, objects }
}
