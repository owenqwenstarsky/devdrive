// Office exchange entry points: DOCX, XLSX and PPTX import and export with a conversion report.
//
// Import reads the upload without modifying it (the original stays a normal Drive file the person can
// download at any time), enforces archive, XML and time limits, ignores macros and active content,
// never fetches external resources, converts to a native file that validates against the v2 schema
// and fits the storage limits, and returns a report of what was editable, approximated, preserved or
// unsupported. Markdown and CSV are handled by the Docs and Sheets editors.
//
// These functions are pure and run in a worker, the main thread or Node alike.
import { inspect, measure } from '../model/validate'
import type { DocFile, NativeFile, SheetFile, SlidesFile } from '../model/v2'
import { readDocx, writeDocx } from './docx'
import { readXlsx, writeXlsx } from './xlsx'
import { readPptx, writePptx } from './pptx'
import { Budget, ConversionError, limitsWith, type OfficeLimits } from './limits'
import {
  mergeReports,
  ORIGINAL_FILE,
  ReportBuilder,
  summarizeReport,
  type ConversionReport,
} from './report'
import { OpcPackage, parseXml, kids, scanPackage } from './xml'
import { writeZip, ZipReader } from './zip'

export type OfficeKind = 'doc' | 'sheet' | 'slides'
export type OfficeOptions = {
  limits?: Partial<OfficeLimits>
  signal?: AbortSignal
  /** Clock for the time budget (tests). */
  now?: () => number
}
export type ImportResult = { kind: OfficeKind; file: NativeFile; report: ConversionReport }
export type ExportResult = { bytes: Uint8Array; filename: string; report: ConversionReport }

const EXT: Record<string, OfficeKind> = {
  docx: 'doc',
  docm: 'doc',
  dotx: 'doc',
  dotm: 'doc',
  xlsx: 'sheet',
  xlsm: 'sheet',
  xltx: 'sheet',
  xltm: 'sheet',
  pptx: 'slides',
  pptm: 'slides',
  potx: 'slides',
  potm: 'slides',
  ppsx: 'slides',
  ppsm: 'slides',
}
export const OFFICE_EXTENSIONS: Record<OfficeKind, string> = {
  doc: 'docx',
  sheet: 'xlsx',
  slides: 'pptx',
}
export const OFFICE_MIME: Record<OfficeKind, string> = {
  doc: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  sheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  slides: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

/** Kind suggested by a file name's extension, or null when it is not an Office Open XML file. */
export function officeKind(name: string): OfficeKind | null {
  const ext = /\.([a-z]+)$/i.exec(name.trim())?.[1]?.toLowerCase()
  return (ext && EXT[ext]) || null
}

/** True when `importOffice` can convert a file with this name. */
export const canImport = (name: string) => officeKind(name) !== null

async function detectKind(pkg: OpcPackage, name: string): Promise<{ kind: OfficeKind; main: string }> {
  const main = await pkg.main()
  const types = await pkg.zip.text('[Content_Types].xml')
  let type = ''
  if (types && main) {
    const root = parseXml(types, { budget: pkg.budget })
    type =
      kids(root, 'Override').find(
        (o) => (o.attrs.PartName ?? '').replace(/^\//, '').toLowerCase() === main.toLowerCase(),
      )?.attrs.ContentType ?? ''
  }
  const byType: OfficeKind | null = /wordprocessingml/.test(type)
    ? 'doc'
    : /spreadsheetml/.test(type)
      ? 'sheet'
      : /presentationml/.test(type)
        ? 'slides'
        : main?.startsWith('word/')
          ? 'doc'
          : main?.startsWith('xl/')
            ? 'sheet'
            : main?.startsWith('ppt/')
              ? 'slides'
              : null
  const kind = byType ?? officeKind(name)
  if (!kind || !main)
    throw new ConversionError(
      'unsupported-archive',
      'This file is not a Word, Excel or PowerPoint document.',
    )
  return { kind, main }
}

async function convert(name: string, bytes: Uint8Array, options: OfficeOptions): Promise<ImportResult> {
  const budget = new Budget(limitsWith(options.limits), options.signal, options.now)
  const zip = ZipReader.open(bytes, budget)
  const pkg = new OpcPackage(zip, budget)
  const { kind } = await detectKind(pkg, name)
  const pre = new ReportBuilder()
  await scanPackage(pkg, pre)
  const expected = officeKind(name)
  if (expected && expected !== kind)
    pre.approximated(
      'File type',
      1,
      'The file’s content does not match its extension; converted by content.',
    )
  let result: { file: NativeFile; report: ConversionReport }
  try {
    result =
      kind === 'doc' ? await readDocx(pkg) : kind === 'sheet' ? await readXlsx(pkg) : await readPptx(pkg)
  } catch (e) {
    if (e instanceof ConversionError) throw e
    throw new ConversionError(
      'corrupt-archive',
      (e as Error).message || 'The file could not be converted.',
    )
  }
  budget.checkNow()
  const check = inspect(result.file, kind)
  if (check.status !== 'ok')
    throw new ConversionError(
      'corrupt-archive',
      'The converted file did not pass validation' +
        (check.status === 'invalid' ? ': ' + check.issues.slice(0, 3).join('; ') : '.'),
    )
  const size = measure(JSON.stringify(result.file))
  if (!size.ok)
    throw new ConversionError(
      'output-too-large',
      'The converted file would be ' +
        Math.round(size.body / 1_000_000) +
        ' MB, over the 4 MB limit for native files. Keep the original or split it.',
    )
  const original = new ReportBuilder().preserved(
    ORIGINAL_FILE,
    1,
    'The uploaded file is not modified and stays available to download. The native copy is a separate file.',
  )
  return { kind, file: result.file, report: mergeReports(original.build(), pre.build(), result.report) }
}

/**
 * Convert a DOCX, XLSX or PPTX upload to a native file. Throws `ConversionError` (with a message safe
 * to show) for unsupported, damaged, oversized or unsafe files. `bytes` is never modified.
 */
export async function importOffice(
  name: string,
  bytes: Uint8Array,
  options: OfficeOptions = {},
): Promise<ImportResult> {
  return convert(name, bytes, options)
}

/** Run the conversion and return only the report and summary, for the preview before converting. */
export async function previewImport(
  name: string,
  bytes: Uint8Array,
  options: OfficeOptions = {},
): Promise<{ kind: OfficeKind; report: ConversionReport; summary: string }> {
  const { kind, report } = await convert(name, bytes, options)
  return { kind, report, summary: summarizeReport(report) }
}

/** Download name for an export: the base name with the Office extension for the kind. */
export function exportName(name: string, kind: OfficeKind) {
  const base =
    name
      .trim()
      .replace(/\.(docx?|xlsx?|pptx?|md|csv|txt)$/i, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
      .slice(0, 200) || 'Untitled'
  return base + '.' + OFFICE_EXTENSIONS[kind]
}

/** Convert a native file to DOCX, XLSX or PPTX with a report of what changed. */
export async function exportOffice(
  file: NativeFile,
  name: string,
  options: { compress?: boolean } = {},
): Promise<ExportResult> {
  const check = inspect(file, file.kind)
  if (check.status !== 'ok' || check.version !== 2)
    throw new Error(
      'Only valid DevDrive files can be exported' +
        (check.status === 'invalid' ? ': ' + check.issues.slice(0, 3).join('; ') : '.'),
    )
  const title = name.replace(/\.[a-z]+$/i, '')
  const { files, report } =
    file.kind === 'doc'
      ? writeDocx(file as DocFile, title)
      : file.kind === 'sheet'
        ? writeXlsx(file as SheetFile, title)
        : writePptx(file as SlidesFile, title)
  const bytes = await writeZip(files, { compress: options.compress })
  return { bytes, filename: exportName(name, file.kind), report }
}

/** Report for an export without keeping the bytes, for the preview before downloading. */
export async function previewExport(file: NativeFile, name: string) {
  const { filename, report } = await exportOffice(file, name, { compress: false })
  return { filename, report, summary: summarizeReport(report) }
}

export { ConversionError, ORIGINAL_FILE, summarizeReport }
