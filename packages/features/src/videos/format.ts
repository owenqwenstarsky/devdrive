// Formatting for the Videos section: lengths, relative dates, counts and download phases.
import type { DownloadPhase, VideoCard } from '../../../contracts/src/videos'

/** "4:05" or "1:02:03". */
export function duration(seconds: number | null | undefined) {
  if (seconds == null || !Number.isFinite(seconds)) return ''
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`
}
/** Spoken form for screen readers: "1 hour 2 minutes 3 seconds". */
export function spokenDuration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const parts: [number, string][] = [
    [Math.floor(s / 3600), 'hour'],
    [Math.floor((s % 3600) / 60), 'minute'],
    [s % 60, 'second'],
  ]
  const words = parts.filter(([n]) => n).map(([n, unit]) => n + ' ' + unit + (n === 1 ? '' : 's'))
  return words.join(' ') || '0 seconds'
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86400],
  ['month', 30 * 86400],
  ['week', 7 * 86400],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
]
/** "3 weeks ago", from an ISO time. */
export function ago(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return ''
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const diff = Math.round((t - now) / 1000)
  const f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  for (const [unit, size] of UNITS)
    if (Math.abs(diff) >= size) return f.format(Math.trunc(diff / size), unit)
  return 'just now'
}
/** "Dec 16, 2026". */
export function date(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { dateStyle: 'medium' })
}
/** "1.2K", "3.4M". */
export function compact(n: number | null | undefined) {
  if (n == null) return ''
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}
export const plural = (n: number, one: string, many = one + 's') =>
  n.toLocaleString() + ' ' + (n === 1 ? one : many)

export const phaseNames: Record<DownloadPhase, string> = {
  waiting: 'Waiting',
  probing: 'Fetching info',
  video: 'Downloading video',
  audio: 'Downloading audio',
  merging: 'Merging',
  finishing: 'Finishing',
  saving: 'Saving to Drive',
}
/** "4.2 MB/s". */
export function speed(bytesPerSecond: number | null | undefined) {
  if (!bytesPerSecond) return ''
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s']
  let v = bytesPerSecond,
    i = 0
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000
    i++
  }
  return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i]
}
/** "2 min left". */
export function eta(seconds: number | null | undefined) {
  if (seconds == null) return ''
  if (seconds < 60) return 'under a minute left'
  if (seconds < 3600) return Math.round(seconds / 60) + ' min left'
  return Math.floor(seconds / 3600) + ' h ' + Math.round((seconds % 3600) / 60) + ' min left'
}
/** The state line a card shows, or null when the video is archived and nothing is happening. */
export function stateLabel(v: Pick<VideoCard, 'state' | 'download' | 'item' | 'gone' | 'trashed'>) {
  if (v.state === 'downloading') {
    const p = v.download?.progress
    return p != null ? 'Downloading ' + Math.floor(p * 100) + '%' : 'Downloading'
  }
  if (v.state === 'queued') return 'Queued'
  if (v.state === 'failed') return 'Failed'
  if (v.state === 'ignored') return 'Ignored'
  if (v.state === 'deleted') return 'Removed'
  if (v.trashed) return 'In trash'
  if (!v.item) return v.gone ? 'No longer on YouTube' : 'Not archived'
  return null
}
/** What YouTube now says about a video that's gone, as a sentence. */
export function goneReason(availability: string) {
  if (availability === 'private') return 'YouTube says it’s private now.'
  if (availability === 'removed') return 'YouTube says it was removed.'
  if (availability === 'terminated') return 'YouTube says the channel’s account was terminated.'
  return 'YouTube says it’s unavailable.'
}
/** Fraction watched, 0 to 1, for the bar under a thumbnail. */
export function watchedFraction(v: Pick<VideoCard, 'progress' | 'duration'>) {
  const p = v.progress
  if (!p) return 0
  if (p.watched) return 1
  const total = p.duration || v.duration || 0
  return total ? Math.min(1, p.position / total) : 0
}
