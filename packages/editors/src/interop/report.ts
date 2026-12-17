// Conversion reports. Every Office import and export inventories what happened to each feature it met
// so nothing unsupported disappears silently. The shell's ImportPreview shows the report before the
// person confirms, with cancel, native copy and original download.
//
//   editable      converted to native content that can be edited normally
//   approximated  converted, but appearance or behavior differs from the source
//   preserved     kept as-is but not editable here (for example, a formula DevDrive cannot calculate)
//   unsupported   not converted; the content is absent from the result (the original upload keeps it)

export type FeatureStatus = 'editable' | 'approximated' | 'preserved' | 'unsupported'
export type ReportItem = { feature: string; status: FeatureStatus; count: number; note?: string }
export type ConversionReport = { items: ReportItem[] }

const ORDER: FeatureStatus[] = ['unsupported', 'approximated', 'preserved', 'editable']

/** Item every import report carries: the upload itself is never modified and stays downloadable. */
export const ORIGINAL_FILE = 'Original file'
const isLoss = (i: ReportItem) => i.status !== 'editable' && i.feature !== ORIGINAL_FILE

/** Accumulates report items, merging repeated features with the same status. */
export class ReportBuilder {
  private map = new Map<string, ReportItem>()
  add(feature: string, status: FeatureStatus, count = 1, note?: string) {
    if (count <= 0) return this
    const key = status + '\u0000' + feature
    const prev = this.map.get(key)
    if (prev) {
      prev.count += count
      if (note && !prev.note) prev.note = note
    } else this.map.set(key, { feature, status, count, ...(note ? { note } : {}) })
    return this
  }
  editable(feature: string, count = 1, note?: string) {
    return this.add(feature, 'editable', count, note)
  }
  approximated(feature: string, count = 1, note?: string) {
    return this.add(feature, 'approximated', count, note)
  }
  preserved(feature: string, count = 1, note?: string) {
    return this.add(feature, 'preserved', count, note)
  }
  unsupported(feature: string, count = 1, note?: string) {
    return this.add(feature, 'unsupported', count, note)
  }
  has(feature: string, status?: FeatureStatus) {
    for (const i of this.map.values())
      if (i.feature === feature && (!status || i.status === status)) return true
    return false
  }
  build(): ConversionReport {
    return sortReport({ items: [...this.map.values()].map((i) => ({ ...i })) })
  }
}

export const emptyReport = (): ConversionReport => ({ items: [] })

function sortReport(r: ConversionReport): ConversionReport {
  return {
    items: r.items
      .slice()
      .sort(
        (a, b) =>
          ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.feature.localeCompare(b.feature),
      ),
  }
}

/** Combine reports, summing counts for the same feature and status. */
export function mergeReports(...reports: ConversionReport[]): ConversionReport {
  const b = new ReportBuilder()
  for (const r of reports) for (const i of r.items) b.add(i.feature, i.status, i.count, i.note)
  return b.build()
}

/** Items whose status is not `editable` (except the original-file notice): what to review before converting. */
export const reportLosses = (r: ConversionReport) => r.items.filter(isLoss)
export const hasLosses = (r: ConversionReport) => r.items.some(isLoss)
/** Number of distinct features with a status (the original-file notice is not counted). */
export const countStatus = (r: ConversionReport, status: FeatureStatus) =>
  r.items.filter((i) => i.status === status && i.feature !== ORIGINAL_FILE).length

/**
 * One-line summary: "3 features approximated, 1 unsupported". Counts distinct features, not
 * occurrences. Returns "All features converted" when there are no losses.
 */
export function summarizeReport(r: ConversionReport): string {
  const parts: string[] = []
  const approx = countStatus(r, 'approximated'),
    preserved = countStatus(r, 'preserved'),
    unsupported = countStatus(r, 'unsupported')
  const total = approx + preserved + unsupported
  if (!total) return 'All features converted'
  const noun = (n: number) => (n === 1 ? 'feature' : 'features')
  let first = true
  const push = (n: number, label: string) => {
    if (!n) return
    parts.push(first ? n + ' ' + noun(n) + ' ' + label : n + ' ' + label)
    first = false
  }
  push(approx, 'approximated')
  push(preserved, 'preserved only')
  push(unsupported, 'unsupported')
  return parts.join(', ')
}

/** Plain-text listing for logs, downloads or accessibility announcements. */
export function describeReport(r: ConversionReport): string[] {
  return sortReport(r).items.map(
    (i) => i.feature + ' (' + i.count + '): ' + i.status + (i.note ? ' — ' + i.note : ''),
  )
}
