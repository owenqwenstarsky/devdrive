import { describe, expect, test } from 'vitest'
import { richToPlain } from './fragments'
import { blankDoc } from '../model/defaults'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import { exportOffice, importOffice } from './office'
import type { ConversionReport } from './report'
import { NS_URI, relsXml } from './xml'
import { writeZip, ZipReader } from './zip'

const W = `xmlns:w="${NS_URI.w}" xmlns:r="${NS_URI.r}"`
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const DOC_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'

/** Build a synthetic DOCX from a body and optional extra parts. */
async function docx(
  body: string,
  extra: {
    styles?: string
    numbering?: string
    footnotes?: string
    comments?: string
    header?: string
    rels?: { id: string; type: string; target: string; external?: boolean }[]
    parts?: Record<string, string | Uint8Array>
  } = {},
) {
  const rels = [...(extra.rels ?? [])]
  const parts: Record<string, string | Uint8Array> = { ...(extra.parts ?? {}) }
  const add = (id: string, kind: string, name: string, xml?: string) => {
    if (!xml) return
    rels.push({ id, type: REL + kind, target: name })
    parts['word/' + name] = xml
  }
  add('rStyles', 'styles', 'styles.xml', extra.styles)
  add('rNum', 'numbering', 'numbering.xml', extra.numbering)
  add('rFoot', 'footnotes', 'footnotes.xml', extra.footnotes)
  add('rCom', 'comments', 'comments.xml', extra.comments)
  add('rHead', 'header', 'header1.xml', extra.header)
  return writeZip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0"?><Types xmlns="${NS_URI.types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${DOC_CT}"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: relsXml([{ id: 'rId1', type: REL + 'officeDocument', target: 'word/document.xml' }]),
    },
    {
      name: 'word/document.xml',
      data: `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`,
    },
    { name: 'word/_rels/document.xml.rels', data: relsXml(rels) },
    ...Object.entries(parts).map(([name, data]) => ({ name, data })),
  ])
}

const p = (inner: string, pPr = '') => `<w:p>${pPr ? '<w:pPr>' + pPr + '</w:pPr>' : ''}${inner}</w:p>`
const r = (text: string, rPr = '') =>
  `<w:r>${rPr ? '<w:rPr>' + rPr + '</w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`

const item = (report: ConversionReport, feature: string) =>
  report.items.find((i) => i.feature === feature)
const blocks = (file: DocFile) => file.tabs[0].doc.content ?? []
const find = (nodes: RichNode[], type: string): RichNode[] =>
  nodes.flatMap((n) => [...(n.type === type ? [n] : []), ...find(n.content ?? [], type)])
const marksOf = (nodes: RichNode[]) =>
  find(nodes, 'text').flatMap((t) => (t.marks ?? []).map((m) => ({ text: t.text, ...m })))

const STYLES = `<w:styles ${W}>
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Fancy"><w:name w:val="Fancy Para"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:color w:val="FF0000"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/></w:style>
</w:styles>`

const NUMBERING = `<w:numbering ${W}>
  <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`

const list = (num: number, lvl: number, text: string) =>
  p(r(text), `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${num}"/></w:numPr>`)

const RICH_BODY = [
  p(r('Quarterly report'), '<w:pStyle w:val="Heading1"/>'),
  p(
    r('Bold', '<w:b/>') +
      r(' italic', '<w:i/>') +
      r(' under', '<w:u w:val="single"/>') +
      r(' strike', '<w:strike/>') +
      r(' red', '<w:color w:val="C00000"/>') +
      r(' marked', '<w:highlight w:val="yellow"/>') +
      r(' big', '<w:sz w:val="48"/>') +
      r(' mono', '<w:rFonts w:ascii="Nonexistent Mono"/>') +
      r('2', '<w:vertAlign w:val="superscript"/>'),
    '<w:jc w:val="center"/><w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:left="720" w:hanging="360"/>',
  ),
  p(r('Styled'), '<w:pStyle w:val="Fancy"/>'),
  list(1, 0, 'First bullet'),
  list(1, 1, 'Nested bullet'),
  list(2, 0, 'Numbered'),
  `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p(r('Wide'))}</w:tc><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>${p(r('Tall'))}</w:tc></w:tr>
    <w:tr><w:tc>${p(r('a'))}</w:tc><w:tc>${p(r('b'))}</w:tc><w:tc><w:tcPr><w:vMerge/></w:tcPr>${p('')}</w:tc></w:tr>
  </w:tbl>`,
  p(r('before') + '<w:r><w:br w:type="page"/></w:r>' + r('after')),
  p(
    '<w:hyperlink r:id="rLink"><w:r><w:t>safe link</w:t></w:r></w:hyperlink> ' +
      '<w:hyperlink r:id="rBad"><w:r><w:t>bad link</w:t></w:r></w:hyperlink>',
  ),
  p(r('Note here') + '<w:r><w:footnoteReference w:id="2"/></w:r>'),
  p(
    '<w:ins w:id="1" w:author="A"><w:r><w:t>inserted</w:t></w:r></w:ins>' +
      '<w:del w:id="2" w:author="A"><w:r><w:delText>deleted</w:delText></w:r></w:del>' +
      r(' kept'),
  ),
  p(
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      r('7') +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
  ),
  p(
    '<w:commentRangeStart w:id="0"/>' +
      r('commented') +
      '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>',
  ),
  p(
    '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="Picture 1" descr="A cat"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>',
  ),
  p(r('Section one end'), '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>'),
  p(r('Last section')),
  `<w:sectPr><w:headerReference w:type="default" r:id="rHead"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1080" w:bottom="1440" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`,
].join('')

async function richDocx() {
  return docx(RICH_BODY, {
    styles: STYLES,
    numbering: NUMBERING,
    footnotes: `<w:footnotes ${W}><w:footnote w:id="0" w:type="separator">${p('')}</w:footnote><w:footnote w:id="2">${p(r('Source: survey.'))}</w:footnote></w:footnotes>`,
    comments: `<w:comments ${W}><w:comment w:id="0" w:author="B">${p(r('Check this'))}</w:comment></w:comments>`,
    header: `<w:hdr ${W}>${p(r('Confidential header'))}</w:hdr>`,
    rels: [
      { id: 'rLink', type: REL + 'hyperlink', target: 'https://example.com/page', external: true },
      { id: 'rBad', type: REL + 'hyperlink', target: 'javascript:alert(1)', external: true },
      { id: 'rImg', type: REL + 'image', target: 'media/image1.png' },
    ],
    parts: { 'word/media/image1.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
  })
}

describe('DOCX import', () => {
  test('maps structure, formatting and lists to native content', async () => {
    const { kind, file, report } = await importOffice('Report.docx', await richDocx())
    expect(kind).toBe('doc')
    const doc = file as DocFile
    const content = blocks(doc)
    expect(content[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } })
    expect(richToPlain([content[0]])).toBe('Quarterly report')
    expect(content[1].attrs).toMatchObject({
      textAlign: 'center',
      spaceBefore: 12,
      spaceAfter: 6,
      lineHeight: 1.5,
      indent: 36,
      firstLineIndent: -18,
    })
    const marks = marksOf([content[1]])
    expect(marks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'Bold', type: 'bold' }),
        expect.objectContaining({ text: ' italic', type: 'italic' }),
        expect.objectContaining({ text: ' under', type: 'underline' }),
        expect.objectContaining({ text: ' strike', type: 'strike' }),
        expect.objectContaining({ text: ' red', type: 'textStyle', attrs: { color: '#c00000' } }),
        expect.objectContaining({ text: ' marked', type: 'highlight', attrs: { color: '#ffff00' } }),
        expect.objectContaining({ text: ' big', type: 'textStyle', attrs: { fontSize: '24pt' } }),
        expect.objectContaining({ text: '2', type: 'superscript' }),
      ]),
    )
    // A custom style becomes direct formatting.
    expect(marksOf([content[2]]).map((m) => m.type)).toEqual(['italic', 'textStyle'])
    // Lists keep nesting and kind.
    const bullet = content.find((n) => n.type === 'bulletList')!
    expect(find([bullet], 'bulletList')).toHaveLength(2)
    expect(richToPlain([bullet])).toBe('First bullet\nNested bullet')
    expect(content.some((n) => n.type === 'orderedList')).toBe(true)
    // Every block has an id.
    for (const n of content) expect(typeof n.attrs?.id).toBe('string')
    expect(item(report, 'Lists')).toMatchObject({ status: 'editable', count: 2 })
    expect(item(report, 'Headings')).toMatchObject({ status: 'editable', count: 1 })
  })

  test('keeps merged table cells as spans', async () => {
    const { file, report } = await importOffice('x.docx', await richDocx())
    const table = find(blocks(file as DocFile), 'table')[0]
    const [row1, row2] = table.content!
    expect(row1.content!.map((c) => [c.attrs!.colspan, c.attrs!.rowspan])).toEqual([
      [2, 1],
      [1, 2],
    ])
    expect(row2.content).toHaveLength(2)
    expect(item(report, 'Merged table cells')).toMatchObject({ status: 'approximated', count: 2 })
    expect(item(report, 'Table formatting')!.status).toBe('approximated')
  })

  test('page and section breaks, page setup and header', async () => {
    const { file, report } = await importOffice('x.docx', await richDocx())
    const doc = file as DocFile
    const types = blocks(doc).map((n) => n.type)
    expect(types).toContain('pageBreak')
    expect(types).toContain('sectionBreak')
    expect(doc.page).toMatchObject({
      size: 'a4',
      orientation: 'landscape',
      margins: { top: 72, right: 54, bottom: 72, left: 54 },
      header: 'Confidential header',
    })
    expect(item(report, 'Section breaks')!.status).toBe('approximated')
    expect(item(report, 'Headers and footers')!.status).toBe('approximated')
  })

  test('footnotes become markers plus a Notes section', async () => {
    const { file, report } = await importOffice('x.docx', await richDocx())
    const text = richToPlain(blocks(file as DocFile))
    expect(text).toContain('Note here1')
    expect(text).toMatch(/Notes\n1\. Source: survey\.$/)
    expect(item(report, 'Footnotes and endnotes')).toMatchObject({ status: 'approximated', count: 1 })
  })

  test('tracked changes are shown as accepted and reported', async () => {
    const { file, report } = await importOffice('x.docx', await richDocx())
    const text = richToPlain(blocks(file as DocFile))
    expect(text).toContain('inserted kept')
    expect(text).not.toContain('deleted')
    expect(item(report, 'Tracked changes')).toMatchObject({ status: 'approximated', count: 2 })
  })

  test('fields show their last result and are reported', async () => {
    const { file, report } = await importOffice('x.docx', await richDocx())
    expect(richToPlain(blocks(file as DocFile)).split('\n')).toContain('7')
    expect(item(report, 'Fields')!.status).toBe('approximated')
  })

  test('comments, images, unsafe links and missing fonts are reported, never silently dropped', async () => {
    const { file, report } = await importOffice('x.docx', await richDocx())
    const text = richToPlain(blocks(file as DocFile))
    expect(text).toContain('commented')
    expect(text).toContain('[Image: A cat]')
    expect(item(report, 'Comments')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Images')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Unsafe links')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Fonts')!.note).toContain('Nonexistent Mono')
    const links = marksOf(blocks(file as DocFile)).filter((m) => m.type === 'link')
    expect(links).toEqual([
      expect.objectContaining({ text: 'safe link', attrs: { href: 'https://example.com/page' } }),
    ])
    expect(JSON.stringify(file)).not.toContain('javascript')
  })

  test('an empty body still produces a valid document', async () => {
    const { file } = await importOffice('empty.docx', await docx(''))
    expect(blocks(file as DocFile)).toHaveLength(1)
  })

  test('title, quote, code and horizontal rule roles', async () => {
    const styles = `<w:styles ${W}>
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
      <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
      <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/></w:style>
      <w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/></w:style>
    </w:styles>`
    const body =
      p(r('The title'), '<w:pStyle w:val="Title"/>') +
      p(r('Wise words'), '<w:pStyle w:val="Quote"/>') +
      p(r('let x = 1'), '<w:pStyle w:val="Code"/>') +
      p('', '<w:pBdr><w:bottom w:val="single"/></w:pBdr>') +
      p(r('Outline heading'), '<w:outlineLvl w:val="1"/>')
    const { file } = await importOffice('x.docx', await docx(body, { styles }))
    const content = blocks(file as DocFile)
    expect(content.map((n) => n.type)).toEqual([
      'title',
      'blockquote',
      'codeBlock',
      'horizontalRule',
      'heading',
    ])
    expect(content[4].attrs!.level).toBe(2)
  })
})

describe('DOCX export', () => {
  test('round trips headings, marks, lists, tables, links and page setup', async () => {
    const doc = blankDoc()
    doc.page = { ...doc.page, orientation: 'landscape', header: 'Head', footer: 'Foot' }
    doc.tabs[0].doc.content = [
      { type: 'heading', attrs: { id: 'b1', level: 2 }, content: [{ type: 'text', text: 'Plan' }] },
      {
        type: 'paragraph',
        attrs: { id: 'b2', textAlign: 'right' },
        content: [
          { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          {
            type: 'text',
            text: ' & <link>',
            marks: [{ type: 'link', attrs: { href: 'https://example.com/?a=1&b=2' } }],
          },
          { type: 'text', text: ' red', marks: [{ type: 'textStyle', attrs: { color: '#ff0000' } }] },
        ],
      },
      {
        type: 'orderedList',
        attrs: { id: 'b3' },
        content: [
          {
            type: 'listItem',
            attrs: { id: 'b4' },
            content: [
              { type: 'paragraph', attrs: { id: 'b5' }, content: [{ type: 'text', text: 'one' }] },
            ],
          },
          {
            type: 'listItem',
            attrs: { id: 'b6' },
            content: [
              { type: 'paragraph', attrs: { id: 'b7' }, content: [{ type: 'text', text: 'two' }] },
            ],
          },
        ],
      },
      {
        type: 'table',
        attrs: { id: 'b8' },
        content: [
          {
            type: 'tableRow',
            attrs: { id: 'b9' },
            content: [
              {
                type: 'tableHeader',
                attrs: { id: 'b10', colspan: 2 },
                content: [
                  { type: 'paragraph', attrs: { id: 'b11' }, content: [{ type: 'text', text: 'H' }] },
                ],
              },
            ],
          },
          {
            type: 'tableRow',
            attrs: { id: 'b12' },
            content: ['x', 'y'].map((t, i) => ({
              type: 'tableCell',
              attrs: { id: 'c' + i },
              content: [
                { type: 'paragraph', attrs: { id: 'p' + i }, content: [{ type: 'text', text: t }] },
              ],
            })),
          },
        ],
      },
      { type: 'pageBreak', attrs: { id: 'b13' } },
      { type: 'paragraph', attrs: { id: 'b14' }, content: [{ type: 'text', text: 'end' }] },
    ]
    const out = await exportOffice(doc, 'Plan.docx')
    expect(out.filename).toBe('Plan.docx')
    const zip = ZipReader.open(out.bytes)
    expect(zip.has('word/document.xml')).toBe(true)
    expect(zip.has('[Content_Types].xml')).toBe(true)
    const back = await importOffice(out.filename, out.bytes)
    const content = blocks(back.file as DocFile)
    expect(content.map((n) => n.type)).toEqual([
      'heading',
      'paragraph',
      'orderedList',
      'table',
      'pageBreak',
      'paragraph',
    ])
    expect(content[0].attrs!.level).toBe(2)
    expect(content[1].attrs!.textAlign).toBe('right')
    expect(richToPlain(content)).toBe(richToPlain(doc.tabs[0].doc.content))
    const marks = marksOf(content)
    expect(marks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: 'bold', type: 'bold' }),
        expect.objectContaining({ type: 'link', attrs: { href: 'https://example.com/?a=1&b=2' } }),
        expect.objectContaining({ text: ' red', type: 'textStyle', attrs: { color: '#ff0000' } }),
      ]),
    )
    const table = content[3]
    expect(table.content![0].content![0].attrs!.colspan).toBe(2)
    expect(table.content![0].content![0].type).toBe('tableHeader')
    expect((back.file as DocFile).page).toMatchObject({
      orientation: 'landscape',
      header: 'Head',
      footer: 'Foot',
    })
  })

  test('reports what cannot be exported', async () => {
    const doc = blankDoc()
    doc.tabs.push({ ...structuredClone(doc.tabs[0]), id: 'tab2', title: 'Second' })
    doc.tabs[0].doc.content = [
      {
        type: 'paragraph',
        attrs: { id: 'b1' },
        content: [
          { type: 'text', text: 'noted', marks: [{ type: 'comment', attrs: { id: 'c1' } }] },
          {
            type: 'text',
            text: 'added',
            marks: [{ type: 'insertion', attrs: { id: 's1', author: 'u1' } }],
          },
        ],
      },
      { type: 'image', attrs: { id: 'b2', item: '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01', alt: 'Chart' } },
    ]
    const { report } = await exportOffice(doc, 'x')
    expect(item(report, 'Comments')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Images')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Suggestions')!.status).toBe('approximated')
    expect(item(report, 'Document tabs')).toMatchObject({ status: 'approximated', count: 2 })
  })

  test('export is deterministic and never emits unsafe XML', async () => {
    const doc = blankDoc()
    doc.tabs[0].doc.content = [
      {
        type: 'paragraph',
        attrs: { id: 'b1' },
        content: [{ type: 'text', text: '<!DOCTYPE x> & \u0001 ]]>' }],
      },
    ]
    const a = await exportOffice(doc, 'x')
    const b = await exportOffice(doc, 'x')
    expect(a.bytes).toEqual(b.bytes)
    const back = await importOffice('x.docx', a.bytes)
    expect(richToPlain(blocks(back.file as DocFile))).toBe('<!DOCTYPE x> &  ]]>')
  })
})
