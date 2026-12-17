import { describe, expect, test } from 'vitest'
import { blankSheet } from '../model/defaults'
import {
  classifyHref,
  createLiveLink,
  linkActivation,
  linkChart,
  linkStatus,
  refreshLink,
  visibilityNote,
  type ChartObject,
} from './links'

const UUID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'
const T0 = new Date('2026-03-01T10:00:00Z')
const snapshot = (): ChartObject => ({
  type: 'bar',
  title: 'T',
  labels: ['a'],
  series: [{ name: 'S', values: [1] }],
})

describe('link edge cases', () => {
  test('linkStatus accepts a Date for "now"', () => {
    const link = createLiveLink(
      { item: UUID, tab: 't', range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' } },
      T0,
    )
    expect(linkStatus(link, new Date(T0.getTime() + 1000))).toBe('fresh')
  })

  test('a chart-data failure keeps the snapshot and reports an error', async () => {
    const file = blankSheet()
    const tab = file.tabs[0]
    const chart = linkChart(
      snapshot(),
      createLiveLink(
        {
          item: UUID,
          tab: tab.id,
          range: { r0: tab.rows[0], c0: tab.cols[0], r1: tab.rows[1], c1: tab.cols[0] },
        },
        T0,
      ),
    )
    const r = await refreshLink(
      chart,
      {
        loadSheet: async () => file,
        chartData: () => {
          throw new Error('bad range')
        },
      },
      T0,
    )
    expect(r).toMatchObject({ ok: false, failure: 'error', status: 'stale', chart })
  })

  test('refresh falls back to positional and spec colors for unmatched series', async () => {
    const file = blankSheet()
    const tab = file.tabs[0]
    const chart = linkChart(
      { ...snapshot(), series: [{ name: 'Old', values: [1], color: '#111111' }] },
      createLiveLink(
        {
          item: UUID,
          tab: tab.id,
          range: { r0: tab.rows[0], c0: tab.cols[0], r1: tab.rows[1], c1: tab.cols[1] },
        },
        T0,
      ),
    )
    const r = await refreshLink(
      chart,
      {
        loadSheet: async () => file,
        chartData: () => ({
          labels: ['x'],
          series: [
            { name: 'A', values: [1] },
            { name: 'B', values: [2] },
          ],
        }),
      },
      T0,
    )
    expect(r.ok).toBe(true)
    expect(r.chart.series[0].color).toBe('#111111')
    // The generated spec's colors come from the chart's own series, so B has no color at all.
    expect(r.chart.series[1]).toEqual({ name: 'B', values: [2] })
  })

  test('visibilityNote with an unreadable refresh time', () => {
    const chart: ChartObject = {
      ...snapshot(),
      source: { item: UUID, tab: 't', range: { r0: 'a', c0: 'b', r1: 'a', c1: 'b' }, refreshed: 'nope' },
    }
    expect(visibilityNote(chart, 'document')).toContain('Last refreshed unknown.')
    expect(visibilityNote(chart)).toContain('this presentation')
  })

  test('classifyHref with missing hrefs and an unparseable origin', () => {
    expect(classifyHref(undefined as unknown as string)).toBe('unsafe')
    expect(classifyHref('https://a.example/x', 'not a url')).toBe('unsafe')
    expect(classifyHref('https://a.example/x', 'https://a.example')).toBe('internal')
  })

  test('linkActivation names the address of mailto and tel links', () => {
    expect(linkActivation('mailto:ann@example.com')).toMatchObject({
      kind: 'external',
      host: 'ann@example.com',
      confirm: 'Open ann@example.com? This link leaves DevDrive.',
    })
    expect(linkActivation('tel:+15550100')).toMatchObject({ host: '+15550100' })
    expect(linkActivation(null as unknown as string)).toMatchObject({ kind: 'unsafe', href: null })
  })
})
