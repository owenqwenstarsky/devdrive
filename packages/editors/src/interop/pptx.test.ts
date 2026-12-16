import { describe, expect, test } from 'vitest'
import { blankSlides, slideFromLayout } from '../model/defaults'
import type { SlideObject, SlidesFile } from '../model/v2'
import { exportOffice, importOffice } from './office'
import type { ConversionReport } from './report'
import { NS_URI, relsXml } from './xml'
import { writeZip, ZipReader } from './zip'

const P = `xmlns:a="${NS_URI.a}" xmlns:r="${NS_URI.r}" xmlns:p="${NS_URI.p}"`
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const PRES_CT = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
const UUID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'

const xfrm = (x: number, y: number, w: number, h: number, extra = '') =>
  `<a:xfrm${extra}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`
const nv = (id: number, name: string, ph = '', descr = '') =>
  `<p:nvSpPr><p:cNvPr id="${id}" name="${name}"${descr ? ` descr="${descr}"` : ''}/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr>`
const sp = (id: number, name: string, spPr: string, body = '', ph = '') =>
  `<p:sp>${nv(id, name, ph)}<p:spPr>${spPr}</p:spPr>${body ? `<p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody>` : ''}</p:sp>`
const para = (runs: string, pPrAttrs = '', pPrInner = '') =>
  `<a:p>${pPrAttrs || pPrInner ? `<a:pPr${pPrAttrs}>${pPrInner}</a:pPr>` : ''}${runs}</a:p>`
const run = (text: string, rPr = '') => `<a:r><a:rPr lang="en-US"${rPr}</a:rPr><a:t>${text}</a:t></a:r>`
const tree = (inner: string) =>
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld>`

// 4:3 slide: 9144000 × 6858000 EMU. Native width 1920 → 4762.5 EMU per px, height 1440.
const W = 9144000
const px = (emu: number) => Math.round(((emu * 1920) / W) * 100) / 100

const THEME = `<a:theme ${P} name="Office"><a:themeElements><a:clrScheme name="x">
  <a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
  <a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
  <a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>
  <a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
  <a:fontScheme name="x"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme>
  <a:fmtScheme name="x"/></a:themeElements></a:theme>`

const MASTER = `<p:sldMaster ${P}>${tree(
  sp(2, 'Title', xfrm(457200, 274638, 8229600, 1143000), '', '<p:ph type="title"/>') +
    sp(3, 'Body', xfrm(457200, 1600200, 8229600, 4525963), '', '<p:ph type="body" idx="1"/>'),
)}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rL1"/></p:sldLayoutIdLst></p:sldMaster>`

const LAYOUT_TITLE = `<p:sldLayout ${P} type="title">${tree(
  sp(2, 'Title', xfrm(685800, 2130425, 7772400, 1470025), '', '<p:ph type="ctrTitle"/>') +
    sp(3, 'Sub', xfrm(1371600, 3886200, 6400800, 1752600), '', '<p:ph type="subTitle" idx="1"/>'),
)}</p:sldLayout>`
const LAYOUT_OBJ = `<p:sldLayout ${P} type="obj">${tree(
  sp(2, 'Title', '', '', '<p:ph type="title"/>') + sp(3, 'Content', '', '', '<p:ph idx="1"/>'),
)}</p:sldLayout>`

const SLIDE1 = `<p:sld ${P}>${tree(
  sp(
    2,
    'Title 1',
    '',
    para(
      run('Hello', ' b="1" i="1" sz="4000">') +
        run(' world', ' u="sng"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>'),
    ),
    '<p:ph type="ctrTitle"/>',
  ) +
    sp(
      3,
      'Subtitle 2',
      '',
      para(
        `<a:r><a:rPr lang="en-US"><a:hlinkClick r:id="rLink"/></a:rPr><a:t>site</a:t></a:r>` +
          `<a:r><a:rPr lang="en-US"><a:hlinkClick r:id="rBad"/></a:rPr><a:t> bad</a:t></a:r>`,
      ),
      '<p:ph type="subTitle" idx="1"/>',
    ),
)}<p:transition spd="slow"><p:fade/></p:transition></p:sld>`

const TABLE = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="20" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="457200" y="4572000"/><a:ext cx="4572000" cy="740000"/></p:xfrm>
  <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="1524000"/><a:gridCol w="1524000"/><a:gridCol w="1524000"/></a:tblGrid>
    <a:tr h="370000"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>Wide</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>C</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    <a:tr h="370000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>1</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>2</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>3</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
  </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`

const CHART_FRAME = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="21" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
  <p:xfrm><a:off x="5029200" y="4572000"/><a:ext cx="3657600" cy="1828800"/></p:xfrm>
  <a:graphic><a:graphicData uri="${NS_URI.c}"><c:chart xmlns:c="${NS_URI.c}" r:id="rChart"/></a:graphicData></a:graphic></p:graphicFrame>`

const CHART = `<c:chartSpace xmlns:c="${NS_URI.c}" xmlns:a="${NS_URI.a}"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:lineChart><c:grouping val="standard"/>
  <c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Visitors</c:v></c:pt></c:strCache></c:strRef></c:tx>
  <c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Jan</c:v></c:pt><c:pt idx="1"><c:v>Feb</c:v></c:pt><c:pt idx="2"><c:v>Mar</c:v></c:pt></c:strCache></c:strRef></c:cat>
  <c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="2"><c:v>30</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>
  </c:lineChart></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`

const SLIDE2 = `<p:sld ${P} show="0">${tree(
  sp(2, 'Title 1', '', para(run('Agenda', '>')), '<p:ph type="title"/>') +
    sp(
      3,
      'Content 2',
      '',
      para(run('Point one', '>')) +
        para(run('Sub point', '>'), ' lvl="1"') +
        para(run('Plain', '>'), '', '<a:buNone/>'),
      '<p:ph idx="1"/>',
    ) +
    sp(
      4,
      'Box',
      xfrm(457200, 457200, 914400, 457200, ' rot="5400000"') +
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="00FF00"><a:alpha val="50000"/></a:srgbClr></a:solidFill><a:ln w="25400"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:ln>',
    ) +
    `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="2000000" cy="1000000"/><a:chOff x="0" y="0"/><a:chExt cx="4000000" cy="2000000"/></a:xfrm></p:grpSpPr>` +
    sp(11, 'Oval', xfrm(0, 0, 2000000, 2000000) + '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>') +
    sp(
      12,
      'Cloud',
      xfrm(2000000, 0, 2000000, 2000000) + '<a:prstGeom prst="cloud"><a:avLst/></a:prstGeom>',
    ) +
    `</p:grpSp>` +
    `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="13" name="Connector"/><p:cNvCxnSpPr><a:stCxn id="4" idx="3"/><a:endCxn id="11" idx="1"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrm(1371600, 685800, 500000, 0)}<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln w="12700"><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>` +
    TABLE +
    CHART_FRAME +
    `<p:pic><p:nvPicPr><p:cNvPr id="30" name="Photo" descr="Team photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rImg"/><a:srcRect l="10000" t="5000"/></p:blipFill><p:spPr>${xfrm(6400800, 457200, 1828800, 1371600)}</p:spPr></p:pic>`,
)}<p:transition><p:push dir="u"/></p:transition><p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst><p:par><p:cTn id="2" presetID="10" presetClass="entr" fill="hold"/></p:par></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>`

const SLIDE3 = `<p:sld ${P}>${tree(
  `<p:sp>${nv(2, `devdrive:image:${UUID}:0.1,0,0.2,0:circle`, '', 'Logo')}<p:spPr>${xfrm(0, 0, 952500, 952500)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp>`,
)}<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FAFAFA"/></a:solidFill><a:effectLst/></p:bgPr></p:bg></p:sld>`
  // A background must come first inside cSld; move it there.
  .replace(/(<p:cSld>)(.*)(<\/p:cSld>)(<p:bg>.*<\/p:bg>)/s, '$1$4$2$3')

const NOTES = `<p:notes ${P}>${tree(sp(2, 'Slide Image', '', '', '<p:ph type="sldImg"/>') + sp(3, 'Notes', '', para(run('Say hello', '>')) + para(run('Then pause', '>')), '<p:ph type="body" idx="1"/>'))}</p:notes>`

async function richPptx() {
  const files: Record<string, string | Uint8Array> = {
    '[Content_Types].xml': `<Types xmlns="${NS_URI.types}"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="${PRES_CT}"/></Types>`,
    '_rels/.rels': relsXml([
      { id: 'rId1', type: REL + 'officeDocument', target: 'ppt/presentation.xml' },
    ]),
    'ppt/presentation.xml': `<p:presentation ${P} xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rM"/></p:sldMasterIdLst>
      <p:sldIdLst><p:sldId id="256" r:id="rS1"/><p:sldId id="257" r:id="rS2"/><p:sldId id="258" r:id="rS3"/></p:sldIdLst>
      <p:sldSz cx="${W}" cy="6858000" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/>
      <p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst><p14:section name="Intro" id="{A}"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section><p14:section name="Body" id="{B}"><p14:sldIdLst><p14:sldId id="257"/><p14:sldId id="258"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': relsXml([
      { id: 'rM', type: REL + 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
      { id: 'rS1', type: REL + 'slide', target: 'slides/slide1.xml' },
      { id: 'rS2', type: REL + 'slide', target: 'slides/slide2.xml' },
      { id: 'rS3', type: REL + 'slide', target: 'slides/slide3.xml' },
      { id: 'rT', type: REL + 'theme', target: 'theme/theme1.xml' },
    ]),
    'ppt/theme/theme1.xml': THEME,
    'ppt/slideMasters/slideMaster1.xml': MASTER,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relsXml([
      { id: 'rL1', type: REL + 'slideLayout', target: '../slideLayouts/slideLayout1.xml' },
      { id: 'rT', type: REL + 'theme', target: '../theme/theme1.xml' },
    ]),
    'ppt/slideLayouts/slideLayout1.xml': LAYOUT_TITLE,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': relsXml([
      { id: 'rM', type: REL + 'slideMaster', target: '../slideMasters/slideMaster1.xml' },
    ]),
    'ppt/slideLayouts/slideLayout2.xml': LAYOUT_OBJ,
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels': relsXml([
      { id: 'rM', type: REL + 'slideMaster', target: '../slideMasters/slideMaster1.xml' },
    ]),
    'ppt/slides/slide1.xml': SLIDE1,
    'ppt/slides/_rels/slide1.xml.rels': relsXml([
      { id: 'rL', type: REL + 'slideLayout', target: '../slideLayouts/slideLayout1.xml' },
      { id: 'rLink', type: REL + 'hyperlink', target: 'https://example.com/', external: true },
      { id: 'rBad', type: REL + 'hyperlink', target: 'javascript:alert(1)', external: true },
      { id: 'rN', type: REL + 'notesSlide', target: '../notesSlides/notesSlide1.xml' },
    ]),
    'ppt/slides/slide2.xml': SLIDE2,
    'ppt/slides/_rels/slide2.xml.rels': relsXml([
      { id: 'rL', type: REL + 'slideLayout', target: '../slideLayouts/slideLayout2.xml' },
      { id: 'rChart', type: REL + 'chart', target: '../charts/chart1.xml' },
      { id: 'rImg', type: REL + 'image', target: '../media/image1.png' },
    ]),
    'ppt/slides/slide3.xml': SLIDE3,
    'ppt/slides/_rels/slide3.xml.rels': relsXml([
      { id: 'rL', type: REL + 'slideLayout', target: '../slideLayouts/slideLayout2.xml' },
    ]),
    'ppt/notesSlides/notesSlide1.xml': NOTES,
    'ppt/charts/chart1.xml': CHART,
    'ppt/media/image1.png': new Uint8Array([0x89, 0x50]),
  }
  return writeZip(Object.entries(files).map(([name, data]) => ({ name, data })))
}

const item = (report: ConversionReport, feature: string) =>
  report.items.find((i) => i.feature === feature)
const named = (objects: SlideObject[], name: string) => objects.find((o) => o.name === name)!
const textOfObj = (o: SlideObject) =>
  o.text!.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n')

describe('PPTX import', () => {
  test('scales a 4:3 deck to the native width and maps the theme', async () => {
    const { kind, file } = await importOffice('Deck.pptx', await richPptx())
    expect(kind).toBe('slides')
    const deck = file as SlidesFile
    expect(deck.size).toEqual({ width: 1920, height: 1440 })
    expect(deck.theme.fonts).toEqual({ heading: 'Georgia', body: 'Verdana' })
    expect(deck.theme.colors).toMatchObject({
      text: '#111111',
      background: '#ffffff',
      accent: '#4472c4',
    })
    expect(deck.slides).toHaveLength(3)
  })

  test('placeholders inherit geometry from the layout, then the master', async () => {
    const deck = (await importOffice('Deck.pptx', await richPptx())).file as SlidesFile
    const title = named(deck.slides[0].objects, 'Title 1')
    expect(title).toMatchObject({
      type: 'text',
      placeholder: 'title',
      x: px(685800),
      y: px(2130425),
      w: px(7772400),
      h: px(1470025),
    })
    const agenda = named(deck.slides[1].objects, 'Title 1')
    expect(agenda).toMatchObject({ placeholder: 'title', x: px(457200), y: px(274638), w: px(8229600) })
    const body = named(deck.slides[1].objects, 'Content 2')
    expect(body).toMatchObject({ placeholder: 'body', y: px(1600200) })
    expect(deck.slides[0].layout).toBe('layout-title')
    expect(deck.slides[1].layout).toBe('layout-title-body')
  })

  test('text runs, bullets and links', async () => {
    const { file, report } = await importOffice('Deck.pptx', await richPptx())
    const deck = file as SlidesFile
    const runs = named(deck.slides[0].objects, 'Title 1').text!.paragraphs[0].runs
    expect(runs[0]).toMatchObject({
      text: 'Hello',
      bold: true,
      italic: true,
      size: Math.round(40 * (1920 / 720) * 100) / 100,
    })
    expect(runs[1]).toMatchObject({ text: ' world', underline: true, color: '#ff0000' })
    const sub = named(deck.slides[0].objects, 'Subtitle 2').text!.paragraphs[0].runs
    expect(sub[0]).toMatchObject({ text: 'site', link: 'https://example.com/' })
    expect(sub[1].link).toBeUndefined()
    expect(item(report, 'Unsafe links')).toMatchObject({ status: 'unsupported', count: 1 })
    const paras = named(deck.slides[1].objects, 'Content 2').text!.paragraphs
    expect(paras.map((p) => [p.runs[0].text, p.bullet, p.level ?? 0])).toEqual([
      ['Point one', 'disc', 0],
      ['Sub point', 'disc', 1],
      ['Plain', 'none', 0],
    ])
  })

  test('shapes, groups and connectors', async () => {
    const { file, report } = await importOffice('Deck.pptx', await richPptx())
    const objects = (file as SlidesFile).slides[1].objects
    const box = named(objects, 'Box')
    expect(box).toMatchObject({
      type: 'shape',
      shape: 'rect',
      fill: '#00ff00',
      opacity: 0.5,
      rotation: 90,
      stroke: { color: '#ed7d31', width: 5.33 },
    })
    const oval = named(objects, 'Oval'),
      cloud = named(objects, 'Cloud')
    // The group halves its children (chExt is twice ext) and offsets them.
    expect(oval).toMatchObject({
      shape: 'ellipse',
      x: px(1000000),
      y: px(1000000),
      w: px(1000000),
      h: px(1000000),
    })
    expect(cloud.x).toBeCloseTo(px(2000000), 1)
    expect(oval.group).toBeDefined()
    expect(oval.group).toBe(cloud.group)
    expect(item(report, 'Shape geometry')).toMatchObject({ status: 'approximated', count: 1 })
    const line = named(objects, 'Connector')
    expect(line).toMatchObject({
      type: 'line',
      line: { start: 'none', end: 'arrow', from: box.id, to: oval.id },
    })
  })

  test('tables keep merged text; charts become snapshots of cached data', async () => {
    const { file, report } = await importOffice('Deck.pptx', await richPptx())
    const objects = (file as SlidesFile).slides[1].objects
    expect(named(objects, 'Table').table).toMatchObject({
      rows: [
        ['Wide', '', 'C'],
        ['1', '2', '3'],
      ],
      header: true,
    })
    expect(item(report, 'Merged table cells')!.status).toBe('approximated')
    const chart = named(objects, 'Chart').chart!
    expect(chart).toEqual({
      type: 'line',
      title: '',
      labels: ['Jan', 'Feb', 'Mar'],
      series: [{ name: 'Visitors', values: [10, null, 30] }],
    })
    expect(chart.source).toBeUndefined()
    expect(item(report, 'Charts')).toMatchObject({ status: 'approximated', count: 1 })
  })

  test('pictures become labelled placeholders; crops and animations are reported', async () => {
    const { file, report } = await importOffice('Deck.pptx', await richPptx())
    const objects = (file as SlidesFile).slides[1].objects
    const ph = objects.find((o) => o.alt === 'Team photo')!
    expect(ph.type).toBe('shape')
    expect(textOfObj(ph)).toBe('Image: Team photo')
    expect(item(report, 'Images')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Image cropping')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Animations')).toMatchObject({ status: 'unsupported', count: 1 })
  })

  test('notes, hidden slides, transitions, sections and backgrounds', async () => {
    const { file, report } = await importOffice('Deck.pptx', await richPptx())
    const [s1, s2, s3] = (file as SlidesFile).slides
    expect(s1.notes).toBe('Say hello\nThen pause')
    expect(s1.transition).toEqual({ type: 'fade', duration: 1000 })
    expect(s2.transition).toEqual({ type: 'push', duration: 750 })
    expect(s2.skip).toBe(true)
    expect([s1.section, s2.section, s3.section]).toEqual(['Intro', 'Body', 'Body'])
    expect(s3.background).toEqual({ color: '#fafafa' })
    expect(s1.background).toBeUndefined()
    expect(item(report, 'Hidden slides')).toMatchObject({ status: 'editable', count: 1 })
    expect(item(report, 'Transitions')).toMatchObject({ status: 'approximated', count: 2 })
  })

  test('the DevDrive image marker restores the Drive image with crop and mask', async () => {
    const { file, report } = await importOffice('Deck.pptx', await richPptx())
    const [img] = (file as SlidesFile).slides[2].objects
    expect(img).toMatchObject({
      type: 'image',
      alt: 'Logo',
      w: 200,
      image: { item: UUID, crop: { l: 0.1, t: 0, r: 0.2, b: 0 }, mask: 'circle' },
    })
    expect(item(report, 'DevDrive images')).toMatchObject({ status: 'editable', count: 1 })
  })
})

describe('PPTX export', () => {
  function sample(): SlidesFile {
    const deck = blankSlides()
    const title = deck.slides[0]
    const t = title.objects.find((o) => o.placeholder === 'title')!
    t.text = { ...t.text!, paragraphs: [{ runs: [{ text: 'Launch', bold: true }] }] }
    title.notes = 'Welcome everyone'
    title.transition = { type: 'fade', duration: 500 }
    title.section = 'Start'
    const s2 = slideFromLayout(deck.layouts.find((l) => l.kind === 'blank'))
    s2.skip = true
    s2.background = { color: '#202020' }
    s2.section = 'Details'
    const base = { rotation: 0 }
    s2.objects = [
      {
        id: 'a',
        type: 'shape',
        name: 'Start',
        x: 100,
        y: 100,
        w: 300,
        h: 200,
        ...base,
        shape: 'ellipse',
        fill: '#ff8800',
        stroke: { color: '#000000', width: 4 },
      },
      {
        id: 'b',
        type: 'shape',
        name: 'End',
        x: 800,
        y: 100,
        w: 300,
        h: 200,
        ...base,
        shape: 'diamond',
        fill: '#0088ff',
      },
      {
        id: 'l',
        type: 'line',
        name: 'Arrow',
        x: 400,
        y: 200,
        w: 400,
        h: 0,
        ...base,
        stroke: { color: '#333333', width: 3 },
        line: { start: 'none', end: 'arrow', from: 'a', to: 'b' },
      },
      {
        id: 't',
        type: 'table',
        name: 'Grid',
        x: 100,
        y: 500,
        w: 600,
        h: 200,
        ...base,
        table: {
          rows: [
            ['K', 'V'],
            ['a', '1'],
          ],
          header: true,
        },
      },
      {
        id: 'c',
        type: 'chart',
        name: 'Trend',
        x: 900,
        y: 500,
        w: 800,
        h: 400,
        ...base,
        chart: {
          type: 'column',
          title: 'Trend',
          labels: ['Q1', 'Q2'],
          series: [{ name: 'Rev', values: [1, 2], color: '#336699' }],
        },
      },
      {
        id: 'i',
        type: 'image',
        name: 'Logo',
        alt: 'Company logo',
        x: 1500,
        y: 100,
        w: 200,
        h: 200,
        ...base,
        image: { item: UUID, crop: { l: 0.25, t: 0, r: 0, b: 0.5 }, mask: 'rounded' },
      },
      {
        id: 'x',
        type: 'text',
        name: 'Copy',
        x: 100,
        y: 900,
        w: 1000,
        h: 100,
        ...base,
        text: {
          paragraphs: [
            {
              runs: [
                { text: 'Go to ', size: 32 },
                { text: 'site', link: 'https://example.com/', italic: true },
              ],
              align: 'center',
            },
            { runs: [{ text: 'item' }], bullet: 'number' },
          ],
          autoHeight: false,
          valign: 'top',
        },
      },
    ]
    deck.slides.push(s2)
    return deck
  }

  test('round trips slides, objects, notes, transitions, sections and images', async () => {
    const original = sample()
    const out = await exportOffice(original, 'Launch')
    expect(out.filename).toBe('Launch.pptx')
    const zip = ZipReader.open(out.bytes)
    expect(zip.names()).toEqual(
      expect.arrayContaining([
        'ppt/presentation.xml',
        'ppt/slides/slide1.xml',
        'ppt/slides/slide2.xml',
        'ppt/notesSlides/notesSlide1.xml',
      ]),
    )
    const back = (await importOffice(out.filename, out.bytes)).file as SlidesFile
    expect(back.size).toEqual(original.size)
    expect(back.slides).toHaveLength(2)
    const [s1, s2] = back.slides
    expect(s1.notes).toBe('Welcome everyone')
    expect(s1.transition).toEqual({ type: 'fade', duration: 500 })
    expect(s1.section).toBe('Start')
    expect(s1.layout).toBe('layout-title')
    const title = s1.objects.find((o) => o.placeholder === 'title')!
    expect(title.text!.paragraphs[0].runs[0]).toMatchObject({ text: 'Launch', bold: true })
    expect(s2).toMatchObject({ skip: true, background: { color: '#202020' }, section: 'Details' })
    const objs = s2.objects
    const start = named(objs, 'Start'),
      end = named(objs, 'End')
    expect(start).toMatchObject({
      type: 'shape',
      shape: 'ellipse',
      x: 100,
      y: 100,
      w: 300,
      h: 200,
      fill: '#ff8800',
      stroke: { color: '#000000', width: 4 },
    })
    expect(end).toMatchObject({ shape: 'diamond', fill: '#0088ff' })
    expect(named(objs, 'Arrow')).toMatchObject({
      type: 'line',
      x: 400,
      w: 400,
      line: { end: 'arrow', from: start.id, to: end.id },
    })
    expect(named(objs, 'Grid').table).toMatchObject({
      rows: [
        ['K', 'V'],
        ['a', '1'],
      ],
      header: true,
    })
    expect(named(objs, 'Trend').chart).toMatchObject({
      type: 'column',
      title: 'Trend',
      labels: ['Q1', 'Q2'],
      series: [{ name: 'Rev', values: [1, 2], color: '#336699' }],
    })
    const img = objs.find((o) => o.type === 'image')!
    expect(img).toMatchObject({
      x: 1500,
      y: 100,
      w: 200,
      h: 200,
      alt: 'Company logo',
      image: { item: UUID, crop: { l: 0.25, t: 0, r: 0, b: 0.5 }, mask: 'rounded' },
    })
    const copy = named(objs, 'Copy').text!.paragraphs
    expect(copy[0]).toMatchObject({ align: 'center' })
    expect(copy[0].runs).toEqual([
      expect.objectContaining({ text: 'Go to ', size: 32 }),
      expect.objectContaining({ text: 'site', link: 'https://example.com/', italic: true }),
    ])
    expect(copy[1]).toMatchObject({ bullet: 'number' })
  })

  test('reports images, animations and live links honestly', async () => {
    const deck = sample()
    const s2 = deck.slides[1]
    s2.animations.push({
      id: 'an1',
      object: 'a',
      kind: 'entrance',
      effect: 'fade',
      trigger: 'click',
      delay: 0,
      duration: 500,
    })
    const chart = s2.objects.find((o) => o.type === 'chart')!
    chart.chart!.source = {
      item: UUID,
      tab: 't1',
      range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' },
      refreshed: new Date(0).toISOString(),
    }
    const { report } = await exportOffice(deck, 'x')
    expect(item(report, 'Images')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Animations')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Linked charts')).toMatchObject({ status: 'approximated', count: 1 })
    expect(item(report, 'Hidden slides')).toMatchObject({ count: 1 })
  })
})
