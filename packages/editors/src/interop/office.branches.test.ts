// Kind detection fallbacks and the error wrapping around the format readers. The readers are
// replaced with spies so a reader that throws a plain Error or returns an invalid file can be
// simulated without crafting a document that triggers a real reader bug.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blankDoc } from '../model/defaults'
import { emptyReport } from './report'
import { NS_URI, relsXml } from './xml'
import { writeZip, type ZipInput } from './zip'

const readDocx = vi.hoisted(() => vi.fn())
vi.mock('./docx', async (importOriginal) => {
  const real = await importOriginal<typeof import('./docx')>()
  readDocx.mockImplementation(real.readDocx)
  return { ...real, readDocx }
})

import { ConversionError, exportOffice, importOffice } from './office'

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const W = `xmlns:w="${NS_URI.w}" xmlns:r="${NS_URI.r}"`

function pkg(main: string, mainXml: string, types?: string): ZipInput[] {
  const files: ZipInput[] = [
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: REL + 'officeDocument', target: main }]) },
    { name: main, data: mainXml },
  ]
  if (types !== undefined) files.push({ name: '[Content_Types].xml', data: types })
  return files
}
const docXml = `<w:document ${W}><w:body><w:p><w:r><w:t>Hi</w:t></w:r></w:p></w:body></w:document>`

async function errorOf(p: Promise<unknown>) {
  try {
    await p
  } catch (e) {
    return e as ConversionError
  }
  throw new Error('expected a rejection')
}

afterEach(() => {
  readDocx.mockClear()
})

describe('kind detection', () => {
  test('falls back to the main part folder when content types are missing or unhelpful', async () => {
    // No [Content_Types].xml at all.
    expect((await importOffice('x.bin', await writeZip(pkg('word/document.xml', docXml)))).kind).toBe(
      'doc',
    )
    // Content types without a PartName or ContentType for the main part.
    const types = `<Types xmlns="${NS_URI.types}"><Override/><Override PartName="/word/document.xml"/></Types>`
    expect(
      (await importOffice('x.bin', await writeZip(pkg('word/document.xml', docXml, types)))).kind,
    ).toBe('doc')
  })

  test('detects sheets and slides by main part folder', async () => {
    readDocx.mockClear()
    const wb = `<workbook xmlns="${NS_URI.x}"/>`
    const e1 = await importOffice('x.bin', await writeZip(pkg('xl/workbook.xml', wb))).catch((e) => e)
    // Detection succeeded (it reached the spreadsheet reader rather than "not a Word, Excel ...").
    expect(String(e1?.message ?? '')).not.toContain('not a Word, Excel or PowerPoint')
    const pres = `<p:presentation xmlns:p="${NS_URI.p}"/>`
    const e2 = await importOffice('x.bin', await writeZip(pkg('ppt/presentation.xml', pres))).catch(
      (e) => e,
    )
    expect(String(e2?.message ?? '')).not.toContain('not a Word, Excel or PowerPoint')
    expect(readDocx).not.toHaveBeenCalled()
  })

  test('uses the extension when neither content type nor folder says what it is', async () => {
    const file = await writeZip(pkg('main/doc.xml', docXml))
    expect((await importOffice('Notes.docx', file)).kind).toBe('doc')
    expect((await errorOf(importOffice('notes.bin', file))).message).toBe(
      'This file is not a Word, Excel or PowerPoint document.',
    )
  })

  test('content types are matched against the main part, case-insensitively', async () => {
    const types = `<Types xmlns="${NS_URI.types}"><Override PartName="/MAIN/DOC.XML" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    expect((await importOffice('a.bin', await writeZip(pkg('main/doc.xml', docXml, types)))).kind).toBe(
      'doc',
    )
  })
})

describe('reader failures', () => {
  test('a plain error from a reader becomes a corrupt-archive error with its message', async () => {
    readDocx.mockRejectedValueOnce(new Error('Unexpected table layout'))
    const e = await errorOf(importOffice('a.docx', await writeZip(pkg('word/document.xml', docXml))))
    expect(e).toBeInstanceOf(ConversionError)
    expect(e).toMatchObject({ code: 'corrupt-archive', message: 'Unexpected table layout' })
  })

  test('an error without a message gets a generic one', async () => {
    readDocx.mockRejectedValueOnce(new Error(''))
    const e = await errorOf(importOffice('a.docx', await writeZip(pkg('word/document.xml', docXml))))
    expect(e).toMatchObject({ code: 'corrupt-archive', message: 'The file could not be converted.' })
  })

  test('a converted file that fails validation is refused', async () => {
    readDocx.mockResolvedValueOnce({ file: { ...blankDoc(), tabs: 'nope' }, report: emptyReport() })
    const e = await errorOf(importOffice('a.docx', await writeZip(pkg('word/document.xml', docXml))))
    expect(e.code).toBe('corrupt-archive')
    expect(e.message).toMatch(/^The converted file did not pass validation: /)
    readDocx.mockResolvedValueOnce({ file: { ...blankDoc(), version: 99 }, report: emptyReport() })
    const e2 = await errorOf(importOffice('a.docx', await writeZip(pkg('word/document.xml', docXml))))
    expect(e2.message).toBe('The converted file did not pass validation.')
  })
})

describe('export', () => {
  test('refuses files from a newer format version', async () => {
    await expect(exportOffice({ ...blankDoc(), version: 99 } as never, 'x')).rejects.toThrow(
      'Only valid DevDrive files can be exported.',
    )
  })
})
