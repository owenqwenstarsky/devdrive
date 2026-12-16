import { describe, expect, test, vi } from 'vitest'
import { blankSheet } from '../model/defaults'
import type { SheetFile } from '../model/v2'
import {
  classifyHref,
  createLiveLink,
  linkActivation,
  linkChart,
  linkStatus,
  needsConfirmation,
  refreshLink,
  STALE_AFTER_MS,
  unlink,
  visibilityNote,
  type ChartObject,
  type RefreshDeps,
} from './links'

const UUID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'
const T0 = new Date('2026-03-01T10:00:00Z')

function sheet(): SheetFile {
  const s = blankSheet()
  const tab = s.tabs[0]
  tab.charts = [
    {
      id: 'ch1',
      type: 'line',
      source: {
        range: { r0: tab.rows[0], c0: tab.cols[0], r1: tab.rows[2], c1: tab.cols[1] },
        headers: true,
        series: 'columns',
      },
      title: 'Trend',
      colors: ['#112233'],
      legend: 'bottom',
      position: { row: tab.rows[0], col: tab.cols[3], dx: 0, dy: 0, w: 480, h: 300 },
    },
  ]
  return s
}

const snapshot = (): ChartObject => ({
  type: 'line',
  title: 'Trend',
  labels: ['a', 'b'],
  series: [{ name: 'S', values: [1, 2], color: '#abcdef' }],
})

describe('live links', () => {
  test('createLiveLink records the source and refresh time', () => {
    const range = { r0: 'r1', c0: 'c1', r1: 'r2', c1: 'c2' }
    const link = createLiveLink({ item: UUID, tab: 't1', range, chart: 'ch1' }, T0)
    expect(link).toEqual({ item: UUID, tab: 't1', range, chart: 'ch1', refreshed: T0.toISOString() })
    expect(link.range).not.toBe(range)
    expect(() => createLiveLink({ item: 'not-an-id', tab: 't', range })).toThrow()
  })

  test('linkStatus reports fresh, stale, denied and unlinked', () => {
    const link = createLiveLink(
      { item: UUID, tab: 't', range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' } },
      T0,
    )
    expect(linkStatus(undefined)).toBe('unlinked')
    expect(linkStatus(link, T0.getTime() + 1000)).toBe('fresh')
    expect(linkStatus(link, T0.getTime() + STALE_AFTER_MS + 1)).toBe('stale')
    expect(linkStatus(link, T0, 'denied')).toBe('denied')
    expect(linkStatus(link, T0, 'missing')).toBe('stale')
    expect(linkStatus({ ...link, refreshed: 'garbage' }, T0)).toBe('stale')
  })

  test('refresh replaces values, keeps series colors and updates the time', async () => {
    const file = sheet()
    const tab = file.tabs[0]
    const chart = linkChart(
      snapshot(),
      createLiveLink({ item: UUID, tab: tab.id, range: tab.charts[0].source.range, chart: 'ch1' }, T0),
    )
    const deps: RefreshDeps = {
      loadSheet: vi.fn(async () => file),
      chartData: vi.fn(() => ({
        labels: ['x', 'y', 'z'],
        series: [
          { name: 'S', values: [5, Number.NaN, 7] },
          { name: 'New', values: [1, 2, 3] },
        ],
      })),
    }
    const later = new Date(T0.getTime() + 3600_000)
    const r = await refreshLink(chart, deps, later)
    expect(r.ok).toBe(true)
    expect(deps.loadSheet).toHaveBeenCalledWith(UUID)
    expect(r.chart.labels).toEqual(['x', 'y', 'z'])
    expect(r.chart.series[0]).toEqual({ name: 'S', values: [5, null, 7], color: '#abcdef' })
    expect(r.chart.series[1].values).toEqual([1, 2, 3])
    expect(r.chart.source!.refreshed).toBe(later.toISOString())
    // The input chart is untouched.
    expect(chart.labels).toEqual(['a', 'b'])
  })

  test('refresh without a source chart charts the linked range', async () => {
    const file = sheet()
    const tab = file.tabs[0]
    const chart = linkChart(
      snapshot(),
      createLiveLink({ item: UUID, tab: tab.id, range: tab.charts[0].source.range }, T0),
    )
    const chartData = vi.fn<RefreshDeps['chartData']>(() => ({
      labels: ['q'],
      series: [{ name: 'S', values: [9] }],
    }))
    const r = await refreshLink(chart, { loadSheet: async () => file, chartData }, T0)
    expect(r.ok).toBe(true)
    expect(chartData.mock.calls[0][2]).toMatchObject({
      type: 'line',
      source: { range: tab.charts[0].source.range },
    })
  })

  test.each([
    ['denied', async () => 'denied' as const, 'denied'],
    ['missing', async () => 'missing' as const, 'missing'],
    [
      'error',
      async () => {
        throw new Error('offline')
      },
      'error',
    ],
  ])('a %s source keeps the last snapshot', async (_name, loadSheet, failure) => {
    const chart = linkChart(
      snapshot(),
      createLiveLink({ item: UUID, tab: 't', range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' } }, T0),
    )
    const r = await refreshLink(chart, { loadSheet, chartData: () => ({ labels: [], series: [] }) }, T0)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.failure).toBe(failure)
    expect(r.chart).toBe(chart)
    expect(r.message).toMatch(/kept/)
  })

  test('a deleted tab or chart counts as missing; snapshots cannot refresh', async () => {
    const file = sheet()
    const deps: RefreshDeps = {
      loadSheet: async () => file,
      chartData: () => ({ labels: [], series: [] }),
    }
    const noTab = linkChart(
      snapshot(),
      createLiveLink({ item: UUID, tab: 'gone', range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' } }, T0),
    )
    expect(await refreshLink(noTab, deps, T0)).toMatchObject({ ok: false, failure: 'missing' })
    const noChart = linkChart(
      snapshot(),
      createLiveLink(
        {
          item: UUID,
          tab: file.tabs[0].id,
          chart: 'gone',
          range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' },
        },
        T0,
      ),
    )
    expect(await refreshLink(noChart, deps, T0)).toMatchObject({ ok: false, failure: 'missing' })
    expect(await refreshLink(snapshot(), deps, T0)).toMatchObject({ ok: false, status: 'unlinked' })
  })

  test('unlink keeps values as a snapshot', () => {
    const chart = linkChart(
      snapshot(),
      createLiveLink({ item: UUID, tab: 't', range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' } }, T0),
    )
    const out = unlink(chart)
    expect(out.source).toBeUndefined()
    expect(out.series).toEqual(chart.series)
  })

  test('visibility notes explain who can see embedded values', () => {
    expect(visibilityNote(snapshot(), 'document')).toMatch(
      /Anyone who can view the document can see them.*snapshot/,
    )
    const linked = linkChart(
      snapshot(),
      createLiveLink({ item: UUID, tab: 't', range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' } }, T0),
    )
    expect(visibilityNote(linked)).toMatch(/linked.*Last refreshed 2026-03-01 10:00 UTC/)
  })
})

describe('external links', () => {
  test.each([
    ['#heading', 'internal'],
    ['/drive/folder', 'internal'],
    ['devdrive:item/1', 'internal'],
    ['https://drive.example.com/x', 'internal'],
    ['https://example.org/', 'external'],
    ['mailto:a@b.c', 'external'],
    ['tel:+123', 'external'],
    ['//evil.example', 'unsafe'],
    ['javascript:alert(1)', 'unsafe'],
    ['data:text/html,x', 'unsafe'],
    ['file:///etc/passwd', 'unsafe'],
    ['', 'unsafe'],
  ])('classifies %s as %s', (href, kind) => {
    expect(classifyHref(href, 'https://drive.example.com')).toBe(kind)
  })

  test('external activation requires confirmation naming the host', () => {
    expect(linkActivation('https://example.org/path?q=1')).toEqual({
      kind: 'external',
      href: 'https://example.org/path?q=1',
      host: 'example.org',
      confirm: 'Open example.org? This link leaves DevDrive.',
    })
    expect(linkActivation('#top')).toEqual({ kind: 'internal', href: '#top' })
    expect(linkActivation('javascript:x')).toMatchObject({ kind: 'unsafe', href: null })
    expect(needsConfirmation('https://example.org')).toBe(true)
    expect(needsConfirmation('/x')).toBe(false)
  })
})
