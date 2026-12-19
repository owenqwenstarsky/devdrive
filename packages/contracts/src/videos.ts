// The Videos section (YouTube archive): request helpers and the shapes /api/v1/videos returns.
// Video ids are YouTube's 11-character ids; `item` is the Drive file an archived video lives in.
import { api, request } from './client'

export type VideoKind = 'video' | 'short' | 'live'
export type CopyState = 'listed' | 'queued' | 'downloading' | 'done' | 'failed' | 'ignored' | 'deleted'
export type Preset = 'compatible' | 'best' | 'audio'
export type SponsorMode = 'off' | 'mark' | 'skip'
export type Backfill = 'all' | 'since' | 'latest' | 'none'
export type ChannelTab = 'videos' | 'shorts' | 'streams'
export type DownloadPhase =
  'waiting' | 'probing' | 'video' | 'audio' | 'merging' | 'finishing' | 'saving'

export type WatchProgress = { position: number; duration: number; watched: boolean }
export type DownloadProgress = {
  phase: DownloadPhase | null
  /** 0 to 1 across the whole download, when known. */
  progress: number | null
  /** Bytes per second. */
  speed: number | null
  /** Seconds left. */
  eta: number | null
}
/** A video as cards and lists show it. */
export type VideoCard = {
  id: string
  title: string
  channel: string | null
  channelName: string
  /** ISO time; approximate until the video is downloaded or probed. */
  published: string | null
  approximate: boolean
  duration: number | null
  kind: VideoKind
  views: number | null
  /** Asset id of the best thumbnail stored so far. */
  thumb: string | null
  /** Set once DevDrive noticed the video is no longer on YouTube. */
  gone: { since: string; availability: string } | null
  /** The viewer's own copy's state; 'done' also when the viewer sees someone else's archived copy. */
  state: CopyState | null
  /** The Drive file the viewer can open, when archived. */
  item: string | null
  /** The viewer's own archived file is in Drive trash (it, or a folder above it). Restore brings it back. */
  trashed?: boolean
  /** True when the viewer owns the copy (and can retry, cancel or remove it). */
  mine: boolean
  /** Audio-only copy. */
  audio: boolean
  progress: WatchProgress | null
  download: DownloadProgress | null
  error: string | null
}
export type Page<T> = { items: T[]; next: string | null }
export type Chapter = { start: number; end: number; title: string }
export type SponsorSegment = { start: number; end: number; category: string }
export type SubtitleTrack = { lang: string; auto: boolean; name: string; asset: string }
export type VideoFile = {
  item: string
  name: string
  size: number
  head: number
  mount: string | null
  width: number | null
  height: number | null
  vcodec: string | null
  acodec: string | null
}
export type ChannelChip = { id: string; title: string; handle: string | null; avatar: string | null }
export type VideoDetail = VideoCard & {
  description: string
  tags: string[]
  likes: number | null
  chapters: Chapter[]
  sponsor: SponsorSegment[]
  subtitles: SubtitleTrack[]
  file: VideoFile | null
  /** Asset id of the saved top comments (JSON), if they were saved. */
  comments: string | null
  channelInfo: ChannelChip | null
  playlist: { id: string; title: string; position: number; count: number } | null
  upNext: VideoCard[]
  url: string
}
export type SavedComment = {
  author: string
  text: string
  likes: number | null
  time: string | null
  replies: number | null
}
export type SourceOptions = {
  tabs: ChannelTab[]
  backfill: Backfill
  since: string | null
  latest: number | null
  follow: boolean
  preset: Preset
  height: number
  subLangs: string[]
  autoSubs: boolean
  comments: boolean
  sponsor: boolean
  include: string | null
  exclude: string | null
  minSeconds: number | null
  maxSeconds: number | null
  keepLatest: number | null
  keepDays: number | null
  watchedDays: number | null
  interval: number
  folder: string | null
}
export type SourceInfo = SourceOptions & {
  id: string
  kind: 'channel' | 'playlist'
  remote: string | null
  input: string
  title: string
  state: 'resolving' | 'ready' | 'error'
  error: string | null
  paused: boolean
  /** Videos found by the last full listing. */
  count: number
  checked: string | null
  created: string
  avatar: string | null
  folderName: string | null
  counts: { listed: number; queued: number; done: number; failed: number; bytes: number }
  /** Total known length of the videos listed but not archived, in seconds, for size estimates. */
  listedSeconds: number
}
export type ChannelPage = {
  channel: ChannelChip & {
    description: string
    subscribers: number | null
    banner: string | null
    url: string
  }
  /** The viewer's own subscription to this channel, if any. */
  source: SourceInfo | null
  counts: { archived: number; listed: number; bytes: number }
  playlists: { id: string; title: string; count: number }[]
  page: Page<VideoCard>
}
export type PlaylistPage = {
  playlist: { id: string; title: string; description: string; channel: ChannelChip | null; url: string }
  source: SourceInfo | null
  page: Page<VideoCard & { position: number }>
}
export type ServerPause = { paused: boolean; until: string | null; reason: string | null }
export type VideoStatus = {
  active: number
  queued: number
  failed: number
  /** The viewer paused their own downloads. */
  paused: boolean
  server: ServerPause
}
export type VideoHome = {
  continue: VideoCard[]
  fresh: VideoCard[]
  channels: (ChannelChip & { unwatched: number })[]
  status: VideoStatus
  sources: number
  archived: number
}
export type DownloadRow = {
  copy: string
  video: VideoCard
  state: CopyState
  priority: number
  attempts: number
  error: string | null
  reason: string | null
  source: string | null
  queued: string | null
  finished: string | null
  bytes: number | null
  download: DownloadProgress | null
}
export type Downloads = {
  active: DownloadRow[]
  queued: DownloadRow[]
  failed: DownloadRow[]
  done: DownloadRow[]
  status: VideoStatus
}
export type VideoSettings = {
  folder: string | null
  folderName: string | null
  preset: Preset
  height: number
  subLangs: string[]
  autoSubs: boolean
  autoplay: boolean
  sponsor: SponsorMode
  watchedAt: number
  paused: boolean
  /** False until the person (or the app, on first use) saves their settings. */
  saved?: boolean
}
export type AddResult = { kind: 'source'; source: SourceInfo } | { kind: 'video'; video: VideoCard }
export type VideoConfig = {
  concurrency: number
  pauseMin: number
  pauseMax: number
  requestPause: number
  rateLimit: string | null
  maxBytes: number
  maxSeconds: number
  dailyLimit: number
  autoUpdate: boolean
}
export type AdminSourceRow = {
  id: string
  owner: string
  kind: 'channel' | 'playlist'
  title: string
  state: string
  paused: boolean
  error: string | null
  checked: string | null
  counts: { listed: number; done: number; failed: number; bytes: number }
}
export type VideoAdmin = {
  enabled: boolean
  config: VideoConfig
  server: ServerPause & { admin: boolean }
  tools: {
    version: string | null
    checked: string | null
    error: string | null
    /** `ffmpeg -version`'s version, as the worker last saw it. */
    ffmpeg?: string | null
    /** The JavaScript runtime yt-dlp uses for YouTube, such as "node v24.11.0". */
    runtime?: string | null
  }
  cookies: { loaded: boolean; at: string | null; count: number }
  sources: AdminSourceRow[]
  failures: {
    video: string
    owner: string
    reason: string | null
    error: string | null
    when: string | null
  }[]
  /** Bytes of thumbnails, subtitles and metadata kept for archived videos. */
  assetBytes: number
  /** Bytes of archived video files. */
  archivedBytes: number
}

export const videoAction = <T>(op: string, data: object = {}) => request<T>('videos', { ...data, op })
/** Address of a stored thumbnail, channel image, subtitle file or comment list. */
export const videoAsset = (id: string) => api('video-assets/' + id)
