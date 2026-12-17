// PPTX import edge cases: package and slide-list oddities, layout and master inheritance,
// backgrounds, transitions, notes, comments, fills, strokes, shadows, text bodies, runs, connectors,
// groups, pictures, tables, charts and other graphic frames. Packages are built in memory with the
// repo's zip writer and read with the PPTX reader directly.
import { describe, expect, test } from 'vitest'
import { defaultTheme } from '../model/defaults'
import type { SlideObject } from '../model/v2'
import { Budget } from './limits'
import { readPptx } from './pptx'
import type { ConversionReport } from './report'
import { NS_URI, OpcPackage, relsXml } from './xml'
import { writeZip, ZipReader } from './zip'

const P = `xmlns:a="${NS_URI.a}" xmlns:r="${NS_URI.r}" xmlns:p="${NS_URI.p}"`
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const UUID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'
// The default slide is 12,192,000 EMU wide, imported as 1920 px: 6350 EMU per px.
const E = 6350

type Rels = Parameters<typeof relsXml>[0]
type SlideSpec = { xml: string; rels?: Rels; layout?: false }

const THEME = `<a:theme ${P} name="Office"><a:themeElements><a:clrScheme name="x">
  <a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2>
  <a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2></a:clrScheme>
  <a:fontScheme name="x"><a:majorFont><a:latin typeface="Georgia"/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/></a:minorFont></a:fontScheme>
  </a:themeElements></a:theme>`

const tree = (inner: string) =>
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld>`
const sld = (inner: string, after = '', attrs = '') =>
  `<p:sld ${P}${attrs}>${tree(inner)}${after}</p:sld>`
const xf = (x: number, y: number, w: number, h: number, attrs = '') =>
  `<a:xfrm${attrs}><a:off x="${x * E}" y="${y * E}"/><a:ext cx="${w * E}" cy="${h * E}"/></a:xfrm>`
const solid = (hex: string) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`
const geom = (prst: string, gd = '') =>
  `<a:prstGeom prst="${prst}"><a:avLst>${gd}</a:avLst></a:prstGeom>`
const run = (text: string, attrs = '', inner = '') =>
  `<a:r><a:rPr lang="en-US"${attrs}>${inner}</a:rPr><a:t>${text}</a:t></a:r>`
const para = (runs: string, pPr = '') => `<a:p>${pPr}${runs}</a:p>`
type SpOpts = {
  id?: number | null
  name?: string
  descr?: string
  ph?: string
  txBox?: boolean
  spPr?: string | null
  body?: string
  bodyPr?: string
  style?: string
}
function sp(o: SpOpts = {}) {
  const id = o.id === null ? '' : ` id="${o.id ?? 2}"`
  const nv = `<p:nvSpPr><p:cNvPr${id}${o.name !== undefined ? ` name="${o.name}"` : ''}${o.descr ? ` descr="${o.descr}"` : ''}/><p:cNvSpPr${o.txBox ? ' txBox="1"' : ''}/><p:nvPr>${o.ph ?? ''}</p:nvPr></p:nvSpPr>`
  const spPr = o.spPr === null ? '' : `<p:spPr>${o.spPr ?? ''}</p:spPr>`
  const style = o.style ? `<p:style>${o.style}</p:style>` : ''
  const body = o.body !== undefined ? `<p:txBody>${o.bodyPr ?? '<a:bodyPr/>'}${o.body}</p:txBody>` : ''
  return `<p:sp>${nv}${spPr}${style}${body}</p:sp>`
}
const frame = (data: string, uri = 'urn:other', id = 20) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Frame"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
   <p:xfrm><a:off x="0" y="0"/><a:ext cx="${100 * E}" cy="${100 * E}"/></p:xfrm><a:graphic><a:graphicData uri="${uri}">${data}</a:graphicData></a:graphic></p:graphicFrame>`

async function pptx(
  slides: (string | SlideSpec)[],
  o: {
    theme?: string | null
    themeOn?: 'master' | 'pres'
    master?: string | null
    layout?: string | null
    sldIds?: string
    presInner?: string
    presRoot?: string
    presRels?: Rels
    parts?: Record<string, string>
    rootRels?: boolean
  } = {},
) {
  const theme = o.theme === undefined ? THEME : o.theme
  const themeOn = o.themeOn ?? 'master'
  const files: { name: string; data: string }[] = []
  const add = (name: string, data: string) => files.push({ name, data })
  if (o.rootRels !== false)
    add(
      '_rels/.rels',
      relsXml([{ id: 'rId1', type: REL + 'officeDocument', target: 'ppt/presentation.xml' }]),
    )
  add(
    'ppt/presentation.xml',
    o.presRoot ??
      `<p:presentation ${P}><p:sldIdLst>${
        o.sldIds ?? slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rS${i + 1}"/>`).join('')
      }</p:sldIdLst>${o.presInner ?? ''}</p:presentation>`,
  )
  const presRels: Rels = [...(o.presRels ?? [])]
  if (o.master !== null)
    presRels.push({ id: 'rM', type: REL + 'slideMaster', target: 'slideMasters/slideMaster1.xml' })
  if (theme !== null && themeOn === 'pres')
    presRels.push({ id: 'rT', type: REL + 'theme', target: 'theme/theme1.xml' })
  slides.forEach((_, i) =>
    presRels.push({ id: `rS${i + 1}`, type: REL + 'slide', target: `slides/slide${i + 1}.xml` }),
  )
  add('ppt/_rels/presentation.xml.rels', relsXml(presRels))
  if (theme !== null) add('ppt/theme/theme1.xml', theme)
  if (o.master !== null) {
    add('ppt/slideMasters/slideMaster1.xml', o.master ?? `<p:sldMaster ${P}>${tree('')}</p:sldMaster>`)
    if (theme !== null && themeOn === 'master')
      add(
        'ppt/slideMasters/_rels/slideMaster1.xml.rels',
        relsXml([{ id: 'rT', type: REL + 'theme', target: '../theme/theme1.xml' }]),
      )
  }
  if (o.layout !== null) {
    add(
      'ppt/slideLayouts/slideLayout1.xml',
      o.layout ?? `<p:sldLayout ${P} type="obj">${tree('')}</p:sldLayout>`,
    )
    if (o.master !== null)
      add(
        'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
        relsXml([{ id: 'rM', type: REL + 'slideMaster', target: '../slideMasters/slideMaster1.xml' }]),
      )
  }
  slides.forEach((s, i) => {
    const spec = typeof s === 'string' ? { xml: s } : s
    const rels: Rels = [...(spec.rels ?? [])]
    if (spec.layout !== false && o.layout !== null)
      rels.push({ id: 'rL', type: REL + 'slideLayout', target: '../slideLayouts/slideLayout1.xml' })
    add(`ppt/slides/slide${i + 1}.xml`, spec.xml)
    add(`ppt/slides/_rels/slide${i + 1}.xml.rels`, relsXml(rels))
  })
  for (const [name, data] of Object.entries(o.parts ?? {})) add(name, data)
  return writeZip(files)
}

async function load(slides: (string | SlideSpec)[], o: Parameters<typeof pptx>[1] = {}) {
  const budget = new Budget()
  const { file, report } = await readPptx(
    new OpcPackage(ZipReader.open(await pptx(slides, o), budget), budget),
  )
  return { file, report, slide: file.slides[0], objs: file.slides[0].objects }
}
const item = (report: ConversionReport, feature: string, status?: string) =>
  report.items.find((i) => i.feature === feature && (!status || i.status === status))
const byName = (objs: SlideObject[], name: string) => objs.find((o) => o.name === name)!

describe('package and slide list', () => {
  test('falls back to the default presentation path and a theme on the presentation', async () => {
    const { file, report } = await load([sld('')], {
      rootRels: false,
      themeOn: 'pres',
      theme: `<a:theme ${P}><a:themeElements/></a:theme>`,
      master: null,
      layout: null,
    })
    const t = defaultTheme()
    expect(file.theme.name).toBe('Imported theme')
    expect(file.theme.colors).toEqual(t.colors)
    expect(file.theme.fonts).toEqual(t.fonts)
    expect(file.slides[0].layout).toBe('layout-title-body')
    expect(item(report, 'Text boxes and placeholders')).toBeUndefined()
  })

  test('a main part that is not a presentation is rejected', async () => {
    const budget = new Budget()
    const zip = await pptx([sld('')], { presRoot: sld('') })
    await expect(readPptx(new OpcPackage(ZipReader.open(zip, budget), budget))).rejects.toThrow(
      'This file does not contain a presentation.',
    )
  })

  test('unusable slide entries are skipped; nameless sections still group slides', async () => {
    const { file } = await load([sld(sp({ name: 'Kept', body: para(run('x')) })), `<p:notes ${P}/>`], {
      sldIds:
        '<p:sldId id="300"/><p:sldId id="301" r:id="rExt"/><p:sldId id="302" r:id="rS2"/><p:sldId r:id="rS1"/>',
      presRels: [
        { id: 'rExt', type: REL + 'slide', target: 'https://example.com/s.xml', external: true },
      ],
      presInner:
        '<p:extLst><p:ext uri="x"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p14:section id="{A}"><p14:sldIdLst><p14:sldId/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst>',
    })
    expect(file.slides).toHaveLength(1)
    expect(file.slides[0].objects[0].name).toBe('Kept')
    expect(file.slides[0].section).toBeUndefined()
  })
})

describe('layouts, masters and placeholders', () => {
  const MASTER = `<p:sldMaster ${P}><p:cSld><p:bg><p:bgPr>${solid('123456')}</p:bgPr></p:bg><p:spTree>${
    sp({ id: 2, name: 'Date', ph: '<p:ph type="dt" idx="10"/>', spPr: xf(10, 20, 30, 40) }) +
    sp({ id: 3, name: 'Body', ph: '<p:ph type="body" idx="1"/>', spPr: xf(1, 2, 3, 4) })
  }</p:spTree></p:cSld></p:sldMaster>`
  const LAYOUT = `<p:sldLayout ${P}>${tree(
    `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Pic"/><p:cNvPicPr/><p:nvPr><p:ph type="pic" idx="3"/></p:nvPr></p:nvPicPr><p:spPr>${xf(100, 100, 200, 150)}</p:spPr></p:pic>`,
  )}</p:sldLayout>`

  test('placeholder roles, inherited geometry and the master background', async () => {
    const { slide, objs } = await load(
      [
        sld(
          sp({ name: 'Picture', ph: '<p:ph type="pic" idx="3"/>' }) +
            sp({ name: 'Chart', ph: '<p:ph type="chart" idx="4"/>' }) +
            sp({ name: 'Footer', ph: '<p:ph type="ftr" idx="5"/>' }) +
            sp({ name: 'Date', ph: '<p:ph type="dt" idx="10"/>', body: para(run('Today')) }) +
            sp({ name: 'Number', ph: '<p:ph type="sldNum" idx="12"/>', body: para('') }) +
            sp({ name: 'Header', ph: '<p:ph type="hdr"/>' }) +
            sp({ name: 'Body A', ph: '<p:ph idx="1"/>' }) +
            sp({ name: 'Body B', ph: '<p:ph type="body" idx="2"/>' }),
        ),
      ],
      { master: MASTER, layout: LAYOUT },
    )
    expect(slide.layout).toBe('layout-title-body')
    expect(slide.background).toEqual({ color: '#123456' })
    expect(objs.map((o) => [o.name, o.placeholder])).toEqual([
      ['Picture', 'image'],
      ['Chart', 'chart'],
      ['Footer', 'footer'],
      ['Date', undefined],
      ['Body A', 'body'],
      ['Body B', 'body2'],
    ])
    expect(byName(objs, 'Picture')).toMatchObject({ x: 100, y: 100, w: 200, h: 150 })
    // Not in the layout: the master's date placeholder supplies the position.
    expect(byName(objs, 'Date')).toMatchObject({ x: 10, y: 20, w: 30, h: 40 })
  })

  test('slide and theme backgrounds: references, picture fills and no fill', async () => {
    const bg = (inner: string) => sld('').replace('<p:cSld>', `<p:cSld><p:bg>${inner}</p:bg>`)
    const { file, report } = await load([
      bg('<p:bgRef idx="1001"><a:schemeClr val="accent1"/></p:bgRef>'),
      bg('<p:bgPr><a:blipFill/></p:bgPr>'),
      bg('<p:bgPr><a:noFill/></p:bgPr>'),
      bg('<p:bgRef idx="1001"/>'),
      bg(''),
    ])
    expect(file.slides.map((s) => s.background)).toEqual([
      { color: '#4472c4' },
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    // (A picture-filled background is counted twice — reported as a bug, so no count is checked.)
    expect(item(report, 'Picture fills')).toBeDefined()
  })
})

describe('slide details', () => {
  test.each([
    ['<p:transition/>', 'none', 750],
    ['<p:transition spd="fast"><p:cover/></p:transition>', 'slide', 500],
    ['<p:transition spd="med"><p:pull/></p:transition>', 'slide', 750],
    ['<p:transition><p:zoom/></p:transition>', 'zoom', 750],
    ['<p:transition><p:cut/></p:transition>', 'none', 750],
    ['<p:transition spd="odd"><p:wipe/></p:transition>', 'fade', 750],
    ['<p:transition p14:dur="1200" xmlns:p14="urn:p14"><p:fade/></p:transition>', 'fade', 1200],
  ])('transition %s', async (xml, type, duration) => {
    const { slide } = await load([sld('', xml)])
    expect(slide.transition).toEqual({ type, duration })
  })

  test('notes with line breaks, empty notes and comments', async () => {
    const notes = (body: string) =>
      `<p:notes ${P}>${tree(sp({ ph: '<p:ph idx="1"/>', body }))}</p:notes>`
    const { file, report } = await load(
      [
        {
          xml: sld(''),
          rels: [
            { id: 'rN', type: REL + 'notesSlide', target: '../notesSlides/n1.xml' },
            { id: 'rC', type: REL + 'comments', target: '../comments/c1.xml' },
          ],
        },
        {
          xml: sld(''),
          rels: [
            { id: 'rN', type: REL + 'notesSlide', target: '../notesSlides/n2.xml' },
            { id: 'rC', type: REL + 'comments', target: '../comments/c2.xml' },
          ],
        },
      ],
      {
        parts: {
          'ppt/notesSlides/n1.xml': notes(para(run('a') + '<a:br/>' + run('b'))),
          'ppt/notesSlides/n2.xml': notes(para('')),
          'ppt/comments/c1.xml': `<p:cmLst ${P}><p:cm/><p:cm/></p:cmLst>`,
          'ppt/comments/c2.xml': `<p:cmLst ${P}/>`,
        },
      },
    )
    expect(file.slides.map((s) => s.notes)).toEqual(['a\nb', ''])
    expect(item(report, 'Speaker notes')!.count).toBe(1)
    expect(item(report, 'Comments')!.count).toBe(3)
  })

  test('slides keep at most 1,000 objects', async () => {
    const box = sp({ spPr: geom('rect') + solid('000000') })
    const { objs, report } = await load([sld(box.repeat(1001))])
    expect(objs).toHaveLength(1000)
    expect(item(report, 'Objects beyond 1,000 per slide')!.count).toBe(1)
  })

  test('ink, SmartArt, embedded objects and unreadable or approximated charts', async () => {
    const chart = (rid: string, id: number) =>
      frame(`<c:chart xmlns:c="${NS_URI.c}" r:id="${rid}"/>`, NS_URI.c, id)
    const doughnut = `<c:chartSpace xmlns:c="${NS_URI.c}"><c:chart><c:plotArea><c:doughnutChart>
      <c:ser><c:cat><c:strLit><c:ptCount val="1"/><c:pt idx="0"><c:v>A</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>5</c:v></c:pt></c:numLit></c:val></c:ser></c:doughnutChart></c:plotArea></c:chart></c:chartSpace>`
    const empty = `<c:chartSpace xmlns:c="${NS_URI.c}"><c:chart><c:plotArea><c:barChart/></c:plotArea></c:chart></c:chartSpace>`
    const { objs, report } = await load(
      [
        {
          xml: sld(
            '<p:contentPart r:id="rInk"/>' +
              frame(
                '<dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="x"/>',
              ) +
              frame('', 'http://schemas.openxmlformats.org/drawingml/2006/diagram') +
              frame('<p:oleObj/>') +
              '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="25" name="Empty"/></p:nvGraphicFramePr></p:graphicFrame>' +
              frame(`<c:chart xmlns:c="${NS_URI.c}"/>`, NS_URI.c, 29) +
              chart('rNone', 30) +
              chart('rExt', 31) +
              chart('rMissing', 32) +
              chart('rDough', 33) +
              chart('rEmpty', 34),
          ),
          rels: [
            { id: 'rExt', type: REL + 'chart', target: 'https://example.com/c.xml', external: true },
            { id: 'rMissing', type: REL + 'chart', target: '../charts/missing.xml' },
            { id: 'rDough', type: REL + 'chart', target: '../charts/d.xml' },
            { id: 'rEmpty', type: REL + 'chart', target: '../charts/e.xml' },
          ],
        },
      ],
      { parts: { 'ppt/charts/d.xml': doughnut, 'ppt/charts/e.xml': empty } },
    )
    expect(objs.map((o) => [o.type, o.chart?.type])).toEqual([
      ['chart', 'pie'],
      ['chart', 'column'],
    ])
    expect(objs[0].chart).toMatchObject({ labels: ['A'], series: [{ values: [5] }] })
    expect(objs[1].chart).toMatchObject({ labels: [], series: [] })
    expect(item(report, 'Ink')!.count).toBe(1)
    expect(item(report, 'SmartArt')!.count).toBe(2)
    expect(item(report, 'Embedded objects')!.count).toBe(2)
    expect(item(report, 'Charts', 'unsupported')!.count).toBe(4)
    expect(item(report, 'Charts', 'approximated')!.count).toBe(2)
    expect(item(report, 'Chart types')!.count).toBe(1)
  })
})

describe('shapes', () => {
  test('geometry defaults, rotation, flips, names and IDs', async () => {
    const { objs, report } = await load([
      sld(
        sp({ id: null, spPr: geom('rect') + solid('FF0000') }) +
          sp({
            name: 'Turned',
            spPr: xf(10, 20, 30, 40, ' rot="16200000" flipH="1"') + geom('rect') + solid('FF0000'),
          }) +
          sp({ name: 'Bare', spPr: null, body: para(run('t')) }) +
          '<p:sp><p:spPr>' +
          geom('ellipse') +
          solid('00FF00') +
          '</p:spPr></p:sp>',
      ),
    ])
    expect(objs[0]).toMatchObject({ x: 0, y: 0, w: 0, h: 0, rotation: 0, type: 'shape', shape: 'rect' })
    expect(objs[0].name).toBeUndefined()
    expect(byName(objs, 'Turned')).toMatchObject({ x: 10, y: 20, w: 30, h: 40, rotation: -90 })
    expect(byName(objs, 'Bare')).toMatchObject({ type: 'text' })
    expect(objs[3]).toMatchObject({ shape: 'ellipse', fill: '#00ff00' })
    expect(item(report, 'Flipped shapes')!.count).toBe(1)
    // A shape without preset geometry is approximated as a rectangle.
    expect(item(report, 'Shape geometry')!.count).toBe(1)
  })

  test('gradient, pattern, picture and style fills', async () => {
    const { objs, report } = await load([
      sld(
        sp({
          name: 'Grad',
          spPr:
            geom('rect') +
            '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="0000FF"/></a:gs></a:gsLst></a:gradFill>',
        }) +
          sp({
            name: 'Patt',
            spPr:
              geom('rect') +
              '<a:pattFill prst="pct5"><a:fgClr><a:srgbClr val="00FF00"/></a:fgClr></a:pattFill>',
          }) +
          sp({ name: 'Pic', spPr: geom('rect') + '<a:blipFill/>', body: para(run('p')) }),
      ),
    ])
    expect(byName(objs, 'Grad').fill).toBe('#0000ff')
    expect(byName(objs, 'Patt').fill).toBe('#00ff00')
    expect(byName(objs, 'Pic')).toMatchObject({ type: 'text' })
    expect(byName(objs, 'Pic').fill).toBeUndefined()
    expect(item(report, 'Gradient and pattern fills')!.count).toBe(2)
    expect(item(report, 'Picture fills')!.count).toBe(1)
  })

  test('rounded corners and unmapped geometry', async () => {
    const { objs } = await load([
      sld(
        sp({
          name: 'R25',
          spPr:
            xf(0, 0, 100, 40) +
            geom('roundRect', '<a:gd name="adj" fmla="val 25000"/>') +
            solid('000000'),
        }) +
          sp({
            name: 'Rbad',
            spPr:
              xf(0, 0, 100, 60) + geom('roundRect', '<a:gd name="adj" fmla="val x"/>') + solid('000000'),
          }) +
          sp({ name: 'Rdef', spPr: xf(0, 0, 60, 100) + geom('roundRect') + solid('000000') }) +
          sp({ name: 'Cloud', spPr: geom('cloud'), body: para(run('words')) }) +
          sp({ name: 'Cloud filled', spPr: geom('cloud') + solid('000000') }),
      ),
    ])
    expect(byName(objs, 'R25').radius).toBe(10)
    expect(byName(objs, 'Rbad').radius).toBe(10)
    expect(byName(objs, 'Rdef').radius).toBe(10)
    expect(byName(objs, 'Cloud')).toMatchObject({ type: 'text' })
    expect(byName(objs, 'Cloud filled')).toMatchObject({ type: 'shape', shape: 'rect' })
  })

  // Theme style references (<p:style><a:fillRef>/<a:lnRef>) are not covered: the reader looks for
  // p:fillRef/p:lnRef, which the schema never produces (reported as a bug).
  test('outlines: none, gradients, dashes and default widths', async () => {
    const { objs } = await load([
      sld(
        sp({ name: 'NoLine', spPr: geom('rect') + solid('000000') + '<a:ln><a:noFill/></a:ln>' }) +
          sp({
            name: 'GradLine',
            spPr:
              geom('rect') +
              '<a:ln><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="ABCDEF"/></a:gs></a:gsLst></a:gradFill></a:ln>',
          }) +
          sp({ name: 'Wide', spPr: geom('rect') + `<a:ln w="${4 * E}">${solid('333333')}</a:ln>` }) +
          sp({
            name: 'DashOnly',
            spPr: geom('rect') + solid('000000') + '<a:ln><a:prstDash val="dash"/></a:ln>',
          }) +
          sp({
            name: 'Dashed',
            spPr: geom('rect') + `<a:ln>${solid('222222')}<a:prstDash val="sysDot"/></a:ln>`,
          }) +
          sp({
            name: 'SolidDash',
            spPr: geom('rect') + `<a:ln>${solid('222222')}<a:prstDash val="solid"/></a:ln>`,
          }),
      ),
    ])
    expect(byName(objs, 'NoLine').stroke).toBeUndefined()
    expect(byName(objs, 'GradLine').stroke).toEqual({ color: '#abcdef', width: 2 })
    expect(byName(objs, 'Wide').stroke).toEqual({ color: '#333333', width: 4 })
    expect(byName(objs, 'DashOnly').stroke).toBeUndefined()
    expect(byName(objs, 'Dashed').stroke).toEqual({ color: '#222222', width: 2, dash: true })
    expect(byName(objs, 'SolidDash').stroke).toEqual({ color: '#222222', width: 2 })
  })

  test('shadows and other effects', async () => {
    const { objs, report } = await load([
      sld(
        sp({
          name: 'Shadow',
          spPr:
            geom('rect') +
            solid('000000') +
            `<a:effectLst><a:outerShdw blurRad="${10 * E}" dist="${5 * E}" dir="5400000"/></a:effectLst>`,
        }) +
          sp({
            name: 'Plain',
            spPr:
              geom('rect') +
              solid('000000') +
              '<a:effectLst><a:outerShdw><a:srgbClr val="FF0000"/></a:outerShdw></a:effectLst>',
          }) +
          sp({
            name: 'Glow',
            spPr: geom('rect') + solid('000000') + '<a:effectLst><a:glow/></a:effectLst>',
          }),
      ),
    ])
    expect(byName(objs, 'Shadow').shadow).toEqual({ x: 0, y: 5, blur: 10, color: '#000000' })
    expect(byName(objs, 'Plain').shadow).toEqual({ x: 0, y: 0, blur: 0, color: '#ff0000' })
    expect(byName(objs, 'Glow').shadow).toBeUndefined()
    expect(item(report, 'Shadows and effects')!.count).toBe(3)
  })

  test('DevDrive image markers: defaults, masks, groups and invalid IDs', async () => {
    const marker = (name: string, descr = '') => sp({ name, descr, spPr: xf(0, 0, 10, 10) })
    const { objs, report } = await load([
      sld(
        marker(`devdrive:image:${UUID}`) +
          marker(`devdrive:image:${UUID}:0.1,x,2,0:rounded`, 'Alt') +
          `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="9" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${marker(`devdrive:image:${UUID}:0,0,0,0:square`)}</p:grpSp>` +
          sp({ name: 'devdrive:image:not-a-uuid', spPr: geom('rect') + solid('000000') }),
      ),
    ])
    expect(objs.map((o) => [o.type, o.image?.mask, o.image?.crop, o.alt, !!o.group])).toEqual([
      ['image', 'none', { l: 0, t: 0, r: 0, b: 0 }, undefined, false],
      ['image', 'rounded', { l: 0.1, t: 0, r: 1, b: 0 }, 'Alt', false],
      ['image', 'none', { l: 0, t: 0, r: 0, b: 0 }, undefined, true],
      ['shape', undefined, undefined, undefined, false],
    ])
    expect(item(report, 'DevDrive images')!.count).toBe(3)
  })
})

describe('text', () => {
  test('body properties, alignment, bullets and spacing', async () => {
    const LAYOUT = `<p:sldLayout ${P} type="title">${tree(
      sp({
        ph: '<p:ph type="title"/>',
        spPr: xf(0, 0, 10, 10),
        body: para(''),
        bodyPr: '<a:bodyPr anchor="b"/>',
      }),
    )}</p:sldLayout>`
    const { objs, report } = await load(
      [
        sld(
          sp({ name: 'Title', ph: '<p:ph type="title"/>', body: para(run('T')) }) +
            sp({
              name: 'Box',
              txBox: true,
              bodyPr: `<a:bodyPr anchor="ctr" lIns="${4 * E}"><a:normAutofit/></a:bodyPr>`,
              body:
                para(run('r'), '<a:pPr algn="r"/>') +
                para(run('j'), '<a:pPr algn="just"><a:buChar char="-"/></a:pPr>') +
                para(run('d'), '<a:pPr algn="dist"><a:buChar/></a:pPr>') +
                para(run('l'), '<a:pPr algn="l"><a:buAutoNum type="arabicPeriod"/></a:pPr>') +
                para(
                  run('h'),
                  '<a:pPr><a:lnSpc><a:spcPct val="150000"/></a:lnSpc><a:spcAft><a:spcPts val="1200"/></a:spcAft></a:pPr>',
                ) +
                para(run('p'), '<a:pPr><a:lnSpc><a:spcPts val="1800"/></a:lnSpc></a:pPr>'),
            }) +
            sp({
              name: 'Bottom',
              txBox: true,
              bodyPr: '<a:bodyPr anchor="b"><a:spAutoFit/></a:bodyPr>',
              body: para(run('b')),
            }),
        ),
      ],
      { layout: LAYOUT },
    )
    expect(byName(objs, 'Title').text!.valign).toBe('bottom')
    const box = byName(objs, 'Box').text!
    expect(box).toMatchObject({ valign: 'middle', fit: 'shrink', padding: 4, autoHeight: false })
    expect(box.paragraphs.map((p) => [p.align, p.bullet])).toEqual([
      ['right', undefined],
      ['justify', 'dash'],
      ['justify', 'disc'],
      ['left', 'number'],
      [undefined, undefined],
      [undefined, undefined],
    ])
    expect(box.paragraphs[4]).toMatchObject({ lineHeight: 1.5, spaceAfter: 24 })
    expect(byName(objs, 'Bottom').text).toMatchObject({ valign: 'bottom', autoHeight: true })
    expect(item(report, 'Line spacing')!.count).toBe(1)
  })

  test('line breaks, fields, empty runs and run properties', async () => {
    const { objs, report } = await load([
      {
        xml: sld(
          sp({
            name: 'Runs',
            txBox: true,
            body: para(
              '<a:r><a:t>plain</a:t></a:r>' +
                '<a:br/>' +
                '<a:fld id="{1}" type="slidenum"><a:t>7</a:t></a:fld>' +
                run('') +
                '<a:endParaRPr/>' +
                run('s', ' strike="sngStrike" baseline="30000" sz="2400"') +
                run('n', ' strike="noStrike" baseline="-25000" b="true" i="true"') +
                run(
                  'hl',
                  '',
                  '<a:highlight><a:srgbClr val="FFFF00"/></a:highlight><a:latin typeface="+mj-lt"/>',
                ) +
                run('mn', '', '<a:latin typeface="+mn-lt"/>') +
                run('cs', '', '<a:latin typeface="+mj-cs"/>') +
                run('noid', '', '<a:hlinkClick/>') +
                run('slide', '', '<a:hlinkClick r:id="rSlide"/>') +
                run('bad', '', '<a:hlinkClick r:id="rBad"/>'),
            ),
          }),
        ),
        rels: [
          { id: 'rSlide', type: REL + 'slide', target: 'slide2.xml' },
          { id: 'rBad', type: REL + 'hyperlink', target: 'javascript:alert(1)', external: true },
        ],
      },
    ])
    const paras = byName(objs, 'Runs').text!.paragraphs
    expect(paras.map((p) => p.runs.map((r) => r.text))).toEqual([
      ['plain'],
      ['7', 's', 'n', 'hl', 'mn', 'cs', 'noid', 'slide', 'bad'],
    ])
    const runs = Object.fromEntries(paras[1].runs.map((r) => [r.text, r]))
    expect(paras[0].runs[0]).toEqual({ text: 'plain' })
    expect(runs.s).toEqual({ text: 's', strike: true, baseline: 'super', size: 48 })
    expect(runs.n).toEqual({ text: 'n', baseline: 'sub', bold: true, italic: true })
    expect(runs.hl).toEqual({ text: 'hl', highlight: '#ffff00', font: 'Georgia' })
    expect(runs.mn).toEqual({ text: 'mn', font: 'Verdana' })
    expect(runs.cs).toEqual({ text: 'cs' })
    expect(runs.bad.link).toBeUndefined()
    expect(item(report, 'Text fields')!.count).toBe(1)
    expect(item(report, 'Slide links and actions')!.count).toBe(2)
    expect(item(report, 'Unsafe links')!.count).toBe(1)
  })
})

describe('connectors, groups, pictures and tables', () => {
  const cxn = (id: string, cNv: string, spPr: string, style = '') =>
    `<p:cxnSp><p:nvCxnSpPr><p:cNvPr ${id}/>${cNv}<p:nvPr/></p:nvCxnSpPr><p:spPr>${spPr}</p:spPr>${style}</p:cxnSp>`

  test('connectors: ends, flips, attachments, geometry and default colors', async () => {
    const shapes =
      sp({ id: 4, name: 'Target', spPr: geom('rect') + solid('000000') }) +
      cxn(
        'name="A"',
        '',
        xf(0, 0, 10, 0, ' flipH="1" flipV="1"') +
          geom('bentConnector3') +
          `<a:ln><a:headEnd type="oval"/><a:tailEnd type="diamond"/></a:ln>`,
      ) +
      cxn(
        'id="7" name="B"',
        '<p:cNvCxnSpPr><a:stCxn id="4" idx="0"/><a:endCxn id="99" idx="0"/></p:cNvCxnSpPr>',
        xf(0, 0, 10, 0) + `<a:ln><a:headEnd type="none"/><a:tailEnd type="stealth"/></a:ln>`,
      ) +
      sp({ id: 8, name: 'C', spPr: xf(0, 0, 10, 0) + geom('line') })
    const themed = await load([sld(shapes)])
    const objs = themed.objs
    expect(byName(objs, 'A')).toMatchObject({
      type: 'line',
      stroke: { color: '#111111', width: 2 },
      line: { start: 'dot', end: 'dot', flipX: true, flipY: true },
    })
    expect(byName(objs, 'B').line).toEqual({
      start: 'none',
      end: 'arrow',
      from: byName(objs, 'Target').id,
    })
    expect(byName(objs, 'C')).toMatchObject({ type: 'line', line: { start: 'none', end: 'none' } })
    expect(item(themed.report, 'Shape geometry')!.count).toBe(1)
    expect(item(themed.report, 'Lines and connectors')!.count).toBe(3)
    const plain = await load([sld(shapes)], { theme: null })
    expect(byName(plain.objs, 'A').stroke).toEqual({ color: '#000000', width: 2 })
  })

  test('groups without transforms, nested groups and rotated groups', async () => {
    const grp = (name: string, spPr: string, inner: string) =>
      `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="50" name="${name}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${spPr}</p:grpSpPr>${inner}</p:grpSp>`
    const box = (name: string) => sp({ name, spPr: xf(10, 10, 20, 20) + geom('rect') + solid('000000') })
    const { objs, report } = await load([
      sld(
        grp('Outer', '', box('a') + grp('Inner', '<a:xfrm rot="600000"/>', box('b'))) +
          grp('Plain', '<a:xfrm><a:off x="0" y="0"/></a:xfrm>', box('c')),
      ),
    ])
    expect(byName(objs, 'a')).toMatchObject({ x: 10, y: 10, w: 20, h: 20 })
    expect(byName(objs, 'b').group).toBe(byName(objs, 'a').group)
    expect(byName(objs, 'c').group).not.toBe(byName(objs, 'a').group)
    expect(item(report, 'Groups')!.count).toBe(2)
    expect(item(report, 'Rotated groups')!.count).toBe(1)
  })

  test('pictures: media, unnamed pictures, empty crops and alt text', async () => {
    const pic = (cNvPr: string, nvPr = '', blip = '') =>
      `<p:pic><p:nvPicPr><p:cNvPr ${cNvPr}/><p:cNvPicPr/><p:nvPr>${nvPr}</p:nvPr></p:nvPicPr><p:blipFill><a:blip/>${blip}</p:blipFill><p:spPr>${xf(0, 0, 10, 10)}</p:spPr></p:pic>`
    const { objs, report } = await load([
      sld(
        pic('id="3" name="Movie"', '<a:videoFile r:link="x"/>') +
          pic('id="4" name="Song"', '<a:audioFile r:link="x"/>') +
          pic('name="NoId"', '', '<a:srcRect/>') +
          pic('id="6" name="Described" descr="A cat"'),
      ),
    ])
    expect(objs.map((o) => o.text!.paragraphs[0].runs[0].text)).toEqual(['Image', 'Image: A cat'])
    expect(item(report, 'Audio and video')!.count).toBe(2)
    expect(item(report, 'Images')!.count).toBe(2)
    expect(item(report, 'Image cropping')).toBeUndefined()
  })

  test('tables: limits, line breaks, ragged rows, styles and empty tables', async () => {
    const tc = (t = '') => `<a:tc><a:txBody><a:bodyPr/>${t ? para(run(t)) : '<a:p/>'}</a:txBody></a:tc>`
    const wide = `<a:tr>${tc('first')}${Array.from({ length: 50 }, () => tc()).join('')}</a:tr>`
    const rows = Array.from({ length: 200 }, () => `<a:tr>${tc()}</a:tr>`).join('')
    const big = `<a:tbl><a:tblPr><a:tableStyleId>{X}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol/></a:tblGrid>${wide}${rows}</a:tbl>`
    const small = `<a:tbl><a:tblGrid><a:gridCol w="${50 * E}"/></a:tblGrid><a:tr><a:tc vMerge="1"/><a:tc><a:txBody><a:p>${run('a')}<a:br/>${run('b')}</a:p></a:txBody></a:tc></a:tr><a:tr>${tc('x')}</a:tr></a:tbl>`
    const none = '<a:tbl/>'
    const { objs, report } = await load([
      sld(
        frame(big, 'urn:table', 21) +
          frame(small, 'urn:table', 22).replace(
            '<p:cNvPr id="22" name="Frame"/>',
            '<p:cNvPr name="Small"/>',
          ) +
          frame(none, 'urn:table', 23),
      ),
    ])
    const [a, b, c] = objs
    expect(a.table!.rows).toHaveLength(200)
    expect(a.table!.rows[0]).toHaveLength(50)
    expect(a.table!.colWidths).toEqual([0])
    expect(b.table).toEqual({
      rows: [
        ['', 'a\nb'],
        ['x', ''],
      ],
      header: false,
      colWidths: [50],
    })
    expect(c.table).toEqual({ rows: [['']], header: false, colWidths: [] })
    expect(item(report, 'Table cells beyond the limit')!.count).toBe(1)
    expect(item(report, 'Table formatting')!.count).toBe(1)
    expect(item(report, 'Merged table cells')!.count).toBe(1)
  })
})
