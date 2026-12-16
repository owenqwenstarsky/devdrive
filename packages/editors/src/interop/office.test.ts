import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankDoc, blankSheet, blankSlides } from '../model/defaults'
import { inspect } from '../model/validate'
import type { DocFile } from '../model/v2'
import { richToPlain } from './fragments'
import {
  canImport,
  ConversionError,
  exportName,
  exportOffice,
  importOffice,
  officeKind,
  ORIGINAL_FILE,
  previewExport,
  previewImport,
} from './office'
import { NS_URI, relsXml } from './xml'
import { writeZip, type ZipInput } from './zip'

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const W = `xmlns:w="${NS_URI.w}" xmlns:r="${NS_URI.r}"`
const DOC_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'

function docxFiles(
  body: string,
  docRels: Parameters<typeof relsXml>[0] = [],
  document?: string,
): ZipInput[] {
  return [
    {
      name: '[Content_Types].xml',
      data: `<Types xmlns="${NS_URI.types}"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${DOC_CT}"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: relsXml([{ id: 'rId1', type: REL + 'officeDocument', target: 'word/document.xml' }]),
    },
    {
      name: 'word/document.xml',
      data: document ?? `<w:document ${W}><w:body>${body}</w:body></w:document>`,
    },
    { name: 'word/_rels/document.xml.rels', data: relsXml(docRels) },
  ]
}
const hello = `<w:p><w:r><w:t>Hello</w:t></w:r></w:p>`

async function errorOf(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error('expected a rejection')
}

describe('kind detection and names', () => {
  test('officeKind and canImport use the extension', () => {
    expect(officeKind('a.DOCX')).toBe('doc')
    expect(officeKind('b.xlsx')).toBe('sheet')
    expect(officeKind('c.pptx')).toBe('slides')
    expect(officeKind('d.doc')).toBeNull()
    // Macro-enabled and template variants convert too; their macros are ignored and reported.
    expect(canImport('e.xlsm')).toBe(true)
    expect(canImport('f.dotx')).toBe(true)
    expect(canImport('g.xls')).toBe(false)
  })

  test('exportName strips old extensions and unsafe characters', () => {
    expect(exportName('Plan.docx', 'doc')).toBe('Plan.docx')
    expect(exportName('Q1: "budget"/v2', 'sheet')).toBe('Q1_ _budget_v2.xlsx')
    expect(exportName('   ', 'slides')).toBe('Untitled.pptx')
  })

  test('content decides the kind when the extension is wrong', async () => {
    const bytes = await writeZip(docxFiles(hello))
    const { kind, report } = await importOffice('misnamed.xlsx', bytes)
    expect(kind).toBe('doc')
    expect(report.items.find((i) => i.feature === 'File type')!.status).toBe('approximated')
  })
})

describe('import safety', () => {
  let fetchSpy: ReturnType<typeof vi.fn>
  const realFetch = globalThis.fetch
  beforeEach(() => {
    fetchSpy = vi.fn(() => Promise.reject(new Error('network disabled in tests')))
    globalThis.fetch = fetchSpy as unknown as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  test('every import reports the untouched original and validates', async () => {
    const bytes = await writeZip(docxFiles(hello))
    const copy = bytes.slice()
    const { file, report } = await importOffice('a.docx', bytes)
    expect(bytes).toEqual(copy)
    expect(inspect(file, 'doc').status).toBe('ok')
    expect(report.items.find((i) => i.feature === ORIGINAL_FILE)).toMatchObject({ status: 'preserved' })
    expect(richToPlain((file as DocFile).tabs[0].doc.content)).toBe('Hello')
  })

  test('external relationships are reported and never fetched', async () => {
    const body =
      hello +
      `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="Remote"/><a:graphic xmlns:a="${NS_URI.a}"><a:graphicData uri="pic"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:link="rRemote"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
    const files = docxFiles(body, [
      {
        id: 'rRemote',
        type: REL + 'image',
        target: 'https://tracker.example.invalid/pixel.png',
        external: true,
      },
      {
        id: 'rTpl',
        type: REL + 'attachedTemplate',
        target: 'file:///C:/templates/evil.dotm',
        external: true,
      },
    ])
    const { report } = await importOffice('a.docx', await writeZip(files))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(report.items.find((i) => i.feature === 'External resources')).toMatchObject({
      status: 'unsupported',
      count: 2,
    })
  })

  test('macros and active content are ignored and reported', async () => {
    const files = docxFiles(hello, [
      {
        id: 'rVba',
        type: 'http://schemas.microsoft.com/office/2006/relationships/vbaProject',
        target: 'vbaProject.bin',
      },
    ])
    files.push({ name: 'word/vbaProject.bin', data: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]) })
    files.push({ name: 'word/activeX/activeX1.xml', data: '<ax/>' })
    const { file, report } = await importOffice('a.docx', await writeZip(files))
    expect(report.items.find((i) => i.feature === 'Macros')).toMatchObject({
      status: 'unsupported',
      count: 1,
    })
    expect(report.items.find((i) => i.feature === 'ActiveX controls')).toMatchObject({
      status: 'unsupported',
    })
    expect(JSON.stringify(file)).not.toMatch(/vba/i)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('DOCTYPE and entity declarations are rejected', async () => {
    const evil = `<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document ${W}><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`
    const e = await errorOf(importOffice('a.docx', await writeZip(docxFiles('', [], evil))))
    expect(e).toBeInstanceOf(ConversionError)
    expect((e as ConversionError).code).toBe('xml-dtd')
  })

  test('a zip bomb is rejected before it is expanded', async () => {
    const files = docxFiles(hello)
    files.push({ name: 'word/media/bomb.bin', data: new Uint8Array(8 * 1024 * 1024) })
    const e = await errorOf(importOffice('a.docx', await writeZip(files)))
    expect((e as ConversionError).code).toBe('compression-ratio')
  })

  test('too many entries are rejected', async () => {
    const files = docxFiles(hello)
    for (let i = 0; i < 30; i++) files.push({ name: `custom/part${i}.xml`, data: '<x/>' })
    const e = await errorOf(importOffice('a.docx', await writeZip(files), { limits: { entries: 20 } }))
    expect((e as ConversionError).code).toBe('too-many-entries')
  })

  test('relationships cannot reach outside the package', async () => {
    const files = docxFiles(hello, [
      { id: 'rS', type: REL + 'styles', target: '../../../../etc/passwd' },
    ])
    const { file } = await importOffice('a.docx', await writeZip(files))
    expect(richToPlain((file as DocFile).tabs[0].doc.content)).toBe('Hello')
  })

  test('the time budget and cancellation stop a conversion', async () => {
    const bytes = await writeZip(docxFiles(hello))
    let t = 0
    const now = () => (t += 10_000)
    const e = await errorOf(importOffice('a.docx', bytes, { now, limits: { timeMs: 15_000 } }))
    expect((e as ConversionError).code).toBe('time')
    const ac = new AbortController()
    ac.abort()
    const e2 = await errorOf(importOffice('a.docx', bytes, { signal: ac.signal }))
    expect((e2 as ConversionError).code).toBe('aborted')
  })

  test('damaged and non-Office files fail with a safe message', async () => {
    const e = await errorOf(
      importOffice('a.docx', new TextEncoder().encode('just some text, not a zip file at all')),
    )
    expect((e as ConversionError).code).toBe('unsupported-archive')
    const noMain = await writeZip([{ name: 'readme.txt', data: 'hi' }])
    expect(((await errorOf(importOffice('a.docx', noMain))) as ConversionError).code).toBe(
      'unsupported-archive',
    )
    const broken = docxFiles('', [], `<w:document ${W}><w:body><w:p></w:body></w:document>`)
    expect(
      ((await errorOf(importOffice('a.docx', await writeZip(broken)))) as ConversionError).code,
    ).toBe('xml-syntax')
  })

  test('a conversion larger than the native body limit is refused', async () => {
    const X = `xmlns="${NS_URI.x}" xmlns:r="${NS_URI.r}"`
    const big = 'x'.repeat(30_000)
    const rows = Array.from(
      { length: 200 },
      (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`,
    ).join('')
    const files: ZipInput[] = [
      {
        name: '[Content_Types].xml',
        data: `<Types xmlns="${NS_URI.types}"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
      },
      {
        name: '_rels/.rels',
        data: relsXml([{ id: 'r1', type: REL + 'officeDocument', target: 'xl/workbook.xml' }]),
      },
      {
        name: 'xl/workbook.xml',
        data: `<workbook ${X}><sheets><sheet name="S" sheetId="1" r:id="rS"/></sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: relsXml([
          { id: 'rS', type: REL + 'worksheet', target: 'worksheets/sheet1.xml' },
          { id: 'rT', type: REL + 'sharedStrings', target: 'sharedStrings.xml' },
        ]),
      },
      { name: 'xl/sharedStrings.xml', data: `<sst ${X}><si><t>${big}</t></si></sst>` },
      {
        name: 'xl/worksheets/sheet1.xml',
        data: `<worksheet ${X}><sheetData>${rows}</sheetData></worksheet>`,
      },
    ]
    const e = await errorOf(importOffice('big.xlsx', await writeZip(files)))
    expect((e as ConversionError).code).toBe('output-too-large')
  })
})

describe('preview and export', () => {
  test('previewImport returns the report and a one-line summary', async () => {
    const preview = await previewImport('a.docx', await writeZip(docxFiles(hello)))
    expect(preview.kind).toBe('doc')
    expect(preview.summary).toBe('All features converted')
    expect(preview.report.items.length).toBeGreaterThan(0)
  })

  test('exports blank files of every kind that re-import cleanly', async () => {
    for (const file of [blankDoc(), blankSheet(), blankSlides()]) {
      const out = await exportOffice(file, 'Blank')
      const back = await importOffice(out.filename, out.bytes)
      expect(back.kind).toBe(file.kind)
      expect(inspect(back.file, file.kind).status).toBe('ok')
      const preview = await previewExport(file, 'Blank')
      expect(preview.filename).toBe(out.filename)
      expect(typeof preview.summary).toBe('string')
    }
  })

  test('stored (uncompressed) export is readable too', async () => {
    const out = await exportOffice(blankDoc(), 'x', { compress: false })
    expect((await importOffice(out.filename, out.bytes)).kind).toBe('doc')
  })

  test('invalid files are not exported', async () => {
    const bad = { ...blankDoc(), tabs: [] } as unknown as DocFile
    await expect(exportOffice(bad, 'x')).rejects.toThrow(/valid DevDrive files/)
  })
})
