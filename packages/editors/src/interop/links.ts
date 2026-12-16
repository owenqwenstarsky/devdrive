// Chart live links and external link activation.
//
// A chart pasted into Docs or Slides is a snapshot by default: its values are copied into the
// destination and never change. A person may instead create an explicit live link, which records the
// source spreadsheet, tab and range plus the time of the last refresh. Refreshing always goes through
// the caller's loader, which enforces the viewer's access to the source; when access is denied or the
// source is gone, the last authorized snapshot stays in place and the link reports why.
//
// Embedded values are visible to everyone who can view the destination, whether or not they can open
// the source spreadsheet. `visibilityNote` explains this in the UI.
import { newId } from '../model/ids'
import type { ChartSpec, RangeRef, SheetFile, SlideObject } from '../model/v2'

export type ChartObject = NonNullable<SlideObject['chart']>
export type LinkSource = NonNullable<ChartObject['source']>
export type ChartData = { labels: string[]; series: { name: string; values: (number | null)[] }[] }
export type LinkStatus = 'fresh' | 'stale' | 'unlinked' | 'denied'

/** A link older than this is reported as stale (it may still match the source). */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000

/** Build the `source` of a live link. Call only after the person explicitly chose a live link. */
export function createLiveLink(
  source: { item: string; tab: string; range: RangeRef; chart?: string },
  now: Date = new Date(),
): LinkSource {
  if (!/^[0-9a-f-]{36}$/i.test(source.item)) throw new Error('A live link needs a Drive spreadsheet ID')
  return {
    item: source.item,
    tab: source.tab,
    range: { ...source.range },
    ...(source.chart ? { chart: source.chart } : {}),
    refreshed: now.toISOString(),
  }
}

/** Attach a live link to a chart object (keeps the current values as the snapshot). */
export function linkChart(chart: ChartObject, source: LinkSource): ChartObject {
  return { ...chart, source }
}

/**
 * Status of a chart's link. `failure` is the outcome of the most recent refresh attempt, kept by the
 * caller (it is not stored in the file).
 */
export function linkStatus(
  link: LinkSource | null | undefined,
  now: Date | number = Date.now(),
  failure?: RefreshFailure | null,
  staleAfterMs = STALE_AFTER_MS,
): LinkStatus {
  if (!link) return 'unlinked'
  if (failure === 'denied') return 'denied'
  if (failure) return 'stale'
  const refreshed = Date.parse(link.refreshed)
  if (!Number.isFinite(refreshed)) return 'stale'
  const t = typeof now === 'number' ? now : now.getTime()
  return t - refreshed > staleAfterMs ? 'stale' : 'fresh'
}

export type RefreshFailure = 'denied' | 'missing' | 'error'
export type RefreshDeps = {
  /** Load the source spreadsheet with the current viewer's permissions. */
  loadSheet: (item: string) => Promise<SheetFile | 'denied' | 'missing'>
  /** Compute chart data for a spec on a tab (the Sheets engine's evaluator). */
  chartData: (file: SheetFile, tabId: string, spec: ChartSpec) => ChartData
}
export type RefreshResult =
  | { ok: true; chart: ChartObject; status: 'fresh' }
  | {
      ok: false
      chart: ChartObject
      status: LinkStatus
      failure: RefreshFailure | 'unlinked'
      message: string
    }

const MESSAGES: Record<RefreshFailure, string> = {
  denied: 'You no longer have access to the source spreadsheet. The last values you could see are kept.',
  missing: 'The source spreadsheet, tab or chart was deleted. The last values are kept.',
  error: 'The chart could not be refreshed. The last values are kept. Try again later.',
}

const finite = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * Refresh a linked chart from its source. Never discards the existing snapshot on failure. The
 * returned chart has the new values, existing series colors (matched by name) and a new refresh time.
 */
export async function refreshLink(
  chart: ChartObject,
  deps: RefreshDeps,
  now: Date = new Date(),
): Promise<RefreshResult> {
  const link = chart.source
  if (!link)
    return {
      ok: false,
      chart,
      status: 'unlinked',
      failure: 'unlinked',
      message: 'This chart is a snapshot. Link it to a spreadsheet to refresh it.',
    }
  const fail = (failure: RefreshFailure): RefreshResult => ({
    ok: false,
    chart,
    status: linkStatus(link, now, failure),
    failure,
    message: MESSAGES[failure],
  })
  let file: SheetFile | 'denied' | 'missing'
  try {
    file = await deps.loadSheet(link.item)
  } catch {
    return fail('error')
  }
  if (file === 'denied') return fail('denied')
  if (file === 'missing') return fail('missing')
  const tab = file.tabs.find((t) => t.id === link.tab)
  if (!tab) return fail('missing')
  let spec = link.chart ? tab.charts.find((c) => c.id === link.chart) : undefined
  if (link.chart && !spec) return fail('missing')
  // Without a source chart, chart the linked range with the destination's chart type.
  spec ??= {
    id: newId('ch'),
    type: chart.type,
    source: { range: link.range, headers: true, series: 'columns' },
    title: chart.title,
    colors: chart.series.map((s) => s.color).filter((c): c is string => !!c),
    legend: 'bottom',
    position: { row: link.range.r0, col: link.range.c0, dx: 0, dy: 0, w: 480, h: 300 },
  }
  let data: ChartData
  try {
    data = deps.chartData(file, tab.id, spec)
  } catch {
    return fail('error')
  }
  const colors = new Map(chart.series.map((s) => [s.name, s.color]))
  const next: ChartObject = {
    ...chart,
    labels: data.labels.slice(0, 10_000).map((l) => String(l).slice(0, 500)),
    series: data.series.slice(0, 50).map((s, i) => {
      const color = colors.get(s.name) ?? chart.series[i]?.color ?? spec.colors[i]
      return {
        name: String(s.name).slice(0, 500),
        values: s.values.slice(0, 10_000).map(finite),
        ...(color ? { color } : {}),
      }
    }),
    source: { ...link, range: { ...spec.source.range }, refreshed: now.toISOString() },
  }
  return { ok: true, chart: next, status: 'fresh' }
}

/** Remove the live link, keeping the current values as a snapshot. */
export function unlink(chart: ChartObject): ChartObject {
  const { source: _source, ...rest } = chart
  return rest
}

/** Who can see a chart's embedded values, for the chart's properties panel and paste notice. */
export function visibilityNote(
  chart: ChartObject,
  container: 'document' | 'presentation' = 'presentation',
) {
  const base =
    'The values in this chart are stored in this ' +
    container +
    '. Anyone who can view the ' +
    container +
    ' can see them, even without access to the source spreadsheet.'
  if (!chart.source) return base + ' It is a snapshot and does not change when the spreadsheet does.'
  const when = new Date(chart.source.refreshed)
  const stamp = Number.isFinite(when.getTime())
    ? when.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
    : 'unknown'
  return (
    base +
    ' It is linked to a spreadsheet; refreshing requires access to that spreadsheet and replaces the stored values. Last refreshed ' +
    stamp +
    '.'
  )
}

/* ───────────────────────── External links ───────────────────────── */

export type LinkKind = 'internal' | 'external' | 'unsafe'

/**
 * Classify an href. Internal: in-document anchors, DevDrive paths and same-origin URLs. External:
 * other http(s), mailto and tel links. Unsafe: anything else (javascript:, data:, file:, ...).
 */
export function classifyHref(href: string, origin?: string): LinkKind {
  const h = (href ?? '').trim()
  if (!h || h.length > 2000) return 'unsafe'
  if (h.startsWith('#') || /^devdrive:/i.test(h)) return 'internal'
  if (h.startsWith('/') && !h.startsWith('//')) return 'internal'
  if (/^(mailto|tel):/i.test(h)) return 'external'
  if (!/^https?:\/\//i.test(h)) return 'unsafe'
  if (origin) {
    try {
      if (new URL(h).origin === new URL(origin).origin) return 'internal'
    } catch {
      return 'unsafe'
    }
  }
  return 'external'
}

export type Activation =
  | { kind: 'internal'; href: string }
  | { kind: 'external'; href: string; confirm: string; host: string }
  | { kind: 'unsafe'; href: null; reason: string }

/**
 * What to do when a person activates a link inside an editor. Links are inert while editing; external
 * links need an explicit confirmation naming the destination, internal links navigate directly, unsafe
 * schemes never open.
 */
export function linkActivation(href: string, origin?: string): Activation {
  const kind = classifyHref(href, origin)
  const h = (href ?? '').trim()
  if (kind === 'unsafe')
    return { kind, href: null, reason: 'This link uses a scheme DevDrive does not open.' }
  if (kind === 'internal') return { kind, href: h }
  let host = h
  try {
    host = /^https?:/i.test(h) ? new URL(h).host : h.replace(/^(mailto|tel):/i, '')
  } catch {
    /* keep raw */
  }
  return { kind, href: h, host, confirm: 'Open ' + host + '? This link leaves DevDrive.' }
}

/** True when activating `href` must be confirmed first (every non-DevDrive destination). */
export const needsConfirmation = (href: string, origin?: string) =>
  classifyHref(href, origin) !== 'internal'
