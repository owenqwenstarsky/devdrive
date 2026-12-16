import { describe, expect, test } from 'vitest'
import { blankSheet } from '../model/defaults'
import type { SheetFile, SheetTab } from '../model/v2'
import { exportOffice, importOffice } from './office'
import type { ConversionReport } from './report'
import {
  a1,
  formatCode,
  numberFormatFrom,
  parseA1,
  parseRangeRef,
  shiftFormula,
  textInput,
} from './xlsx'
import { NS_URI, relsXml } from './xml'
import { writeZip, ZipReader } from './zip'

const X = `xmlns="${NS_URI.x}" xmlns:r="${NS_URI.r}"`
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const WB_CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'

type Part = string | Uint8Array
/** Synthetic XLSX: workbook XML, sheets (name, xml, rels, state) and extra parts. */
async function xlsx(opts: {
  sheets: { name: string; xml: string; rels?: Parameters<typeof relsXml>[0]; state?: string }[]
  names?: string
  styles?: string
  strings?: string[]
  parts?: Record<string, Part>
  workbookRels?: Parameters<typeof relsXml>[0]
}) {
  const wbRels: Parameters<typeof relsXml>[0] = [...(opts.workbookRels ?? [])]
  const files: { name: string; data: Part }[] = []
  opts.sheets.forEach((s, i) => {
    wbRels.push({ id: 'rS' + i, type: REL + 'worksheet', target: `worksheets/sheet${i + 1}.xml` })
    files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: `<worksheet ${X}>${s.xml}</worksheet>` })
    if (s.rels) files.push({ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, data: relsXml(s.rels) })
  })
  if (opts.styles) {
    wbRels.push({ id: 'rStyles', type: REL + 'styles', target: 'styles.xml' })
    files.push({ name: 'xl/styles.xml', data: `<styleSheet ${X}>${opts.styles}</styleSheet>` })
  }
  if (opts.strings) {
    wbRels.push({ id: 'rSST', type: REL + 'sharedStrings', target: 'sharedStrings.xml' })
    files.push({
      name: 'xl/sharedStrings.xml',
      data: `<sst ${X}>${opts.strings.map((s) => (s.startsWith('<') ? `<si>${s}</si>` : `<si><t xml:space="preserve">${s}</t></si>`)).join('')}</sst>`,
    })
  }
  const sheets = opts.sheets
    .map(
      (s, i) =>
        `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rS${i}"${s.state ? ` state="${s.state}"` : ''}/>`,
    )
    .join('')
  return writeZip([
    {
      name: '[Content_Types].xml',
      data: `<Types xmlns="${NS_URI.types}"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${WB_CT}"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: relsXml([{ id: 'rId1', type: REL + 'officeDocument', target: 'xl/workbook.xml' }]),
    },
    {
      name: 'xl/workbook.xml',
      data: `<workbook ${X}><sheets>${sheets}</sheets>${opts.names ?? ''}</workbook>`,
    },
    { name: 'xl/_rels/workbook.xml.rels', data: relsXml(wbRels) },
    ...files,
    ...Object.entries(opts.parts ?? {}).map(([name, data]) => ({ name, data })),
  ])
}

const STYLES = `
  <numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts>
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><i/><sz val="14"/><color rgb="FFFF0000"/><name val="Arial"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills>
  <borders count="1"><border/></borders>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"><alignment horizontal="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>
    <xf numFmtId="14" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>
  </cellXfs>`

const DXF = `<dxfs count="1"><dxf><font><b/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs>`

const SHEET1 = `
  <sheetPr><tabColor rgb="FF00B050"/></sheetPr>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" xSplit="1" topLeftCell="B2" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <cols><col min="1" max="1" width="20" customWidth="1"/><col min="3" max="3" width="9" hidden="1"/></cols>
  <sheetData>
    <row r="1" ht="30" customHeight="1">
      <c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Inline</t></is></c><c r="C1" t="s"><v>1</v></c>
    </row>
    <row r="2"><c r="A2"><v>1.5</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="e"><v>#N/A</v></c><c r="D2" s="2"><v>1234.5</v></c><c r="E2" s="3"><v>45000</v></c></row>
    <row r="3"><c r="A3"><f>A2*2</f><v>3</v></c><c r="B3"><f t="shared" ref="B3:B5" si="0">A3+1</f><v>4</v></c><c r="F3" t="s"><v>2</v></c></row>
    <row r="4" hidden="1"><c r="A4"><v>2</v></c><c r="B4"><f t="shared" si="0"/><v>3</v></c></row>
    <row r="5"><c r="A5"><v>3</v></c><c r="B5"><f t="shared" si="0"/><v>4</v></c></row>
    <row r="6"><c r="A6" t="str"><f>[1]Other!A1</f><v>ext</v></c><c r="B6" t="s"><v>3</v></c></row>
    <row r="50000"><c r="Z50000"><v>42</v></c></row>
    <row r="300000"><c r="A300000"><v>1</v></c></row>
  </sheetData>
  <sheetProtection sheet="1"/>
  <autoFilter ref="A1:B5"/>
  <mergeCells count="1"><mergeCell ref="D1:E1"/></mergeCells>
  <conditionalFormatting sqref="A2:A5"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>2</formula></cfRule></conditionalFormatting>
  <conditionalFormatting sqref="B2:B5"><cfRule type="dataBar" priority="2"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting>
  <dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="G2:G10"><formula1>"Yes,No"</formula1></dataValidation></dataValidations>
  <hyperlinks><hyperlink ref="F3" r:id="rLink"/><hyperlink ref="B6" r:id="rBad"/></hyperlinks>
  <pageSetup orientation="landscape" paperSize="9"/>
  <drawing r:id="rDraw"/>
  <legacyDrawing r:id="rVml"/>`

const CHART = `<c:chartSpace xmlns:c="${NS_URI.c}" xmlns:a="${NS_URI.a}"><c:chart>
  <c:title><c:tx><c:rich><a:p><a:r><a:t>Sales</a:t></a:r></a:p></c:rich></c:tx></c:title><c:autoTitleDeleted val="0"/>
  <c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
    <c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>Data!$B$1</c:f></c:strRef></c:tx>
      <c:spPr><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></c:spPr>
      <c:cat><c:numRef><c:f>Data!$A$2:$A$5</c:f></c:numRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$5</c:f></c:numRef></c:val></c:ser>
  </c:barChart></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>`

const DRAWING = `<xdr:wsDr xmlns:xdr="${NS_URI.xdr}" xmlns:a="${NS_URI.a}" xmlns:r="${NS_URI.r}" xmlns:c="${NS_URI.c}">
  <xdr:oneCellAnchor><xdr:from><xdr:col>7</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="4572000" cy="2743200"/>
    <xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="${NS_URI.c}"><c:chart r:id="rChart"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>
  <xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>10</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="952500" cy="952500"/>
    <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="3" name="Pic"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rImg"/></xdr:blipFill><xdr:spPr/></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>
</xdr:wsDr>`

const COMMENTS = `<comments ${X}><authors><author>A</author></authors><commentList><comment ref="A2" authorId="0"><text><r><t>Check </t></r><r><t>this</t></r></text></comment></commentList></comments>`

async function richXlsx() {
  return xlsx({
    styles: STYLES + DXF,
    strings: ['Header', 'Plain', 'Link text', 'Bad link'],
    names: `<definedNames><definedName name="Rate">Data!$A$2</definedName><definedName name="Region">Data!$A$2:$B$5</definedName><definedName name="Const">0.5</definedName></definedNames>`,
    sheets: [
      {
        name: 'Data',
        xml: SHEET1,
        rels: [
          { id: 'rLink', type: REL + 'hyperlink', target: 'https://example.com/x', external: true },
          { id: 'rBad', type: REL + 'hyperlink', target: 'javascript:alert(1)', external: true },
          { id: 'rDraw', type: REL + 'drawing', target: '../drawings/drawing1.xml' },
          { id: 'rVml', type: REL + 'vmlDrawing', target: '../drawings/vmlDrawing1.vml' },
          { id: 'rCom', type: REL + 'comments', target: '../comments1.xml' },
          { id: 'rPivot', type: REL + 'pivotTable', target: '../pivotTables/pivotTable1.xml' },
        ],
      },
      {
        name: 'Secret',
        xml: '<sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData>',
        state: 'hidden',
      },
    ],
    parts: {
      'xl/drawings/drawing1.xml': DRAWING,
      'xl/drawings/_rels/drawing1.xml.rels': relsXml([
        { id: 'rChart', type: REL + 'chart', target: '../charts/chart1.xml' },
        { id: 'rImg', type: REL + 'image', target: '../media/image1.png' },
      ]),
      'xl/charts/chart1.xml': CHART,
      'xl/media/image1.png': new Uint8Array([0x89, 0x50]),
      'xl/comments1.xml': COMMENTS,
      'xl/drawings/vmlDrawing1.vml': '<xml/>',
      'xl/pivotTables/pivotTable1.xml': `<pivotTableDefinition ${X}/>`,
    },
  })
}

const item = (report: ConversionReport, feature: string, status?: string) =>
  report.items.find((i) => i.feature === feature && (!status || i.status === status))

/** Cells by A1 reference (columns A–Z only, enough for these fixtures). */
function byA1(tab: SheetTab) {
  const ri = new Map(tab.rows.map((id, i) => [id, i]))
  const ci = new Map(tab.cols.map((id, i) => [id, i]))
  const out: Record<string, SheetTab['cells'][string]> = {}
  for (const [k, v] of Object.entries(tab.cells)) {
    const [r, c] = k.split(':')
    out[a1(ri.get(r)!, ci.get(c)!)] = v
  }
  return out
}
const at = (tab: SheetTab, ref: string) => {
  const p = parseA1(ref)!
  return { row: tab.rows[p.r], col: tab.cols[p.c] }
}
const rangeOf = (tab: SheetTab, ref: string) => {
  const p = parseRangeRef(ref)!
  return { r0: tab.rows[p.r0], c0: tab.cols[p.c0], r1: tab.rows[p.r1], c1: tab.cols[p.c1] }
}

describe('A1 helpers', () => {
  test('parse and format references', () => {
    expect(parseA1('A1')).toEqual({ r: 0, c: 0 })
    expect(parseA1('$AB$10')).toEqual({ r: 9, c: 27 })
    expect(parseA1('A0')).toBeNull()
    expect(a1(0, 702)).toBe('AAA1')
    expect(parseRangeRef("'My Sheet'!$A$1:B2")).toEqual({
      sheet: 'My Sheet',
      r0: 0,
      c0: 0,
      r1: 1,
      c1: 1,
    })
    expect(parseRangeRef('C3')).toMatchObject({ r0: 2, c0: 2, r1: 2, c1: 2 })
  })

  test('shared formulas shift relative references only', () => {
    expect(shiftFormula('A1+$B$1+B$2+"A1"+Sheet2!C3', 2, 1)).toBe('B3+$B$1+C$2+"A1"+Sheet2!D5')
    expect(shiftFormula('SUM(A1:A3)', 1, 0)).toBe('SUM(A2:A4)')
  })

  test('number formats map both ways', () => {
    expect(numberFormatFrom('0.00%')).toMatchObject({ type: 'percent', decimals: 2 })
    expect(numberFormatFrom('yyyy-mm-dd')).toMatchObject({ type: 'date' })
    expect(numberFormatFrom('General')).toBeUndefined()
    const cur = numberFormatFrom('"$"#,##0.00')!
    expect(cur).toMatchObject({ type: 'currency', decimals: 2, currency: '$' })
    expect(numberFormatFrom(formatCode(cur))).toMatchObject({ type: 'currency', decimals: 2 })
  })

  test('text that looks like a formula stays text', () => {
    expect(textInput('=1+1')).toBe("'=1+1")
    expect(textInput("'quoted")).toBe("''quoted")
    expect(textInput('plain')).toBe('plain')
  })
})

describe('XLSX import', () => {
  test('values, strings, booleans, errors and formulas', async () => {
    const { kind, file } = await importOffice('Book.xlsx', await richXlsx())
    expect(kind).toBe('sheet')
    const tab = (file as SheetFile).tabs[0]
    const cells = byA1(tab)
    expect(tab.name).toBe('Data')
    expect(cells.A1.v).toBe('Header')
    expect(cells.B1.v).toBe('Inline')
    expect(cells.A2.v).toBe('1.5')
    expect(cells.B2.v).toBe('TRUE')
    expect(cells.C2.v).toBe('#N/A')
    expect(cells.A3.v).toBe('=A2*2')
    // Shared formulas are expanded relative to their master cell.
    expect([cells.B3.v, cells.B4.v, cells.B5.v]).toEqual(['=A3+1', '=A4+1', '=A5+1'])
    // External workbook references keep their last value.
    expect(cells.A6.v).toBe('ext')
  })

  test('styles, number formats, sizes, merges, frozen panes and hidden axes', async () => {
    const { file } = await importOffice('Book.xlsx', await richXlsx())
    const sheet = file as SheetFile
    const tab = sheet.tabs[0]
    const cells = byA1(tab)
    const style = (id?: string) => sheet.styles.find((s) => s.id === id)
    expect(style(cells.A1.s)).toMatchObject({
      bold: true,
      italic: true,
      color: '#ff0000',
      size: 14,
      font: 'Arial',
      fill: '#ffff00',
      align: 'center',
      wrap: 'wrap',
    })
    expect(style(cells.D2.s)!.format).toMatchObject({ type: 'currency', decimals: 2, currency: '$' })
    expect(style(cells.E2.s)!.format!.type).toBe('date')
    expect(tab.colProps[tab.cols[0]].size).toBe(145)
    expect(tab.colProps[tab.cols[2]].hidden).toBe(true)
    expect(tab.rowProps[tab.rows[0]].size).toBe(40)
    expect(tab.rowProps[tab.rows[3]].hidden).toBe(true)
    expect(tab.frozen).toEqual({ rows: 1, cols: 1 })
    expect(tab.merges).toEqual([{ id: expect.any(String), ...rangeOf(tab, 'D1:E1') }])
    expect(tab.color).toBe('#00b050')
    expect(tab.filter).toEqual({ range: rangeOf(tab, 'A1:B5'), criteria: {} })
    expect(tab.print).toMatchObject({ orientation: 'landscape', size: 'a4' })
  })

  test('a far-away sparse cell grows the grid; cells beyond the limit are reported', async () => {
    const { file, report } = await importOffice('Book.xlsx', await richXlsx())
    const tab = (file as SheetFile).tabs[0]
    expect(tab.rows.length).toBe(50_000)
    expect(tab.cells[tab.rows[49_999] + ':' + tab.cols[25]]).toEqual({ v: '42' })
    expect(item(report, 'Cells beyond the grid limits')).toMatchObject({
      status: 'unsupported',
      count: 1,
    })
  })

  test('names, hidden sheets, validation, conditional formats, links and notes', async () => {
    const { file, report } = await importOffice('Book.xlsx', await richXlsx())
    const sheet = file as SheetFile
    const tab = sheet.tabs[0]
    expect(sheet.tabs[1]).toMatchObject({ name: 'Secret', hidden: true })
    expect(sheet.names.map((n) => [n.name, n.tab, n.range])).toEqual([
      ['Rate', tab.id, rangeOf(tab, 'A2')],
      ['Region', tab.id, rangeOf(tab, 'A2:B5')],
    ])
    expect(item(report, 'Named formulas and constants')).toMatchObject({
      status: 'unsupported',
      count: 1,
    })
    expect(tab.validations).toEqual([
      {
        id: expect.any(String),
        range: rangeOf(tab, 'G2:G10'),
        rule: { type: 'list', values: ['Yes', 'No'] },
        strict: true,
        dropdown: true,
      },
    ])
    expect(tab.conditional).toEqual([
      {
        id: expect.any(String),
        range: rangeOf(tab, 'A2:A5'),
        rule: { type: 'gt', values: ['2'] },
        style: { bold: true, fill: '#ffc7ce' },
      },
    ])
    expect(item(report, 'Conditional formatting', 'unsupported')!.count).toBe(1)
    const cells = byA1(tab)
    expect(cells.F3.link).toBe('https://example.com/x')
    expect(cells.B6.link).toBeUndefined()
    expect(item(report, 'Unsafe links')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(cells.A2.note).toBe('Check this')
    expect(JSON.stringify(file)).not.toContain('javascript')
  })

  test('charts become native charts; images, pivots and protection are reported', async () => {
    const { file, report } = await importOffice('Book.xlsx', await richXlsx())
    const tab = (file as SheetFile).tabs[0]
    expect(tab.charts).toEqual([
      expect.objectContaining({
        type: 'column',
        title: 'Sales',
        colors: ['#4472c4'],
        legend: 'right',
        source: { range: rangeOf(tab, 'A1:B5'), headers: true, series: 'columns' },
        position: expect.objectContaining({ ...at(tab, 'H2'), w: 480, h: 288 }),
      }),
    ])
    expect(item(report, 'Charts', 'approximated')!.count).toBe(1)
    expect(item(report, 'Images')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Pivot tables')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Sheet protection')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(report, 'Shared formulas')).toMatchObject({ status: 'approximated', count: 2 })
    expect(item(report, 'External references')).toMatchObject({ status: 'approximated', count: 1 })
  })

  test('rich shared strings and a workbook whose only sheet is hidden', async () => {
    const bytes = await xlsx({
      strings: ['<r><rPr><b/></rPr><t>Bold</t></r><r><t> plain</t></r>'],
      sheets: [
        {
          name: 'Only',
          xml: '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData>',
          state: 'hidden',
        },
      ],
    })
    const { file, report } = await importOffice('x.xlsx', bytes)
    const tab = (file as SheetFile).tabs[0]
    expect(byA1(tab).A1.v).toBe('Bold plain')
    expect(tab.hidden).toBeUndefined()
    expect(item(report, 'Rich text in cells')!.status).toBe('approximated')
    expect(item(report, 'Hidden sheets', 'approximated')).toBeDefined()
  })
})

describe('XLSX export', () => {
  function sample(): SheetFile {
    const file = blankSheet()
    const tab = file.tabs[0]
    const set = (ref: string, cell: SheetTab['cells'][string]) => {
      const { row, col } = at(tab, ref)
      tab.cells[row + ':' + col] = cell
    }
    file.styles.push({
      id: 'money',
      format: { type: 'currency', decimals: 2, currency: '$', thousands: true },
    })
    file.styles.push({ id: 'head', bold: true, fill: '#ddeeff', align: 'center' })
    set('A1', { v: 'Item', s: 'head' })
    set('B1', { v: 'Cost', s: 'head' })
    set('A2', { v: 'Paper', note: 'Bulk order', link: 'https://example.com/paper' })
    set('B2', { v: '12.5', s: 'money' })
    set('A3', { v: "'=not a formula" })
    set('B3', { v: '7.5', s: 'money' })
    set('A4', { v: 'Total' })
    set('B4', { v: '=SUM(B2:B3)', s: 'money' })
    set('C4', { v: '=1/0' })
    set('D1', { v: 'TRUE' })
    tab.merges.push({ id: 'm1', ...rangeOf(tab, 'A6:C6') })
    tab.frozen = { rows: 1, cols: 0 }
    tab.rowProps[tab.rows[7]] = { hidden: true }
    tab.colProps[tab.cols[0]] = { size: 180 }
    tab.validations.push({
      id: 'v1',
      range: rangeOf(tab, 'E2:E5'),
      rule: { type: 'list', values: ['Yes', 'No'] },
      strict: true,
      dropdown: true,
    })
    tab.conditional.push({
      id: 'cf1',
      range: rangeOf(tab, 'B2:B3'),
      rule: { type: 'gt', values: ['10'] },
      style: { bold: true, fill: '#ffc7ce' },
    })
    tab.charts.push({
      id: 'ch1',
      type: 'bar',
      source: { range: rangeOf(tab, 'A1:B3'), headers: true, series: 'columns' },
      title: 'Costs',
      colors: ['#336699'],
      legend: 'bottom',
      position: { ...at(tab, 'G2'), dx: 0, dy: 0, w: 480, h: 300 },
    })
    file.names.push({ id: 'n1', name: 'Costs', tab: tab.id, range: rangeOf(tab, 'B2:B3') })
    return file
  }

  test('writes cached formula values so other apps show results before recalculating', async () => {
    const out = await exportOffice(sample(), 'Budget')
    expect(out.filename).toBe('Budget.xlsx')
    const zip = ZipReader.open(out.bytes)
    const xml = (await zip.text('xl/worksheets/sheet1.xml'))!
    expect(xml).toMatch(/<c r="B4"[^>]*><f>SUM\(B2:B3\)<\/f><v>20<\/v><\/c>/)
    expect(xml).toMatch(/<c r="C4"[^>]*t="e"[^>]*><f>1\/0<\/f><v>#DIV\/0!<\/v><\/c>/)
    expect(zip.has('xl/charts/chart1.xml')).toBe(true)
    expect(zip.has('xl/comments1.xml') || zip.names().some((n) => /comments/i.test(n))).toBe(true)
  })

  test('round trips values, styles, structure, rules, charts and names', async () => {
    const original = sample()
    const out = await exportOffice(original, 'Budget')
    const back = await importOffice(out.filename, out.bytes)
    const sheet = back.file as SheetFile
    const tab = sheet.tabs[0]
    const cells = byA1(tab)
    expect(cells.A1.v).toBe('Item')
    expect(cells.A3.v).toBe("'=not a formula")
    expect(cells.B2.v).toBe('12.5')
    expect(cells.B4.v).toBe('=SUM(B2:B3)')
    expect(cells.C4.v).toBe('=1/0')
    expect(cells.D1.v).toBe('TRUE')
    expect(cells.A2).toMatchObject({ note: 'Bulk order', link: 'https://example.com/paper' })
    const style = (id?: string) => sheet.styles.find((s) => s.id === id)
    expect(style(cells.A1.s)).toMatchObject({ bold: true, fill: '#ddeeff', align: 'center' })
    expect(style(cells.B2.s)!.format).toMatchObject({ type: 'currency', decimals: 2, currency: '$' })
    expect(tab.merges.map(({ id: _id, ...m }) => m)).toEqual([rangeOf(tab, 'A6:C6')])
    expect(tab.frozen).toEqual({ rows: 1, cols: 0 })
    expect(tab.rowProps[tab.rows[7]]?.hidden).toBe(true)
    expect(tab.colProps[tab.cols[0]]?.size).toBe(180)
    expect(tab.validations[0]).toMatchObject({
      range: rangeOf(tab, 'E2:E5'),
      rule: { type: 'list', values: ['Yes', 'No'] },
    })
    expect(tab.conditional[0]).toMatchObject({
      range: rangeOf(tab, 'B2:B3'),
      rule: { type: 'gt', values: ['10'] },
      style: { bold: true, fill: '#ffc7ce' },
    })
    expect(tab.charts[0]).toMatchObject({
      type: 'bar',
      title: 'Costs',
      source: { range: rangeOf(tab, 'A1:B3'), headers: true },
    })
    expect(sheet.names.map((n) => [n.name, n.range])).toEqual([['Costs', rangeOf(tab, 'B2:B3')]])
  })

  test('pivot tables are exported as their current values and reported', async () => {
    const file = sample()
    const tab = file.tabs[0]
    tab.pivots.push({
      id: 'pv1',
      source: { tab: tab.id, range: rangeOf(tab, 'A1:B3') },
      target: at(tab, 'J1'),
      rows: [tab.cols[0]],
      cols: [],
      values: [{ col: tab.cols[1], fn: 'SUM' }],
      filters: [],
    })
    const out = await exportOffice(file, 'Pivot')
    const xml = (await ZipReader.open(out.bytes).text('xl/worksheets/sheet1.xml'))!
    expect(xml).toMatch(/<c r="J2"/)
    expect(out.report.items.find((i) => i.feature === 'Pivot tables')).toMatchObject({
      status: 'approximated',
      count: 1,
    })
  })

  test('unsafe links and protected ranges are reported, not exported', async () => {
    const file = sample()
    const tab = file.tabs[0]
    tab.cells[tab.rows[9] + ':' + tab.cols[0]] = { v: 'x', link: 'javascript:alert(1)' }
    tab.protected.push({ id: 'p1', range: rangeOf(tab, 'A1:A2'), editors: [], description: 'Locked' })
    const out = await exportOffice(file, 'x')
    const zip = ZipReader.open(out.bytes)
    for (const n of zip.names()) expect(await zip.text(n)).not.toContain('javascript')
    expect(item(out.report, 'Unsafe links')).toMatchObject({ status: 'unsupported', count: 1 })
    expect(item(out.report, 'Protected ranges')).toMatchObject({ status: 'unsupported', count: 1 })
  })
})
