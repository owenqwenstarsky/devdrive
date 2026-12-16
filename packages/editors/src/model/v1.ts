// Version 1 native format. Kept exactly as originally shipped so existing revisions keep validating.
import { z } from 'zod'

const text = z.string().max(1000000)
export const v1Sheet = z.object({
  name: text,
  cells: z.record(z.string().regex(/^[A-Z][1-9]\d{0,2}$/), text),
  bold: z.array(z.string()),
  chart: z.boolean(),
})
export const v1Node = z.object({
  text,
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  width: z.number().min(0).max(100),
  size: z.number().min(0).max(18),
  color: z.string().regex(/^#[a-f0-9]{6}$/i),
  image: z.uuid().optional(),
  box: z.boolean().optional(),
})
export const v1Slide = z.object({
  nodes: z.array(v1Node).max(500),
  notes: text,
  bg: z.string().regex(/^#[a-f0-9]{6}$/i),
  fade: z.boolean(),
})
export const v1Kinds = ['doc', 'sheet', 'slides'] as const
export type EditorKind = (typeof v1Kinds)[number]

export function v1Schema(kind: string) {
  return z.object({
    version: z.literal(1),
    kind: z.literal(kind),
    doc: z.object({ type: z.literal('doc'), content: z.array(z.unknown()).optional() }).optional(),
    sheets: z.array(v1Sheet).min(1).max(100),
    slides: z.array(v1Slide).min(1).max(500),
  })
}
export type V1Sheet = z.infer<typeof v1Sheet>
export type V1Node = z.infer<typeof v1Node>
export type V1Slide = z.infer<typeof v1Slide>
export type V1File = {
  version: 1
  kind: string
  doc?: { type: 'doc'; content?: unknown[] }
  sheets: V1Sheet[]
  slides: V1Slide[]
}
export function parseV1(value: unknown, kind: string): V1File {
  return v1Schema(kind).parse(value) as V1File
}
/** The blank v1 body the original editor created. Used by characterization fixtures. */
export function blankV1(kind: string): V1File {
  return {
    version: 1,
    kind,
    sheets: [{ name: 'Sheet 1', cells: {}, bold: [], chart: false }],
    slides: [{ nodes: [], notes: '', bg: '#fffaf0', fade: true }],
  }
}
