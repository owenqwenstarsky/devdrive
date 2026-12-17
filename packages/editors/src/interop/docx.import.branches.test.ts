// DOCX import edge cases: run and paragraph properties, style roles, numbering, notes, page setup,
// inline content (fields, drawings, symbols, controls) and table layouts. Packages are built in
// memory with the repo's zip writer.
import { describe, expect, test } from 'vitest'
import { richToPlain } from './fragments'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import { Budget } from './limits'
import { importOffice } from './office'
import type { ConversionReport } from './report'
import { readDocx } from './docx'
import { NS_URI, OpcPackage, relsXml } from './xml'
import { writeZip, ZipReader } from './zip'

const W = `xmlns:w="${NS_URI.w}" xmlns:r="${NS_URI.r}"`
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'

type Rels = Parameters<typeof relsXml>[0]
async function docx(
  body: string,
  extra: {
    styles?: string
    numbering?: string
    footnotes?: string
    endnotes?: string
    rels?: Rels
    parts?: Record<string, string>
    documentAttrs?: string
    documentPrefix?: string
  } = {},
) {
  const rels: Rels = [...(extra.rels ?? [])]
  const parts: Record<string, string> = { ...(extra.parts ?? {}) }
  const add = (id: string, kind: string, name: string, xml?: string) => {
    if (!xml) return
    rels.push({ id, type: REL + kind, target: name })
    parts['word/' + name] = xml
  }
  add('rStyles', 'styles', 'styles.xml', extra.styles)
  add('rNum', 'numbering', 'numbering.xml', extra.numbering)
  add('rFoot', 'footnotes', 'footnotes.xml', extra.footnotes)
  add('rEnd', 'endnotes', 'endnotes.xml', extra.endnotes)
  return writeZip([
    {
      name: '_rels/.rels',
      data: relsXml([{ id: 'rId1', type: REL + 'officeDocument', target: 'word/document.xml' }]),
    },
    {
      name: 'word/document.xml',
      data: `<w:document ${W} ${extra.documentAttrs ?? ''}>${extra.documentPrefix ?? ''}<w:body>${body}</w:body></w:document>`,
    },
    { name: 'word/_rels/document.xml.rels', data: relsXml(rels) },
    ...Object.entries(parts).map(([name, data]) => ({ name, data })),
  ])
}

const p = (inner: string, pPr = '') => `<w:p>${pPr ? '<w:pPr>' + pPr + '</w:pPr>' : ''}${inner}</w:p>`
const r = (text: string, rPr = '') =>
  `<w:r>${rPr ? '<w:rPr>' + rPr + '</w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`
const item = (report: ConversionReport, feature: string, status?: string) =>
  report.items.find((i) => i.feature === feature && (!status || i.status === status))
const blocks = (file: DocFile) => file.tabs[0].doc.content ?? []
const find = (nodes: RichNode[], type: string): RichNode[] =>
  nodes.flatMap((n) => [...(n.type === type ? [n] : []), ...find(n.content ?? [], type)])
const textMarks = (nodes: RichNode[]) =>
  Object.fromEntries(
    find(nodes, 'text').map((t) => [
      t.text,
      (t.marks ?? []).map((m) => (m.attrs ? { [m.type]: m.attrs } : m.type)),
    ]),
  )

async function load(bytes: Uint8Array) {
  const { file, report } = await importOffice('doc.docx', bytes)
  return { file: file as DocFile, report, content: blocks(file as DocFile) }
}

describe('run properties', () => {
  test('underline, vertical alignment, colors, highlights, shading and fonts', async () => {
    const { content, report } = await load(
      await docx(
        p(
          r('u-none', '<w:u w:val="none"/>') +
            r('u-plain', '<w:u/>') +
            r('dstrike', '<w:dstrike/>') +
            r('sub', '<w:vertAlign w:val="subscript"/>') +
            r('base', '<w:vertAlign w:val="baseline"/>') +
            r('auto', '<w:color w:val="auto"/>') +
            r('hl-none', '<w:highlight w:val="none"/>') +
            r('shd', '<w:shd w:fill="ABCDEF"/>') +
            r('shd-auto', '<w:shd w:fill="auto"/>') +
            r('hl+shd', '<w:highlight w:val="green"/><w:shd w:fill="ABCDEF"/>') +
            r('hans', '<w:rFonts w:hAnsi="Georgia"/>') +
            r('cs', '<w:rFonts w:cs="Arial"/>') +
            r('ea', '<w:rFonts w:eastAsia="SimSun"/>'),
        ),
      ),
    )
    expect(textMarks(content)).toEqual({
      'u-none': [],
      'u-plain': ['underline'],
      dstrike: ['strike'],
      sub: ['subscript'],
      // Neighbouring runs with the same (empty) marks merge into one text node.
      'baseautohl-none': [],
      shd: [{ highlight: { color: '#abcdef' } }],
      'shd-auto': [],
      'hl+shd': [{ highlight: { color: '#00ff00' } }],
      hans: [{ textStyle: { fontFamily: 'Georgia' } }],
      cs: [{ textStyle: { fontFamily: 'Arial' } }],
      ea: [{ textStyle: { fontFamily: 'SimSun' } }],
    })
    expect(item(report, 'Fonts')!.note).toContain('Georgia')
  })
})

describe('paragraph properties', () => {
  test('alignment, spacing, line rules and indents', async () => {
    const { content } = await load(
      await docx(
        [
          p(r('right'), '<w:jc w:val="end"/><w:spacing w:after="200"/>'),
          p(r('justify'), '<w:jc w:val="distribute"/><w:spacing w:line="276" w:lineRule="exact"/>'),
          p(
            r('left'),
            '<w:jc w:val="left"/><w:spacing w:line="0"/><w:ind w:start="720" w:firstLine="360"/>',
          ),
          p(r('zero'), '<w:ind w:left="0" w:hanging="0"/>'),
        ].join(''),
      ),
    )
    expect(content.map((n) => n.attrs)).toEqual([
      { id: expect.any(String), textAlign: 'right', spaceAfter: 10 },
      { id: expect.any(String), textAlign: 'justify', lineHeight: 1 },
      { id: expect.any(String), indent: 36, firstLineIndent: 18 },
      { id: expect.any(String) },
    ])
  })
})

describe('styles and roles', () => {
  const STYLES = `<w:styles ${W}>
    <w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:default="true" w:styleId="Body"><w:name w:val="Body Text"/></w:style>
    <w:style w:styleId="NoType"/>
    <w:style w:type="paragraph"><w:name w:val="no id"/></w:style>
    <w:style w:type="paragraph" w:styleId="Subtitle"/>
    <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="Custom H"/></w:style>
    <w:style w:type="paragraph" w:styleId="Outline"><w:name w:val="Outlined"/><w:pPr><w:outlineLvl w:val="7"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="Code"><w:name w:val="HTML Preformatted"/></w:style>
    <w:style w:type="paragraph" w:styleId="IQ"><w:name w:val="Intense Quote"/></w:style>
    <w:style w:type="paragraph" w:styleId="ListPara"><w:name w:val="List Paragraph"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="LoopA"><w:name w:val="Loop A"/><w:basedOn w:val="LoopB"/></w:style>
    <w:style w:type="paragraph" w:styleId="LoopB"><w:name w:val="Loop B"/><w:basedOn w:val="LoopA"/></w:style>
    <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:u/><w:color w:val="112233"/><w:rFonts w:ascii="Cambria"/></w:rPr><w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:line="360"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:i/></w:rPr></w:style>
    <w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
  </w:styles>`
  const NUMBERING = `<w:numbering ${W}>
    <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  </w:numbering>`

  test('roles from style ids, names and outline levels; native styles from definitions', async () => {
    const body = [
      p(r('sub'), '<w:pStyle w:val="Subtitle"/>'),
      p(r('h3'), '<w:pStyle w:val="Heading3"/>'),
      p(r('outlined'), '<w:pStyle w:val="Outline"/>'),
      p(r('code 1'), '<w:pStyle w:val="Code"/>'),
      p(r('code 2') + '<w:r><w:br/></w:r>' + r('more'), '<w:pStyle w:val="Code"/>'),
      p('', '<w:pStyle w:val="Code"/>'),
      p(r('q1'), '<w:pStyle w:val="IQ"/>'),
      p(r('q2'), '<w:pStyle w:val="IQ"/>'),
      p(r('styled list'), '<w:pStyle w:val="ListPara"/>'),
      p(r('loop'), '<w:pStyle w:val="LoopA"/>'),
      p(r('direct outline'), '<w:outlineLvl w:val="1"/>'),
      p(r('outline 9'), '<w:outlineLvl w:val="9"/>'),
      p(r('strong'), '').replace('<w:r>', '<w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr>'),
    ].join('')
    const { file, content, report } = await load(
      await docx(body, { styles: STYLES, numbering: NUMBERING }),
    )
    expect(content.map((n) => n.type)).toEqual([
      'subtitle',
      'heading',
      'heading',
      'codeBlock',
      'blockquote',
      'bulletList',
      'paragraph',
      'heading',
      'paragraph',
      'paragraph',
    ])
    expect(content[1].attrs!.level).toBe(3)
    expect(content[2].attrs!.level).toBe(6)
    expect(content[3].content).toEqual([{ type: 'text', text: 'code 1\ncode 2\nmore\n' }])
    expect(content[4].content).toHaveLength(2)
    expect(content[7].attrs!.level).toBe(2)
    expect(textMarks(content).strong).toEqual(['bold'])
    expect(item(report, 'Custom paragraph styles')!.count).toBe(1)
    expect(file.styles.normal).toMatchObject({ size: 12, spaceAfter: 8 })
    expect(file.styles.h2).toMatchObject({
      underline: true,
      color: '#112233',
      font: 'Cambria',
      align: 'center',
      spaceBefore: 6,
      lineHeight: 1.5,
    })
    expect(file.styles.title).toMatchObject({ italic: true })
    expect(item(report, 'Paragraph styles')!.count).toBeGreaterThanOrEqual(4)
  })

  test('document defaults alone define the normal style', async () => {
    const styles = `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Inter"/><w:b/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
    const { file, report } = await load(await docx(p(r('x')), { styles }))
    expect(file.styles.normal).toMatchObject({ font: 'Inter', bold: true })
    expect(item(report, 'Paragraph styles')!.count).toBe(1)
  })
})

describe('lists', () => {
  const NUMBERING = `<w:numbering ${W}>
    <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:start w:val="3"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="none"/></w:lvl><w:lvl><w:lvlText w:val="x"/></w:lvl></w:abstractNum>
    <w:abstractNum><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/><w:lvlOverride><w:startOverride w:val="2"/></w:lvlOverride><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride><w:lvlOverride w:ilvl="2"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="9"/></w:num>
    <w:num><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="3"/>
  </w:numbering>`
  const li = (num: string, lvl: string | null, text: string) =>
    p(
      r(text),
      `<w:numPr>${lvl === null ? '' : `<w:ilvl w:val="${lvl}"/>`}<w:numId w:val="${num}"/></w:numPr>`,
    )

  test('starts, overrides, missing levels, unknown nums, tasks and multi-key lists', async () => {
    const body = [
      li('1', '0', 'five'),
      li('1', '1', 'no marker'),
      li('9', '0', 'unknown num'),
      li('0', '0', 'num zero'),
      p(r('no id'), '<w:numPr><w:ilvl w:val="0"/></w:numPr>'),
      li('2', '0', 'missing abstract'),
      li('3', null, 'no ilvl'),
      li('2', '0', '☑ done'),
      li('2', '0', '☐ '),
      li('2', '0', '☒ also done'),
      li('2', '0', 'after tasks'),
    ].join('')
    const { content, report } = await load(await docx(body, { numbering: NUMBERING }))
    expect(content.map((n) => n.type)).toEqual([
      'orderedList',
      'paragraph',
      'paragraph',
      'paragraph',
      'paragraph',
      'bulletList',
      'bulletList',
      'taskList',
      'bulletList',
    ])
    expect(content[0].attrs!.start).toBe(5)
    expect(richToPlain([content[1]])).toBe('no marker')
    // numId 2 and 3 are both bullets but separate lists at level 0.
    expect(richToPlain([content[5]])).toBe('missing abstract')
    expect(richToPlain([content[6]])).toBe('no ilvl')
    const tasks = content[7].content!
    expect(tasks.map((t) => t.attrs!.checked)).toEqual([true, false, true])
    expect(tasks[0].content![0].content).toEqual([{ type: 'text', text: 'done' }])
    expect(tasks[1].content![0].content).toBeUndefined()
    expect(item(report, 'Task list checkboxes')!.count).toBe(3)
  })
})

describe('notes, comments and page setup', () => {
  test('endnotes, empty and missing notes, comment counts and glossary', async () => {
    const body = p(
      r('a') +
        '<w:r><w:endnoteReference w:id="1"/></w:r>' +
        '<w:r><w:footnoteReference w:id="7"/></w:r>' +
        '<w:r><w:footnoteReference/></w:r>',
    )
    const { content, report } = await load(
      await docx(body, {
        endnotes: `<w:endnotes ${W}><w:endnote w:id="-1" w:type="continuationSeparator"/><w:endnote w:id="0" w:type="continuationNotice"/><w:endnote w:id="1">${p(r('End') + '<w:r><w:tab/><w:t>tab</w:t><w:cr/><w:t>line</w:t></w:r>' + '<w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:r><w:instrText>PAGE</w:instrText></w:r>')}</w:endnote><w:endnote>${p(r('no id'))}</w:endnote></w:endnotes>`,
        footnotes: `<w:footnotes ${W}><w:footnote w:id="7">${p('')}</w:footnote></w:footnotes>`,
        rels: [
          { id: 'rCom', type: REL + 'comments', target: 'comments.xml' },
          { id: 'rGl', type: REL + 'glossaryDocument', target: 'glossary/document.xml' },
        ],
        parts: { 'word/comments.xml': `<w:comments ${W}/>` },
      }),
    )
    const plain = richToPlain(content)
    expect(plain).toContain('a123')
    expect(plain).toContain('Notes\n1. End\ttab\nline')
    // Notes without text keep their number but no text.
    expect(content.slice(-2).map((n) => n.content)).toEqual([undefined, undefined])
    expect(item(report, 'Comments')!.count).toBe(1)
    expect(item(report, 'Building blocks (glossary)')).toBeDefined()
  })

  test('page size, margins, columns, first page, headers, footers and background', async () => {
    const sect = `<w:sectPr>
      <w:headerReference w:type="first" r:id="rH1"/><w:headerReference w:type="even" r:id="rH2"/>
      <w:footerReference w:type="default" r:id="rF"/>
      <w:pgSz w:w="10000"/><w:pgMar w:top="-1440"/><w:cols w:num="4"/><w:titlePg/>
    </w:sectPr>`
    const { file, report } = await load(
      await docx(p(r('x')) + sect, {
        documentPrefix: '<w:background w:color="FFEEDD"/>',
        rels: [
          { id: 'rH1', type: REL + 'header', target: 'header1.xml' },
          { id: 'rH2', type: REL + 'header', target: 'header2.xml' },
          { id: 'rF', type: REL + 'footer', target: 'footer1.xml' },
        ],
        parts: {
          'word/header1.xml': `<w:hdr ${W}>${p(r('First\tpage'))}${p('')}</w:hdr>`,
          'word/footer1.xml': `<w:ftr ${W}><w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p><w:p><w:fldSimple/></w:p></w:ftr>`,
        },
      }),
    )
    expect(file.page).toMatchObject({
      size: 'letter',
      orientation: 'portrait',
      margins: { top: 72, right: 72, bottom: 72, left: 72 },
      columns: 3,
      differentFirst: true,
      header: 'First page',
      footer: '1',
      pageNumbers: 'footer',
      background: '#ffeedd',
    })
    expect(item(report, 'Custom page size')).toBeDefined()
    expect(item(report, 'Page columns')).toBeDefined()
    expect(item(report, 'Headers and footers')!.count).toBe(2)
  })

  test('header page numbers, missing parts and external header references', async () => {
    const sect = (refs: string) => `<w:sectPr>${refs}<w:pgSz w:h="20000"/><w:cols w:num="2"/></w:sectPr>`
    const rels: Rels = [
      { id: 'rH', type: REL + 'header', target: 'header1.xml' },
      { id: 'rGone', type: REL + 'footer', target: 'missing.xml' },
      { id: 'rExt', type: REL + 'footer', target: 'https://x.example/f.xml', external: true },
    ]
    const header = `<w:hdr ${W}><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r></w:p></w:hdr>`
    const one = await load(
      await docx(
        p(r('x')) +
          sect('<w:headerReference r:id="rH"/><w:footerReference w:type="default" r:id="rGone"/>'),
        {
          rels,
          parts: { 'word/header1.xml': header },
        },
      ),
    )
    expect(one.file.page).toMatchObject({
      header: '',
      footer: '',
      pageNumbers: 'header',
      columns: 2,
      orientation: 'portrait',
    })
    expect(item(one.report, 'Headers and footers')!.count).toBe(1)
    const two = await load(
      await docx(p(r('x')) + sect('<w:footerReference r:id="rExt"/><w:headerReference/>'), { rels }),
    )
    expect(two.file.page).toMatchObject({ header: '', footer: '', pageNumbers: 'none' })
    expect(item(two.report, 'Headers and footers')).toBeUndefined()
  })
})

describe('inline content', () => {
  test('symbols, tabs, hyphens, breaks and math', async () => {
    const body = p(
      '<w:r><w:t>a</w:t><w:ptab/><w:noBreakHyphen/><w:sym w:char="F0E0"/><w:sym w:char="41"/><w:sym/><w:br w:type="column"/><w:lastRenderedPageBreak/></w:r>' +
        '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r><m:r><m:t>²</m:t></m:r></m:oMath>' +
        '<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"/>',
    )
    const { content, report } = await load(await docx(body))
    expect(content[0].content!.map((n) => n.text ?? n.type)).toEqual(['a\t-\u00e0A', 'hardBreak', 'x²'])
    expect(item(report, 'Symbols')!.count).toBe(2)
    expect(item(report, 'Column breaks')!.count).toBe(1)
    expect(item(report, 'Equations')!.count).toBe(2)
  })

  test('fields: simple fields, hyperlink fields, TOC suppression and unknown kinds', async () => {
    const fld = (instr: string, result: string) =>
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instr}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${result}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    const body = [
      p(fld('TOC \\o "1-3"', r('Entry 1')) + '<w:r><w:br/></w:r>'),
      p(fld('TOC', r('Second toc'))),
      p(`<w:fldSimple w:instr=" DATE "><w:r><w:t>today</w:t></w:r></w:fldSimple>`),
      p(
        `<w:fldSimple w:instr="HYPERLINK &quot;https://a.example/&quot; \\l &quot;part&quot;">${r('quoted')}</w:fldSimple>`,
      ),
      p(fld('HYPERLINK https://b.example/x', r('bare'))),
      p(fld('HYPERLINK "javascript:alert(1)"', r('evil'))),
      p(fld('HYPERLINK', r('empty'))),
      p(`<w:fldSimple w:instr="TOC"><w:r><w:t>simple toc</w:t></w:r></w:fldSimple>`),
      p(`<w:fldSimple><w:r><w:t>no instr</w:t></w:r></w:fldSimple>`),
      p(
        '<w:r><w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/><w:instrText>orphan</w:instrText><w:t>after</w:t></w:r>',
      ),
    ].join('')
    const { content, report } = await load(await docx(body))
    expect(content[0].type).toBe('tableOfContents')
    const links = find(content, 'text').filter((t) => t.marks?.some((m) => m.type === 'link'))
    expect(links.map((t) => [t.text, t.marks!.find((m) => m.type === 'link')!.attrs!.href])).toEqual([
      ['quoted', 'https://a.example/#part'],
      ['bare', 'https://b.example/x'],
    ])
    const plain = richToPlain(content)
    expect(plain).not.toContain('Entry 1')
    expect(plain).not.toContain('simple toc')
    expect(plain).toContain('today')
    expect(plain).toContain('evil')
    expect(plain).toContain('no instr')
    expect(plain).toContain('after')
    expect(item(report, 'Table of contents')!.count).toBe(1)
    expect(item(report, 'Unsafe links')!.count).toBe(1)
    expect(item(report, 'Fields')!.count).toBe(1)
  })

  test('drawings: text boxes, charts, SmartArt, VML images, objects and shapes', async () => {
    const wp = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
    const drawing = (inner: string, docPr = '') =>
      `<w:r><w:drawing><wp:inline ${wp}>${docPr}${inner}</wp:inline></w:drawing></w:r>`
    const body = [
      p(drawing(`<w:txbxContent>${p(r('Boxed'))}${p('')}</w:txbxContent>`)),
      p(drawing(`<w:txbxContent>${p('')}</w:txbxContent>`)),
      p(drawing(`<c:chart xmlns:c="${NS_URI.c}"/>`, '<wp:docPr title="Sales"/>')),
      p(drawing(`<c:chart xmlns:c="${NS_URI.c}"/>`)),
      p(drawing(`<dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>`)),
      p(
        `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:imagedata/></v:shape></w:pict></w:r>`,
      ),
      p(drawing(`<a:blip xmlns:a="${NS_URI.a}"/>`, '<wp:docPr descr="  "/>')),
      p('<w:r><w:object/></w:r>'),
      p(drawing('<wps:wsp xmlns:wps="urn:wps"/>')),
    ].join('')
    const { content, report } = await load(await docx(body))
    expect(richToPlain(content).split('\n')).toEqual([
      ' Boxed ',
      '',
      '[Chart: Sales]',
      '[Chart]',
      '[SmartArt]',
      '[Image]',
      '[Image]',
      '[Embedded object]',
      '',
    ])
    expect(item(report, 'Text boxes')!.count).toBe(2)
    expect(item(report, 'Charts')!.count).toBe(2)
    expect(item(report, 'SmartArt')!.count).toBe(1)
    expect(item(report, 'Images')!.count).toBe(2)
    expect(item(report, 'Shapes and drawings')!.count).toBe(1)
  })

  test('containers, controls, bookmarks, moves and anchors', async () => {
    const body = [
      `<w:sdt><w:sdtContent>${p(r('block control'))}</w:sdtContent></w:sdt>`,
      `<w:customXml>${p(r('custom xml'))}</w:customXml>`,
      `<w:smartTag>${p(r('smart block'))}</w:smartTag>`,
      '<w:altChunk r:id="rAlt"/>',
      '<w:bookmarkStart w:name="Intro"/><w:bookmarkStart w:name="_GoBack"/><w:bookmarkStart w:name="_Toc1"/><w:bookmarkStart w:name="_Ref2"/><w:bookmarkStart/>',
      p(
        `<w:sdt><w:sdtContent>${r('inline control')}</w:sdtContent></w:sdt><w:sdt>${r('bare sdt')}</w:sdt>` +
          `<w:smartTag>${r(' tag')}</w:smartTag><w:customXml>${r(' cx')}</w:customXml><w:dir>${r(' dir')}</w:dir><w:bdo>${r(' bdo')}</w:bdo>` +
          `<w:moveTo>${r(' moved')}</w:moveTo><w:moveFrom>${r(' old')}</w:moveFrom><w:bookmarkStart w:name="Inline"/>` +
          `<w:hyperlink w:anchor="Intro">${r(' anchor')}</w:hyperlink><w:hyperlink>${r(' nowhere')}</w:hyperlink>`,
      ),
    ].join('')
    const { content, report } = await load(await docx(body))
    expect(richToPlain(content).split('\n')).toEqual([
      'block control',
      'custom xml',
      'smart block',
      'inline controlbare sdt tag cx dir bdo moved anchor nowhere',
    ])
    const anchor = find(content, 'text').find((t) => t.text === ' anchor')!
    expect(anchor.marks).toEqual([{ type: 'link', attrs: { href: '#Intro' } }])
    expect(item(report, 'Form fields and content controls')!.count).toBe(2)
    expect(item(report, 'Embedded documents')!.count).toBe(1)
    expect(item(report, 'Bookmarks')!.count).toBe(2)
    expect(item(report, 'Tracked changes')!.count).toBe(2)
    expect(item(report, 'Hyperlinks')!.count).toBe(1)
  })

  test('page break before, horizontal rules, empty split paragraphs and sections', async () => {
    const body = [
      p(r('broken'), '<w:pageBreakBefore/>'),
      p('', '<w:pBdr><w:bottom w:val="single"/></w:pBdr>'),
      p('<w:r><w:br w:type="page"/></w:r>'),
      p('', '<w:sectPr/>'),
    ].join('')
    const { content, report } = await load(await docx(body))
    expect(content.map((n) => n.type)).toEqual([
      'pageBreak',
      'paragraph',
      'horizontalRule',
      'pageBreak',
      'sectionBreak',
    ])
    expect(item(report, 'Page breaks')!.count).toBe(2)
  })
})

describe('tables', () => {
  test('row containers, gridBefore, vertical merges without a start and empty tables', async () => {
    const tc = (text: string, tcPr = '') =>
      `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${p(r(text))}</w:tc>`
    const table = `<w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol/></w:tblGrid>
      <w:tr><w:trPr><w:tblHeader/></w:trPr>${tc('H1')}${tc('H2', '<w:shd w:fill="EEEEEE"/>')}</w:tr>
      <w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${tc('shifted', '<w:vMerge/>')}</w:tr>
      <w:tr><w:sdt><w:sdtContent>${tc('in sdt')}</w:sdtContent></w:sdt><w:customXml>${tc('in cx')}</w:customXml><w:bookmarkStart/></w:tr>
      <w:tr/>
      <w:sdt><w:sdtContent><w:tr>${tc('sdt row')}</w:tr></w:sdtContent></w:sdt>
      <w:customXml><w:tr>${tc('cx row')}<w:tc/></w:tr></w:customXml>
    </w:tbl><w:tbl/>`
    const { content, report } = await load(await docx(table))
    const [t, empty] = content
    expect(
      t.content!.map((row) =>
        row.content!.map((c) => [c.type, richToPlain(c.content), c.attrs!.colwidth]),
      ),
    ).toEqual([
      [
        ['tableHeader', 'H1', [100]],
        ['tableHeader', 'H2', undefined],
      ],
      [['tableCell', 'shifted', undefined]],
      [
        ['tableCell', 'in sdt', [100]],
        ['tableCell', 'in cx', undefined],
      ],
      [['tableCell', 'sdt row', [100]]],
      [
        ['tableCell', 'cx row', [100]],
        ['tableCell', '', undefined],
      ],
    ])
    expect(empty.content).toHaveLength(1)
    expect(item(report, 'Table formatting')!.count).toBe(1)
    expect(item(report, 'Merged table cells')!.count).toBe(1)
  })
})

describe('package-level failures', () => {
  test('a main part that is not a Word document', async () => {
    const zip = await writeZip([
      {
        name: '_rels/.rels',
        data: relsXml([{ id: 'r', type: REL + 'officeDocument', target: 'word/document.xml' }]),
      },
      { name: 'word/document.xml', data: `<w:other ${W}/>` },
    ])
    await expect(importOffice('a.docx', zip)).rejects.toThrow(
      'This file does not contain a Word document.',
    )
  })

  test('the default document path is used without package relationships', async () => {
    const zip = await writeZip([
      {
        name: 'word/document.xml',
        data: `<w:document ${W}><w:body>${p(r('hi'))}</w:body></w:document>`,
      },
    ])
    const budget = new Budget()
    const { file } = await readDocx(new OpcPackage(ZipReader.open(zip, budget), budget))
    expect(richToPlain(file.tabs[0].doc.content)).toBe('hi')
  })
})
