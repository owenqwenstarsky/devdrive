// @vitest-environment jsdom
// Videos formatting: lengths, relative dates, counts, speeds, time left, card state lines and watched bars.
import { describe, expect, it } from 'vitest'
import type { VideoCard } from '../../../contracts/src/videos'
import {
  ago,
  compact,
  date,
  duration,
  eta,
  phaseNames,
  plural,
  speed,
  spokenDuration,
  goneReason,
  stateLabel,
  watchedFraction,
} from './format'

type StateBits = Pick<VideoCard, 'state' | 'download' | 'item' | 'gone' | 'trashed'>
const bits = (over: Partial<StateBits> = {}): StateBits => ({
  state: 'done',
  download: null,
  item: 'f1',
  gone: null,
  ...over,
})

describe('duration', () => {
  it('formats minutes and hours with padding', () => {
    expect(duration(0)).toBe('0:00')
    expect(duration(245)).toBe('4:05')
    expect(duration(3723)).toBe('1:02:03')
    expect(duration(59.9)).toBe('0:59')
  })
  it('clamps negatives and ignores missing or non-finite lengths', () => {
    expect(duration(-5)).toBe('0:00')
    expect(duration(null)).toBe('')
    expect(duration(undefined)).toBe('')
    expect(duration(Infinity)).toBe('')
    expect(duration(NaN)).toBe('')
  })
})

describe('spokenDuration', () => {
  it('names each non-zero unit with plurals', () => {
    expect(spokenDuration(3723)).toBe('1 hour 2 minutes 3 seconds')
    expect(spokenDuration(7260)).toBe('2 hours 1 minute')
    expect(spokenDuration(1)).toBe('1 second')
  })
  it('says zero seconds for nothing or less', () => {
    expect(spokenDuration(0)).toBe('0 seconds')
    expect(spokenDuration(-10)).toBe('0 seconds')
  })
})

describe('ago', () => {
  const now = Date.parse('2026-12-19T12:00:00Z')
  const before = (seconds: number) => new Date(now - seconds * 1000).toISOString()
  it('picks the largest unit that fits', () => {
    expect(ago(before(3 * 7 * 86400), now)).toBe('3 weeks ago')
    expect(ago(before(2 * 365 * 86400), now)).toBe('2 years ago')
    expect(ago(before(2 * 30 * 86400), now)).toBe('2 months ago')
    expect(ago(before(86400), now)).toBe('yesterday')
    expect(ago(before(5 * 3600), now)).toBe('5 hours ago')
    expect(ago(before(120), now)).toBe('2 minutes ago')
  })
  it('handles future times and the last minute', () => {
    expect(ago(new Date(now + 2 * 3600 * 1000).toISOString(), now)).toBe('in 2 hours')
    expect(ago(before(30), now)).toBe('just now')
  })
  it('is empty for missing or invalid times', () => {
    expect(ago(null, now)).toBe('')
    expect(ago(undefined)).toBe('')
    expect(ago('not a date', now)).toBe('')
  })
  it('defaults to the current time', () => {
    expect(ago(new Date().toISOString())).toBe('just now')
  })
})

describe('date', () => {
  it('formats a medium date', () => {
    const iso = '2026-12-16T12:00:00Z'
    expect(date(iso)).toBe(new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }))
    expect(date(iso)).toContain('2026')
  })
  it('is empty for missing or invalid times', () => {
    expect(date(null)).toBe('')
    expect(date(undefined)).toBe('')
    expect(date('nope')).toBe('')
  })
})

describe('compact and plural', () => {
  it('shortens large counts', () => {
    expect(compact(999)).toBe('999')
    expect(compact(1234)).toBe('1.2K')
    expect(compact(3_400_000)).toBe('3.4M')
    expect(compact(0)).toBe('0')
    expect(compact(null)).toBe('')
    expect(compact(undefined)).toBe('')
  })
  it('pluralises with an optional irregular form', () => {
    expect(plural(1, 'video')).toBe('1 video')
    expect(plural(0, 'video')).toBe('0 videos')
    expect(plural(1200, 'video')).toBe('1,200 videos')
    expect(plural(2, 'person', 'people')).toBe('2 people')
  })
})

describe('phaseNames', () => {
  it('names every download phase', () => {
    expect(phaseNames.probing).toBe('Fetching info')
    expect(phaseNames.saving).toBe('Saving to Drive')
    expect(Object.keys(phaseNames)).toHaveLength(7)
  })
})

describe('speed', () => {
  it('scales through the units', () => {
    expect(speed(500)).toBe('500 B/s')
    expect(speed(1500)).toBe('1.5 KB/s')
    expect(speed(150_000)).toBe('150 KB/s')
    expect(speed(4_200_000)).toBe('4.2 MB/s')
    expect(speed(2_500_000_000)).toBe('2.5 GB/s')
    expect(speed(1e13)).toBe('10000 GB/s')
  })
  it('is empty without a speed', () => {
    expect(speed(0)).toBe('')
    expect(speed(null)).toBe('')
    expect(speed(undefined)).toBe('')
  })
})

describe('eta', () => {
  it('describes time left', () => {
    expect(eta(0)).toBe('under a minute left')
    expect(eta(59)).toBe('under a minute left')
    expect(eta(150)).toBe('3 min left')
    expect(eta(3900)).toBe('1 h 5 min left')
  })
  it('is empty when unknown', () => {
    expect(eta(null)).toBe('')
    expect(eta(undefined)).toBe('')
  })
})

describe('goneReason', () => {
  it('says what YouTube now says', () => {
    expect(goneReason('private')).toBe('YouTube says it’s private now.')
    expect(goneReason('removed')).toBe('YouTube says it was removed.')
    expect(goneReason('terminated')).toBe('YouTube says the channel’s account was terminated.')
    expect(goneReason('unavailable')).toBe('YouTube says it’s unavailable.')
    expect(goneReason('public')).toBe('YouTube says it’s unavailable.')
  })
})

describe('stateLabel', () => {
  it('shows In trash for an archived file in trash', () => {
    expect(stateLabel(bits({ item: null, trashed: true }))).toBe('In trash')
    // Gone from YouTube too: the file in trash is what matters here.
    expect(
      stateLabel(bits({ item: null, trashed: true, gone: { since: '', availability: 'removed' } })),
    ).toBe('In trash')
  })

  it('shows download progress when known', () => {
    expect(
      stateLabel(
        bits({
          state: 'downloading',
          download: { phase: 'video', progress: 0.427, speed: null, eta: null },
        }),
      ),
    ).toBe('Downloading 42%')
    expect(
      stateLabel(
        bits({
          state: 'downloading',
          download: { phase: 'video', progress: null, speed: null, eta: null },
        }),
      ),
    ).toBe('Downloading')
    expect(stateLabel(bits({ state: 'downloading', download: null }))).toBe('Downloading')
  })
  it('names the other states', () => {
    expect(stateLabel(bits({ state: 'queued' }))).toBe('Queued')
    expect(stateLabel(bits({ state: 'failed' }))).toBe('Failed')
    expect(stateLabel(bits({ state: 'ignored' }))).toBe('Ignored')
    expect(stateLabel(bits({ state: 'deleted' }))).toBe('Removed')
  })
  it('explains videos without a file', () => {
    expect(stateLabel(bits({ state: 'listed', item: null }))).toBe('Not archived')
    expect(stateLabel(bits({ state: null, item: null }))).toBe('Not archived')
    expect(
      stateLabel(bits({ state: null, item: null, gone: { since: 'x', availability: 'private' } })),
    ).toBe('No longer on YouTube')
  })
  it('shows nothing for an archived video', () => {
    expect(stateLabel(bits())).toBeNull()
  })
})

describe('watchedFraction', () => {
  it('is zero without progress', () => {
    expect(watchedFraction({ progress: null, duration: 100 })).toBe(0)
  })
  it('is full once watched', () => {
    expect(
      watchedFraction({ progress: { position: 1, duration: 100, watched: true }, duration: 100 }),
    ).toBe(1)
  })
  it('uses the progress length, then the video length', () => {
    expect(
      watchedFraction({ progress: { position: 25, duration: 100, watched: false }, duration: 50 }),
    ).toBe(0.25)
    expect(
      watchedFraction({ progress: { position: 25, duration: 0, watched: false }, duration: 50 }),
    ).toBe(0.5)
  })
  it('caps at one and is zero without any length', () => {
    expect(
      watchedFraction({ progress: { position: 500, duration: 100, watched: false }, duration: 100 }),
    ).toBe(1)
    expect(
      watchedFraction({ progress: { position: 5, duration: 0, watched: false }, duration: null }),
    ).toBe(0)
  })
})
