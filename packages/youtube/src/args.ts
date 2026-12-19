// yt-dlp command lines and output parsing. Option spellings were checked against yt-dlp's README for
// release 2026.12.12. All of them predate 2026.11.23, the version the worker image pins. Arguments are
// built from typed values only: every URL comes from urls.ts and always follows `--`, and output
// names never come from titles.
import { effectiveHeight, languagePattern, type Preset } from './rules'
import { watchUrl } from './urls'

export type Common = {
  /** Node, which runs YouTube's player challenges for yt-dlp (`--js-runtimes node:<path>`). */
  node: string
  cacheDir: string
  requestPause?: number
  rateLimit?: string | null
  /** A temporary copy of the administrator's cookie file. */
  cookies?: string | null
}
export const PROGRESS = '[devdrive] '
const RATE = /^\d+(\.\d+)?[KMG]?$/

function common(c: Common) {
  const args = [
    '--ignore-config',
    '--no-plugin-dirs',
    '--no-exec',
    '--no-batch-file',
    '--color',
    'no_color',
    '--js-runtimes',
    'node:' + c.node,
    '--cache-dir',
    c.cacheDir,
    '--retries',
    '10',
    '--fragment-retries',
    '10',
    '--socket-timeout',
    '30',
  ]
  if (c.requestPause && c.requestPause > 0)
    args.push('--sleep-requests', String(Math.min(c.requestPause, 60)))
  if (c.rateLimit && RATE.test(c.rateLimit)) args.push('--limit-rate', c.rateLimit)
  if (c.cookies) args.push('--cookies', c.cookies)
  return args
}

/** Format selection for a preset. Compatible prefers H.264 and AAC so files play in every browser. */
export function formatArgs(preset: Preset, height: number) {
  const h = effectiveHeight(preset, height)
  if (preset === 'audio') return ['-f', 'ba[acodec^=mp4a]/ba', '-x', '--audio-format', 'm4a']
  if (preset === 'best') return ['-S', 'res:' + h, '--merge-output-format', 'mp4']
  return ['-S', 'res:' + h + ',vcodec:h264,acodec:aac,ext:mp4:m4a', '--merge-output-format', 'mp4']
}
export const extensionOf = (preset: Preset) => (preset === 'audio' ? 'm4a' : 'mp4')

/** Lists a channel tab or playlist without fetching each video. `limit` lists only the newest entries. */
export function listArgs(c: Common, url: string, limit?: number) {
  const args = [
    ...common(c),
    '--flat-playlist',
    '--dump-single-json',
    '--extractor-args',
    'youtubetab:approximate_date',
  ]
  if (limit) args.push('--playlist-items', '1:' + Math.floor(limit))
  return [...args, '--', url]
}

/** Metadata, live status and the formats a download would choose, without downloading. */
export function probeArgs(c: Common, id: string, preset: Preset, height: number) {
  return [
    ...common(c),
    '--dump-single-json',
    '--no-playlist',
    ...formatArgs(preset, height),
    '--',
    watchUrl(id),
  ]
}

export type DownloadRequest = {
  id: string
  dir: string
  preset: Preset
  height: number
  languages: string[]
  autoSubs: boolean
  comments: boolean
  maxBytes: number
}
/** Subtitle language selection: each language and its regional variants, never live chat. */
export function languageArgs(languages: string[]) {
  const langs = languages.filter((l) => languagePattern.test(l)).slice(0, 10)
  return (langs.length ? langs : ['en'])
    .map((l) => l + '(-.*)?')
    .concat('-live_chat')
    .join(',')
}
export function downloadArgs(c: Common, r: DownloadRequest) {
  const args = [
    ...common(c),
    '--newline',
    '--progress-template',
    'download:' + PROGRESS + '%(progress)j',
    '-P',
    r.dir,
    '-o',
    '%(id)s.%(ext)s',
    '-o',
    'thumbnail:%(id)s.%(ext)s',
    '-o',
    'subtitle:%(id)s.%(ext)s',
    '-o',
    'infojson:%(id)s',
    '--no-playlist',
    '--write-info-json',
    '--write-thumbnail',
    '--convert-thumbnails',
    'jpg',
    '--write-subs',
    ...(r.autoSubs ? ['--write-auto-subs'] : []),
    '--sub-langs',
    languageArgs(r.languages),
    '--sub-format',
    'vtt/best',
    '--convert-subs',
    'vtt',
    '--embed-metadata',
    '--embed-chapters',
    '--embed-thumbnail',
    ...(r.preset === 'audio' ? [] : ['--embed-subs']),
    '--max-filesize',
    String(Math.max(1, Math.floor(r.maxBytes))),
    '--match-filters',
    '!is_live & live_status!=is_upcoming',
  ]
  if (r.comments)
    args.push(
      '--write-comments',
      '--extractor-args',
      'youtube:max_comments=100,100,0,0;comment_sort=top',
    )
  return [...args, ...formatArgs(r.preset, r.height), '--', watchUrl(r.id)]
}

export type Progress = {
  downloaded: number
  total: number | null
  speed: number | null
  eta: number | null
  /** Fraction of this file, 0 to 1, when the size is known. */
  fraction: number | null
}
/** A progress line written by `--progress-template`, or null for any other line. */
export function parseProgress(line: string): Progress | null {
  const at = line.indexOf(PROGRESS)
  if (at < 0) return null
  try {
    const p = JSON.parse(line.slice(at + PROGRESS.length)) as Record<string, unknown>
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
    const downloaded = num(p.downloaded_bytes) ?? 0
    const total = num(p.total_bytes) ?? num(p.total_bytes_estimate)
    const fraction = total ? Math.min(1, downloaded / total) : p.status === 'finished' ? 1 : null
    return { downloaded, total, speed: num(p.speed), eta: num(p.eta), fraction }
  } catch {
    return null
  }
}
export type Phase = 'probing' | 'video' | 'audio' | 'merging' | 'finishing' | 'saving'
/** The phase a yt-dlp output line starts, if any. `audioFormats` are format ids that carry no video. */
export function phaseOf(line: string, audioFormats: Set<string>): Phase | null {
  const dest = /^\[download\] Destination: .*\.f([A-Za-z0-9-]+)\.[A-Za-z0-9]+$/.exec(line)
  if (dest) return audioFormats.has(dest[1]) ? 'audio' : 'video'
  if (/^\[download\] Destination: /.test(line)) return 'video'
  if (/^\[(Merger|VideoRemuxer|ExtractAudio)\]/.test(line)) return 'merging'
  if (/^\[(Metadata|EmbedSubtitle|EmbedThumbnail|FFmpegMetadata|ThumbnailsConvertor)\]/.test(line))
    return 'finishing'
  return null
}
