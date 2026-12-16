import { describe, expect, it } from 'vitest'
import type { DocFile } from '../model/v2'
import { defaultPage, defaultStyles } from '../model/defaults'
import { diffDocs } from './diff'
import { doc, p, h } from './testing'

const file = (content: ReturnType<typeof doc>, extra: Partial<DocFile> = {}): DocFile => ({
  version: 2,
  kind: 'doc',
  tabs: [{ id: 't1', title: 'Tab 1', doc: content }],
  page: defaultPage(),
  styles: defaultStyles(),
  ...extra,
})

describe('diffDocs', () => {
  it('reports no differences for identical files', () => {
    const a = file(doc(p('One', 'a'), p('Two', 'b')))
    expect(diffDocs(a, a)).toEqual({ summary: 'No differences', changes: [] })
  })

  it('detects added, removed, changed and moved blocks by ID', () => {
    const a = file(
      doc(h(1, 'Intro', 'h'), p('Alpha', 'a'), p('Beta', 'b'), p('Gamma', 'c'), p('Gone', 'g')),
    )
    const b = file(
      doc(
        h(1, 'Intro', 'h'),
        p('Gamma', 'c'),
        p('Alpha changed', 'a'),
        p('Beta', 'b'),
        p('New one', 'n'),
      ),
    )
    const r = diffDocs(a, b)
    const kinds = r.changes.map((c) => c.kind + ':' + (c.after ?? c.before))
    expect(kinds).toContain('removed:Gone')
    expect(kinds).toContain('added:New one')
    expect(kinds).toContain('changed:Alpha changed')
    expect(r.changes.filter((c) => c.kind === 'moved')).toHaveLength(1)
    expect(r.changes.find((c) => c.kind === 'changed')).toMatchObject({
      before: 'Alpha',
      after: 'Alpha changed',
    })
    expect(r.summary).toBe('1 added, 1 removed, 1 changed, 1 moved')
    expect(r.changes.find((c) => c.kind === 'added')!.location).toEqual({
      tab: 't1',
      selection: { block: 'n' },
    })
  })

  it('reports formatting-only changes, tabs, page setup and styles', () => {
    const a = file(doc(p('Same', 'a')))
    const bold = doc({
      type: 'paragraph',
      attrs: { id: 'a' },
      content: [{ type: 'text', text: 'Same', marks: [{ type: 'bold' }] }],
    })
    const b: DocFile = {
      ...file(bold),
      tabs: [
        { id: 't1', title: 'Renamed', doc: bold },
        { id: 't2', title: 'Notes', doc: doc(p('Extra', 'x')) },
      ],
      page: { ...defaultPage(), orientation: 'landscape' },
      styles: { ...defaultStyles(), h1: { size: 30 } },
    }
    const labels = diffDocs(a, b).changes.map((c) => c.kind + ':' + c.label)
    expect(labels).toContain('changed:Renamed · Paragraph 1 (formatting)')
    expect(labels).toContain('added:Tab “Notes”')
    expect(labels).toContain('changed:Tab name')
    expect(labels).toContain('changed:Page setup')
    expect(labels).toContain('changed:Style “Heading 1”')
  })
})
