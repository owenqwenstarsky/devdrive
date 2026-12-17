// XLSX export edge cases (styles, rules, print, charts, names, pivots) and the pure helpers that the
// reader and writer share. Most checks round-trip through the importer so they describe behavior a
// person would see, not just XML strings.
import { describe, expect, test } from 'vitest'
import { blankSheet } from '../model/defaults'
import type { CellStyle, SheetFile, SheetTab } from '../model/v2'
import { importOffice } from './office'
import type { ConversionReport } from './report'
import {
  a1,
  cellValue,
  chartPartXml,
  drawingAlpha,
  drawingColor,
  formatCode,
  numberFormatFrom,
  parseA1,
  parseRangeRef,
  readChart,
  shiftFormula,
  writeXlsx,
  type ChartModel,
} from './xlsx'
import { NS_URI, parseXml } from './xml'
import { writeZip } from './zip'

const item = (report: ConversionReport, feature: string, status?: string) =>
  report.items.find((i) => i.feature === feature && (!status || i.status === status))

const at = (tab: SheetTab, ref: string) => {
  const p = parseA1(ref)!
  return { row: tab.rows[p.r], col: tab.cols[p.c] }
}
const rangeOf = (tab: SheetTab, ref: string) => {
  const p = parseRangeRef(ref)!
  return { r0: tab.rows[p.r0], c0: tab.cols[p.c0], r1: tab.rows[p.r1], c1: tab.cols[p.c1] }
}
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
const set = (tab: SheetTab, ref: string, cell: SheetTab['cells'][string]) => {
  const { row, col } = at(tab, ref)
  tab.cells[row + ':' + col] = cell
}
const part = (files: { name: string; data: string | Uint8Array }[], name: string) =>
  String(files.find((f) => f.name === name)?.data ?? '')

async function roundTrip(file: SheetFile) {
  const { files, report } = writeXlsx(file, 'T')
  const back = await importOffice('x.xlsx', await writeZip(files))
  return { files, report, back: back.file as SheetFile, backReport: back.report }
}

describe('pure helpers', () => {
  test('shiftFormula leaves unshifted formulas alone and turns references off the grid into #REF!', () => {
    expect(shiftFormula('A1+B2', 0, 0)).toBe('A1+B2')
    expect(shiftFormula('A1+"A1"+$B$2', -1, 0)).toBe('#REF!+"A1"+$B$2')
    expect(shiftFormula('B1', 0, -2)).toBe('#REF!')
  })

  test.each([
    ['@', { type: 'text', pattern: '@' }],
    ['h:mm', { type: 'time', pattern: 'h:mm' }],
    ['yyyy-mm-dd hh:mm', { type: 'datetime', pattern: 'yyyy-mm-dd hh:mm' }],
    ['mmm', { type: 'date', pattern: 'mmm' }],
    ['0.00E+00', { type: 'scientific', decimals: 2, pattern: '0.00E+00' }],
    [
      '[$€-407] #,##0.00',
      { type: 'currency', decimals: 2, currency: '€', thousands: true, pattern: '[$€-407] #,##0.00' },
    ],
    ['_(* #,##0_)', { type: 'number', decimals: 0, thousands: true, pattern: '_(* #,##0_)' }],
    [
      '_("£"* #,##0_)',
      { type: 'accounting', decimals: 0, currency: '£', thousands: true, pattern: '_("£"* #,##0_)' },
    ],
    ['\\¥0', { type: 'currency', decimals: 0, currency: '¥', thousands: false, pattern: '\\¥0' }],
    ['#,##0', { type: 'number', decimals: 0, thousands: true, pattern: '#,##0' }],
    ['"text only"', { type: 'custom', pattern: '"text only"' }],
    ['0'.repeat(101), { type: 'number', decimals: 0, thousands: false, pattern: undefined }],
    ['"' + 'x'.repeat(101) + '"', undefined],
  ])('numberFormatFrom(%s)', (code, expected) => {
    expect(numberFormatFrom(code)).toEqual(expected)
  })

  test.each([
    [{ type: 'number', decimals: 1 }, '0.0'],
    [{ type: 'number', thousands: true }, '#,##0.00'],
    [{ type: 'currency', decimals: 0 }, '"$"#,##0'],
    [{ type: 'accounting', currency: '€' }, '_("€"* #,##0.00_)'],
    [{ type: 'accounting' }, '_("$"* #,##0.00_)'],
    [{ type: 'percent' }, '0%'],
    [{ type: 'percent', decimals: 1 }, '0.0%'],
    [{ type: 'scientific', decimals: 0 }, '0E+00'],
    [{ type: 'date' }, 'yyyy-mm-dd'],
    [{ type: 'time' }, 'h:mm:ss'],
    [{ type: 'datetime' }, 'yyyy-mm-dd h:mm'],
    [{ type: 'text' }, '@'],
    [{ type: 'auto' }, 'General'],
  ] as const)('formatCode(%o)', (f, code) => {
    expect(formatCode(f)).toBe(code)
  })

  test('cellValue classifies raw input', () => {
    expect(cellValue('=A1')).toEqual({ f: 'A1' })
    expect(cellValue('=')).toEqual({ t: 's', s: '=' })
    expect(cellValue("'007")).toEqual({ t: 's', s: '007' })
    expect(cellValue('007')).toEqual({ t: 's', s: '007' })
    expect(cellValue(' 1e3 ')).toEqual({ t: 'n', v: '1000' })
    expect(cellValue('False')).toEqual({ t: 'b', v: '0' })
    expect(cellValue('#N/A')).toEqual({ t: 'e', v: '#N/A' })
    expect(cellValue('hello')).toEqual({ t: 's', s: 'hello' })
  })
})

describe('DrawingML colors', () => {
  const A = `xmlns:a="${NS_URI.a}"`
  const fill = (inner: string) => parseXml(`<a:solidFill ${A}>${inner}</a:solidFill>`)
  const theme = { dk1: '#000000', lt1: '#ffffff', dk2: '#111111', lt2: '#eeeeee', accent1: '#4472c4' }

  test.each([
    ['<a:schemeClr val="tx1"/>', '#000000'],
    ['<a:schemeClr val="bg1"/>', '#ffffff'],
    ['<a:schemeClr val="tx2"/>', '#111111'],
    ['<a:schemeClr val="bg2"/>', '#eeeeee'],
    ['<a:schemeClr val="accent1"/>', '#4472c4'],
    ['<a:schemeClr val="accent9"/>', undefined],
    ['<a:sysClr val="window"/>', '#ffffff'],
    ['<a:sysClr val="windowText"/>', '#000000'],
    ['<a:sysClr val="windowText" lastClr="123456"/>', '#123456'],
    ['<a:prstClr val="orange"/>', '#ffa500'],
    ['<a:prstClr val="chartreuse"/>', undefined],
    ['<a:scrgbClr r="100000" g="50000" b="0"/>', '#ff8000'],
    ['<a:scrgbClr r="200000"/>', '#ff0000'],
    ['<a:hslClr hue="0" sat="0" lum="0"/>', undefined],
    ['<a:srgbClr val="808080"><a:lumMod val="50000"/></a:srgbClr>', '#404040'],
    ['<a:srgbClr val="808080"><a:shade val="50000"/></a:srgbClr>', '#404040'],
    ['<a:srgbClr val="808080"><a:tint val="50000"/></a:srgbClr>', '#c0c0c0'],
    ['<a:srgbClr val="808080"><a:lumOff val="10000"/></a:srgbClr>', '#9a9a9a'],
  ])('%s', (inner, expected) => {
    expect(drawingColor(fill(inner), theme)).toBe(expected)
  })

  test('empty fills and alpha', () => {
    expect(drawingColor(undefined, theme)).toBeUndefined()
    expect(drawingColor(fill(''), theme)).toBeUndefined()
    expect(drawingAlpha(fill('<a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr>'))).toBe(0.4)
    expect(drawingAlpha(fill('<a:srgbClr val="000000"><a:alpha val="250000"/></a:srgbClr>'))).toBe(1)
    expect(drawingAlpha(fill('<a:srgbClr val="000000"/>'))).toBeUndefined()
  })
})

describe('chart parts', () => {
  const C = `xmlns:c="${NS_URI.c}" xmlns:a="${NS_URI.a}"`
  const read = (xml: string) => readChart(parseXml(xml))

  test('readChart: missing plot area or chart groups', () => {
    expect(read(`<c:chartSpace ${C}><c:chart/></c:chartSpace>`)).toBeNull()
    expect(
      read(`<c:chartSpace ${C}><c:chart><c:plotArea><c:layout/></c:plotArea></c:chart></c:chartSpace>`),
    ).toBeNull()
  })

  test('readChart: unknown, combination and 3D types; literal data; titles; legends', () => {
    const m = read(`<c:chartSpace ${C}><c:chart>
      <c:title><c:tx><c:strRef><c:f>S!$A$1</c:f><c:strCache><c:pt idx="0"><c:v>From</c:v></c:pt><c:pt idx="1"><c:v>cells</c:v></c:pt></c:strCache></c:strRef></c:tx></c:title>
      <c:plotArea>
        <c:radarChart><c:ser>
          <c:tx><c:v>Literal</c:v></c:tx>
          <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>a</c:v></c:pt><c:pt><c:v>first</c:v></c:pt><c:pt idx="20000"><c:v>far</c:v></c:pt></c:strLit></c:cat>
          <c:val><c:numLit><c:ptCount val="2"/><c:pt idx="1"><c:v>x</c:v></c:pt></c:numLit></c:val>
          <c:spPr><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></c:spPr>
        </c:ser><c:ser/></c:radarChart>
        <c:lineChart/>
        <c:catAx><c:title><c:tx><c:rich><a:p><a:r><a:t>X</a:t></a:r></a:p><a:p><a:r><a:t>axis</a:t></a:r></a:p></c:rich></c:tx></c:title></c:catAx>
      </c:plotArea>
      <c:legend/></c:chart></c:chartSpace>`)!
    expect(m.type).toBe('column')
    expect(m.approximated).toBe('combination chart')
    expect(m.title).toBe('From cells')
    expect(m.legend).toBe('right')
    expect(m.axisTitles).toEqual({ x: 'X\naxis' })
    expect(m.series[0]).toMatchObject({
      name: 'Literal',
      labels: ['first', ''],
      values: [null, null],
      color: '#ff0000',
    })
    expect(m.series[1]).toMatchObject({ name: 'Series 2', labels: [], values: [] })
  })

  test('readChart: single unknown type, 3D, scatter axes, legends and stacking', () => {
    const chart = (group: string, extra = '') =>
      read(
        `<c:chartSpace ${C}><c:chart><c:plotArea>${group}${extra}</c:plotArea></c:chart></c:chartSpace>`,
      )!
    expect(chart('<c:stockChart/>')).toMatchObject({
      type: 'column',
      approximated: 'stockChart',
      legend: 'none',
    })
    expect(
      chart('<c:bar3DChart><c:barDir val="bar"/><c:grouping val="percentStacked"/></c:bar3DChart>'),
    ).toMatchObject({
      type: 'bar',
      stacked: true,
      approximated: 'bar3DChart',
    })
    const title = (t: string) =>
      `<c:title><c:tx><c:rich><a:p><a:r><a:t>${t}</a:t></a:r></a:p></c:rich></c:tx></c:title>`
    expect(
      chart(
        '<c:scatterChart/>',
        `<c:valAx>${title('Horizontal')}</c:valAx><c:valAx>${title('Vertical')}</c:valAx>`,
      ),
    ).toMatchObject({ type: 'scatter', axisTitles: { y: 'Horizontal' } })
    expect(chart('<c:areaChart/>', '<c:valAx><c:title/></c:valAx>').axisTitles).toBeUndefined()
    for (const [pos, legend] of [
      ['t', 'top'],
      ['b', 'bottom'],
      ['l', 'right'],
    ])
      expect(
        read(
          `<c:chartSpace ${C}><c:chart><c:plotArea><c:pieChart/></c:plotArea><c:legend><c:legendPos val="${pos}"/></c:legend></c:chart></c:chartSpace>`,
        )!.legend,
      ).toBe(legend)
  })

  test('chartPartXml writes every chart type that readChart reads back', () => {
    const base = {
      title: '',
      legend: 'none' as const,
      series: [
        {
          name: 'S',
          nameRef: 'D!$B$1',
          catRef: 'D!$A$2:$A$3',
          valRef: 'D!$B$2:$B$3',
          labels: ['1', '2'],
          values: [1, null],
          color: '#123456',
        },
        { name: 'T', labels: [], values: [3] },
      ],
    }
    for (const type of ['pie', 'scatter', 'line', 'area', 'bar', 'column'] as const) {
      const model: ChartModel = {
        ...base,
        type,
        stacked: type === 'area',
        axisTitles: { x: 'X', y: 'Y' },
      }
      const back = readChart(parseXml(chartPartXml(model)))!
      expect(back.type).toBe(type)
      expect(back.legend).toBe('none')
      expect(back.title).toBe('')
      expect(back.series[0]).toMatchObject({
        name: 'S',
        nameRef: 'D!$B$1',
        valRef: 'D!$B$2:$B$3',
        values: [1, null],
      })
      expect(back.series[0].color).toBe('#123456')
      expect(back.series[1]).toMatchObject({ name: 'T', values: [3] })
      if (type === 'area') expect(back.stacked).toBe(true)
      if (type === 'pie') expect(back.axisTitles).toBeUndefined()
      else if (type === 'scatter') expect(back.axisTitles).toEqual({ y: 'X' })
      else expect(back.axisTitles).toEqual({ x: 'X', y: 'Y' })
    }
    // Scatter without numeric categories omits x values; stacked bars overlap.
    const scatter = chartPartXml({
      type: 'scatter',
      title: 'T',
      legend: 'top',
      series: [{ name: 'A', labels: ['a'], values: [1] }],
    })
    expect(scatter).not.toContain('c:xVal')
    expect(
      chartPartXml({ type: 'bar', title: '', legend: 'bottom', stacked: true, series: [] }),
    ).toContain('c:overlap')
    expect(chartPartXml({ type: 'column', title: 'x', legend: 'right', series: [] })).toContain(
      '<c:legendPos val="r"/>',
    )
  })
})

describe('writeXlsx', () => {
  function richFile(): SheetFile {
    const file = blankSheet()
    const tab = file.tabs[0]
    tab.name = 'Data'
    tab.color = '#00aa00'
    tab.gridlines = false
    const styles: CellStyle[] = [
      {
        id: 'all',
        italic: true,
        strike: true,
        underline: true,
        color: '#ff0000',
        font: 'Arial',
        size: 14,
        valign: 'middle',
        wrap: 'wrap',
        indent: 2,
        rotation: -30,
        borders: {
          top: { style: 'thin', color: '#000000' },
          left: { style: 'double', color: '#ff0000' },
        },
      },
      { id: 'rot', rotation: 45, valign: 'top', format: { type: 'custom', pattern: '0.000' } },
      { id: 'pct', format: { type: 'percent', decimals: 2 } },
      { id: 'blank' },
    ]
    file.styles.push(...styles)
    set(tab, 'A1', { v: 'Name', s: 'all' })
    set(tab, 'B1', { v: 'Value', s: 'rot' })
    set(tab, 'A2', { v: 'a', link: '#Data!A1' })
    set(tab, 'B2', { v: '0.5', s: 'pct' })
    set(tab, 'A3', { v: 'b' })
    set(tab, 'B3', { v: '2' })
    set(tab, 'C1', { s: 'blank' })
    set(tab, 'C2', { v: '=1=1' })
    set(tab, 'C3', { v: '="t"&"x"' })
    set(tab, 'C4', { v: '=1/0' })
    set(tab, 'C5', { v: '=SQRT(-1)' })
    set(tab, 'C6', { v: '=NOSUCHFN()' })
    set(tab, 'C7', { v: '=B2' })
    tab.cells['gone:' + tab.cols[0]] = { v: 'orphan' }
    tab.rowProps[tab.rows[1]] = { size: 40, level: 2 }
    tab.rowProps[tab.rows[9]] = { level: 1 }
    tab.rowProps['gone'] = { hidden: true }
    tab.rowProps[tab.rows[10]] = {}
    tab.colProps[tab.cols[1]] = { hidden: true, level: 1 }
    tab.colProps[tab.cols[2]] = {}
    tab.frozen = { rows: 1, cols: 1 }
    tab.merges.push({ id: 'm', r0: 'gone', c0: tab.cols[0], r1: tab.rows[1], c1: tab.cols[1] })
    tab.filter = {
      range: rangeOf(tab, 'A1:B3'),
      criteria: {},
      sort: [{ col: tab.cols[0], desc: false }],
    }
    tab.filterViews.push({
      id: 'fv',
      name: 'Mine',
      owner: 'u',
      range: rangeOf(tab, 'A1:B3'),
      criteria: {},
    })
    const cf = (id: string, rule: SheetTab['conditional'][number]['rule'], extra = {}) =>
      tab.conditional.push({ id, range: rangeOf(tab, 'B2:B3'), rule, style: {}, ...extra })
    cf(
      'c1',
      { type: 'between', values: ['1', '=B1'] },
      { stop: true, style: { italic: true, strike: true, color: '#111111' } },
    )
    cf('c2', { type: 'contains', values: ['x"y'] })
    cf('c3', { type: 'startsWith', values: [] })
    cf('c4', { type: 'endsWith', values: ['z'] })
    cf('c5', { type: 'empty', values: [] })
    cf('c6', { type: 'notEmpty', values: [] })
    cf('c7', { type: 'duplicate', values: [] })
    cf('c8', { type: 'unique', values: [] })
    cf('c9', { type: 'formula', values: [] })
    cf('c10', { type: 'scale', values: ['num:0'] }, { scale: ['#ff0000', '#ffff00', '#00ff00'] })
    cf('c11', { type: 'scale', values: [] }, { scale: ['#ff0000'] })
    cf('c12', { type: 'scale', values: [] })
    cf('c13', { type: 'ne', values: ['text'] })
    tab.conditional.push({
      id: 'c14',
      range: { ...rangeOf(tab, 'A1'), r0: 'gone' },
      rule: { type: 'gt', values: ['1'] },
      style: {},
    })
    const dv = (id: string, rule: SheetTab['validations'][number]['rule'], extra = {}) =>
      tab.validations.push({ id, range: rangeOf(tab, 'D1:D3'), rule, strict: true, ...extra })
    dv('v1', { type: 'list', values: ['x'.repeat(300)] }, { dropdown: false, message: 'Pick' })
    dv('v2', { type: 'list' }, { strict: false })
    dv('v3', { type: 'range', formula: '=$A$1:$A$3' })
    dv('v4', { type: 'range' })
    dv('v5', { type: 'checkbox' })
    dv('v6', { type: 'custom', formula: '=D1>0' })
    dv('v7', { type: 'custom' })
    dv('v8', { type: 'number', op: 'between', values: ['1', '10'] })
    dv('v9', { type: 'date', op: 'gt' })
    dv('v10', { type: 'text', op: 'lte', values: ['5'] })
    dv('v11', { type: 'number', op: 'contains', values: ['1'] })
    dv('v12', { type: 'number' })
    tab.validations.push({
      id: 'v13',
      range: { ...rangeOf(tab, 'A1'), c1: 'gone' },
      rule: { type: 'checkbox' },
      strict: true,
    })
    tab.print = {
      range: rangeOf(tab, 'A1:C7'),
      repeatRows: 2,
      scale: 'fit-height',
      orientation: 'landscape',
      size: 'a5',
      gridlines: true,
      breaks: [tab.rows[0], tab.rows[4], 'gone'],
    }
    tab.charts.push(
      {
        id: 'k1',
        type: 'line',
        source: { range: rangeOf(tab, 'A1:B3'), headers: true, series: 'columns' },
        title: '',
        colors: [],
        legend: 'none',
        position: { row: 'gone', col: 'gone', dx: 0, dy: 0, w: 100, h: 100 },
      },
      {
        id: 'k2',
        type: 'column',
        source: { range: { ...rangeOf(tab, 'A1:B3'), r1: 'gone' }, headers: false, series: 'columns' },
        title: 'Lost',
        colors: [],
        legend: 'top',
        position: { ...at(tab, 'F1'), dx: 0, dy: 0, w: 100, h: 100 },
      },
    )
    file.names.push(
      {
        id: 'n1',
        name: 'Rows',
        tab: tab.id,
        range: { r0: tab.rows[2], c0: tab.cols[1], r1: tab.rows[1], c1: tab.cols[0] },
      },
      { id: 'n2', name: 'Lost', tab: 'nope', range: rangeOf(tab, 'A1') },
      { id: 'n3', name: 'Gone', tab: tab.id, range: { ...rangeOf(tab, 'A1'), c0: 'gone' } },
    )
    return file
  }

  test('styles, values, structure, rules and print settings round trip', async () => {
    const file = richFile()
    const { files, report, back } = await roundTrip(file)
    const sheet = part(files, 'xl/worksheets/sheet1.xml')
    // Formula results are cached with their Excel types.
    expect(sheet).toMatch(/<c r="C2" t="b"><f>1=1<\/f><v>1<\/v><\/c>/)
    expect(sheet).toContain('<c r="C3" t="str"><f>&quot;t&quot;&amp;&quot;x&quot;</f><v>tx</v></c>')
    expect(sheet).toMatch(/<c r="C4" t="e"><f>1\/0<\/f><v>#DIV\/0!<\/v><\/c>/)
    expect(sheet).toMatch(/<c r="C5" t="e"><f>SQRT\(-1\)<\/f><v>#NUM!<\/v><\/c>/)
    expect(sheet).toMatch(/<c r="C6" t="e"><f>NOSUCHFN\(\)<\/f><v>#NAME\?<\/v><\/c>/)
    expect(sheet).toContain(
      '<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/>',
    )
    expect(sheet).toContain('<tabColor rgb="FF00AA00"/>')
    expect(sheet).toContain('<pageSetUpPr fitToPage="1"/>')
    expect(sheet).toContain('showGridLines="0"')
    expect(sheet).toContain(
      '<rowBreaks count="1" manualBreakCount="1"><brk id="4" max="16383" man="1"/></rowBreaks>',
    )
    expect(sheet).toContain('<printOptions gridLines="1"/>')
    expect(sheet).toContain('<hyperlink ref="A2" location="Data!A1"/>')
    expect(sheet).not.toContain('mergeCell')

    const tab = back.tabs[0]
    const cells = byA1(tab)
    const style = (ref: string) => back.styles.find((s) => s.id === cells[ref].s)
    expect(style('A1')).toMatchObject({
      italic: true,
      strike: true,
      underline: true,
      color: '#ff0000',
      font: 'Arial',
      size: 14,
      valign: 'middle',
      wrap: 'wrap',
      indent: 2,
      rotation: -30,
      borders: { top: { style: 'thin', color: '#000000' }, left: { style: 'double', color: '#ff0000' } },
    })
    expect(style('B1')).toMatchObject({
      rotation: 45,
      valign: 'top',
      format: { type: 'number', decimals: 3, pattern: '0.000' },
    })
    expect(style('B2')!.format).toMatchObject({ type: 'percent', decimals: 2 })
    expect(cells.A2.link).toBe('#Data!A1')
    expect(tab.color).toBe('#00aa00')
    expect(tab.gridlines).toBe(false)
    expect(tab.frozen).toEqual({ rows: 1, cols: 1 })
    expect(tab.rowProps[tab.rows[1]]).toEqual({ size: 40, level: 2 })
    expect(tab.rowProps[tab.rows[9]]).toEqual({ level: 1 })
    expect(tab.colProps[tab.cols[1]]).toMatchObject({ hidden: true, level: 1 })
    expect(tab.filter!.range).toEqual(rangeOf(tab, 'A1:B3'))
    expect(tab.print).toEqual({
      range: rangeOf(tab, 'A1:C7'),
      repeatRows: 2,
      scale: 'fit-height',
      orientation: 'landscape',
      size: 'a5',
      gridlines: true,
      breaks: [tab.rows[4]],
    })
    expect(tab.conditional.map((c) => c.rule.type)).toEqual([
      'between',
      'contains',
      'startsWith',
      'endsWith',
      'empty',
      'notEmpty',
      'duplicate',
      'unique',
      'formula',
      'scale',
      'ne',
    ])
    expect(tab.conditional[0]).toMatchObject({
      rule: { values: ['1', '=B1'] },
      stop: true,
      style: { italic: true, strike: true, color: '#111111' },
    })
    expect(tab.conditional[1].rule.values).toEqual(['x"y'])
    expect(tab.conditional[9]).toMatchObject({
      rule: { values: ['num:0', 'percentile:50', 'max'] },
      scale: ['#ff0000', '#ffff00', '#00ff00'],
    })
    expect(tab.validations.map((v) => v.rule)).toEqual([
      { type: 'list', values: ['x'.repeat(255)] },
      { type: 'list', values: [''] },
      { type: 'range', formula: '=$A$1:$A$3' },
      { type: 'range', formula: '=' },
      { type: 'list', values: ['TRUE', 'FALSE'] },
      { type: 'custom', formula: '=D1>0' },
      { type: 'custom', formula: '=' },
      { type: 'number', op: 'between', values: ['1', '10'] },
      { type: 'date', op: 'gt', values: ['0'] },
      { type: 'text', op: 'lte', values: ['5'] },
    ])
    expect(tab.validations[0]).toMatchObject({ dropdown: false, message: 'Pick', strict: true })
    expect(tab.validations[1].strict).toBe(false)
    expect(back.names.map((n) => [n.name, n.range])).toEqual([['Rows', rangeOf(tab, 'A2:B3')]])
    expect(tab.charts).toHaveLength(1)

    expect(item(report, 'Cells outside the grid')).toMatchObject({ count: 1 })
    expect(item(report, 'Filter criteria and sorting')).toMatchObject({ count: 1 })
    expect(item(report, 'Filter views')).toMatchObject({ count: 1 })
    expect(item(report, 'Data validation', 'approximated')).toMatchObject({ count: 4 })
    expect(item(report, 'Conditional formatting', 'editable')).toMatchObject({ count: 11 })
    expect(item(report, 'Charts')).toMatchObject({ count: 2 })
  })

  test('charts without data still produce a valid chart part', async () => {
    const { files } = writeXlsx(richFile())
    const lost = readChart(parseXml(part(files, 'xl/charts/chart2.xml')))
    expect(lost).toMatchObject({ type: 'column', title: 'Lost', legend: 'top', series: [] })
    const drawing = part(files, 'xl/drawings/drawing1.xml')
    expect(drawing).toContain('name="Chart 1"')
    expect(drawing).toContain('<xdr:col>0</xdr:col>')
  })

  test('chart data by rows, without headers or labels, and with formula values', async () => {
    const file = blankSheet()
    const tab = file.tabs[0]
    set(tab, 'A1', { v: 'Q' })
    set(tab, 'B1', { v: 'Q1' })
    set(tab, 'C1', { v: 'Q2' })
    set(tab, 'A2', { v: 'North' })
    set(tab, 'B2', { v: '1' })
    set(tab, 'C2', { v: '=B2*2' })
    set(tab, 'A3', { v: '' })
    set(tab, 'B3', { v: '=1/0' })
    set(tab, 'C3', { v: "'5" })
    const chart = (id: string, ref: string, headers: boolean, series: 'rows' | 'columns') =>
      tab.charts.push({
        id,
        type: 'line',
        source: { range: rangeOf(tab, ref), headers, series },
        title: id,
        colors: ['#010203'],
        legend: 'right',
        position: { ...at(tab, 'H1'), dx: 0, dy: 0, w: 200, h: 100 },
      })
    chart('rows', 'A1:C3', true, 'rows')
    chart('rowsNoHeaders', 'B2:C2', false, 'rows')
    chart('single', 'B2:B3', false, 'columns')
    chart('headerOnly', 'A1:C1', true, 'columns')
    chart('rowsHeaderOnly', 'A1:A3', true, 'rows')
    const { files } = writeXlsx(file)
    const model = (n: number) => readChart(parseXml(part(files, `xl/charts/chart${n}.xml`)))!
    const rows = model(1)
    expect(rows.series.map((s) => [s.name, s.values, s.labels])).toEqual([
      ['North', [1, 2], ['Q1', 'Q2']],
      ['Series 2', [null, 5], ['Q1', 'Q2']],
    ])
    expect(rows.series[0]).toMatchObject({
      nameRef: "'Sheet 1'!$A$2",
      catRef: "'Sheet 1'!$B$1:$C$1",
      valRef: "'Sheet 1'!$B$2:$C$2",
      color: '#010203',
    })
    const noHeaders = model(2)
    expect(noHeaders.series.map((s) => [s.name, s.values, s.labels, s.catRef])).toEqual([
      ['Series 1', [1, 2], [], undefined],
    ])
    const single = model(3)
    expect(single.series.map((s) => [s.name, s.values, s.catRef])).toEqual([
      ['Series 1', [1, null], undefined],
    ])
    const headerOnly = model(4)
    expect(headerOnly.series.map((s) => [s.name, s.values, s.valRef])).toEqual([
      ['Q1', [], undefined],
      ['Q2', [], undefined],
    ])
    const rowsHeaderOnly = model(5)
    expect(rowsHeaderOnly.series.map((s) => [s.name, s.values, s.valRef])).toEqual([
      ['North', [], undefined],
      ['Series 2', [], undefined],
    ])
  })

  test('workbook options: hidden first sheet, long names, iterative calculation and frozen variants', async () => {
    const file = blankSheet()
    file.settings.iterative = true
    file.tabs[0].hidden = true
    file.tabs[0].frozen = { rows: 2, cols: 0 }
    const second = structuredClone(file.tabs[0])
    second.id = 'second'
    second.hidden = undefined
    second.name = 'N'.repeat(40)
    second.frozen = { rows: 0, cols: 3 }
    second.print = {
      repeatRows: 0,
      scale: 75,
      orientation: 'portrait',
      size: 'tabloid',
      gridlines: false,
      breaks: [],
    }
    file.tabs.push(second)
    const { files, report } = writeXlsx(file)
    const wb = part(files, 'xl/workbook.xml')
    expect(wb).toContain('<workbookView activeTab="1"/>')
    expect(wb).toContain('state="hidden"')
    expect(wb).toContain(`name="${'N'.repeat(31)}"`)
    expect(wb).toContain('iterate="1"')
    expect(part(files, 'xl/worksheets/sheet1.xml')).toContain('activePane="bottomLeft"')
    const s2 = part(files, 'xl/worksheets/sheet2.xml')
    expect(s2).toContain('activePane="topRight"')
    expect(s2).toContain('<pageSetup paperSize="3" scale="75" orientation="portrait"/>')
    expect(item(report, 'Long sheet names')).toBeDefined()
  })

  test('pivot values fill empty cells only and keep strings, booleans and errors typed', async () => {
    const file = blankSheet()
    const tab = file.tabs[0]
    set(tab, 'A1', { v: 'Kind' })
    set(tab, 'B1', { v: 'N' })
    set(tab, 'A2', { v: 'x' })
    set(tab, 'B2', { v: '1' })
    set(tab, 'A3', { v: 'y' })
    set(tab, 'B3', { v: '2' })
    set(tab, 'F2', { v: 'taken' })
    const pivot = (id: string, target: string, row = tab.cols[0]) =>
      tab.pivots.push({
        id,
        source: { tab: tab.id, range: rangeOf(tab, 'A1:B3') },
        target: at(tab, target),
        rows: [row],
        cols: [],
        values: [{ col: tab.cols[1], fn: 'SUM' }],
        filters: [],
      })
    pivot('p1', 'E1')
    pivot('p2', 'E1')
    tab.pivots.push({ ...tab.pivots[0], id: 'p3', target: { row: 'gone', col: tab.cols[0] } })
    pivot('p4', 'Z999')
    const { files, report } = writeXlsx(file)
    const sheet = part(files, 'xl/worksheets/sheet1.xml')
    expect(sheet).toMatch(/<c r="E1" t="s">/)
    expect(sheet).toMatch(/<c r="F2" t="s">/)
    // F2 keeps the cell's own value rather than the pivot's.
    const strings = part(files, 'xl/sharedStrings.xml')
    expect(strings).toContain('<t>taken</t>')
    expect(item(report, 'Pivot tables', 'approximated')!.count).toBe(3)
    expect(item(report, 'Pivot tables', 'unsupported')!.count).toBe(1)
  })
})
