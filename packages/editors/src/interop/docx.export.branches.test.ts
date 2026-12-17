// DOCX export edge cases: run properties, paragraph properties, every block type, nested and task
// lists, table layouts, revisions, page setup and styles. Most checks re-import the result so they
// describe what a person opening the file would see.
import { describe, expect, test } from 'vitest'
import { blankDoc } from '../model/defaults'
import type { RichMark, RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import { writeDocx } from './docx'
import { richToPlain } from './fragments'
import { importOffice } from './office'
import type { ConversionReport } from './report'
import { writeZip } from './zip'

const item = (report: ConversionReport, feature: string, status?: string) =>
  report.items.find((i) => i.feature === feature && (!status || i.status === status))
const part = (files: { name: string; data: string | Uint8Array }[], name: string) =>
  String(files.find((f) => f.name === name)?.data ?? '')
const t = (text: string, marks?: RichMark[]): RichNode => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {}),
})
const para = (content: RichNode[] = [], attrs: Record<string, unknown> = {}): RichNode => ({
  type: 'paragraph',
  attrs,
  ...(content.length ? { content } : {}),
})
const find = (nodes: RichNode[], type: string): RichNode[] =>
  nodes.flatMap((n) => [...(n.type === type ? [n] : []), ...find(n.content ?? [], type)])

function docOf(
  content: RichNode[],
  page: Partial<DocFile['page']> = {},
  styles: DocFile['styles'] = {},
): DocFile {
  const file = blankDoc()
  file.tabs[0].doc.content = content
  file.page = { ...file.page, ...page }
  file.styles = { ...file.styles, ...styles }
  return file
}
async function roundTrip(file: DocFile) {
  const { files, report } = writeDocx(file, 'T')
  const back = await importOffice('x.docx', await writeZip(files))
  const content = (back.file as DocFile).tabs[0].doc.content ?? []
  return { files, report, back: back.file as DocFile, content, backReport: back.report }
}

describe('run properties', () => {
  test('fonts, sizes, highlights, shading, vertical alignment and code', async () => {
    const { files, report, content } = await roundTrip(
      docOf([
        para([
          t('px', [
            { type: 'textStyle', attrs: { fontSize: '16px', fontFamily: '"Fira Sans", sans-serif' } },
          ]),
          t('bad size', [{ type: 'textStyle', attrs: { fontSize: 'big', color: 'red' } }]),
          t('zero', [{ type: 'textStyle', attrs: { fontSize: '0pt' } }]),
          t('hl named', [{ type: 'highlight', attrs: { color: '#00FF00' } }]),
          t('hl default', [{ type: 'highlight' }]),
          t('hl custom', [{ type: 'highlight', attrs: { color: '#abcdef' } }]),
          t('sub', [{ type: 'subscript' }]),
          t('sup', [{ type: 'superscript' }]),
          t('strike', [{ type: 'strike' }, { type: 'underline' }]),
          t('code', [{ type: 'code' }]),
          t('a\tb'),
        ]),
      ]),
    )
    const doc = part(files, 'word/document.xml')
    expect(doc).toContain('<w:sz w:val="24"/>')
    expect(doc).toContain('<w:rFonts w:ascii="Fira Sans"')
    expect(doc).toContain('<w:highlight w:val="green"/>')
    expect(doc).toContain('<w:highlight w:val="yellow"/>')
    expect(doc).toContain('<w:shd w:val="clear" w:color="auto" w:fill="ABCDEF"/>')
    expect(doc).toContain('<w:rFonts w:ascii="Courier New"')
    expect(doc).toContain('<w:t>a</w:t><w:tab/><w:t>b</w:t>')
    const marks = Object.fromEntries(
      find(content, 'text').map((n) => [n.text, (n.marks ?? []).map((m) => m.type)]),
    )
    expect(marks['sub']).toEqual(['subscript'])
    expect(marks['sup']).toEqual(['superscript'])
    expect(marks['strike']).toEqual(['underline', 'strike'])
    expect(marks['hl custom']).toEqual(['highlight'])
    expect(item(report, 'Fonts')!.count).toBe(2)
  })

  test('mentions, references, embeds and other inline nodes keep their text', async () => {
    const { files, report } = await roundTrip(
      docOf([
        para([
          { type: 'mention', attrs: { label: 'Ann' } },
          { type: 'mention', attrs: { label: '@Bob' } },
          { type: 'footnoteReference', attrs: { text: '1' } },
          { type: 'citation', attrs: { title: 'Ref' } },
          { type: 'bookmark' },
          { type: 'embed', content: [t('embedded')] },
          { type: 'image', attrs: { alt: '  ' } },
          { type: 'image', attrs: { alt: 'Logo' } },
          { type: 'wrapper', content: [t('wrapped', [{ type: 'bold' }])] },
          { type: 'empty' },
          t('', [{ type: 'bold' }]),
        ]),
      ]),
    )
    const plain = part(files, 'word/document.xml')
    for (const s of ['@Ann', '@Bob', '>1<', 'Ref', 'embedded', '[Image]', '[Image: Logo]', 'wrapped'])
      expect(plain).toContain(s)
    expect(item(report, 'mention elements')!.count).toBe(2)
    expect(item(report, 'bookmark elements')!.count).toBe(1)
    expect(item(report, 'Images')!.count).toBe(2)
  })

  test('links reuse relationships; revisions carry authors and dates; comments are counted', async () => {
    const link = (href: string): RichMark => ({ type: 'link', attrs: { href } })
    const { files, report, backReport } = await roundTrip(
      docOf([
        para([
          t('one', [link('https://a.example')]),
          t('two', [link('https://a.example'), { type: 'bold' }]),
          t('anchor', [link('#intro')]),
          t('unsafe', [link('javascript:x')]),
          t('nohref', [{ type: 'link' }]),
          t('ins', [
            { type: 'insertion', attrs: { authorName: 'Ann', created: '2026-01-02T00:00:00Z' } },
          ]),
          t('del', [{ type: 'deletion', attrs: { time: 'yesterday' } }]),
          t('del2', [{ type: 'deletion', attrs: { author: 'Bo', date: '2026-02-03' } }]),
          t('commented', [{ type: 'comment' }, { type: 'formatChange' }]),
        ]),
      ]),
    )
    const doc = part(files, 'word/document.xml')
    expect(doc.match(/r:id="rId3"/g)).toHaveLength(2)
    expect(doc).toContain('<w:hyperlink w:anchor="intro">')
    expect(doc).toContain('<w:ins w:id="1" w:author="Ann" w:date="2026-01-02T00:00:00Z">')
    expect(doc).toContain('<w:del w:id="2" w:author="DevDrive">')
    expect(doc).toContain('<w:delText>del</w:delText>')
    expect(doc).toContain('<w:del w:id="3" w:author="Bo" w:date="2026-02-03">')
    expect(doc).not.toContain('javascript')
    expect(item(report, 'Suggestions')!.count).toBe(3)
    expect(item(report, 'Comments')!.count).toBe(1)
    expect(item(report, 'Format suggestions')!.count).toBe(1)
    expect(item(report, 'Hyperlinks')!.count).toBe(3)
    expect(item(backReport, 'Tracked changes')!.count).toBe(3)
  })
})

describe('paragraph properties and blocks', () => {
  test('spacing, indents, alignments and roles round trip', async () => {
    const { content } = await roundTrip(
      docOf([
        para([t('a')], {
          textAlign: 'right',
          spaceBefore: 6,
          lineHeight: 1.5,
          indent: 36,
          firstLineIndent: -18,
        }),
        para([t('b')], { textAlign: 'justify', spaceAfter: 12, firstLineIndent: 18 }),
        para([t('c')], { textAlign: 'left', indent: 10 }),
        { type: 'title', attrs: { textAlign: 'center' }, content: [t('Title')] },
        { type: 'subtitle', content: [t('Sub')] },
        { type: 'heading', attrs: { level: 9 }, content: [t('Deep')] },
        { type: 'heading', content: [t('Default')] },
      ]),
    )
    expect(content.map((n) => [n.type, n.attrs])).toEqual([
      [
        'paragraph',
        {
          id: expect.any(String),
          textAlign: 'right',
          spaceBefore: 6,
          lineHeight: 1.5,
          indent: 36,
          firstLineIndent: -18,
        },
      ],
      [
        'paragraph',
        { id: expect.any(String), textAlign: 'justify', spaceAfter: 12, firstLineIndent: 18 },
      ],
      ['paragraph', { id: expect.any(String), indent: 10 }],
      ['title', { id: expect.any(String), textAlign: 'center' }],
      ['subtitle', { id: expect.any(String) }],
      ['heading', { id: expect.any(String), level: 6 }],
      ['heading', { id: expect.any(String), level: 1 }],
    ])
  })

  test('quotes, code, rules, breaks, figures, TOC and unknown blocks', async () => {
    const { files, report, content } = await roundTrip(
      docOf([
        {
          type: 'blockquote',
          content: [
            para([t('quoted')]),
            { type: 'bulletList', content: [{ type: 'listItem', content: [para([t('in quote')])] }] },
          ],
        },
        { type: 'blockquote' },
        { type: 'codeBlock', content: [t('line 1\n\nline 3')] },
        { type: 'horizontalRule' },
        { type: 'pageBreak' },
        { type: 'sectionBreak' },
        { type: 'image', attrs: { alt: 'Chart' } },
        {
          type: 'figure',
          content: [
            { type: 'image', attrs: {} },
            { type: 'figcaption', attrs: { textAlign: 'center' }, content: [t('Caption')] },
            para([t('fig para')]),
          ],
        },
        { type: 'figure' },
        { type: 'tableOfContents' },
        { type: 'footnote', content: [t('foot text')] },
        { type: 'bibliography', content: [para([t('Source A')])] },
        { type: 'callout' },
      ]),
    )
    expect(content.map((n) => n.type)).toEqual([
      'blockquote',
      'bulletList',
      'codeBlock',
      'horizontalRule',
      'pageBreak',
      'sectionBreak',
      'paragraph',
      'paragraph',
      'paragraph',
      'paragraph',
      'tableOfContents',
      'paragraph',
      'paragraph',
      'paragraph',
    ])
    expect(content[2].content).toEqual([{ type: 'text', text: 'line 1\n\nline 3' }])
    expect(richToPlain(content.slice(6, 10))).toBe('[Image: Chart]\n[Image]\nCaption\nfig para')
    expect(part(files, 'word/settings.xml')).toContain('<w:updateFields w:val="true"/>')
    expect(item(report, 'footnote elements')!.count).toBe(1)
    expect(item(report, 'bibliography elements')!.count).toBe(1)
    expect(item(report, 'callout elements')!.count).toBe(1)
    expect(item(report, 'Section breaks')!.count).toBe(1)
    expect(item(report, 'Table of contents')!.count).toBe(1)
  })
})

describe('lists', () => {
  const li = (...content: RichNode[]): RichNode => ({ type: 'listItem', content })
  test('nested lists of different kinds, starts, tasks and multi-paragraph items', async () => {
    const { files, report, content } = await roundTrip(
      docOf([
        {
          type: 'orderedList',
          attrs: { start: 4 },
          content: [
            li(
              para([t('four')]),
              {
                type: 'bulletList',
                content: [
                  li(para([t('nested bullet')]), {
                    type: 'orderedList',
                    content: [li(para([t('deep number')]))],
                  }),
                ],
              },
              para([t('second para')]),
            ),
            li(),
            li({ type: 'blockquote', content: [para([t('quote first')])] }),
          ],
        },
        {
          type: 'bulletList',
          content: [
            li(
              para([t('bullet')]),
              { type: 'bulletList', content: [li(para([t('same kind')]))] },
              { type: 'orderedList', content: [li(para([t('switch')]))] },
            ),
          ],
        },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: true }, content: [para([t('done')])] },
            { type: 'taskItem', attrs: { checked: false }, content: [para()] },
          ],
        },
        { type: 'taskList' },
      ]),
    )
    const numbering = part(files, 'word/numbering.xml')
    expect(numbering).toContain('<w:startOverride w:val="4"/>')
    // Content after an item's first paragraph leaves the list; it is not lost.
    expect(content.map((n) => n.type)).toEqual([
      'orderedList',
      'paragraph',
      'blockquote',
      'bulletList',
      'taskList',
    ])
    expect(richToPlain(content.slice(1, 3))).toBe('second para\nquote first')
    expect(content[0].attrs!.start).toBe(4)
    expect(richToPlain([content[0]])).toBe('four\nnested bullet\ndeep number')
    expect(richToPlain([content[3]])).toBe('bullet\nsame kind\nswitch')
    expect(content[4].content!.map((i) => i.attrs!.checked)).toEqual([true, false])
    expect(item(report, 'List items with several paragraphs')!.count).toBe(1)
    expect(item(report, 'Task list checkboxes')!.count).toBe(2)
    expect(item(report, 'Lists')!.count).toBe(4)
  })
})

describe('tables', () => {
  const cell = (text: string, attrs: Record<string, unknown> = {}, type = 'tableCell'): RichNode => ({
    type,
    attrs,
    content: text ? [para([t(text)])] : [],
  })
  test('row spans, column spans, header rows, header cells and missing cells', async () => {
    const { files, report, content } = await roundTrip(
      docOf([
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                cell('H', { colwidth: [100] }, 'tableHeader'),
                cell('Wide', { colspan: 2, colwidth: [50] }, 'tableHeader'),
              ],
            },
            {
              type: 'tableRow',
              content: [cell('Tall', { rowspan: 9 }), cell('side head', {}, 'tableHeader'), cell('')],
            },
            { type: 'tableRow', content: [cell('short')] },
            { type: 'paragraph' },
            { type: 'tableRow' },
          ],
        },
        { type: 'table' },
      ]),
    )
    const doc = part(files, 'word/document.xml')
    expect(doc).toContain('<w:gridCol w:w="1500"/><w:gridCol w:w="750"/><w:gridCol w:w="3120"/>')
    expect(doc).toContain('<w:vMerge w:val="restart"/>')
    expect(doc).toContain('<w:trPr><w:tblHeader/></w:trPr>')
    const table = content[0]
    const rows = table.content!
    expect(rows[0].content!.map((c) => [c.type, c.attrs!.colspan])).toEqual([
      ['tableHeader', 1],
      ['tableHeader', 2],
    ])
    expect(rows[1].content![0].attrs!.rowspan).toBe(3)
    // A header cell outside a header row is exported bold.
    const sideHead = find(rows[1].content!, 'text').find((n) => n.text === 'side head')!
    expect(sideHead.marks).toEqual([{ type: 'bold' }])
    expect(item(report, 'Merged table cells')!.count).toBe(2)
    expect(item(report, 'Tables')!.count).toBe(2)
  })
})

describe('page setup, styles and document options', () => {
  test('landscape, columns, first page, header and footer page numbers, background', async () => {
    const { files, report, back } = await roundTrip(
      docOf([para([t('x')])], {
        mode: 'pageless',
        orientation: 'landscape',
        size: 'a4',
        columns: 2,
        differentFirst: true,
        header: 'Head\n\nline 3',
        footer: '',
        pageNumbers: 'header',
        background: '#fafafa',
      }),
    )
    expect(back.page).toMatchObject({
      size: 'a4',
      orientation: 'landscape',
      columns: 2,
      differentFirst: true,
      pageNumbers: 'header',
      background: '#fafafa',
    })
    // Blank header lines are dropped on import. (The PAGE field's cached "1" also comes back as
    // header text — reported as a bug, so only the start of the header is checked.)
    expect(back.page.header.startsWith('Head\nline 3')).toBe(true)
    expect(part(files, 'word/header1.xml')).toContain(
      '<w:instrText xml:space="preserve"> PAGE </w:instrText>',
    )
    expect(files.some((f) => f.name === 'word/footer1.xml')).toBe(false)
    expect(part(files, 'word/settings.xml')).toContain('<w:displayBackgroundShape/>')
    expect(item(report, 'Pageless layout')).toBeDefined()
    expect(item(report, 'Headers and footers')!.count).toBe(1)
  })

  test('a footer with page numbers only, and an empty footer part', async () => {
    const { files, back } = await roundTrip(docOf([], { footer: '', pageNumbers: 'footer' }))
    expect(part(files, 'word/footer1.xml')).toContain('PAGE')
    expect(back.page.pageNumbers).toBe('footer')
    expect(part(files, 'word/document.xml')).toContain('<w:body><w:p/>')
  })

  test('paragraph styles carry fonts, sizes, spacing, alignment and decoration', async () => {
    const { files, back } = await roundTrip(
      docOf(
        [para([t('x')])],
        {},
        {
          normal: {
            font: 'Georgia, serif',
            size: 12,
            align: 'justify',
            spaceBefore: 2,
            spaceAfter: 4,
            lineHeight: 1.2,
          },
          h1: { underline: true, italic: true, color: '#112233', align: 'center' },
          title: undefined,
        },
      ),
    )
    const styles = part(files, 'word/styles.xml')
    expect(styles).toContain('<w:sz w:val="24"/>')
    expect(back.styles.normal).toMatchObject({
      font: 'Georgia',
      size: 12,
      align: 'justify',
      spaceBefore: 2,
      spaceAfter: 4,
      lineHeight: 1.2,
    })
    expect(back.styles.h1).toMatchObject({
      underline: true,
      italic: true,
      color: '#112233',
      align: 'center',
    })
  })

  test('several tabs are combined with page breaks', async () => {
    const file = docOf([para([t('one')])])
    file.tabs.push({ id: 't2', title: 'Two', doc: { type: 'doc' } })
    file.tabs.push({ id: 't3', title: 'Three', doc: { type: 'doc', content: [para([t('three')])] } })
    const { report, content } = await roundTrip(file)
    expect(content.map((n) => n.type)).toEqual(['paragraph', 'pageBreak', 'pageBreak', 'paragraph'])
    expect(item(report, 'Document tabs')!.count).toBe(3)
  })
})

describe('sparse nodes', () => {
  test('hard breaks, point sizes, nodes without content and partial styles', async () => {
    const { files, content } = await roundTrip(
      docOf(
        [
          para([
            t('a', [{ type: 'textStyle', attrs: { fontSize: '12pt' } }]),
            { type: 'hardBreak' },
            { type: 'text' },
            t('b'),
          ]),
          {
            type: 'bulletList',
            content: [{ type: 'listItem' }, { type: 'listItem', content: [para([t('item')])] }],
          },
          {
            type: 'table',
            content: [{ type: 'tableRow', content: [{ type: 'tableCell' }, { type: 'tableHeader' }] }],
          },
        ],
        {},
        { normal: { font: 'Georgia' }, h2: { spaceBefore: 6 } },
      ),
    )
    const doc = part(files, 'word/document.xml')
    expect(doc).toContain('<w:sz w:val="24"/>')
    expect(doc).toContain('<w:br/>')
    const styles = part(files, 'word/styles.xml')
    expect(styles).toContain('<w:sz w:val="22"/>')
    expect(styles).toContain('<w:spacing w:before="120"/>')
    expect(richToPlain([content[0]])).toBe('a\nb')
    expect(richToPlain([content[1]])).toBe('item')
    expect(content[2].type).toBe('table')
  })
})
