// @vitest-environment jsdom
// Markdown import/export: parsing through the editor's Markdown extension and the loss reports.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import type { RichNode } from '../model/richtext'
import {
  analyzeMarkdownImport,
  downloadText,
  markdownExportLosses,
  markdownImportLosses,
  parseMarkdown,
  replacementLosses,
  toMarkdown,
} from './Markdown'
import { doc, h, makeEditor, p } from './testing'

vi.mock('../../../ui/src/platform', () => ({ downloadBlob: vi.fn(() => true) }))
const { downloadBlob } = await import('../../../ui/src/platform')

let editor: Editor
beforeEach(() => {
  editor = makeEditor()
})
afterEach(() => editor.destroy())

const fake = (markdown: unknown) => ({ markdown }) as unknown as Editor
const types = (n: RichNode | null) => n?.content?.map((c) => c.type)

describe('parseMarkdown', () => {
  it('parses headings, lists, links and code into rich text (normalising line endings)', () => {
    const json = parseMarkdown(
      editor,
      '# Title\r\n\r\nSome [link](https://example.com) text\r\n\r\n- one\r- two\n\n```\ncode\n```\n',
    )!
    expect(types(json)).toEqual(['heading', 'paragraph', 'bulletList', 'codeBlock'])
    expect(json.content![0]).toMatchObject({ attrs: { level: 1 }, content: [{ text: 'Title' }] })
    expect(json.content![2].content).toHaveLength(2)
  })

  it('gives an empty document one paragraph', () => {
    expect(parseMarkdown(editor, '')).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
  })

  it('returns null when Markdown is unavailable, fails, or yields invalid rich text', () => {
    expect(parseMarkdown(fake(undefined), '# x')).toBeNull()
    expect(parseMarkdown(fake({ parse: () => ({ type: 'paragraph' }) }), 'x')).toBeNull()
    expect(
      parseMarkdown(
        fake({
          parse: () => {
            throw new Error('boom')
          },
        }),
        'x',
      ),
    ).toBeNull()
    // Rich text validation rejects unknown nodes.
    expect(
      parseMarkdown(fake({ parse: () => ({ type: 'doc', content: [{ type: 'bogus' }] }) }), 'x'),
    ).toBeNull()
  })
})

describe('markdownImportLosses', () => {
  it('is empty for plain Markdown', () => {
    expect(markdownImportLosses('# Hello\n\nJust text and a [link](https://x.example).')).toEqual([])
  })

  it('lists each unsupported feature', () => {
    const cases: [string, string][] = [
      ['---\ntitle: x\n---\n\nbody', 'Front matter at the top is kept as plain text'],
      ['<div>raw</div>', 'Raw HTML is converted where possible and otherwise removed'],
      ['A note[^1]\n\n[^1]: text', 'Markdown footnotes become plain text'],
      ['$$x^2$$', 'Math is kept as plain text'],
      ['inline \\(x\\)', 'Math is kept as plain text'],
      ['![pic](images/a.png)', 'Images with relative paths can’t be loaded and show a placeholder'],
      ['Term\n: definition', 'Definition lists become paragraphs'],
      ['- item\n          deep', 'Deeply indented lines may be read as code'],
    ]
    for (const [text, loss] of cases) expect(markdownImportLosses(text)).toContain(loss)
    // Absolute and devdrive: images are fine; front matter must start the file.
    expect(markdownImportLosses('![a](https://x.example/a.png) ![b](devdrive:abc)')).toEqual([])
    expect(markdownImportLosses('intro\n---\nx\n---')).toEqual([])
  })
})

describe('analyzeMarkdownImport', () => {
  it('summarises what the import contains', () => {
    const text = [
      '# H1',
      '## H2',
      'para with [a link](https://x.example)',
      '1. one',
      '2. two',
      '- [ ] task',
      '| a | b |\n| - | - |\n| 1 | 2 |',
      '```',
      'code',
      '```',
    ].join('\n\n')
    const { doc: d, report } = analyzeMarkdownImport(editor, text)
    expect(d?.type).toBe('doc')
    expect(report.losses).toEqual([])
    expect(report.summary).toMatchObject({ headings: 2, links: 1, code: 1, tables: 1, images: 0 })
    expect(report.summary.lists).toBeGreaterThanOrEqual(2)
    expect(report.summary.paragraphs).toBeGreaterThan(0)
  })

  it('counts images in the parsed document', () => {
    const parsed = doc(p('a'), { type: 'image', attrs: { src: 'https://x.example/a.png' } })
    const { report } = analyzeMarkdownImport(fake({ parse: () => parsed }), 'x')
    expect(report.summary).toMatchObject({ images: 1, paragraphs: 1 })
  })

  it('reports an unreadable file with an empty summary', () => {
    const { doc: d, report } = analyzeMarkdownImport(fake(undefined), '<div>x</div>')
    expect(d).toBeNull()
    expect(report.losses[0]).toBe('The file couldn’t be read as Markdown')
    expect(report.losses).toContain('Raw HTML is converted where possible and otherwise removed')
    expect(Object.values(report.summary).every((v) => v === 0)).toBe(true)
  })
})

describe('replacementLosses', () => {
  const ins = (id: string, text: string): RichNode => ({
    type: 'text',
    text,
    marks: [{ type: 'insertion', attrs: { id, user: 'u', name: 'U', at: 1 } }],
  })

  it('is empty for plain text without comments', () => {
    expect(replacementLosses(doc(p('x')), 0)).toEqual([])
  })

  it('counts comments and suggestions and names removed footnotes and images', () => {
    expect(replacementLosses(doc({ type: 'paragraph', content: [ins('s1', 'a')] }), 1)).toEqual([
      '1 comment loses its place in the text',
      '1 suggestion is discarded',
    ])
    const rich = doc(
      { type: 'paragraph', content: [ins('s1', 'a'), { type: 'text', text: ' ' }, ins('s2', 'b')] },
      { type: 'paragraph', content: [{ type: 'footnoteReference', attrs: { id: 'f1', note: 'n' } }] },
      { type: 'image', attrs: { src: 'https://x.example/a.png' } },
    )
    expect(replacementLosses(rich, 3)).toEqual([
      '3 comments lose their place in the text',
      '2 suggestions are discarded',
      'Footnotes are removed',
      'Images in this tab are removed',
    ])
  })
})

describe('markdownExportLosses', () => {
  it('always mentions comments', () => {
    expect(markdownExportLosses(doc(p('plain')))).toEqual(['Comments are not included'])
  })

  it('lists formatting, structure and references Markdown cannot hold', () => {
    const text = (marks: string[], extra: Record<string, unknown> = {}): RichNode => ({
      type: 'text',
      text: 'x',
      marks: marks.map((type) => ({ type, ...(extra[type] ? { attrs: extra[type] } : {}) })) as never,
    })
    const rich = doc(
      {
        type: 'paragraph',
        attrs: { textAlign: 'center' },
        content: [
          text(['textStyle'], { textStyle: { color: '#ff0000' } }),
          text(['highlight'], { highlight: { color: '#ffff00' } }),
          text(['underline']),
          text(['subscript']),
          text(['insertion'], { insertion: { id: 's', user: 'u', name: 'U', at: 1 } }),
          { type: 'footnoteReference', attrs: { id: 'f', note: '' } },
          { type: 'crossReference', attrs: { target: 'b1' } },
        ],
      },
      { type: 'pageBreak' },
      { type: 'tableOfContents', attrs: { depth: 3 } },
      { type: 'bibliography' },
      { type: 'subtitle', content: [{ type: 'text', text: 's' }] },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [{ type: 'tableCell', attrs: { colspan: 2 }, content: [{ type: 'paragraph' }] }],
          },
        ],
      },
      { type: 'image', attrs: { src: 'x' } },
    )
    expect(markdownExportLosses(rich)).toEqual([
      'Fonts, sizes and text colors',
      'Highlights',
      'Underline',
      'Subscript and superscript',
      'Alignment, spacing and indents',
      'Page and section breaks',
      'Table of contents',
      'Footnotes (written inline in parentheses)',
      'Bookmarks and cross-references',
      'Bibliography (citations stay as text)',
      'Subtitle style',
      'Table colors, borders and merged cells',
      'Images from Drive become devdrive: links',
      'Pending suggestions are exported as if accepted',
      'Comments are not included',
    ])
  })

  it('notices each spacing attribute, superscripts, sections, bookmarks, backgrounds and other suggestions', () => {
    for (const attr of ['lineHeight', 'indent', 'spaceBefore', 'spaceAfter'])
      expect(markdownExportLosses(doc({ type: 'paragraph', attrs: { [attr]: 1 } }))).toContain(
        'Alignment, spacing and indents',
      )
    const cell = (attrs: Record<string, unknown>): RichNode =>
      doc({
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [{ type: 'tableCell', attrs, content: [{ type: 'paragraph' }] }],
          },
        ],
      })
    expect(markdownExportLosses(cell({ background: '#ff0000' }))).toContain(
      'Table colors, borders and merged cells',
    )
    expect(markdownExportLosses(cell({ rowspan: 2 }))).toContain(
      'Table colors, borders and merged cells',
    )
    expect(
      markdownExportLosses(doc({ type: 'table', attrs: { borders: 'none' }, content: [] })),
    ).toContain('Table colors, borders and merged cells')
    const one = (node: RichNode) => markdownExportLosses(doc(node))
    expect(one({ type: 'sectionBreak', attrs: { kind: 'nextPage' } })).toContain(
      'Page and section breaks',
    )
    expect(one({ type: 'paragraph', content: [{ type: 'bookmark', attrs: { id: 'bk' } }] })).toContain(
      'Bookmarks and cross-references',
    )
    const marked = (type: string, attrs?: Record<string, unknown>) =>
      one({
        type: 'paragraph',
        content: [{ type: 'text', text: 'x', marks: [{ type, attrs } as never] }],
      })
    expect(marked('superscript')).toContain('Subscript and superscript')
    expect(marked('deletion', { id: 's', user: 'u', name: 'U', at: 1 })).toContain(
      'Pending suggestions are exported as if accepted',
    )
    expect(marked('formatChange', { id: 's', user: 'u', name: 'U', at: 1, before: [] })).toContain(
      'Pending suggestions are exported as if accepted',
    )
  })
})

describe('toMarkdown and downloadText', () => {
  it('serialises with suggestions accepted', () => {
    const md = toMarkdown(
      editor,
      doc(h(1, 'Title'), {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'keep ' },
          {
            type: 'text',
            text: 'added',
            marks: [{ type: 'insertion', attrs: { id: 's1', user: 'u', name: 'U', at: 1 } }],
          },
          {
            type: 'text',
            text: ' gone',
            marks: [{ type: 'deletion', attrs: { id: 's2', user: 'u', name: 'U', at: 1 } }],
          },
        ],
      }),
    )
    expect(md).toContain('# Title')
    expect(md).toContain('keep added')
    expect(md).not.toContain('gone')
  })

  it('returns an empty string without the Markdown extension', () => {
    expect(toMarkdown(fake(undefined), doc(p('x')))).toBe('')
  })

  it('downloads text as a UTF-8 blob with the given type', async () => {
    downloadText('# hi', 'notes.md')
    downloadText('a,b', 'data.csv', 'text/csv')
    const calls = vi.mocked(downloadBlob).mock.calls
    expect(calls.map((c) => [c[0].type, c[1]])).toEqual([
      ['text/markdown;charset=utf-8', 'notes.md'],
      ['text/csv;charset=utf-8', 'data.csv'],
    ])
    expect(await calls[0][0].text()).toBe('# hi')
  })
})
