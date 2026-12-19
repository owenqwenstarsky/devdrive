// Presets, limits and naming rules for the YouTube archive, shared by the domain, worker and UI.

export const presets = ['compatible', 'best', 'audio'] as const
export type Preset = (typeof presets)[number]
export const presetNames: Record<Preset, string> = {
  compatible: 'Compatible (H.264, plays everywhere)',
  best: 'Best available (VP9 or AV1)',
  audio: 'Audio only (M4A)',
}
export const heights = [2160, 1440, 1080, 720, 480, 360] as const
/** YouTube offers H.264 up to 1080p, so the Compatible preset stops there. */
export const COMPATIBLE_MAX = 1080
export const effectiveHeight = (preset: Preset, height: number) =>
  preset === 'compatible' ? Math.min(height, COMPATIBLE_MAX) : height
export const backfills = ['all', 'since', 'latest', 'none'] as const
export type Backfill = (typeof backfills)[number]
export const sponsorModes = ['off', 'mark', 'skip'] as const
export type SponsorMode = (typeof sponsorModes)[number]
export const copyStates = [
  'listed',
  'queued',
  'downloading',
  'done',
  'failed',
  'ignored',
  'deleted',
] as const
export type CopyState = (typeof copyStates)[number]
/** Download priority: one-off videos first, then new uploads, then backfill. */
export const PRIORITY = { backfill: 0, upload: 1, single: 2 } as const

export const LIMITS = {
  /** Minutes between checks for new uploads. */
  interval: { min: 30, max: 10080, default: 180 },
  latest: { min: 1, max: 10000 },
  keepLatest: { min: 1, max: 10000 },
  keepDays: { min: 1, max: 3650 },
  watchedDays: { min: 0, max: 365 },
  seconds: { min: 0, max: 86400 },
  filter: 200,
  languages: 10,
  sources: 500,
  /** Videos one request may archive at once. */
  batch: 500,
  page: 48,
  cookies: 1000000,
} as const
/** Light checks list this many of the newest entries per tab. */
export const LIGHT_CHECK = 30
/** Full listings run at most this often per source. */
export const FULL_CHECK_DAYS = 7
/** A video counts as being watched between these fractions; at or past `watchedAt` it is watched. */
export const CONTINUE_MIN = 0.05
export const languagePattern = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

/** A file name for an archived video: "<upload date> <title>.<ext>", safe on every filesystem. */
export function fileName(published: Date | null | undefined, title: string, ext: string) {
  const date =
    published && !Number.isNaN(published.getTime()) ? published.toISOString().slice(0, 10) + ' ' : ''
  let clean = title
    .normalize('NFC')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s*:\s*/g, ' - ')
    .replace(/[\\/|]/g, '-')
    .replace(/[<>"*?]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
  // Keep the whole name under 180 characters and 240 UTF-8 bytes (mounted folders allow 255).
  const suffix = '.' + ext
  const room = 180 - date.length - suffix.length
  let chars = Array.from(clean).slice(0, room)
  while (chars.length && new TextEncoder().encode(date + chars.join('') + suffix).length > 240)
    chars.pop()
  clean = chars.join('').replace(/[.\s]+$/, '')
  return date + (clean || 'Untitled video') + suffix
}

/** A folder name for a channel or playlist title, cleaned like file names. */
export function folderName(title: string, fallback = 'YouTube videos') {
  const n = fileName(null, title, 'x').slice(0, -2)
  return n === 'Untitled video' && !title.trim() ? fallback : n.slice(0, 120).trim()
}

/** Typical total bitrate, in megabits per second, for a preset at a height. */
const RATES: Record<Preset, Record<number, number>> = {
  compatible: { 360: 0.7, 480: 1.2, 720: 2.5, 1080: 4.5 },
  best: { 360: 0.6, 480: 1, 720: 2.2, 1080: 3.8, 1440: 9, 2160: 18 },
  audio: {},
}
/** Rough size of a video for planning (quota and free-space warnings). */
export function estimateBytes(seconds: number | null | undefined, preset: Preset, height: number) {
  if (!seconds || seconds < 0) return 0
  const h = effectiveHeight(preset, height)
  const rate = preset === 'audio' ? 0.13 : (RATES[preset][h] ?? RATES[preset][1080])
  return Math.round(seconds * rate * 125000)
}

/**
 * Compiles a title filter. Patterns are short, case-insensitive and may not use backreferences or
 * nested quantifiers, the constructions that make regular expressions take exponential time.
 * Returns an error message instead of throwing.
 */
export function titleFilter(pattern: string): RegExp | string {
  if (pattern.length > LIMITS.filter) return 'Filters can be at most ' + LIMITS.filter + ' characters'
  if (/\\[1-9]|\\k</.test(pattern)) return 'Filters can’t use backreferences'
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/.test(pattern))
    return 'Filters can’t repeat a group that already repeats'
  try {
    return new RegExp(pattern, 'iu')
  } catch {
    return 'This filter isn’t a valid regular expression'
  }
}

export type FilterInput = {
  include?: string | null
  exclude?: string | null
  minSeconds?: number | null
  maxSeconds?: number | null
}
/** True when a listed video passes a source's title and length filters. Unknown lengths pass. */
export function passes(video: { title: string; duration?: number | null }, f: FilterInput) {
  const test = (pattern: string | null | undefined) => {
    if (!pattern) return null
    const r = titleFilter(pattern)
    return typeof r === 'string' ? null : r.test(video.title)
  }
  if (test(f.include) === false) return false
  if (test(f.exclude) === true) return false
  const d = video.duration
  if (d != null && f.minSeconds != null && d < f.minSeconds) return false
  if (d != null && f.maxSeconds != null && d > f.maxSeconds) return false
  return true
}

export type BackfillChoice = FilterInput & {
  backfill: string
  since: Date | null
  latest: number | null
}
export type Listed = { video: string; published: Date | null; title: string; duration: number | null }
/**
 * The listed videos a source's "Existing videos" choice downloads: all of them, those uploaded since a
 * date, the latest N, or none. Title and length filters apply first.
 */
export function chooseBackfill(s: BackfillChoice, listed: Listed[]) {
  const ok = listed.filter((v) => passes(v, s))
  if (s.backfill === 'all') return ok.map((v) => v.video)
  if (s.backfill === 'since' && s.since)
    return ok.filter((v) => v.published && v.published >= s.since!).map((v) => v.video)
  if (s.backfill === 'latest' && s.latest)
    return ok
      .sort((a, b) => (b.published?.getTime() ?? 0) - (a.published?.getTime() ?? 0))
      .slice(0, s.latest)
      .map((v) => v.video)
  return []
}

/** "1:02:03" or "4:05". */
export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = s % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(r).padStart(2, '0')
}
/** Seconds from "1:02:03", "62:03" or "45". Null for anything else. */
export function parseClock(text: string) {
  const m = /^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})$|^(\d{1,5})$/.exec(text.trim())
  if (!m) return null
  if (m[4]) return Number(m[4])
  if (Number(m[3]) >= 60 || (m[1] && Number(m[2]) >= 60)) return null
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
}
