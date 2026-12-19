// Normalizes yt-dlp's JSON (a video's info dictionary, or a flat channel or playlist listing) into the
// fields DevDrive stores. yt-dlp's output is untrusted: every field is type-checked and bounded.
import { isChannelId, isPlaylistId, isVideoId, type ChannelTab } from './urls'

type Json = Record<string, unknown>
const str = (v: unknown, max = 5000) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const int = (v: unknown) => {
  const n = num(v)
  return n === null ? null : Math.round(n)
}
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** Upload time from `timestamp`/`release_timestamp` (seconds) or `upload_date` (YYYYMMDD). */
export function publishedOf(info: Json): Date | null {
  const t = num(info.timestamp) ?? num(info.release_timestamp)
  if (t) return new Date(t * 1000)
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(str(info.upload_date))
  return d ? new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]))) : null
}
export type Chapter = { start: number; end: number; title: string }
export function chaptersOf(info: Json): Chapter[] {
  return list(info.chapters)
    .map(obj)
    .map((c) => ({
      start: num(c.start_time) ?? -1,
      end: num(c.end_time) ?? -1,
      title: str(c.title, 200),
    }))
    .filter((c) => c.start >= 0 && c.end > c.start)
    .slice(0, 500)
}
export type Kind = 'video' | 'short' | 'live'
function kindOf(info: Json, tab?: ChannelTab): Kind {
  if (tab === 'shorts' || /\/shorts\//.test(str(info.url) + str(info.webpage_url))) return 'short'
  if (
    tab === 'streams' ||
    ['was_live', 'post_live', 'is_live', 'is_upcoming'].includes(str(info.live_status))
  )
    return 'live'
  return 'video'
}
/** `@handle` from yt-dlp's uploader_id or channel URL. */
function handleOf(info: Json) {
  const h = str(info.uploader_id, 100) || str(info.channel_handle, 100)
  if (/^@[\p{L}\p{N}._-]{3,30}$/u.test(h)) return h
  const m = /youtube\.com\/(@[\p{L}\p{N}._-]{3,30})/u.exec(
    str(info.uploader_url) + ' ' + str(info.channel_url),
  )
  return m ? decodeURIComponent(m[1]) : null
}

export type VideoMeta = {
  id: string
  title: string
  description: string
  channel: string | null
  channelName: string
  handle: string | null
  published: Date | null
  approximate: boolean
  duration: number | null
  kind: Kind
  liveStatus: string | null
  views: bigint | null
  likes: bigint | null
  tags: string[]
  chapters: Chapter[]
  availability: string
}
const big = (v: unknown) => {
  const n = int(v)
  return n === null ? null : BigInt(n)
}
/** Fields of a full info dictionary (a probe or the downloaded info.json). Null when it isn't a video. */
export function parseVideo(input: unknown, tab?: ChannelTab): VideoMeta | null {
  const info = obj(input)
  const id = str(info.id, 20)
  if (!isVideoId(id)) return null
  const channel = str(info.channel_id, 30)
  return {
    id,
    title: str(info.title, 500) || str(info.fulltitle, 500) || id,
    description: str(info.description, 20000),
    channel: isChannelId(channel) ? channel : null,
    channelName: str(info.channel, 200) || str(info.uploader, 200),
    handle: handleOf(info),
    published: publishedOf(info),
    approximate: !num(info.timestamp) && !num(info.release_timestamp) && !str(info.upload_date),
    duration: int(info.duration),
    kind: kindOf(info, tab),
    liveStatus: str(info.live_status, 20) || null,
    views: big(info.view_count),
    likes: big(info.like_count),
    tags: list(info.tags)
      .map((t) => str(t, 100))
      .filter(Boolean)
      .slice(0, 100),
    chapters: chaptersOf(info),
    availability: ['public', 'unlisted', 'private'].includes(str(info.availability))
      ? str(info.availability)
      : 'public',
  }
}

export type Entry = {
  id: string
  title: string
  duration: number | null
  published: Date | null
  views: bigint | null
  channel: string | null
  channelName: string
  kind: Kind
  liveStatus: string | null
}
export type ListingMeta = {
  /** UC… for channels, the playlist id for playlists. */
  id: string
  kind: 'channel' | 'playlist'
  title: string
  description: string
  channel: string | null
  handle: string | null
  subscribers: bigint | null
  avatar: string | null
  banner: string | null
  count: number | null
}
const IMAGE_HOSTS = /^https:\/\/(yt3\.ggpht\.com|yt3\.googleusercontent\.com)\//
/** The best channel image of a kind (avatar or banner), only from YouTube's image hosts. */
function imageOf(info: Json, kind: 'avatar' | 'banner') {
  const thumbs = list(info.thumbnails).map(obj)
  const named = thumbs.find((t) => str(t.id) === kind + '_uncropped')
  const sized = thumbs
    .filter((t) => {
      const w = num(t.width) ?? 0,
        h = num(t.height) ?? 0
      return kind === 'avatar' ? w > 0 && w === h : w > h * 3
    })
    .sort((a, b) => (num(b.width) ?? 0) - (num(a.width) ?? 0))[0]
  for (const t of [named, sized]) {
    const url = str(t?.url, 2000)
    if (IMAGE_HOSTS.test(url)) return url
  }
  return null
}
/** A flat channel-tab or playlist listing (`--flat-playlist --dump-single-json`). */
export function parseListing(input: unknown, tab?: ChannelTab) {
  const info = obj(input)
  const rawId = str(info.id, 80),
    channelId = str(info.channel_id, 30)
  const isChannel = isChannelId(rawId) || (!isPlaylistId(rawId) && isChannelId(channelId))
  const id = isChannel ? (isChannelId(rawId) ? rawId : channelId) : rawId
  if (!isChannel && !isPlaylistId(id)) return null
  const meta: ListingMeta = {
    id,
    kind: isChannel ? 'channel' : 'playlist',
    title: (str(info.channel, 300) && isChannel ? str(info.channel, 300) : str(info.title, 300))
      .replace(/ - (Videos|Shorts|Live|Home)$/, '')
      .trim(),
    description: str(info.description, 20000),
    channel: isChannelId(channelId) ? channelId : null,
    handle: handleOf(info),
    subscribers: big(info.channel_follower_count),
    avatar: imageOf(info, 'avatar'),
    banner: imageOf(info, 'banner'),
    count: int(info.playlist_count),
  }
  const seen = new Set<string>()
  const entries: Entry[] = []
  for (const raw of list(info.entries)) {
    const e = obj(raw)
    // A channel's home tab can list nested playlists; only videos count.
    const id = str(e.id, 20)
    if (!isVideoId(id) || seen.has(id)) continue
    seen.add(id)
    const channel = str(e.channel_id, 30)
    entries.push({
      id,
      title: str(e.title, 500) || id,
      duration: int(e.duration),
      published: publishedOf(e),
      views: big(e.view_count),
      // A channel's own tabs list its videos; a playlist can hold anyone's, so unknown stays unknown.
      channel: isChannelId(channel) ? channel : isChannel ? meta.channel : null,
      channelName: str(e.channel, 200) || str(e.uploader, 200),
      kind: kindOf(e, tab),
      liveStatus: str(e.live_status, 20) || null,
    })
  }
  return { meta, entries }
}

export type Formats = {
  /** Format ids that carry only audio, to tell the audio part of a download from the video part. */
  audio: Set<string>
  /** Estimated bytes of the chosen formats together, or null when YouTube didn't say. */
  bytes: number | null
  /** Share of the bytes in the video stream, for overall progress across both parts. */
  videoShare: number
}
/** What a probe chose to download. */
export function formatsOf(input: unknown): Formats {
  const info = obj(input)
  const chosen = list(info.requested_formats).map(obj)
  const parts = chosen.length ? chosen : [info]
  const audio = new Set<string>()
  let total = 0,
    video = 0,
    known = true
  for (const f of parts) {
    const size = num(f.filesize) ?? num(f.filesize_approx)
    const audioOnly = str(f.vcodec) === 'none'
    if (audioOnly && str(f.format_id)) audio.add(str(f.format_id))
    if (size === null) known = false
    else {
      total += size
      if (!audioOnly) video += size
    }
  }
  const whole = num(info.filesize_approx) ?? num(info.filesize)
  return {
    audio,
    bytes: known && total ? total : whole,
    videoShare: total && video ? video / total : 0.9,
  }
}
/** Subtitle tracks that exist for a video, by language, from the info dictionary. */
export function subtitleNames(input: unknown) {
  const info = obj(input)
  const names = new Map<string, string>()
  for (const [field, auto] of [
    ['subtitles', false],
    ['automatic_captions', true],
  ] as const)
    for (const [lang, tracks] of Object.entries(obj(info[field]))) {
      const name = str(obj(list(tracks)[0]).name, 100)
      names.set(lang + (auto ? ':auto' : ''), name || lang)
    }
  return names
}
