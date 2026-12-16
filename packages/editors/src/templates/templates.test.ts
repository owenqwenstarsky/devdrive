import { describe, expect, test } from 'vitest'
import { inspect } from '../model/validate'
import type { DocFile, SheetFile, SlidesFile } from '../model/v2'
import { templateById, templateCatalog } from './catalog'
import { instantiateTemplate, regenerateIds } from './instantiate'

/** Every string value found under keys that look like identifiers. */
function collectIds(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => collectIds(v, out))
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string' && /(^id$|Id$|^from$|^to$|^target$)/.test(k)) out.push(v)
      collectIds(v, out)
    }
  return out
}

const markTypes = (value: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) value.forEach((v) => markTypes(v, out))
  else if (value && typeof value === 'object') {
    const o = value as { marks?: { type: string }[] }
    o.marks?.forEach((m) => out.add(m.type))
    Object.values(value).forEach((v) => markTypes(v, out))
  }
  return out
}

describe('template catalog', () => {
  test('lists unique templates for every editor kind', () => {
    const ids = templateCatalog.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(templateCatalog.map((t) => t.kind))).toEqual(new Set(['doc', 'sheet', 'slides']))
    for (const t of templateCatalog) {
      expect(t.name.length).toBeGreaterThan(0)
      expect(t.description.length).toBeGreaterThan(0)
      expect(templateById(t.id)).toBe(t)
    }
    expect(templateById('nope')).toBeUndefined()
  })

  test('unknown template ids throw', () => {
    expect(() => instantiateTemplate('nope')).toThrow()
  })
})

describe.each(templateCatalog.map((t) => [t.id, t] as const))('template %s', (_id, info) => {
  test('validates as a native file of its kind', () => {
    const t = instantiateTemplate(info.id)
    expect(t.kind).toBe(info.kind)
    expect(t.name).toBe(info.name)
    const r = inspect(t.body, info.kind)
    expect(r).toMatchObject({ status: 'ok', version: 2 })
    expect(JSON.parse(t.body)).toEqual(JSON.parse(JSON.stringify(t.file)))
  })

  test('regenerates every identifier on each instantiation', () => {
    const a = instantiateTemplate(info.id)
    const b = instantiateTemplate(info.id)
    const keep = (id: string) => /^(layout|theme)/.test(id) || isLayoutId(a.file, id)
    const idsA = collectIds(a.file).filter((id) => !keep(id))
    const idsB = new Set(collectIds(b.file).filter((id) => !keep(id)))
    expect(idsA.length).toBeGreaterThan(0)
    for (const id of idsA) expect(idsB.has(id)).toBe(false)
    expect(a.body).not.toMatch(/"tpl/)
  })

  test('carries no review marks', () => {
    const t = instantiateTemplate(info.id)
    const marks = markTypes(t.file)
    for (const m of ['comment', 'insertion', 'deletion', 'formatChange'])
      expect(marks.has(m)).toBe(false)
  })
})

function isLayoutId(file: unknown, id: string) {
  const f = file as Partial<SlidesFile>
  return !!f.layouts?.some((l) => l.id === id || l.objects.some((o) => o.id === id))
}

describe('content', () => {
  test('budget template has working formulas, a chart and a frozen header', () => {
    const f = instantiateTemplate('budget').file as SheetFile
    const tab = f.tabs[0]
    const formulas = Object.values(tab.cells).filter(
      (c) => typeof c.v === 'string' && c.v.startsWith('='),
    )
    expect(formulas.length).toBeGreaterThan(3)
    expect(tab.charts?.length).toBeGreaterThan(0)
    expect(tab.frozen?.rows).toBeGreaterThan(0)
  })

  test('pitch deck has several slides with notes', () => {
    const f = instantiateTemplate('pitch').file as SlidesFile
    expect(f.slides.length).toBeGreaterThan(4)
    expect(f.slides.some((s) => s.notes)).toBe(true)
  })

  test('doc templates have block ids on every block', () => {
    for (const id of ['brief', 'project-plan', 'report']) {
      const f = instantiateTemplate(id).file as DocFile
      const blocks = f.tabs[0].doc.content ?? []
      expect(blocks.length).toBeGreaterThan(2)
      for (const b of blocks) expect(typeof b.attrs?.id).toBe('string')
    }
  })
})

describe('regenerateIds', () => {
  test('remaps doc references and strips review marks', () => {
    const doc = instantiateTemplate('brief').file as DocFile
    doc.tabs[0].doc.content = [
      {
        type: 'paragraph',
        attrs: { id: 'old1' },
        content: [
          { type: 'text', text: 'keep ', marks: [{ type: 'comment', attrs: { id: 'c1' } }] },
          { type: 'text', text: 'gone', marks: [{ type: 'deletion', attrs: { id: 's1' } }] },
          { type: 'text', text: 'new', marks: [{ type: 'insertion', attrs: { id: 's2' } }] },
        ],
      },
    ]
    const out = regenerateIds(doc)
    const p = out.tabs[0].doc.content![0]
    expect(p.attrs?.id).not.toBe('old1')
    expect(p.content?.map((n) => n.text).join('')).toBe('keep new')
    expect(markTypes(out).size).toBe(0)
    expect(out.tabs[0].id).not.toBe(doc.tabs[0].id)
  })
})
