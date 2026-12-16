import { describe, expect, test } from 'vitest'
import { applyOps, del, ins, mov, set, getPath } from './ops'
import { migrateV1, columnName, columnIndex } from './migrate'
import { blankV1, type V1File } from './v1'
import { inspect, measure, BODY_LIMIT } from './validate'
import { extractText } from './extractText'
import { richTextIssues } from './richtext'
import { blankDoc, blankSheet, blankSlides } from './defaults'
import { resolveFlags } from './flags'
import { openBody } from '../schema'
import type { SheetFile, SlidesFile, DocFile } from './v2'

const ctx = { file: '6c1e8f7e-2f7c-4a55-9d2b-111111111111', revision: 3 }

describe('ops', () => {
  const root = {
    list: [
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
      { id: 'c', n: 3 },
    ],
    ids: ['x', 'y'],
    map: { k: 1 },
  }
  test('set, insert, delete and move are reversible and share structure', () => {
    const ops = [
      set(['list', 'b', 'n'], 20),
      ins(['list'], { id: 'd', n: 4 }, 'a'),
      del(['list'], 'c'),
      mov(['ids'], 'y', null),
      set(['map', 'k']),
    ]
    const r = applyOps(root, ops)
    expect(r.skipped).toEqual([])
    expect(r.root.list.map((e) => e.id)).toEqual(['a', 'd', 'b'])
    expect(getPath(r.root, ['list', 'b', 'n'])).toBe(20)
    expect(r.root.ids).toEqual(['y', 'x'])
    expect('k' in r.root.map).toBe(false)
    expect(r.root.list[0]).toBe(root.list[0])
    expect(applyOps(r.root, r.inverse).root).toEqual(root)
  })
  test('id-addressed ops commute across concurrent structural edits', () => {
    const a = [ins(['list'], { id: 'n1', n: 9 }, 'a')]
    const b = [set(['list', 'c', 'n'], 30), del(['list'], 'b')]
    const ab = applyOps(applyOps(root, a).root, b).root
    const ba = applyOps(applyOps(root, b).root, a).root
    expect(ab).toEqual(ba)
  })
  test('edits to deleted targets are reported, not applied', () => {
    const r = applyOps(root, [del(['list'], 'b'), set(['list', 'b', 'n'], 5)])
    expect(r.skipped.map((s) => s.reason)).toEqual(['missing-path'])
  })
  test('insert after a deleted anchor falls back to the before anchor', () => {
    const r = applyOps(root, [del(['list'], 'b'), ins(['list'], { id: 'z' }, 'b', 'c')])
    expect(r.root.list.map((e) => e.id)).toEqual(['a', 'z', 'c'])
  })
  test('duplicate inserts are idempotent', () => {
    const op = ins(['list'], { id: 'd' }, 'a')
    const r = applyOps(root, [op, op])
    expect(r.root.list.length).toBe(4)
    expect(r.skipped[0].reason).toBe('duplicate-id')
  })
})

describe('migration', () => {
  const sheet: V1File = {
    ...blankV1('sheet'),
    sheets: [
      {
        name: 'Budget',
        cells: { A1: 'Item', B1: '10', B2: '=B1*2', Z999: 'far', C150: 'hidden by v1 grid' },
        bold: ['A1', 'D4'],
        chart: true,
      },
      { name: 'Budget', cells: {}, bold: [], chart: false },
    ],
  }
  test('is deterministic and preserves cells beyond row 100', () => {
    const a = migrateV1(sheet, 'sheet', ctx) as SheetFile,
      b = migrateV1(sheet, 'sheet', ctx) as SheetFile
    expect(a).toEqual(b)
    expect(inspect(a, 'sheet').status).toBe('ok')
    const t = a.tabs[0]
    const at = (a1: string) =>
      t.cells[t.rows[Number(a1.slice(1)) - 1] + ':' + t.cols[columnIndex(a1[0])]]
    expect(at('Z999')?.v).toBe('far')
    expect(at('C150')?.v).toBe('hidden by v1 grid')
    expect(at('A1')).toEqual({ v: 'Item', s: a.styles[0].id })
    expect(at('D4')).toEqual({ s: a.styles[0].id })
    expect(a.tabs.map((x) => x.name)).toEqual(['Budget', 'Budget (2)'])
    expect(t.charts[0].source.range.c0).toBe(t.cols[1])
    expect(new Set(t.rows).size).toBe(t.rows.length)
  })
  test('different revisions produce different IDs', () => {
    const a = migrateV1(sheet, 'sheet', ctx) as SheetFile,
      b = migrateV1(sheet, 'sheet', { ...ctx, revision: 4 }) as SheetFile
    expect(a.tabs[0].id).not.toBe(b.tabs[0].id)
  })
  test('slides convert percentages to logical coordinates', () => {
    const v1: V1File = {
      ...blankV1('slides'),
      slides: [
        {
          nodes: [
            { text: 'Hello\nWorld', x: 10, y: 20, width: 50, size: 6, color: '#161616' },
            { text: '', x: 0, y: 0, width: 25, size: 6, color: '#ff6729', box: true },
            {
              text: '',
              x: 50,
              y: 50,
              width: 40,
              size: 6,
              color: '#161616',
              image: '6c1e8f7e-2f7c-4a55-9d2b-222222222222',
            },
          ],
          notes: 'private',
          bg: '#ffffff',
          fade: true,
        },
      ],
    }
    const f = migrateV1(v1, 'slides', ctx) as SlidesFile
    expect(inspect(f, 'slides').status).toBe('ok')
    const [t, box, img] = f.slides[0].objects
    expect([t.x, t.y, t.w]).toEqual([192, 216, 960])
    expect(t.text?.paragraphs.map((p) => p.runs[0]?.text)).toEqual(['Hello', 'World'])
    expect(t.text?.paragraphs[0].runs[0].size).toBeCloseTo(115.2)
    expect(t.text?.autoHeight).toBe(true)
    expect(box).toMatchObject({ type: 'shape', fill: '#ff6729', h: 270 })
    expect(img.image).toMatchObject({ natural: true })
    expect(f.slides[0].transition?.type).toBe('fade')
    expect(f.slides[0].notes).toBe('private')
  })
  test('docs gain deterministic block ids', () => {
    const v1: V1File = {
      ...blankV1('doc'),
      doc: {
        type: 'doc',
        content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Hi' }] }],
      },
    }
    const f = migrateV1(v1, 'doc', ctx) as DocFile
    expect(inspect(f, 'doc').status).toBe('ok')
    expect(f.tabs[0].doc.content?.[0].attrs?.id).toMatch(/^b/)
    expect(migrateV1(v1, 'doc', ctx)).toEqual(f)
  })
})

describe('validation', () => {
  test('blank files validate', () => {
    expect(inspect(blankDoc(), 'doc').status).toBe('ok')
    expect(inspect(blankSheet(), 'sheet').status).toBe('ok')
    expect(inspect(blankSlides(), 'slides').status).toBe('ok')
  })
  test('future, malformed and wrong-kind bodies', () => {
    expect(inspect(JSON.stringify({ version: 9, kind: 'doc' }), 'doc')).toEqual({
      status: 'future',
      version: 9,
    })
    expect(inspect('{', 'doc').status).toBe('invalid')
    expect(inspect(blankDoc(), 'sheet').status).toBe('invalid')
  })
  test('unknown fields are preserved', () => {
    const f = { ...blankSheet(), extra: { keep: true } }
    const r = inspect(JSON.stringify(f), 'sheet')
    expect(r.status === 'ok' && (r.file as unknown as { extra: unknown }).extra).toEqual({ keep: true })
  })
  test('rich text rejects unsafe links and unknown nodes', () => {
    const bad = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'x',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        },
      ],
    }
    expect(richTextIssues(bad)).toContain('doc/0/0: unsafe link')
    expect(richTextIssues({ type: 'doc', content: [{ type: 'script' }] })[0]).toMatch(/unknown node/)
  })
  test('size checks include JSON escaping', () => {
    expect(measure('x'.repeat(10)).ok).toBe(true)
    expect(measure('x'.repeat(BODY_LIMIT + 1)).reason).toBe('body')
    expect(measure('"'.repeat(3_000_000)).reason).toBe('request')
  })
  test('openBody migrates v1, opens blank and flags future versions', () => {
    expect(openBody(undefined, 'doc', ctx)).toMatchObject({ status: 'ready', source: 'blank' })
    expect(openBody(JSON.stringify(blankV1('slides')), 'slides', ctx)).toMatchObject({
      status: 'ready',
      source: 1,
      migrated: true,
    })
    expect(openBody(JSON.stringify({ version: 3, kind: 'slides' }), 'slides', ctx)).toEqual({
      status: 'future',
      version: 3,
    })
  })
})

test('extractText handles each kind and version', () => {
  const v1 = {
    ...blankV1('sheet'),
    sheets: [{ name: 'S', cells: { AA1: 'x', A1: 'alpha', B1: '=A1' }, bold: [], chart: false }],
  }
  expect(extractText(JSON.stringify(v1))).toBe('S x alpha')
  const sheet = migrateV1(
    { ...blankV1('sheet'), sheets: [{ name: 'S', cells: { B200: 'beta' }, bold: [], chart: false }] },
    'sheet',
    ctx,
  )
  expect(extractText(JSON.stringify(sheet))).toContain('beta')
  expect(extractText('not json')).toBe('')
})

test('flags clamp unknown writers', () => {
  const f = resolveFlags('doc:write=1,sheet:write=7,slides:collab=0')
  expect(f.doc.write).toBe(1)
  expect(f.sheet.write).toBe(2)
  expect(f.slides.collab).toBe(false)
  expect(columnName(0) + columnName(25) + columnName(26) + columnName(701)).toBe('AZAAZZ')
})

describe('ops batching', () => {
  test('a large batch never mutates the input and copies each container once', () => {
    const cells: Record<string, { v: string }> = {}
    for (let i = 0; i < 50_000; i++) cells['k' + i] = { v: String(i) }
    const root = { tabs: [{ id: 't', cells }] }
    const frozen = JSON.stringify(root)
    const ops = Array.from({ length: 5_000 }, (_, i) => set(['tabs', 't', 'cells', 'n' + i], { v: 'x' }))
    const started = performance.now()
    const r = applyOps(root, ops)
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(JSON.stringify(root)).toBe(frozen)
    expect(Object.keys(r.root.tabs[0].cells)).toHaveLength(55_000)
    expect(applyOps(r.root, r.inverse).root).toEqual(root)
  })
  test('inverse values captured mid-batch are not changed by later operations', () => {
    const root = { a: { x: 1 }, list: [{ id: 'p', n: 1 }] }
    const r = applyOps(root, [
      set(['a', 'x'], 2),
      set(['a'], { x: 9 }),
      set(['a', 'x'], 10),
      set(['list', 'p', 'n'], 5),
      del(['list'], 'p'),
    ])
    expect(r.root).toEqual({ a: { x: 10 }, list: [] })
    expect(applyOps(r.root, r.inverse).root).toEqual(root)
  })
})
