// Bounded, format-aware text extraction for search indexing (v1 and v2). Never throws.
import type { RichNode } from './richtext'
import type { DocFile, SheetFile, SlidesFile, TextBody } from './v2'
import type { V1File } from './v1'

export const EXTRACT_LIMIT = 65_536

class Collector {
  parts: string[] = []
  size = 0
  push(s: unknown) {
    if (this.full || typeof s !== 'string') return
    const t = s.replaceAll('\0', ' ').trim()
    if (!t) return
    this.parts.push(t)
    this.size += t.length + 1
  }
  get full() {
    return this.size >= EXTRACT_LIMIT
  }
  text() {
    return this.parts.join(' ').slice(0, EXTRACT_LIMIT)
  }
}

function rich(node: RichNode | undefined, out: Collector, depth = 0) {
  if (!node || out.full || depth > 64) return
  if (node.type === 'text') out.push(node.text)
  const attrs = node.attrs as Record<string, unknown> | undefined
  if (node.type === 'image') out.push(attrs?.alt)
  node.content?.forEach((c) => rich(c, out, depth + 1))
}

function body(t: TextBody | undefined, out: Collector) {
  t?.paragraphs.forEach((p) => out.push(p.runs.map((r) => r.text).join('')))
}

function extractV1(f: V1File, out: Collector) {
  if (f.kind === 'doc') rich(f.doc as RichNode, out)
  if (f.kind === 'sheet')
    for (const s of f.sheets) {
      out.push(s.name)
      for (const v of Object.values(s.cells)) if (!v.startsWith('=')) out.push(v)
    }
  if (f.kind === 'slides')
    for (const s of f.slides) {
      for (const n of s.nodes) out.push(n.text)
      out.push(s.notes)
    }
}

function extractDoc(f: DocFile, out: Collector) {
  for (const t of f.tabs) {
    out.push(t.title)
    rich(t.doc, out)
  }
  out.push(f.page.header)
  out.push(f.page.footer)
}

function extractSheet(f: SheetFile, out: Collector) {
  for (const t of f.tabs) {
    out.push(t.name)
    for (const c of Object.values(t.cells)) {
      if (out.full) return
      if (c.v && !c.v.startsWith('=')) out.push(c.v)
      out.push(c.note)
    }
    for (const ch of t.charts) out.push(ch.title)
  }
}

function extractSlides(f: SlidesFile, out: Collector) {
  for (const s of f.slides) {
    for (const o of s.objects) {
      body(o.text, out)
      out.push(o.alt)
      o.table?.rows.forEach((r) => r.forEach((c) => out.push(c)))
      out.push(o.chart?.title)
    }
    out.push(s.notes)
  }
}

/** Extract searchable text from a native body string (any supported version). */
export function extractText(json: string): string {
  const out = new Collector()
  try {
    const f = JSON.parse(json) as { version?: number; kind?: string }
    if (f.version === 1) extractV1(f as V1File, out)
    else if (f.kind === 'doc') extractDoc(f as DocFile, out)
    else if (f.kind === 'sheet') extractSheet(f as SheetFile, out)
    else if (f.kind === 'slides') extractSlides(f as SlidesFile, out)
  } catch {
    // Malformed bodies index as empty rather than failing the job.
  }
  return out.text()
}
