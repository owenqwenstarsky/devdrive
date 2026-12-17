// More version comparison cases: block labels by context, blocks without IDs, removed and reordered
// tabs, page setup descriptions, style names and the bounded move detection for huge documents.
import { describe, expect, it } from 'vitest'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import { defaultPage, defaultStyles } from '../model/defaults'
import { diffDocs, flattenBlocks, snippet, textOf } from './diff'
import { doc, h, p } from './testing'

const file = (tabs: DocFile['tabs'], extra: Partial<DocFile> = {}): DocFile => ({
  version: 2,
  kind: 'doc',
  tabs,
  page: defaultPage(),
  styles: defaultStyles(),
  ...extra,
})
const tab = (id: string, title: string, content: RichNode) => ({ id, title, doc: content })

describe('text helpers', () => {
  it('reads text including line breaks and image alt text', () => {
    expect(
      textOf(
        doc(
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text' }],
          },
          { type: 'image', attrs: { alt: 'pic' } },
          { type: 'image' },
        ),
      ),
    ).toBe('a\npic')
  })

  it('collapses whitespace and truncates long snippets', () => {
    expect(snippet('  a \n\t b  ')).toBe('a b')
    expect(snippet('abcdef', 4)).toBe('abc…')
    expect(snippet('abcd', 4)).toBe('abcd')
  })
})

describe('flattenBlocks', () => {
  it('labels leaf blocks by kind and context and keys blocks without IDs by position', () => {
    const blocks = flattenBlocks(
      doc(
        p('One', 'b1'),
        { type: 'heading', content: [{ type: 'text', text: 'H' }] },
        h(3, 'Three'),
        {
          type: 'table',
          content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p('cell')] }] }],
        },
        { type: 'orderedList', content: [{ type: 'listItem', content: [p('item')] }] },
        { type: 'taskList', content: [{ type: 'taskItem', content: [p('task')] }] },
        { type: 'blockquote', content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'x' }] }] },
        { type: 'pageBreak' },
      ),
    )
    expect(blocks.map((b) => [b.key, b.label])).toEqual([
      ['b1', 'Paragraph 1'],
      ['@d.1', 'Heading 1'],
      ['@d.2', 'Heading 3'],
      ['@d.3.0.0.0', 'Table · Paragraph 2'],
      ['@d.4.0.0', 'List · Paragraph 3'],
      ['@d.5.0.0', 'List · Paragraph 4'],
      ['@d.6.0', 'Code block'],
      ['@d.7', 'Page break'],
    ])
  })
})

describe('diffDocs tabs, page and styles', () => {
  it('reports removed tabs, tab order and blocks that lost all their text', () => {
    const a = file([
      tab('t1', 'One', doc(p('First', 'a'), { type: 'pageBreak', attrs: { id: 'pb' } })),
      tab('t2', 'Two', doc(p('Second', 'b'))),
      tab('t3', 'Three', doc(p('Third', 'c'))),
    ])
    const b = file([tab('t2', 'Two', doc(p('Second', 'b'))), tab('t1', 'One', doc(p('First', 'a')))])
    const r = diffDocs(a, b)
    expect(r.changes).toEqual([
      {
        kind: 'removed',
        label: 'One · Page break',
        before: undefined,
        location: { tab: 't1', selection: { block: 'pb' } },
      },
      { kind: 'removed', label: 'Tab “Three”', before: 'Third' },
      { kind: 'moved', label: 'Tab order' },
    ])
    expect(r.summary).toBe('2 removed, 1 moved')
  })

  it('reports empty added and moved blocks without a snippet', () => {
    const a = file([tab('t1', 'T', doc(p('', 'e1'), p('x', 'x1')))])
    const b = file([tab('t1', 'T', doc(p('x', 'x1'), p('', 'e1'), p('', 'e2')))])
    const changes = diffDocs(a, b).changes
    expect(changes.find((c) => c.kind === 'added')).toMatchObject({
      label: 'Paragraph 3',
      after: undefined,
    })
    expect(changes.filter((c) => c.kind === 'moved').length).toBe(1)
  })

  it('describes page setups and names styles', () => {
    const a = file([tab('t1', 'T', doc(p('x', 'a')))], {
      page: { ...defaultPage(), mode: 'pageless' },
      styles: { ...defaultStyles(), normal: { size: 11 } } as DocFile['styles'],
    })
    const b = file([tab('t1', 'T', doc(p('x', 'a')))], {
      page: { ...defaultPage(), columns: 2 },
      styles: { ...defaultStyles(), title: { size: 40 } } as DocFile['styles'],
    })
    const changes = diffDocs(a, b).changes
    const page = changes.find((c) => c.label === 'Page setup')!
    expect(page.before).toBe('Pageless')
    expect(page.after).toBe(
      defaultPage().size.toUpperCase() + ' ' + defaultPage().orientation + ', 2 columns',
    )
    const labels = changes.map((c) => c.label)
    expect(labels).toContain('Style “Normal text”')
    expect(labels).toContain('Style “Title”')
  })
})

describe('move detection on very large documents', () => {
  it('falls back to order-of-first-appearance and still reports a moved block', () => {
    const n = 2100
    const blocks = Array.from({ length: n }, (_, i) => p('p' + i, 'k' + i))
    const moved = [...blocks.slice(1), blocks[0]]
    const r = diffDocs(file([tab('t1', 'T', doc(...blocks))]), file([tab('t1', 'T', doc(...moved))]))
    expect(r.changes.length).toBeGreaterThan(0)
    expect(r.changes.every((c) => c.kind === 'moved')).toBe(true)
    // The greedy fallback keeps k0 and loses everything after it in the new order.
    expect(r.changes.length).toBeLessThan(n)
  })
})
