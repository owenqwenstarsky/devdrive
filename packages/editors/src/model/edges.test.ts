// Malformed input and boundary cases for the native model: operations on unexpected shapes, rich
// text validation limits, body inspection, search text extraction, legacy migration and defaults.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blankFile, slideFromLayout } from './defaults'
import { extractText, EXTRACT_LIMIT } from './extractText'
import { isEditorKind, resolveFlags } from './flags'
import { freshIds } from './ids'
import { migrateV1, migrateNode } from './migrate'
import { applyOp, applyOps, del, elementId, getPath, ins, mov, overlaps, set } from './ops'
import { isSafeLink, RICH_LIMITS, richTextIssues, type RichNode } from './richtext'
import { blankV1, type V1File } from './v1'
import type { DocFile, SheetFile, SlidesFile } from './v2'
import { assertNative, BODY_LIMIT, inspect, measure, REQUEST_LIMIT } from './validate'

afterEach(() => vi.unstubAllGlobals())

const ctx = { file: '6c1e8f7e-2f7c-4a55-9d2b-111111111111', revision: 3 }

describe('ops on unexpected shapes', () => {
  const root = { list: [{ id: 'a' }, { noId: 1 }, { id: 'c' }], ids: ['x', 'y'], map: { k: 1 }, n: 5 }

  test('element IDs and paths through primitives', () => {
    expect(elementId([1])).toBeUndefined()
    expect(elementId(null)).toBeUndefined()
    expect(elementId('s')).toBe('s')
    expect(getPath(root, ['n', 'x'])).toBeUndefined()
    expect(getPath(root, ['map', 'toString'])).toBeUndefined()
  })

  test('set refuses empty paths, missing parents and invalid list replacements', () => {
    expect(applyOp(root, set([], 1))).toEqual({ skipped: 'invalid' })
    expect(applyOp(root, set(['nope', 'k'], 1))).toEqual({ skipped: 'missing-path' })
    expect(applyOp(root, set(['list', 'zz'], { id: 'zz' }))).toEqual({ skipped: 'missing-element' })
    expect(applyOp(root, set(['list', 'a'], { id: 'other' }))).toEqual({ skipped: 'invalid' })
    expect(applyOp(root, set(['list', 'a']))).toEqual({ skipped: 'invalid' })
    // A primitive root has no containers to update.
    expect(applyOp(5 as unknown, set(['k'], 1))).toEqual({ skipped: 'missing-path' })
  })

  test('set replaces a list element by ID and deletes absent keys', () => {
    const r = applyOp(root, set(['list', 'c'], { id: 'c', v: 2 }))
    expect('root' in r && r.root.list[2]).toEqual({ id: 'c', v: 2 })
    expect('inverse' in r && r.inverse).toEqual(set(['list', 'c'], { id: 'c' }))
    const d = applyOp(root, set(['map', 'k']))
    expect('root' in d && d.root.map).toEqual({})
    const fresh = applyOp(root, set(['map', 'new'], 1))
    expect('inverse' in fresh && fresh.inverse).toEqual(set(['map', 'new'], undefined))
  })

  test('list operations on non-lists, values without IDs and missing elements', () => {
    expect(applyOp(root, ins(['map'], { id: 'z' }, null))).toEqual({ skipped: 'missing-path' })
    expect(applyOp(root, ins(['list'], { v: 1 }, null))).toEqual({ skipped: 'invalid' })
    expect(applyOp(root, mov(['list'], 'zz', null))).toEqual({ skipped: 'missing-element' })
    expect(applyOp(root, del(['list'], 'zz'))).toEqual({ skipped: 'missing-element' })
  })

  test('an insert whose anchor is gone uses the fallback anchor, else the end', () => {
    const before = applyOps(root, [ins(['ids'], 'z', 'gone', 'x')])
    expect(before.root.ids).toEqual(['z', 'x', 'y'])
    const end = applyOps(root, [ins(['ids'], 'z', 'gone', 'also gone')])
    expect(end.root.ids).toEqual(['x', 'y', 'z'])
  })

  test('neighbours without IDs are recorded as null anchors', () => {
    const r = applyOps(root, [del(['list'], 'c')])
    expect(r.inverse).toEqual([ins(['list'], { id: 'c' }, null, null)])
    const m = applyOps({ list: [{ id: 'a' }, { x: 1 }] }, [mov(['list'], 'a', null)])
    expect(m.inverse).toEqual([mov(['list'], 'a', null, null)])
  })

  test('overlaps compares set paths only', () => {
    expect(overlaps([set(['a'], 1)], [set(['a'], 2)])).toBe(true)
    expect(overlaps([del(['a'], 'x')], [set(['b'], 2), del(['a'], 'x')])).toBe(false)
  })
})

describe('rich text validation', () => {
  const doc = (content: unknown[]): RichNode => ({ type: 'doc', content: content as RichNode[] })
  const para = (extra: object) => ({ type: 'paragraph', ...extra })

  test('attribute bounds', () => {
    const many = Object.fromEntries(
      Array.from({ length: RICH_LIMITS.attrs + 1 }, (_, i) => ['a' + i, i]),
    )
    const issues = richTextIssues(
      doc([
        para({ attrs: [] }),
        para({ attrs: many }),
        para({ attrs: { ['k'.repeat(61)]: 1 } }),
        para({ attrs: { s: 'x'.repeat(RICH_LIMITS.attrString + 1) } }),
        para({ attrs: { o: { list: 'x'.repeat(RICH_LIMITS.attrString) } } }),
        para({ attrs: { f: () => 1 } }),
        para({ attrs: null }),
      ]),
    )
    expect(issues).toEqual([
      'doc/0: attrs must be an object',
      'doc/1: too many attributes',
      'doc/2: attribute name too long',
      'doc/3: attribute s too long',
      'doc/4: attribute o too large',
      'doc/5: invalid attribute f',
    ])
  })

  test('images, text, marks and content', () => {
    const issues = richTextIssues(
      doc([
        { type: 'image', attrs: { item: 'not-a-uuid', src: ' javascript:alert(1)' } },
        { type: 'image', attrs: { item: null, src: 'https://x' } },
        { type: 'image', attrs: { item: '6c1e8f7e-2f7c-4a55-9d2b-111111111111', src: null } },
        para({ text: 'stray' }),
        { type: 'text', text: 5 },
        para({ content: [{ type: 'text', text: 'a', marks: 'bold' }] }),
        para({ content: [{ type: 'text', text: 'a', marks: Array(21).fill({ type: 'bold' }) }] }),
        para({ content: [{ type: 'text', text: 'a', marks: [null, { type: 'nope' }] }] }),
        para({
          content: [{ type: 'text', text: 'a', marks: [{ type: 'link', attrs: { href: 'data:x' } }] }],
        }),
        para({
          content: [{ type: 'text', text: 'a', marks: [{ type: 'link', attrs: { href: '#top' } }] }],
        }),
        para({ content: 'x' }),
        'not a node',
      ]),
    )
    expect(issues).toEqual([
      'doc/0: invalid asset reference',
      'doc/0: unsafe image source',
      'doc/3: text on non-text node',
      'doc/4: text on non-text node',
      'doc/5/0: invalid marks',
      'doc/6/0: invalid marks',
      'doc/7/0: unknown mark undefined',
      'doc/7/0: unknown mark nope',
      'doc/8/0: unsafe link',
      'doc/10: content must be a list',
      'doc/11: not a node',
    ])
  })

  test('size limits and issue cap', () => {
    let deep: RichNode = { type: 'text', text: 'x' }
    for (let i = 0; i <= RICH_LIMITS.depth; i++) deep = { type: 'blockquote', content: [deep] }
    expect(richTextIssues(doc([deep]))[0]).toMatch(/nested too deeply/)
    const big = { type: 'text', text: 'x'.repeat(RICH_LIMITS.text + 1) }
    expect(richTextIssues(doc([para({ content: [big] })]))).toContain('Document text too large')
    // With the doc and its paragraph this is one node over the limit.
    const nodes = Array.from({ length: RICH_LIMITS.nodes - 1 }, () => ({ type: 'hardBreak' }))
    expect(richTextIssues(doc([para({ content: nodes })]))).toEqual(['Too many nodes'])
    const bad = Array.from({ length: 30 }, () => ({ type: 'nope' }))
    expect(richTextIssues(doc(bad), 5)).toHaveLength(5)
    expect(richTextIssues({ type: 'paragraph' })).toEqual(['Root must be a doc node'])
  })

  test('safe links', () => {
    expect(isSafeLink(' https://x')).toBe(true)
    expect(isSafeLink('/drive/x')).toBe(true)
    expect(isSafeLink('javascript:x')).toBe(false)
    expect(isSafeLink('https://' + 'x'.repeat(2000))).toBe(false)
    expect(isSafeLink(5)).toBe(false)
  })
})

describe('inspection', () => {
  test('sizes over the body and request limits', () => {
    expect(measure('x'.repeat(BODY_LIMIT + 1))).toMatchObject({ ok: false, reason: 'body' })
    // Quotes double when the body is escaped into the request.
    const quoted = '"'.repeat(Math.ceil(REQUEST_LIMIT / 2))
    expect(measure(quoted)).toMatchObject({ ok: false, reason: 'request' })
  })

  test('invalid bodies', () => {
    expect(inspect('{', 'doc')).toEqual({ status: 'invalid', issues: ['Not valid JSON'] })
    expect(inspect('5', 'doc')).toEqual({ status: 'invalid', issues: ['Not an object'] })
    expect(inspect({ version: 1.5, kind: 'doc' }, 'doc')).toMatchObject({
      issues: ['Missing format version'],
    })
    expect(inspect({ version: 0, kind: 'doc' }, 'doc')).toMatchObject({
      issues: ['Missing format version'],
    })
    expect(inspect({ version: 2, kind: 'wiki' }, 'wiki')).toEqual({
      status: 'invalid',
      issues: ['Unknown kind'],
    })
    const v1 = inspect({ ...blankV1('sheet'), sheets: [] }, 'sheet')
    expect(v1.status).toBe('invalid')
    expect(v1.status === 'invalid' && v1.issues[0]).toMatch(/^sheets: /)
    const ok = inspect(blankV1('doc'), 'doc')
    expect(ok).toMatchObject({ status: 'ok', version: 1 })
    const bad = inspect({ ...(blankFile('doc') as object), tabs: 'x' }, 'doc')
    expect(bad.status === 'invalid' && bad.issues[0]).toMatch(/^tabs: /)
  })

  test('assertNative accepts only valid v2 files', () => {
    expect(() => assertNative(blankFile('sheet'), 'sheet')).not.toThrow()
    expect(() => assertNative(blankV1('sheet'), 'sheet')).toThrow('Unsupported format')
    expect(() => assertNative({ version: 99, kind: 'sheet' }, 'sheet')).toThrow('Unsupported format')
    expect(() => assertNative('{', 'sheet')).toThrow('Not valid JSON')
  })
})

describe('search text', () => {
  test('docs include titles, image alt text, header and footer', () => {
    const f = blankFile('doc') as DocFile
    f.tabs[0].title = 'Intro'
    f.tabs[0].doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Body\0text' },
            { type: 'text', text: '   ' },
          ],
        },
        { type: 'image', attrs: { alt: 'A cat' } },
        { type: 'image' },
      ],
    }
    f.page.header = 'Head'
    f.page.footer = 'Foot'
    expect(extractText(JSON.stringify(f))).toBe('Intro Body text A cat Head Foot')
  })

  test('sheets skip formulas and include notes and chart titles', () => {
    const f = blankFile('sheet') as SheetFile
    const t = f.tabs[0]
    t.cells = { a: { v: 'Total' }, b: { v: '=SUM(A1)' }, c: { note: 'checked' }, d: {} }
    t.charts = [{ title: 'Trend' } as SheetFile['tabs'][0]['charts'][0]]
    expect(extractText(JSON.stringify(f))).toBe('Sheet 1 Total checked Trend')
  })

  test('slides include text, alt, tables, chart titles and notes', () => {
    const f = blankFile('slides') as SlidesFile
    f.slides[0].objects = [
      {
        id: 'o1',
        type: 'text',
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        rotation: 0,
        text: { paragraphs: [{ runs: [{ text: 'Hel' }, { text: 'lo' }] }] },
        alt: 'Alt',
        table: { rows: [['c1', 'c2']] },
        chart: { title: 'Chart' },
      } as unknown as SlidesFile['slides'][0]['objects'][0],
    ]
    f.slides[0].notes = 'Notes'
    expect(extractText(JSON.stringify(f))).toBe('Hello Alt c1 c2 Chart Notes')
  })

  test('v1 bodies of every kind', () => {
    const doc = { ...blankV1('doc'), doc: { type: 'doc', content: [{ type: 'text', text: 'Old' }] } }
    expect(extractText(JSON.stringify(doc))).toBe('Old')
    const sheet: V1File = {
      ...blankV1('sheet'),
      sheets: [{ name: 'S', cells: { A1: 'v', A2: '=1' }, bold: [], chart: false }],
    }
    expect(extractText(JSON.stringify(sheet))).toBe('S v')
    const slides: V1File = {
      ...blankV1('slides'),
      slides: [
        {
          nodes: [{ text: 'N', x: 0, y: 0, width: 1, size: 1, color: '#000' }],
          notes: 'n',
          bg: '#fff',
          fade: false,
        },
      ],
    }
    expect(extractText(JSON.stringify(slides))).toBe('N n')
  })

  test('limits, unknown kinds and malformed bodies', () => {
    const f = blankFile('sheet') as SheetFile
    f.tabs[0].cells = Object.fromEntries(
      Array.from({ length: 3000 }, (_, i) => ['k' + i, { v: 'word'.repeat(10) }]),
    )
    expect(extractText(JSON.stringify(f)).length).toBe(EXTRACT_LIMIT)
    let deep: RichNode = { type: 'text', text: 'deep' }
    for (let i = 0; i < 70; i++) deep = { type: 'blockquote', content: [deep] }
    const d = blankFile('doc') as DocFile
    d.tabs[0].doc = { type: 'doc', content: [deep] }
    expect(extractText(JSON.stringify(d))).not.toContain('deep')
    expect(extractText('{"version":2,"kind":"wiki"}')).toBe('')
    expect(extractText('{')).toBe('')
  })
})

describe('legacy migration', () => {
  test('docs without content get an empty paragraph; empty IDs are replaced', () => {
    const none = migrateV1(blankV1('doc'), 'doc', ctx) as DocFile
    expect(none.tabs[0].doc.content).toEqual([
      { type: 'paragraph', attrs: { id: expect.stringMatching(/^b/) } },
    ])
    const empty = migrateV1(
      { ...blankV1('doc'), doc: { type: 'doc', content: [] } },
      'doc',
      ctx,
    ) as DocFile
    expect(empty.tabs[0].doc.content).toHaveLength(1)
    const blankId = migrateV1(
      { ...blankV1('doc'), doc: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: '' } }] } },
      'doc',
      ctx,
    ) as DocFile
    expect(blankId.tabs[0].doc.content?.[0].attrs?.id).toMatch(/^b/)
  })

  test('sheets: blank names, invalid bold keys and charts without numbers', () => {
    const v1: V1File = {
      ...blankV1('sheet'),
      sheets: [{ name: '  ', cells: { A1: 'text', B2: '' }, bold: ['AA1', 'A1'], chart: true }],
    }
    const f = migrateV1(v1, 'sheet', ctx) as SheetFile
    const t = f.tabs[0]
    expect(t.name).toBe('Sheet')
    expect(Object.keys(t.cells)).toHaveLength(1)
    expect(t.charts[0].title).toBe('Column A')
  })

  test('slides: image and box nodes keep their text', () => {
    const base = { x: 0, y: 0, width: 50, size: 5, color: '#123456' }
    expect(migrateNode({ ...base, text: 'Logo', image: 'img' }, 'o1')).toMatchObject({
      type: 'image',
      name: 'Logo',
    })
    const box = migrateNode({ ...base, text: 'Boxed', box: true }, 'o2')
    expect(box).toMatchObject({ type: 'shape', text: { autoHeight: false } })
    expect(
      migrateV1(
        { ...blankV1('slides'), slides: [{ ...blankV1('slides').slides[0], fade: false }] },
        'slides',
        ctx,
      ),
    ).toMatchObject({
      slides: [{ transition: { type: 'none' } }],
    })
  })
})

describe('defaults, flags and IDs', () => {
  test('blank files of each kind and slides without a layout', () => {
    expect(blankFile('doc').kind).toBe('doc')
    expect(blankFile('sheet').kind).toBe('sheet')
    expect(blankFile('anything').kind).toBe('slides')
    expect(slideFromLayout(undefined)).toMatchObject({ layout: undefined, objects: [] })
  })

  test('flags ignore unsupported writers; kinds are recognised', () => {
    expect(resolveFlags('doc:write=9').doc.write).toBe(resolveFlags().doc.write)
    expect(resolveFlags('sheet:collab=true').sheet.collab).toBe(true)
    expect(isEditorKind('slides')).toBe(true)
    expect(isEditorKind('wiki')).toBe(false)
  })

  test('fresh IDs skip collisions', () => {
    let call = 0
    vi.stubGlobal('crypto', {
      getRandomValues: (a: Uint8Array) => {
        a.fill(call++ < 2 ? 0 : 1)
        return a
      },
    })
    expect(freshIds(1, ['p0000000000'], 'p')).toEqual(['p1111111111'])
  })
})
