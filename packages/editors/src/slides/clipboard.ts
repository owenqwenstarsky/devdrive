// Slides clipboard: native fragments (objects or whole slides) plus plain text and HTML on copy;
// on paste prefer fragments (sheet cells → editable table, chart → chart snapshot), then images
// (guidance only), then HTML or plain text into a new text box. Pasted content always gets fresh IDs.
import { FRAGMENT_MIME, fragmentToObjects, type Fragment } from '../interop/fragments'
import { newId } from '../model/ids'
import { slide as slideSchema, slideObject } from '../model/v2'
import type { Paragraph, Slide, SlideObject, SlidesFile } from '../model/v2'
import { cloneObjects } from './edits'
import { objectText, paragraphsText } from './scene'
import { escapeXml } from './shapes'

export { FRAGMENT_MIME }

/** A fragment that may also carry whole slides (copied from the filmstrip). Other editors ignore it. */
export type SlidesFragment = Fragment & { slides?: Slide[] }

export type ClipboardPayload = { fragment: SlidesFragment; text: string; html: string }

const esc = escapeXml

function objectHtml(o: SlideObject) {
  if (o.table)
    return (
      '<table>' +
      o.table.rows
        .map(
          (r, i) =>
            '<tr>' +
            r
              .map(
                (c) =>
                  (i === 0 && o.table!.header ? '<th>' : '<td>') +
                  esc(c) +
                  (i === 0 && o.table!.header ? '</th>' : '</td>'),
              )
              .join('') +
            '</tr>',
        )
        .join('') +
      '</table>'
    )
  if (o.text)
    return o.text.paragraphs
      .map(
        (p) =>
          '<p>' +
          p.runs
            .map((r) => {
              let h = esc(r.text)
              if (r.bold) h = '<b>' + h + '</b>'
              if (r.italic) h = '<i>' + h + '</i>'
              if (r.underline) h = '<u>' + h + '</u>'
              if (r.link) h = '<a href="' + esc(r.link) + '">' + h + '</a>'
              return h
            })
            .join('') +
          '</p>',
      )
      .join('')
  if (o.chart) return '<p>' + esc(o.chart.title || 'Chart') + '</p>'
  return ''
}

/** Copy payload for objects on a slide. */
export function copyObjects(objects: SlideObject[], source?: Fragment['source']): ClipboardPayload {
  const objs = structuredClone(objects)
  return {
    fragment: { v: 1, ...(source ? { source } : {}), objects: objs },
    text: objs.map(objectText).filter(Boolean).join('\n'),
    html: objs.map(objectHtml).join(''),
  }
}

/** Copy payload for whole slides (filmstrip). */
export function copySlides(
  file: SlidesFile,
  ids: string[],
  source?: Fragment['source'],
): ClipboardPayload {
  const slides = structuredClone(file.slides.filter((s) => ids.includes(s.id)))
  return {
    fragment: { v: 1, ...(source ? { source } : {}), slides, objects: slides.flatMap((s) => s.objects) },
    text: slides.map((s) => s.objects.map(objectText).filter(Boolean).join('\n')).join('\n\n'),
    html: slides.map((s) => '<section>' + s.objects.map(objectHtml).join('') + '</section>').join(''),
  }
}

/** Parse and validate a fragment. Invalid objects and slides are dropped rather than pasted. */
export function parseFragment(data: string | null | undefined): SlidesFragment | null {
  if (!data) return null
  let v: unknown
  try {
    v = JSON.parse(data)
  } catch {
    return null
  }
  if (!v || typeof v !== 'object' || (v as { v?: unknown }).v !== 1) return null
  const f = v as SlidesFragment
  const out: SlidesFragment = { ...f }
  if (Array.isArray(f.objects)) out.objects = f.objects.filter((o) => slideObject.safeParse(o).success)
  else delete out.objects
  if (Array.isArray(f.slides)) out.slides = f.slides.filter((s) => slideSchema.safeParse(s).success)
  else delete out.slides
  return out
}

/** A text box holding plain text, one paragraph per line, centered on the slide. */
export function textBox(text: string, size: { width: number; height: number }): SlideObject {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const paragraphs: Paragraph[] = lines.map((l) => ({ runs: l ? [{ text: l }] : [] }))
  const w = Math.min(size.width * 0.6, Math.max(320, Math.max(...lines.map((l) => l.length)) * 18 + 24))
  return {
    id: newId('o'),
    type: 'text',
    x: Math.round((size.width - w) / 2),
    y: Math.round(size.height * 0.35),
    w: Math.round(w),
    h: 60,
    rotation: 0,
    text: { paragraphs, autoHeight: true, valign: 'top' },
  }
}

/** Visible text of an HTML fragment (block elements become line breaks). */
export function htmlToText(html: string): string {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    doc.querySelectorAll('script,style,template').forEach((n) => n.remove())
    doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n'))
    doc.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6,section').forEach((n) => n.append('\n'))
    doc.querySelectorAll('td,th').forEach((n) => n.append('\t'))
    return (doc.body.textContent ?? '')
      .replace(/\t\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()
}

/** Local conversion used when the shared converter has nothing for this fragment. */
function fallbackObjects(f: Fragment, size: { width: number; height: number }): SlideObject[] {
  const out: SlideObject[] = []
  if (f.cells?.rows.length) {
    const rows = f.cells.rows.slice(0, 200).map((r) => r.slice(0, 50).map((c) => c.display ?? c.v ?? ''))
    const cols = Math.max(1, ...rows.map((r) => r.length))
    const w = Math.min(size.width * 0.8, cols * 220),
      h = Math.min(size.height * 0.7, rows.length * 60)
    out.push({
      id: newId('o'),
      type: 'table',
      x: Math.round((size.width - w) / 2),
      y: Math.round((size.height - h) / 2),
      w: Math.round(w),
      h: Math.round(h),
      rotation: 0,
      table: { rows: rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? '')), header: true },
    })
  }
  if (f.chart) {
    const w = size.width * 0.6,
      h = size.height * 0.6
    out.push({
      id: newId('o'),
      type: 'chart',
      x: Math.round((size.width - w) / 2),
      y: Math.round((size.height - h) / 2),
      w: Math.round(w),
      h: Math.round(h),
      rotation: 0,
      chart: {
        type: f.chart.spec.type,
        title: f.chart.spec.title,
        labels: f.chart.data.labels.slice(0, 10_000),
        series: f.chart.data.series.slice(0, 50).map((s, i) => ({
          name: s.name,
          values: s.values.slice(0, 10_000),
          ...(f.chart!.spec.colors[i] ? { color: f.chart!.spec.colors[i] } : {}),
        })),
      },
      alt: f.chart.spec.title ? 'Chart: ' + f.chart.spec.title : 'Chart',
    })
  }
  if (f.doc?.length) {
    const text = docText(f.doc).trim()
    if (text) out.push(textBox(text, size))
  }
  return out
}

function docText(nodes: NonNullable<Fragment['doc']>): string {
  return nodes
    .map(
      (n) =>
        (n.text ?? '') +
        (n.content ? docText(n.content) : '') +
        (n.type === 'paragraph' || n.type === 'heading' ? '\n' : ''),
    )
    .join('')
}

export type PastePlan =
  | { kind: 'slides'; slides: Slide[] }
  | { kind: 'objects'; objects: SlideObject[]; note?: string }
  | { kind: 'image'; note: string }
  | { kind: 'none' }

export type ClipboardData = {
  fragment?: string | null
  html?: string | null
  text?: string | null
  /** Image files present on the clipboard. */
  images?: number
}

/**
 * Decide what a paste produces. Objects get fresh IDs (and an offset when pasting onto the slide they
 * came from so the copy is visible).
 */
export function planPaste(
  file: SlidesFile,
  data: ClipboardData,
  opts: { slide?: Slide; preferSlides?: boolean; offset?: number } = {},
): PastePlan {
  const f = parseFragment(data.fragment)
  const taken = opts.slide?.objects.map((o) => o.id) ?? []
  if (f) {
    if (f.slides?.length && (opts.preferSlides || !f.objects?.length))
      return { kind: 'slides', slides: f.slides }
    if (f.objects?.length) {
      const sameSlide = !!opts.slide && f.objects.some((o) => taken.includes(o.id))
      return {
        kind: 'objects',
        objects: cloneObjects(f.objects, sameSlide ? (opts.offset ?? 20) : 0, taken),
      }
    }
    let objs: SlideObject[] = []
    try {
      objs = fragmentToObjects(f)
    } catch {
      objs = []
    }
    if (!objs.length) objs = fallbackObjects(f, file.size)
    objs = objs.filter((o) => slideObject.safeParse(o).success)
    if (objs.length)
      return {
        kind: 'objects',
        objects: cloneObjects(objs, 0, taken),
        note: f.cells
          ? 'Pasted cells as an editable table'
          : f.chart
            ? 'Pasted a chart snapshot. Values won’t update from the sheet.'
            : undefined,
      }
  }
  if (data.images && !data.html && !data.text)
    return {
      kind: 'image',
      note: 'To add an image, upload it to Drive and use Insert › Image from Drive.',
    }
  const text = (data.html ? htmlToText(data.html) : '') || data.text || ''
  if (text.trim()) return { kind: 'objects', objects: [textBox(text.trim(), file.size)] }
  if (data.images)
    return {
      kind: 'image',
      note: 'To add an image, upload it to Drive and use Insert › Image from Drive.',
    }
  return { kind: 'none' }
}

export const textOfParagraphs = paragraphsText
