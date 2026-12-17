// XLSX import edge cases: styles, cell types, sheet structure, rules, drawings, names and the
// workbook-level fallbacks. Packages are built in memory with the repo's zip writer.
import { describe, expect, test } from 'vitest'
import type { SheetFile, SheetTab } from '../model/v2'
import { Budget } from './limits'
import { importOffice } from './office'
import type { ConversionReport } from './report'
import { a1, parseA1, parseRangeRef, readXlsx } from './xlsx'
import { NS_URI, OpcPackage, relsXml } from './xml'
import { writeZip, ZipReader } from './zip'

const X = `xmlns="${NS_URI.x}" xmlns:r="${NS_URI.r}"`
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const WB_CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'

type Rels = Parameters<typeof relsXml>[0]
type SheetDef = { name?: string; xml: string; rels?: Rels; state?: string; rel?: string | null }

/** Synthetic XLSX: sheets, styles, strings, theme, workbook extras and arbitrary parts. */
async function xlsx(opts: {
  sheets: SheetDef[]
  workbook?: string
  styles?: string
  strings?: string[]
  theme?: string
  parts?: Record<string, string>
  workbookRels?: Rels
  extraSheets?: string
  names?: string
}) {
  const wbRels: Rels = [...(opts.workbookRels ?? [])]
  const files: { name: string; data: string }[] = []
  opts.sheets.forEach((s, i) => {
    wbRels.push({
      id: 'rS' + i,
      type: REL + (s.rel ?? 'worksheet'),
      target: `worksheets/sheet${i + 1}.xml`,
    })
    if (s.rel === null) wbRels.pop()
    files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: `<worksheet ${X}>${s.xml}</worksheet>` })
    if (s.rels) files.push({ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, data: relsXml(s.rels) })
  })
  if (opts.styles !== undefined) {
    wbRels.push({ id: 'rStyles', type: REL + 'styles', target: 'styles.xml' })
    files.push({ name: 'xl/styles.xml', data: `<styleSheet ${X}>${opts.styles}</styleSheet>` })
  }
  if (opts.theme) {
    wbRels.push({ id: 'rTheme', type: REL + 'theme', target: 'theme/theme1.xml' })
    files.push({ name: 'xl/theme/theme1.xml', data: opts.theme })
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
        `<sheet${s.name === undefined ? '' : ` name="${s.name}"`} sheetId="${i + 1}" r:id="rS${i}"${s.state ? ` state="${s.state}"` : ''}/>`,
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
      data: `<workbook ${X}>${opts.workbook ?? ''}<sheets>${sheets}${opts.extraSheets ?? ''}</sheets>${opts.names ?? ''}</workbook>`,
    },
    { name: 'xl/_rels/workbook.xml.rels', data: relsXml(wbRels) },
    ...files,
    ...Object.entries(opts.parts ?? {}).map(([name, data]) => ({ name, data })),
  ])
}

const item = (report: ConversionReport, feature: string, status?: string) =>
  report.items.find((i) => i.feature === feature && (!status || i.status === status))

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
const rangeOf = (tab: SheetTab, ref: string) => {
  const p = parseRangeRef(ref)!
  return { r0: tab.rows[p.r0], c0: tab.cols[p.c0], r1: tab.rows[p.r1], c1: tab.cols[p.c1] }
}
const colOf = (tab: SheetTab, ref: string) => tab.cols[parseA1(ref + '1')!.c]
const rowOf = (tab: SheetTab, n: number) => tab.rows[n - 1]

async function load(bytes: Uint8Array) {
  const { file, report } = await importOffice('book.xlsx', bytes)
  return { file: file as SheetFile, report, tab: (file as SheetFile).tabs[0] }
}

const THEME = `<a:theme xmlns:a="${NS_URI.a}"><a:themeElements><a:clrScheme name="x">
  <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
  <a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
  <a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
</a:clrScheme></a:themeElements></a:theme>`

describe('styles', () => {
  const STYLES = `
    <numFmts><numFmt formatCode="0.0"/><numFmt numFmtId="170"/><numFmt numFmtId="171" formatCode="[Blue]&quot;x&quot;"/></numFmts>
    <fonts>
      <font><sz val="11"/><color rgb="FF333333"/><name val="Calibri"/></font>
      <font><u val="none"/><strike/><color theme="4" tint="-0.5"/><sz val="11"/><name val="Calibri"/></font>
      <font><u/><color indexed="10"/></font>
      <font><color auto="1"/><i val="0"/></font>
      <font><color indexed="200"/></font>
    </fonts>
    <fills>
      <fill><patternFill patternType="none"/></fill>
      <fill><gradientFill><stop position="0"><color rgb="FF00FF00"/></stop></gradientFill></fill>
      <fill><gradientFill><stop position="0"/></gradientFill></fill>
      <fill><patternFill patternType="darkGray"><fgColor theme="5"/></patternFill></fill>
      <fill><patternFill patternType="lightGray"/></fill>
      <fill/>
    </fills>
    <borders>
      <border><left/></border>
      <border><start style="hair"><color theme="4"/></start><end style="double"/><top style="none"/><bottom style="weird"/></border>
    </borders>
    <cellXfs>
      <xf/>
      <xf fontId="1" fillId="1" borderId="1"><alignment horizontal="centerContinuous" vertical="top" indent="2" textRotation="45"/></xf>
      <xf fontId="2" fillId="3"><alignment horizontal="justify" vertical="center" textRotation="135"/></xf>
      <xf fontId="3" fillId="4"><alignment horizontal="general" vertical="bottom" textRotation="255" indent="0"/></xf>
      <xf numFmtId="171" fillId="2"/>
      <xf numFmtId="170" fontId="4"/>
      <xf numFmtId="999" fontId="9"/>
      <xf numFmtId="14"/>
    </cellXfs>
    <dxfs>
      <dxf><font><i/><strike/><color rgb="FF0000FF"/></font><fill><patternFill><fgColor rgb="FFEEEEEE"/></patternFill></fill></dxf>
      <dxf/>
    </dxfs>`

  test('fonts, fills, borders, alignment and formats map to native styles', async () => {
    const row = [1, 2, 3, 4, 5, 6, 7]
      .map((s, i) => `<c r="${String.fromCharCode(65 + i)}1" s="${s}"><v>1</v></c>`)
      .join('')
    const { file, tab, report } = await load(
      await xlsx({
        styles: STYLES,
        theme: THEME,
        sheets: [{ name: 'S', xml: `<sheetData><row r="1">${row}</row></sheetData>` }],
      }),
    )
    const cells = byA1(tab)
    const style = (ref: string) => file.styles.find((s) => s.id === cells[ref].s)
    expect(style('A1')).toMatchObject({
      strike: true,
      color: '#203864',
      fill: '#00ff00',
      align: 'center',
      valign: 'top',
      indent: 2,
      rotation: 45,
      borders: {
        left: { style: 'thin', color: '#4472c4' },
        right: { style: 'double', color: '#000000' },
        bottom: { style: 'thin', color: '#000000' },
      },
    })
    expect(style('A1')!.underline).toBeUndefined()
    expect(style('B1')).toMatchObject({
      underline: true,
      color: '#ff0000',
      fill: '#ed7d31',
      align: 'left',
      valign: 'middle',
      rotation: -45,
    })
    expect(style('C1')).toMatchObject({ valign: 'bottom', rotation: 90 })
    expect(style('C1')!.fill).toBeUndefined()
    expect(style('C1')!.align).toBeUndefined()
    expect(style('D1')!.format).toEqual({ type: 'custom', pattern: '[Blue]"x"' })
    expect(style('D1')!.fill).toBeUndefined()
    // numFmt 170 has no code ("General"); indexed color 200 is out of the palette.
    expect(cells.E1.s).toBeUndefined()
    expect(cells.F1.s).toBeUndefined()
    expect(style('G1')!.format).toMatchObject({ type: 'date' })
    expect(item(report, 'Border and fill patterns')!.count).toBeGreaterThanOrEqual(3)
    expect(item(report, 'Number formats')).toMatchObject({ status: 'approximated', count: 1 })
  })

  test('conditional formats use differential styles from dxfs', async () => {
    const { tab } = await load(
      await xlsx({
        styles: STYLES,
        sheets: [
          {
            name: 'S',
            xml: `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>
              <conditionalFormatting sqref="A1"><cfRule type="expression" dxfId="0" priority="1"><formula>A1&gt;0</formula></cfRule></conditionalFormatting>
              <conditionalFormatting sqref="A2"><cfRule type="expression" dxfId="1" priority="2"><formula>TRUE</formula></cfRule></conditionalFormatting>
              <conditionalFormatting sqref="A3"><cfRule type="expression" dxfId="7" priority="3"/></conditionalFormatting>`,
          },
        ],
      }),
    )
    expect(tab.conditional.map((c) => [c.rule, c.style])).toEqual([
      [
        { type: 'formula', values: ['=A1>0'] },
        { italic: true, strike: true, color: '#0000ff', fill: '#eeeeee' },
      ],
      [{ type: 'formula', values: ['=TRUE'] }, {}],
      [{ type: 'formula', values: ['='] }, {}],
    ])
  })
})

describe('cells and sheet structure', () => {
  const SHEET = `
    <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
    <sheetViews><sheetView showGridLines="0" rightToLeft="1"><pane xSplit="2000" ySplit="0" state="split"/></sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="15"/>
    <cols><col width="12"/><col min="2" max="2" style="3" outlineLevel="2" hidden="1" width="9"/><col min="3" max="3" hidden="1"/></cols>
    <sheetData>
      <row ht="20" outlineLevel="1" customFormat="1">
        <c><v>1</v></c><c t="b"><v>true</v></c><c t="b"><v>0</v></c><c r="A0"><v>9</v></c>
      </row>
      <row hidden="true" ht="15">
        <c r="A2" t="d"><v>2024-01-02T00:00:00Z</v></c><c r="B2" t="d"><v>not a date</v></c><c r="C2"><v>abc</v></c>
        <c r="D2" s="1"><v>2</v></c><c r="E2"><v></v></c>
      </row>
      <row r="3">
        <c r="A3"><f t="array" ref="A3:A4">B1:B2*2</f><v>2</v></c>
        <c r="B3"><f t="dataTable" ref="B3:B4" dt2D="0" dtr="0" r1="A1"/><v>5</v></c>
        <c r="C3"><f t="shared" si="9"/><v>7</v></c>
        <c r="D3" t="str"><v>=literal</v></c>
      </row>
    </sheetData>
    <mergeCells><mergeCell ref="bogus"/><mergeCell/></mergeCells>
    <autoFilter ref="A1:C3"><filterColumn colId="0"/></autoFilter>
    <pageSetup fitToWidth="1" fitToHeight="0" paperSize="5"/>
    <rowBreaks><brk id="2"/><brk id="0"/><brk/><brk id="99999"/></rowBreaks>
    <printOptions gridLines="1"/>`

  test('values without positions, unusual types and formula kinds', async () => {
    const { tab, report } = await load(
      await xlsx({
        styles: '<cellXfs><xf/><xf><alignment wrapText="1"/></xf></cellXfs>',
        sheets: [{ name: 'S', xml: SHEET }],
      }),
    )
    const cells = byA1(tab)
    expect(cells.A1.v).toBe('1')
    expect(cells.B1.v).toBe('TRUE')
    expect(cells.C1.v).toBe('FALSE')
    expect(cells.A2.v).toBe(String((Date.UTC(2024, 0, 2) - Date.UTC(1899, 11, 30)) / 86_400_000))
    expect(cells.B2.v).toBe('not a date')
    expect(cells.C2.v).toBe('abc')
    expect(cells.D2).toEqual({ v: '2', s: expect.any(String) })
    expect(cells.E2).toBeUndefined()
    expect(cells.A3.v).toBe('=B1:B2*2')
    expect(cells.B3.v).toBe('5')
    expect(cells.C3.v).toBe('7')
    expect(cells.D3.v).toBe("'=literal")
    expect(item(report, 'Array formulas')!.count).toBe(1)
    expect(item(report, 'What-if data tables')!.count).toBe(1)
  })

  test('views, axes, filters and print settings', async () => {
    const { tab, report } = await load(await xlsx({ sheets: [{ name: 'S', xml: SHEET }] }))
    expect(tab.gridlines).toBe(false)
    expect(tab.frozen).toEqual({ rows: 0, cols: 0 })
    expect(item(report, 'Split panes')!.count).toBe(1)
    expect(item(report, 'Right-to-left sheets')).toBeDefined()
    expect(tab.colProps[colOf(tab, 'A')]).toEqual({ size: 89 })
    expect(tab.colProps[colOf(tab, 'B')]).toEqual({ hidden: true, level: 2 })
    expect(tab.colProps[colOf(tab, 'C')]).toEqual({ hidden: true })
    expect(tab.rowProps[rowOf(tab, 1)]).toEqual({ size: 27, level: 1 })
    expect(tab.rowProps[rowOf(tab, 2)]).toEqual({ hidden: true })
    expect(item(report, 'Row and column formatting')!.count).toBe(2)
    expect(item(report, 'Outline groups')!.count).toBe(2)
    expect(tab.merges).toEqual([])
    expect(tab.filter).toEqual({ range: rangeOf(tab, 'A1:C3'), criteria: {} })
    expect(item(report, 'Filter criteria')!.count).toBe(1)
    expect(tab.print).toEqual({
      repeatRows: 0,
      scale: 'fit-width',
      orientation: 'portrait',
      size: 'legal',
      gridlines: true,
      breaks: [rowOf(tab, 3)],
    })
  })

  test.each([
    [
      '<pageSetup fitToWidth="0" fitToHeight="1" paperSize="11"/>',
      true,
      { scale: 'fit-height', size: 'a5' },
    ],
    [
      '<pageSetup fitToWidth="2" paperSize="3" orientation="landscape"/>',
      true,
      { scale: 'fit-page', size: 'tabloid', orientation: 'landscape' },
    ],
    ['<pageSetup scale="50" paperSize="1"/>', false, { scale: 50, size: 'letter' }],
    ['<pageSetup scale="100" paperSize="9"/>', false, { scale: 'actual', size: 'a4' }],
    ['<pageSetup scale="5"/>', false, { scale: 10 }],
    [
      '<rowBreaks><brk id="1"/></rowBreaks>',
      false,
      { scale: 'actual', size: 'letter', gridlines: false },
    ],
  ])('page setup %s', async (xml, fit, expected) => {
    const pr = fit ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : ''
    const { tab } = await load(await xlsx({ sheets: [{ name: 'S', xml: `${pr}<sheetData/>${xml}` }] }))
    expect(tab.print).toMatchObject(expected)
  })

  test('the 1904 date system shifts dated values; other values stay as they are', async () => {
    const { tab, report } = await load(
      await xlsx({
        workbook: '<workbookPr date1904="1"/><calcPr iterate="true"/>',
        styles: '<cellXfs><xf/><xf numFmtId="14"/><xf numFmtId="2"/></cellXfs>',
        sheets: [
          {
            name: 'S',
            xml: '<sheetData><row r="1"><c r="A1" s="1"><v>100</v></c><c r="B1" s="2"><v>100</v></c><c r="C1"><v>100</v></c></row></sheetData>',
          },
        ],
      }),
    )
    const cells = byA1(tab)
    expect(cells.A1.v).toBe('1562')
    expect(cells.B1.v).toBe('100')
    expect(cells.C1.v).toBe('100')
    expect(item(report, '1904 date system')!.status).toBe('approximated')
  })

  test('the iterative calculation flag is imported', async () => {
    const { file } = await load(
      await xlsx({ workbook: '<calcPr iterate="true"/>', sheets: [{ name: 'S', xml: '<sheetData/>' }] }),
    )
    expect(file.settings.iterative).toBe(true)
  })

  test('frozen-split panes and extension features', async () => {
    const { tab, report } = await load(
      await xlsx({
        sheets: [
          {
            name: 'S',
            xml: `<sheetViews><sheetView><pane ySplit="2" state="frozenSplit"/></sheetView></sheetViews><sheetData/>
              <extLst xmlns:x14="urn:x14"><ext><x14:sparklineGroups><x14:sparklineGroup/><x14:sparklineGroup/></x14:sparklineGroups>
              <x14:conditionalFormattings><x14:conditionalFormatting/></x14:conditionalFormattings>
              <x14:dataValidations><x14:dataValidation/></x14:dataValidations></ext></extLst>`,
          },
        ],
      }),
    )
    expect(tab.frozen).toEqual({ rows: 2, cols: 0 })
    expect(item(report, 'Sparklines')!.count).toBe(2)
    expect(item(report, 'Conditional formatting', 'unsupported')!.count).toBe(1)
    expect(item(report, 'Data validation', 'unsupported')!.count).toBe(1)
  })

  test('column ranges wider than the grid are skipped', async () => {
    const { tab } = await load(
      await xlsx({
        sheets: [
          {
            name: 'S',
            xml: '<cols><col min="1" max="18278" width="5"/></cols><sheetData><row r="1"><c r="ZZZ1"><v>1</v></c></row></sheetData>',
          },
        ],
      }),
    )
    expect(tab.cols).toHaveLength(18_278)
    expect(Object.keys(tab.colProps)).toHaveLength(0)
  })
})

describe('validation and conditional rules', () => {
  test('every validation type and option', async () => {
    const dv = [
      `<dataValidation type="list" sqref="A1" showDropDown="1" errorStyle="warning"><formula1>=$D$1:$D$3</formula1></dataValidation>`,
      `<dataValidation type="whole" operator="greaterThan" sqref="A2 bogus" prompt="Enter a number"><formula1>5</formula1></dataValidation>`,
      `<dataValidation type="decimal" operator="weird" sqref="A3"><formula1>1</formula1><formula2>2</formula2></dataValidation>`,
      `<dataValidation type="date" sqref="A4" error="Bad date" showErrorMessage="0"><formula1>"x""y"</formula1></dataValidation>`,
      `<dataValidation type="textLength" operator="lessThanOrEqual" sqref="A5"><formula1>B1</formula1></dataValidation>`,
      `<dataValidation type="custom" sqref="A6"><formula1>ISNUMBER(A6)</formula1></dataValidation>`,
      `<dataValidation type="time" sqref="A7"><formula1>0.5</formula1></dataValidation>`,
      `<dataValidation sqref="A8"/>`,
      `<dataValidation type="list"><formula1>"a"</formula1></dataValidation>`,
    ].join('')
    const { tab, report } = await load(
      await xlsx({
        sheets: [{ name: 'S', xml: `<sheetData/><dataValidations>${dv}</dataValidations>` }],
      }),
    )
    expect(tab.validations.map(({ id: _id, range, ...v }) => ({ ...v, range }))).toEqual([
      {
        range: rangeOf(tab, 'A1'),
        rule: { type: 'range', formula: '=$D$1:$D$3' },
        strict: false,
        dropdown: false,
      },
      {
        range: rangeOf(tab, 'A2'),
        rule: { type: 'number', op: 'gt', values: ['5'] },
        strict: true,
        message: 'Enter a number',
      },
      {
        range: rangeOf(tab, 'A3'),
        rule: { type: 'number', op: 'between', values: ['1', '2'] },
        strict: true,
      },
      {
        range: rangeOf(tab, 'A4'),
        rule: { type: 'date', op: 'between', values: ['x"y'] },
        strict: false,
        message: 'Bad date',
      },
      { range: rangeOf(tab, 'A5'), rule: { type: 'text', op: 'lte', values: ['=B1'] }, strict: true },
      { range: rangeOf(tab, 'A6'), rule: { type: 'custom', formula: '=ISNUMBER(A6)' }, strict: true },
    ])
    expect(item(report, 'Data validation', 'unsupported')!.count).toBe(1)
  })

  test('every conditional rule type', async () => {
    const rule = (sqref: string, body: string) =>
      `<conditionalFormatting sqref="${sqref}">${body}</conditionalFormatting>`
    const cf = [
      rule(
        'A1',
        '<cfRule type="cellIs" operator="notBetween" priority="1"><formula>1</formula><formula>"b"</formula></cfRule>',
      ),
      rule('A2', '<cfRule type="cellIs" priority="2"><formula>3</formula></cfRule>'),
      rule('A3', '<cfRule type="containsText" operator="containsText" text="x" priority="3"/>'),
      rule('A4', '<cfRule type="beginsWith" text="a" priority="4"/>'),
      rule('A5', '<cfRule type="endsWith" priority="5"/>'),
      rule(
        'A6',
        '<cfRule type="notContainsText" priority="6"><formula>ISERROR(SEARCH("q",A6))</formula></cfRule>',
      ),
      rule('A7', '<cfRule type="notContainsText" priority="7"/>'),
      rule('A8', '<cfRule type="containsBlanks" priority="8"/>'),
      rule('A9', '<cfRule type="notContainsBlanks" priority="9" stopIfTrue="1"/>'),
      rule('A10', '<cfRule type="duplicateValues" priority="10"/>'),
      rule('A11', '<cfRule type="uniqueValues" priority="11"/>'),
      rule(
        'A12',
        '<cfRule type="colorScale" priority="12"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/><color rgb="FF000000"/></colorScale></cfRule>',
      ),
      rule(
        'A13',
        '<cfRule type="colorScale" priority="13"><colorScale><cfvo type="min"/><color auto="1"/></colorScale></cfRule>',
      ),
      rule('A14', '<cfRule type="iconSet" priority="14"/>'),
      rule('bogus A15', '<cfRule type="containsBlanks" priority="15"/>'),
      '<conditionalFormatting><cfRule type="containsBlanks" priority="16"/></conditionalFormatting>',
    ].join('')
    const { tab, report } = await load(await xlsx({ sheets: [{ name: 'S', xml: `<sheetData/>${cf}` }] }))
    const rules = tab.conditional.map((c) => ({
      ...c.rule,
      ...(c.scale ? { scale: c.scale } : {}),
      ...(c.stop ? { stop: true } : {}),
    }))
    expect(rules).toEqual([
      { type: 'between', values: ['1', 'b'] },
      { type: 'eq', values: ['3'] },
      { type: 'contains', values: ['x'] },
      { type: 'startsWith', values: ['a'] },
      { type: 'endsWith', values: [''] },
      { type: 'formula', values: ['=ISERROR(SEARCH("q",A6))'] },
      { type: 'formula', values: ['='] },
      { type: 'empty', values: [] },
      { type: 'notEmpty', values: [], stop: true },
      { type: 'duplicate', values: [] },
      { type: 'unique', values: [] },
      {
        type: 'scale',
        values: ['min', 'percentile:50', 'max'],
        scale: ['#f8696b', '#ffeb84', '#63be7b'],
      },
      { type: 'scale', values: ['min'] },
      { type: 'empty', values: [] },
    ])
    expect(item(report, 'Conditional formatting', 'approximated')!.count).toBe(1)
    expect(item(report, 'Conditional formatting', 'unsupported')!.count).toBe(1)
  })
})

test('rules without a priority keep their place after prioritized ones', async () => {
  const cf = `<conditionalFormatting sqref="A1"><cfRule type="duplicateValues"/><cfRule type="uniqueValues"/></conditionalFormatting>`
  const { tab } = await load(await xlsx({ sheets: [{ name: 'S', xml: `<sheetData/>${cf}` }] }))
  expect(tab.conditional.map((c) => c.rule.type).sort()).toEqual(['duplicate', 'unique'])
})

describe('links, notes and related parts', () => {
  test('hyperlink, comment and part variants', async () => {
    const sheet = `<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>
      <hyperlinks>
        <hyperlink ref="A1" location="Sheet2!A1"/>
        <hyperlink ref="B1" r:id="rExt" location="top"/>
        <hyperlink ref="C1"/>
        <hyperlink ref="bad" location="x"/>
        <hyperlink/>
        <hyperlink ref="ZZZ5000000" location="x"/>
        <hyperlink ref="D1" r:id="rMissing"/>
      </hyperlinks>`
    const comments = `<comments ${X}><commentList>
      <comment ref="A2"><text><t>Plain note</t></text></comment>
      <comment ref="nope"><text><t>x</t></text></comment>
      <comment><text><t>x</t></text></comment>
    </commentList></comments>`
    const { tab, report } = await load(
      await xlsx({
        sheets: [
          {
            name: 'S',
            xml: sheet,
            rels: [
              {
                id: 'rExt',
                type: REL + 'hyperlink',
                target: 'https://example.com/page',
                external: true,
              },
              { id: 'rCom', type: REL + 'comments', target: '../comments1.xml' },
              { id: 'rThr', type: REL + 'threadedComment', target: '../threadedComments/t1.xml' },
              { id: 'rTbl', type: REL + 'table', target: '../tables/table1.xml' },
              {
                id: 'rExtDraw',
                type: REL + 'drawing',
                target: 'https://x.example/d.xml',
                external: true,
              },
            ],
          },
        ],
        parts: {
          'xl/comments1.xml': comments,
          'xl/threadedComments/t1.xml': `<ThreadedComments xmlns="urn:tc"><threadedComment/><threadedComment/></ThreadedComments>`,
          'xl/tables/table1.xml': `<table ${X}/>`,
        },
      }),
    )
    const cells = byA1(tab)
    expect(cells.A1.link).toBe('#Sheet2!A1')
    expect(cells.B1.link).toBe('https://example.com/page#top')
    expect(cells.C1).toBeUndefined()
    expect(cells.D1).toBeUndefined()
    expect(cells.A2.note).toBe('Plain note')
    expect(item(report, 'Hyperlinks')!.count).toBe(2)
    expect(item(report, 'Threaded comments')!.count).toBe(2)
    expect(item(report, 'Formatted tables')!.count).toBe(1)
  })
})

describe('drawings and charts', () => {
  const C = `xmlns:c="${NS_URI.c}" xmlns:a="${NS_URI.a}"`
  const chart = (body: string, extra = '') =>
    `<c:chartSpace ${C}><c:chart>${extra}<c:plotArea>${body}</c:plotArea></c:chart></c:chartSpace>`
  const ser = (val: string, extra = '') =>
    `<c:ser>${extra}<c:val><c:numRef><c:f>${val}</c:f></c:numRef></c:val></c:ser>`
  const frame = (rid: string) =>
    `<xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame>`
  const anchor = (
    inner: string,
    pos = '<xdr:from><xdr:col>1</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:ext cx="952500" cy="952500"/>',
  ) => `<xdr:oneCellAnchor>${pos}${inner}<xdr:clientData/></xdr:oneCellAnchor>`

  test('every anchor and chart outcome', async () => {
    const twoCell = `<xdr:from><xdr:col>0</xdr:col><xdr:colOff>9525</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
      <xdr:to><xdr:col>2</xdr:col><xdr:colOff>19050</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>9525</xdr:rowOff></xdr:to>`
    const drawing = `<xdr:wsDr xmlns:xdr="${NS_URI.xdr}" xmlns:a="${NS_URI.a}" xmlns:r="${NS_URI.r}" ${C}>
      <xdr:notAnAnchor/>
      ${anchor('<xdr:sp/><xdr:cxnSp/><xdr:grpSp/>')}
      ${anchor('<xdr:graphicFrame/>')}
      ${anchor(frame('rExt'))}
      ${anchor(frame('rNoPlot'))}
      ${anchor(frame('rNoRefs'))}
      ${anchor(frame('rTwoSheets'))}
      ${anchor(frame('rUnknownSheet'))}
      ${anchor(frame('rBadRef'))}
      ${anchor(frame('rTooFar'))}
      <xdr:twoCellAnchor>${twoCell}${frame('rDoughnut')}</xdr:twoCellAnchor>
      ${anchor(frame('rOther'), '<xdr:from/>')}
      ${anchor(frame('rRows'))}
    </xdr:wsDr>`
    const R = (id: string, target: string, external = false) => ({
      id,
      type: REL + 'chart',
      target,
      external,
    })
    const { file, tab, report } = await load(
      await xlsx({
        sheets: [
          {
            name: 'Host',
            xml: `<cols><col min="1" max="1" width="10" customWidth="1"/></cols><sheetData><row r="1" ht="30" customHeight="1"><c r="A1"><v>1</v></c></row></sheetData><drawing r:id="rD"/>`,
            rels: [{ id: 'rD', type: REL + 'drawing', target: '../drawings/drawing1.xml' }],
          },
          { name: 'Data', xml: '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>' },
        ],
        parts: {
          'xl/drawings/drawing1.xml': drawing,
          'xl/drawings/_rels/drawing1.xml.rels': relsXml([
            R('rExt', 'https://x.example/c.xml', true),
            R('rNoPlot', '../charts/noplot.xml'),
            R('rNoRefs', '../charts/norefs.xml'),
            R('rTwoSheets', '../charts/two.xml'),
            R('rUnknownSheet', '../charts/unknown.xml'),
            R('rBadRef', '../charts/badref.xml'),
            R('rTooFar', '../charts/toofar.xml'),
            R('rDoughnut', '../charts/doughnut.xml'),
            R('rOther', '../charts/other.xml'),
            R('rRows', '../charts/rows.xml'),
          ]),
          'xl/charts/noplot.xml': `<c:chartSpace ${C}><c:chart/></c:chartSpace>`,
          'xl/charts/norefs.xml': chart('<c:barChart><c:ser/></c:barChart>'),
          'xl/charts/two.xml': chart(
            `<c:barChart>${ser('Host!$A$1:$A$3')}${ser('Data!$A$1:$A$3')}</c:barChart>`,
          ),
          'xl/charts/unknown.xml': chart(`<c:lineChart>${ser('Nope!$A$1:$A$3')}</c:lineChart>`),
          'xl/charts/badref.xml': chart(`<c:lineChart>${ser('not a ref')}</c:lineChart>`),
          'xl/charts/toofar.xml': chart(`<c:lineChart>${ser('$A$1:$A$5000')}</c:lineChart>`),
          'xl/charts/doughnut.xml': chart(`<c:doughnutChart>${ser('$B$1:$B$4')}</c:doughnutChart>`),
          'xl/charts/other.xml': chart(
            `<c:barChart><c:grouping val="stacked"/>${ser("'Data'!$A$2:$A$4", '<c:tx><c:strRef><c:f>Data!$A$1</c:f></c:strRef></c:tx>')}</c:barChart>`,
          ),
          'xl/charts/rows.xml': chart(`<c:areaChart>${ser('$B$2:$E$2')}</c:areaChart>`),
        },
      }),
    )
    expect(item(report, 'Shapes and text boxes')!.count).toBe(5)
    expect(item(report, 'Charts', 'unsupported')!.count).toBe(6)
    expect(tab.charts.map((c) => c.type)).toEqual(['pie', 'area'])
    const [pie, area] = tab.charts
    // Two-cell anchor without an extent: size from column widths and row heights plus offsets.
    expect(pie.position).toMatchObject({ dx: 1, dy: 0, w: 75 + 64 + 2 - 1, h: 40 + 20 + 20 + 1 })
    expect(pie.source.headers).toBe(false)
    expect(area.source.series).toBe('rows')
    expect(item(report, 'Chart types')).toMatchObject({ note: 'doughnutChart shown as pie.' })
    // The chart over another sheet's data moves to that sheet.
    const data = file.tabs[1]
    expect(data.charts).toHaveLength(1)
    expect(data.charts[0]).toMatchObject({
      stacked: true,
      source: { headers: true, series: 'columns', range: rangeOf(data, 'A1:A4') },
      position: { row: data.rows[0], col: data.cols[2], dx: 0, dy: 0, w: 480, h: 300 },
    })
    expect(item(report, 'Charts on another sheet’s data')).toBeDefined()
  })
})

describe('workbook-level fallbacks', () => {
  test('non-worksheet sheets, missing parts, links and connections', async () => {
    const { file, report } = await load(
      await xlsx({
        workbookRels: [
          { id: 'rX1', type: REL + 'externalLink', target: 'externalLinks/externalLink1.xml' },
          { id: 'rX2', type: REL + 'externalLink', target: 'externalLinks/externalLink2.xml' },
          { id: 'rConn', type: REL + 'connections', target: 'connections.xml' },
          { id: 'rCS', type: REL + 'chartsheet', target: 'chartsheets/sheet1.xml' },
          { id: 'rMac', type: REL + 'xlMacrosheet', target: 'macrosheets/sheet1.xml' },
          {
            id: 'rExtSheet',
            type: REL + 'worksheet',
            target: 'https://x.example/s.xml',
            external: true,
          },
          { id: 'rGone', type: REL + 'worksheet', target: 'worksheets/missing.xml' },
        ],
        extraSheets:
          '<sheet name="Chart1" sheetId="9" r:id="rCS"/><sheet name="Macro1" sheetId="10" r:id="rMac"/><sheet name="Ext" sheetId="11" r:id="rExtSheet"/><sheet name="NoRel" sheetId="12"/><sheet name="Gone" sheetId="13" r:id="rGone"/>',
        sheets: [{ xml: '<sheetData/>' }],
      }),
    )
    expect(file.tabs.map((t) => t.name)).toEqual(['Sheet 1'])
    expect(item(report, 'Links to other workbooks')!.count).toBe(2)
    expect(item(report, 'Data connections')).toBeDefined()
    expect(item(report, 'Chart sheets')).toBeDefined()
    expect(item(report, 'Macro and dialog sheets')).toBeDefined()
  })

  test('a workbook part that is not a workbook, or has no worksheets', async () => {
    const notWb = await writeZip([
      {
        name: '_rels/.rels',
        data: relsXml([{ id: 'r', type: REL + 'officeDocument', target: 'xl/workbook.xml' }]),
      },
      { name: 'xl/workbook.xml', data: `<other ${X}/>` },
    ])
    await expect(importOffice('a.xlsx', notWb)).rejects.toMatchObject({
      code: 'corrupt-archive',
      message: 'This file does not contain a workbook.',
    })
    const empty = await xlsx({ sheets: [{ name: 'S', xml: '<sheetData/>', rel: 'chartsheet' }] })
    await expect(importOffice('a.xlsx', empty)).rejects.toThrow(
      'The workbook has no worksheets to import.',
    )
  })

  test('without a package relationship the default workbook path is used', async () => {
    const zip = await writeZip([
      {
        name: 'xl/workbook.xml',
        data: `<workbook ${X}><sheets><sheet name="A" sheetId="1" r:id="r1"/></sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: relsXml([{ id: 'r1', type: REL + 'worksheet', target: 'worksheets/s.xml' }]),
      },
      { name: 'xl/worksheets/s.xml', data: `<worksheet ${X}><sheetData/></worksheet>` },
    ])
    const budget = new Budget()
    const { file } = await readXlsx(new OpcPackage(ZipReader.open(zip, budget), budget))
    expect(file.tabs[0].name).toBe('A')
  })

  test('defined names: print areas, print titles, scoped and rejected names', async () => {
    const names = `<definedNames>
      <definedName name="_xlnm.Print_Area" localSheetId="0">S!$A$1:$C$5,S!$E$1:$E$2</definedName>
      <definedName name="_xlnm.Print_Titles" localSheetId="0">S!$1:$2</definedName>
      <definedName name="_xlnm.Print_Titles" localSheetId="1">T!$3:$3</definedName>
      <definedName name="_xlnm.Print_Area" localSheetId="1">T!$A$1:$A$999999</definedName>
      <definedName name="_xlnm.Print_Titles" localSheetId="2">U!A:B</definedName>
      <definedName name="_xlnm._FilterDatabase" localSheetId="0">S!$A$1:$C$5</definedName>
      <definedName name="_xlnm.Print_Area">S!$A$1</definedName>
      <definedName name="_xlnm.Print_Area" localSheetId="7">S!$A$1</definedName>
      <definedName name="Local" localSheetId="0">S!$B$2</definedName>
      <definedName name="local">S!$B$3</definedName>
      <definedName name="Far">S!$A$1:$A$999999</definedName>
      <definedName name="1bad">S!$A$1</definedName>
      <definedName name="Union">S!$A$1,S!$B$1</definedName>
      <definedName name="NoSheet">$A$1</definedName>
      <definedName>S!$A$1</definedName>
    </definedNames>`
    const { file, report } = await load(
      await xlsx({
        names,
        sheets: [
          { name: 'S', xml: '<sheetData/>' },
          { name: 'T', xml: '<sheetData/>' },
          { name: 'U', xml: '<sheetData/>' },
        ],
      }),
    )
    const [s, t, u] = file.tabs
    expect(s.print).toMatchObject({ range: rangeOf(s, 'A1:C5'), repeatRows: 2 })
    expect(t.print).toEqual({
      repeatRows: 3,
      scale: 'actual',
      orientation: 'portrait',
      size: 'letter',
      gridlines: false,
      breaks: [],
    })
    expect(u.print).toBeUndefined()
    expect(file.names.map((n) => n.name)).toEqual(['Local'])
    expect(item(report, 'Workbook-scoped names')!.count).toBe(1)
    expect(item(report, 'Named formulas and constants')!.count).toBe(6)
  })
})
