import { z } from 'zod'
const text = z.string().max(1000000)
const sheet = z.object({
  name: text,
  cells: z.record(z.string().regex(/^[A-Z][1-9]\d{0,2}$/), text),
  bold: z.array(z.string()),
  chart: z.boolean(),
})
const node = z.object({
  text,
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  width: z.number().min(0).max(100),
  size: z.number().min(0).max(18),
  color: z.string().regex(/^#[a-f0-9]{6}$/i),
  image: z.uuid().optional(),
  box: z.boolean().optional(),
})
const slide = z.object({
  nodes: z.array(node).max(500),
  notes: text,
  bg: z.string().regex(/^#[a-f0-9]{6}$/i),
  fade: z.boolean(),
})
export function documentContent(value: string, kind: string) {
  const schema = z.object({
    version: z.literal(1),
    kind: z.literal(kind),
    doc: z.object({ type: z.literal('doc'), content: z.array(z.unknown()).optional() }).optional(),
    sheets: z.array(sheet).min(1).max(100),
    slides: z.array(slide).min(1).max(500),
  })
  return schema.parse(JSON.parse(value))
}
export function reorder<T>(list: T[], from: number, to: number) {
  const out = list.slice()
  if (from < 0 || to < 0 || from >= list.length || to >= list.length) return out
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}
