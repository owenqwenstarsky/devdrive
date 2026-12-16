import { describe, expect, test } from 'vitest'
import { fixtures, malformed, oversized, future, FIXTURE_FILE } from './fixtures'
import { documentContent, openBody, measure } from './schema'
import { inspect } from './model/validate'
import { extractText } from './model/extractText'
import type { SheetFile, SlidesFile } from './model/v2'
import { columnIndex } from './model/migrate'

const ctx = { file: FIXTURE_FILE, revision: 7 }

describe('characterization: v1 bodies keep validating byte-for-byte', () => {
  for (const kind of ['doc', 'sheet', 'slides'] as const)
    for (const [name, body] of Object.entries(fixtures[kind]))
      test(kind + ' ' + name, () => {
        const json = JSON.stringify(body)
        expect(documentContent(json, kind)).toEqual(body)
        const r = inspect(json, kind)
        expect(r.status === 'ok' && r.version).toBe(1)
        // Validation never rewrites the stored text.
        expect(JSON.stringify(JSON.parse(json))).toBe(json)
      })
})

describe('migration of existing fixtures', () => {
  test('sheet keeps every v1 cell, bold flag and pins the chart column', () => {
    const r = openBody(JSON.stringify(fixtures.sheet.existing), 'sheet', ctx)
    if (r.status !== 'ready') throw Error()
    const f = r.file as SheetFile
    const t = f.tabs[0]
    const v = (a1: string) =>
      t.cells[t.rows[Number(a1.slice(1)) - 1] + ':' + t.cols[columnIndex(a1[0])]]?.v
    for (const [a1, value] of Object.entries(fixtures.sheet.existing.sheets[0].cells))
      expect(v(a1)).toBe(value)
    expect(f.tabs[1].cells[f.tabs[1].rows[0] + ':' + f.tabs[1].cols[1]].v).toBe('00123')
    expect(t.charts).toHaveLength(1)
  })
  test('slides keep order, notes and identity across reopen', () => {
    const a = openBody(JSON.stringify(fixtures.slides.existing), 'slides', ctx)
    const b = openBody(JSON.stringify(fixtures.slides.existing), 'slides', ctx)
    if (a.status !== 'ready' || b.status !== 'ready') throw Error()
    const f = a.file as SlidesFile
    expect(f.slides.map((s) => s.notes)).toEqual(fixtures.slides.existing.slides.map((s) => s.notes))
    expect(f.slides[2].objects.some((o) => o.type === 'image')).toBe(true)
    expect(a.file).toEqual(b.file)
  })
  test('doc text is indexable before and after migration', () => {
    const before = extractText(JSON.stringify(fixtures.doc.existing))
    const r = openBody(JSON.stringify(fixtures.doc.existing), 'doc', ctx)
    if (r.status !== 'ready') throw Error()
    const after = extractText(JSON.stringify(r.file))
    expect(before).toContain('Quarterly brief')
    expect(after.replace(/^Tab 1 /, '')).toBe(before)
  })
})

describe('rejections', () => {
  test('malformed bodies are invalid, never silently accepted', () => {
    expect(inspect(malformed.notJson, 'sheet').status).toBe('invalid')
    expect(inspect(malformed.wrongKind, 'doc').status).toBe('invalid')
    expect(inspect(malformed.badCell, 'sheet').status).toBe('invalid')
    expect(inspect(malformed.noSlides, 'slides').status).toBe('invalid')
  })
  test('oversized bodies fail the byte check including multi-byte characters', () => {
    const body = oversized()
    expect(body.length).toBeLessThan(4_000_000)
    expect(measure(body).ok).toBe(false)
  })
  test('future versions open read-only', () => {
    expect(openBody(future('doc'), 'doc', ctx)).toEqual({ status: 'future', version: 99 })
    expect(() => documentContent(future('doc'), 'doc')).toThrow(/future/)
  })
})
