import { describe, expect, test, vi } from 'vitest'
import type { RichNode } from '../../editors/src/model/richtext'
import type { DocFile, SheetFile } from '../../editors/src/model/v2'
import { blankTab, defaultPage, defaultStyles } from '../../editors/src/model/defaults'
import { fixtures, FIXTURE_FILE } from '../../editors/src/fixtures'
import { openBody } from '../../editors/src/schema'
import type { Capabilities } from '../../contracts/src/client'
import { toResponse } from './errors'
import { authorizeChange, same, suggestionViolation } from './guards'

// The Docs and Sheets modules are implemented elsewhere; these stand-ins follow their contracts.
vi.mock('../../editors/src/docs/suggestionsCore', () => {
  type N = RichNode
  const kinds = new Set(['insertion', 'deletion', 'formatChange'])
  const reject = (n: N): N | null => {
    if (n.marks?.some((m) => m.type === 'insertion')) return null
    const out: N = { ...n }
    const marks = n.marks?.filter((m) => !kinds.has(m.type))
    if (marks?.length) out.marks = marks
    else delete out.marks
    if (n.content) out.content = n.content.map(reject).filter((c): c is N => !!c)
    return out
  }
  const list = (n: N, acc: { id: string; author: string; type: string }[] = []) => {
    for (const m of n.marks ?? [])
      if (kinds.has(m.type))
        acc.push({ id: String(m.attrs?.id), author: String(m.attrs?.author), type: m.type })
    n.content?.forEach((c) => list(c, acc))
    return acc
  }
  return { rejectAllSuggestions: (d: N) => reject(d), listSuggestions: (d: N) => list(d) }
})
vi.mock('../../editors/src/sheets/protection', () => ({
  protectedViolations: (before: SheetFile, after: SheetFile, user: string) =>
    before.tabs.flatMap((t, i) =>
      t.protected.some((p) => !p.editors.includes(user)) && !same(t.cells, after.tabs[i]?.cells)
        ? [t.name + ' is protected']
        : [],
    ),
}))

const text = (t: string, marks?: RichNode['marks']): RichNode => ({
  type: 'text',
  text: t,
  ...(marks && { marks }),
})
const para = (...content: RichNode[]): RichNode => ({ type: 'paragraph', attrs: { id: 'b1' }, content })
const doc = (...content: RichNode[]): DocFile => ({
  version: 2,
  kind: 'doc',
  tabs: [{ id: 't1', title: 'Tab 1', doc: { type: 'doc', content } }],
  page: defaultPage('paged'),
  styles: defaultStyles(),
})
const ins = (id: string, author: string) => ({ type: 'insertion', attrs: { id, author } })
const del = (id: string, author: string) => ({ type: 'deletion', attrs: { id, author } })
const base = doc(para(text('Revenue grew.')))

const caps = (over: Partial<Capabilities>): Capabilities => ({
  level: 1,
  view: true,
  comment: false,
  suggest: false,
  edit: false,
  accept: false,
  share: false,
  owner: false,
  copy: true,
  download: true,
  present: true,
  ...over,
})
const commenter = caps({ comment: true, suggest: true })
const editor = caps({ level: 2, comment: true, suggest: true, edit: true, accept: true })
const owner = caps({
  level: 3,
  comment: true,
  suggest: true,
  edit: true,
  accept: true,
  share: true,
  owner: true,
})
const failure = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return toResponse(e)
  }
  throw new Error('did not throw')
}

describe('structural equality', () => {
  test('ignores key order and undefined fields', () => {
    expect(same({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1, d: undefined })).toBe(true)
    expect(same({ a: [1, 2] }, { a: [2, 1] })).toBe(false)
    expect(same([], {})).toBe(false)
    expect(same(null, {})).toBe(false)
  })
})

describe('suggestion-only changes', () => {
  test('own insertion and deletion marks are allowed', () => {
    const next = doc(
      para(
        text('Revenue grew', [del('s1', 'u2')]),
        text(' twelve percent', [ins('s2', 'u2')]),
        text('.'),
      ),
    )
    expect(suggestionViolation(base, next, 'u2', true)).toBeNull()
  })
  test('a direct edit is refused', () =>
    expect(suggestionViolation(base, doc(para(text('Revenue fell.'))), 'u2', true)).toMatch(
      /only suggest/,
    ))
  test('suggestions attributed to someone else are refused', () =>
    expect(
      suggestionViolation(
        base,
        doc(para(text('Revenue grew.'), text('!', [ins('s3', 'u9')]))),
        'u2',
        true,
      ),
    ).toMatch(/your own/))
  test("other people's suggestions cannot be dismissed, own ones can be withdrawn", () => {
    const withOthers = doc(
      para(text('Revenue grew.'), text(' A', [ins('s1', 'u9')]), text(' B', [ins('s2', 'u2')])),
    )
    expect(
      suggestionViolation(
        withOthers,
        doc(para(text('Revenue grew.'), text(' A', [ins('s1', 'u9')]))),
        'u2',
        true,
      ),
    ).toBeNull()
    expect(
      suggestionViolation(
        withOthers,
        doc(para(text('Revenue grew.'), text(' B', [ins('s2', 'u2')]))),
        'u2',
        true,
      ),
    ).toMatch(/Only editors/)
  })
  test('page setup, styles and tabs stay editor-only', () => {
    expect(suggestionViolation(base, { ...base, page: defaultPage('pageless') }, 'u2', true)).toMatch(
      /Page setup/,
    )
    expect(
      suggestionViolation(
        base,
        { ...base, tabs: [...base.tabs, { ...base.tabs[0], id: 't2' }] },
        'u2',
        true,
      ),
    ).toMatch(/Tabs/)
    expect(
      suggestionViolation(base, { ...base, tabs: [{ ...base.tabs[0], title: 'Renamed' }] }, 'u2', true),
    ).toMatch(/Tabs/)
  })
  test('IDs are only compared when the base stored them', () => {
    const renumbered: DocFile = {
      ...base,
      tabs: [
        {
          id: 'tX',
          title: 'Tab 1',
          doc: { type: 'doc', content: [{ ...para(text('Revenue grew.')), attrs: { id: 'bX' } }] },
        },
      ],
    }
    expect(suggestionViolation(base, renumbered, 'u2', false)).toBeNull()
    expect(suggestionViolation(base, renumbered, 'u2', true)).not.toBeNull()
  })
})

describe('authorizeChange', () => {
  const v2doc = JSON.stringify(base)
  const ctx = { kind: 'doc', item: FIXTURE_FILE, user: 'u2', baseBody: v2doc, baseNumber: 3 }
  test('editors skip content checks', () =>
    expect(() => authorizeChange({ ...ctx, caps: editor, nextBody: '{"not":"checked"}' })).not.toThrow())
  test('viewers are forbidden', () =>
    expect(failure(() => authorizeChange({ ...ctx, caps: caps({}), nextBody: v2doc })).body.code).toBe(
      'forbidden',
    ))
  test('commenters may only suggest in Docs', () => {
    expect(
      failure(() => authorizeChange({ ...ctx, kind: 'sheet', caps: commenter, nextBody: v2doc })).body
        .code,
    ).toBe('forbidden')
    const suggestion = JSON.stringify(
      doc(para(text('Revenue grew.'), text(' Again.', [ins('s1', 'u2')]))),
    )
    expect(() => authorizeChange({ ...ctx, caps: commenter, nextBody: suggestion })).not.toThrow()
    const edit = JSON.stringify(doc(para(text('Revenue fell.'))))
    expect(failure(() => authorizeChange({ ...ctx, caps: commenter, nextBody: edit }))).toMatchObject({
      status: 403,
      body: { code: 'forbidden' },
    })
  })
  test('commenters can suggest on a legacy (v1) document migrated by their client', () => {
    const v1 = JSON.stringify(fixtures.doc.existing)
    const opened = openBody(v1, 'doc', { file: 'client-chose-another-context', revision: 9 })
    if (opened.status !== 'ready') throw new Error('fixture')
    const file = opened.file as DocFile
    const first = file.tabs[0].doc.content![0]
    first.content = [...(first.content ?? []), text(' (draft)', [ins('s1', 'u2')])]
    expect(() =>
      authorizeChange({
        ...ctx,
        baseBody: v1,
        baseNumber: 1,
        caps: commenter,
        nextBody: JSON.stringify(file),
      }),
    ).not.toThrow()
  })
  test('protected ranges bind non-owner editors on v2 sheets', () => {
    const tab = { ...blankTab('Budget', 3, 3), protected: [{ id: 'p1', editors: [], description: '' }] }
    const sheet = (cells: SheetFile['tabs'][number]['cells']): SheetFile => ({
      version: 2,
      kind: 'sheet',
      tabs: [{ ...tab, cells }],
      names: [],
      styles: [],
      settings: { locale: 'en-US', iterative: false },
    })
    const before = JSON.stringify(sheet({}))
    const after = JSON.stringify(sheet({ [tab.rows[0] + ':' + tab.cols[0]]: { v: '42' } }))
    const s = { ...ctx, kind: 'sheet', baseBody: before, nextBody: after }
    expect(failure(() => authorizeChange({ ...s, caps: editor }))).toMatchObject({
      status: 403,
      body: { code: 'protected', details: { violations: ['Budget is protected'] } },
    })
    expect(() => authorizeChange({ ...s, caps: owner })).not.toThrow()
    // A legacy base has no protected ranges.
    expect(() =>
      authorizeChange({
        ...s,
        caps: editor,
        baseBody: JSON.stringify(fixtures.sheet.existing),
        baseNumber: 1,
      }),
    ).not.toThrow()
  })
})
