// Videos (the YouTube archive): what people archive, watch and manage, and the administrator's
// controls. Downloads happen in the worker (apps/worker/src/youtube); this module only records what
// people asked for. Archived videos are ordinary Drive files, and access to them comes from Drive
// (youtubeScope.ts). Every op except the admin ones is refused while an administrator has turned
// Videos off. Ids that belong to someone else read as missing, so they don't reveal what exists.
import { z } from 'zod'
import type {
  User,
  YoutubeConfig,
  YoutubeCopy,
  YoutubeProgress,
  YoutubeSettings,
  YoutubeSource,
  YoutubeVideo,
} from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import type {
  AddResult,
  ChannelChip,
  ChannelPage,
  DownloadRow,
  Downloads,
  Page,
  PlaylistPage,
  SourceInfo,
  VideoAdmin,
  VideoCard,
  VideoDetail,
  VideoHome,
  VideoKind,
  VideoSettings,
  VideoStatus,
} from '../../contracts/src/videos'
import { event, need, path } from './access'
import { check, Fault } from './policy'
import { forbidden, unavailable } from './errors'
import { command } from './items'
import { chunked, scope, type Scope } from './youtubeScope'
import {
  backfills,
  chooseBackfill,
  CONTINUE_MIN,
  heights,
  languagePattern,
  LIMITS,
  PRIORITY,
  presets,
  sponsorModes,
  titleFilter,
} from '../../youtube/src/rules'
import {
  channelIdUrl,
  channelTabs,
  isChannelId,
  isPlaylistId,
  isVideoId,
  parseLink,
  playlistUrl,
  watchUrl,
} from '../../youtube/src/urls'
import { assetResponse } from '../../storage/src/youtubeAssets'

// Validation ---------------------------------------------------------------------------------------

const anyId = z.string().min(1).max(100)
const videoId = z.string().refine(isVideoId, 'Invalid video id')
const videoIds = z.array(videoId).min(1).max(LIMITS.batch)
const after = z
  .string()
  .regex(/^\d{1,7}$/)
  .optional()
const nullableInt = (min: number, max: number) => z.int().min(min).max(max).nullable()
const filterField = z
  .string()
  .max(LIMITS.filter)
  .nullable()
  .transform((v) => (v?.trim() ? v.trim() : null))
  .refine((v) => v === null || typeof titleFilter(v) !== 'string', {
    message: 'Use a valid filter without backreferences or repeated groups',
  })
const optionFields = {
  tabs: z
    .array(z.enum(channelTabs))
    .min(1)
    .max(3)
    .transform((t) => [...new Set(t)]),
  backfill: z.enum(backfills),
  since: z.iso.date().nullable(),
  latest: nullableInt(LIMITS.latest.min, LIMITS.latest.max),
  follow: z.boolean(),
  preset: z.enum(presets),
  height: z
    .int()
    .refine((h) => (heights as readonly number[]).includes(h), 'Choose a listed resolution'),
  subLangs: z.array(z.string().regex(languagePattern)).max(LIMITS.languages),
  autoSubs: z.boolean(),
  comments: z.boolean(),
  sponsor: z.boolean(),
  include: filterField,
  exclude: filterField,
  minSeconds: nullableInt(0, LIMITS.seconds.max),
  maxSeconds: nullableInt(1, LIMITS.seconds.max),
  keepLatest: nullableInt(LIMITS.keepLatest.min, LIMITS.keepLatest.max),
  keepDays: nullableInt(LIMITS.keepDays.min, LIMITS.keepDays.max),
  watchedDays: nullableInt(LIMITS.watchedDays.min, LIMITS.watchedDays.max),
  interval: z.int().min(LIMITS.interval.min).max(LIMITS.interval.max),
  folder: anyId.nullable(),
}
const options = z.object(optionFields).partial()
type Options = z.infer<typeof options>
const libraryFilters = ['all', 'unwatched', 'shorts', 'live', 'audio', 'gone'] as const
const channelFilters = ['all', 'archived', 'notArchived', 'unwatched', 'gone', 'ignored'] as const
const sorts = ['added', 'newest', 'oldest', 'longest', 'popular'] as const

// Shared state -------------------------------------------------------------------------------------

export const CONFIG_DEFAULTS: YoutubeConfig = {
  id: 1,
  concurrency: 2,
  pauseMin: 5,
  pauseMax: 20,
  requestPause: 1,
  rateLimit: null,
  maxBytes: 21474836480n,
  maxSeconds: 43200,
  dailyLimit: 0,
  autoUpdate: true,
  paused: false,
  pausedUntil: null,
  pauseReason: null,
  backoffLevel: 0,
  cookies: null,
  cookiesAt: null,
  cookieCount: 0,
  toolVersion: null,
  toolChecked: null,
  toolError: null,
  ffmpegVersion: null,
  runtime: null,
}
export const configOf = async (tx: Tx) =>
  (await tx.youtubeConfig.findUnique({ where: { id: 1 } })) ?? CONFIG_DEFAULTS
export const SETTINGS_DEFAULTS: Omit<YoutubeSettings, 'user'> = {
  folder: null,
  preset: 'compatible',
  height: 1080,
  subLangs: ['en'],
  autoSubs: true,
  autoplay: true,
  sponsor: 'off',
  watchedAt: 92,
  paused: false,
}
export const settingsOf = async (tx: Tx, user: string): Promise<YoutubeSettings> =>
  (await tx.youtubeSettings.findUnique({ where: { user } })) ?? { user, ...SETTINGS_DEFAULTS }

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)
const num = (n: bigint | number | null | undefined) => (n === null || n === undefined ? null : Number(n))
const missing = () => unavailable('Video unavailable')
const ACTIVE = ['queued', 'downloading']

/** A folder a person can archive into: one they can edit, not in trash, and writable if mounted. */
async function destination(tx: Tx, me: User, folder: string | null | undefined) {
  if (!folder) return null
  const x = await need(tx, me.id, folder, 2).catch((e: unknown) => {
    throw e instanceof Fault && e.status === 404 ? unavailable('Folder unavailable') : e
  })
  check(x.kind === 'folder' && !x.trashed, 'Choose a folder', 400, 'invalid')
  if (x.mount) {
    const m = await tx.mount.findUnique({ where: { id: x.mount } })
    check(m?.writable && !m.disabled, 'This mounted folder is read-only', 400, 'invalid')
  }
  return x
}
/** "My Drive / YouTube" or "Mounts / media / YouTube", for showing where videos go. */
export async function folderLabel(tx: Tx, me: string, id: string | null) {
  if (!id) return null
  const rows = await path(tx, id).catch(() => null)
  if (!rows) return null
  const names = rows.map((r) => r.name).reverse()
  const top = rows.at(-1)!
  if (top.mount) return ['Mounts', ...names].join(' / ')
  return [top.owner === me ? 'My Drive' : 'Shared with me', ...names].join(' / ')
}

/**
 * True once playback reaches the last chapter, when that chapter is the video's ending: at least two
 * chapters, and the last one starts in the final 15%. End screens and credits then count as watched.
 */
export function reachedEnding(chapters: unknown, position: number, duration: number) {
  if (!Array.isArray(chapters) || chapters.length < 2 || duration <= 0) return false
  const start = Number((chapters.at(-1) as { start?: unknown }).start)
  return Number.isFinite(start) && start >= duration * 0.85 && position >= start
}

/** The file and folders above it that are in trash, outermost first. */
async function trashedChain(item: string) {
  const out: string[] = []
  let id: string | null = item
  for (let depth = 0; id && depth < 256; depth++) {
    const x: { id: string; trashed: Date | null; parent: string | null } | null =
      await db.item.findUnique({ where: { id } })
    if (!x) break
    if (x.trashed) out.unshift(x.id)
    id = x.parent
  }
  return out
}

// Cards --------------------------------------------------------------------------------------------

/** A video with the viewer's own copy, if any, and other people's archived copies of it. */
type Row = { video: YoutubeVideo; own: YoutubeCopy | null; others: YoutubeCopy[] }
/** The copy shown for a row: the viewer's own archived copy, else one shared with them, else their own. */
type Shown = {
  video: YoutubeVideo
  copy: YoutubeCopy
  mine: boolean
  visible: boolean
  trashed?: boolean
}
async function resolve(s: Scope, r: Row): Promise<Shown | null> {
  if (r.own?.state === 'done' && (await s.sees(r.own)))
    return { video: r.video, copy: r.own, mine: true, visible: true }
  for (const c of r.others)
    if (await s.sees(c)) return { video: r.video, copy: c, mine: false, visible: true }
  if (!r.own) return null
  // The viewer's own archived file that they moved to trash: shown as In trash, with Restore.
  const trashed = r.own.state === 'done' && (await s.inTrash(r.own))
  return { video: r.video, copy: r.own, mine: true, visible: false, trashed }
}
function toCard(r: Shown, p?: YoutubeProgress): VideoCard {
  const { video: v, copy: c, mine, visible, trashed = false } = r
  return {
    id: v.id,
    title: v.title || v.id,
    channel: v.channel,
    channelName: v.channelName,
    published: iso(v.published),
    approximate: v.approximate,
    duration: v.duration,
    kind: v.kind as VideoKind,
    views: num(v.views),
    // An empty thumbSmall records a thumbnail that could not be fetched.
    thumb: v.thumb || v.thumbSmall || null,
    gone: v.goneSince ? { since: v.goneSince.toISOString(), availability: v.availability } : null,
    state: c.state as VideoCard['state'],
    item: c.state === 'done' && visible ? c.item : null,
    trashed,
    mine,
    audio: c.preset === 'audio',
    progress: p ? { position: p.position, duration: p.duration, watched: p.watched } : null,
    download:
      mine && ACTIVE.includes(c.state)
        ? {
            phase: (c.phase as never) ?? (c.state === 'queued' ? 'waiting' : null),
            progress: c.progress,
            speed: c.speed,
            eta: c.eta,
          }
        : null,
    error: mine && c.state === 'failed' ? c.error : null,
  }
}
const videosOf = async (tx: Tx, ids: string[]) =>
  new Map(
    (await chunked(ids, (part) => tx.youtubeVideo.findMany({ where: { id: { in: part } } }))).map(
      (v) => [v.id, v],
    ),
  )
const progressOf = async (tx: Tx, user: string) =>
  new Map((await tx.youtubeProgress.findMany({ where: { user } })).map((p) => [p.video, p]))

/**
 * Rows the user might see, one per video: their own copy in any state, and archived copies of people
 * who shared with them. Visibility is checked later, a page at a time (`resolve`).
 */
async function rows(tx: Tx, s: Scope, where: Record<string, unknown> = {}) {
  const byVideo = new Map<string, { own: YoutubeCopy | null; others: YoutubeCopy[] }>()
  for (const c of await s.candidates(where)) {
    const r = byVideo.get(c.video) ?? { own: null, others: [] }
    if (c.owner === s.user) r.own = c
    else r.others.push(c)
    byVideo.set(c.video, r)
  }
  const videos = await videosOf(tx, [...byVideo.keys()])
  const out: Row[] = []
  for (const [id, r] of byVideo) {
    const video = videos.get(id)
    if (video) out.push({ video, ...r })
  }
  return out
}
const time = (d: Date | null | undefined) => d?.getTime() ?? 0
const added = (r: Row | Shown) => {
  const c = 'copy' in r ? r.copy : (r.own ?? r.others[0])
  return time(c?.finished ?? c?.created)
}
function sorter(sort: (typeof sorts)[number]) {
  return (a: Row | Shown, b: Row | Shown) => {
    if (sort === 'oldest') return time(a.video.published) - time(b.video.published)
    if (sort === 'longest') return (b.video.duration ?? 0) - (a.video.duration ?? 0)
    if (sort === 'popular') return Number((b.video.views ?? 0n) - (a.video.views ?? 0n))
    if (sort === 'added') return added(b) - added(a)
    return time(b.video.published) - time(a.video.published)
  }
}
const archivedOnly = (x: Shown) => x.visible
const anyShown = () => true
/**
 * One page of rows, resolving visibility as it goes so only the rows on the page are checked. Rows
 * resolve to a visible archived copy or to the viewer's own copy; `keep` narrows that further.
 */
async function pageOf(
  s: Scope,
  list: Row[],
  start: number,
  keep: (x: Shown) => boolean,
  progress: Map<string, YoutubeProgress>,
  limit: number = LIMITS.page,
): Promise<Page<VideoCard>> {
  const items: VideoCard[] = []
  let i = start
  for (; i < list.length && items.length < limit; i++) {
    const x = await resolve(s, list[i])
    if (x && keep(x)) items.push(toCard(x, progress.get(x.video.id)))
  }
  return { items, next: i < list.length ? String(i) : null }
}

/** One page of rows that are already resolved. */
function slice(list: Shown[], start: number, progress: Map<string, YoutubeProgress>): Page<VideoCard> {
  const end = start + LIMITS.page
  return {
    items: list.slice(start, end).map((x) => toCard(x, progress.get(x.video.id))),
    next: end < list.length ? String(end) : null,
  }
}

// Status -------------------------------------------------------------------------------------------

async function statusOf(tx: Tx, me: User): Promise<VideoStatus> {
  const [active, queued, failed] = await Promise.all(
    ['downloading', 'queued', 'failed'].map((state) =>
      tx.youtubeCopy.count({ where: { owner: me.id, state } }),
    ),
  )
  const config = await configOf(tx)
  const settings = await settingsOf(tx, me.id)
  const until = config.pausedUntil && config.pausedUntil > new Date() ? config.pausedUntil : null
  return {
    active,
    queued,
    failed,
    paused: settings.paused,
    server: {
      paused: config.paused || !!until,
      until: iso(until),
      reason: config.paused ? null : until ? config.pauseReason : null,
    },
  }
}

// Sources ------------------------------------------------------------------------------------------

async function sourceInfos(tx: Tx, me: string, list: YoutubeSource[]): Promise<SourceInfo[]> {
  if (!list.length) return []
  const copies = await tx.youtubeCopy.findMany({ where: { source: { in: list.map((s) => s.id) } } })
  const channels = await tx.youtubeChannel.findMany({
    where: { id: { in: list.map((s) => s.remote).filter((r): r is string => !!r) } },
  })
  const playlists = await tx.youtubePlaylist.findMany({
    where: { id: { in: list.filter((s) => s.kind === 'playlist' && s.remote).map((s) => s.remote!) } },
  })
  const avatars = new Map(channels.map((c) => [c.id, c.avatar]))
  for (const p of playlists) if (p.channel && !avatars.has(p.id)) avatars.set(p.id, null)
  // Known length of every listed video, for size estimates before choosing what to download.
  const lengths = await videosOf(
    tx,
    copies.filter((c) => c.state === 'listed').map((c) => c.video),
  )
  const out: SourceInfo[] = []
  for (const s of list) {
    const mine = copies.filter((c) => c.source === s.id)
    const count = (state: string) => mine.filter((c) => c.state === state).length
    const playlist = playlists.find((p) => p.id === s.remote)
    const avatar = s.kind === 'channel' ? (avatars.get(s.remote ?? '') ?? null) : null
    out.push({
      id: s.id,
      kind: s.kind as SourceInfo['kind'],
      remote: s.remote,
      input: s.input,
      title: s.title || playlist?.title || '',
      state: s.state as SourceInfo['state'],
      error: s.error,
      paused: s.paused,
      count: s.count,
      checked: iso(s.checked),
      created: s.created.toISOString(),
      avatar,
      folderName: await folderLabel(tx, me, s.folder),
      counts: {
        listed: count('listed'),
        queued: count('queued') + count('downloading'),
        done: count('done'),
        failed: count('failed'),
        bytes: mine.filter((c) => c.state === 'done').reduce((n, c) => n + Number(c.bytes ?? 0), 0),
      },
      listedSeconds: mine
        .filter((c) => c.state === 'listed')
        .reduce((n, c) => n + (lengths.get(c.video)?.duration ?? 0), 0),
      tabs: s.tabs as SourceInfo['tabs'],
      backfill: s.backfill as SourceInfo['backfill'],
      since: s.since ? s.since.toISOString().slice(0, 10) : null,
      latest: s.latest,
      follow: s.follow,
      preset: s.preset as SourceInfo['preset'],
      height: s.height,
      subLangs: s.subLangs,
      autoSubs: s.autoSubs,
      comments: s.comments,
      sponsor: s.sponsor,
      include: s.include,
      exclude: s.exclude,
      minSeconds: s.minSeconds,
      maxSeconds: s.maxSeconds,
      keepLatest: s.keepLatest,
      keepDays: s.keepDays,
      watchedDays: s.watchedDays,
      interval: s.interval,
      folder: s.folder,
    })
  }
  return out
}
async function ownSource(tx: Tx, me: User, id: string) {
  const s = await tx.youtubeSource.findUnique({ where: { id } })
  if (!s || s.owner !== me.id) throw unavailable('Source unavailable')
  return s
}
/** Source columns from validated options. A filter that is set must be valid; dates become Dates. */
function sourceData(o: Options) {
  const { since, ...rest } = o
  if (o.minSeconds != null && o.maxSeconds != null)
    check(o.minSeconds <= o.maxSeconds, 'The shortest length must be below the longest', 400, 'invalid')
  return {
    ...rest,
    ...(since !== undefined && { since: since ? new Date(since + 'T00:00:00Z') : null }),
  }
}
// A request while the job runs also clears its lease, so the running attempt leaves the job queued
// and it runs again with the newer settings (see runJob in the worker's YouTube loop).
async function enqueueJob(tx: Tx, type: string, key: string) {
  await tx.job.upsert({
    where: { type_key: { type, key } },
    create: { type, key },
    update: { due: new Date(), failed: false, attempts: 0, lease: null },
  })
}

// Copies -------------------------------------------------------------------------------------------

/** Queues a video for the owner, creating its copy (and a placeholder video row) when needed. */
async function queueVideo(
  tx: Tx,
  me: User,
  id: string,
  o: { priority: number; folder?: string | null; preset?: string; height?: number },
) {
  const settings = await settingsOf(tx, me.id)
  if (!(await tx.youtubeVideo.findUnique({ where: { id } })))
    await tx.youtubeVideo.create({ data: { id, title: '' } })
  const existing = await tx.youtubeCopy.findUnique({
    where: { owner_video: { owner: me.id, video: id } },
  })
  if (existing && ['done', 'downloading', 'queued'].includes(existing.state)) return existing
  const data = {
    state: 'queued',
    priority: o.priority,
    folder: o.folder === undefined ? (existing?.folder ?? null) : o.folder,
    preset: o.preset ?? existing?.preset ?? settings.preset,
    height: o.height ?? existing?.height ?? settings.height,
    attempts: 0,
    error: null,
    reason: null,
    due: new Date(),
    queued: new Date(),
    item: null,
    mount: null,
  }
  return existing
    ? tx.youtubeCopy.update({ where: { id: existing.id }, data })
    : tx.youtubeCopy.create({ data: { owner: me.id, video: id, ...data } })
}
async function ownCopies(tx: Tx, me: User, ids: string[]) {
  return tx.youtubeCopy.findMany({ where: { owner: me.id, video: { in: ids } } })
}

// Detail -------------------------------------------------------------------------------------------

/** The copy shown for one video, with the viewer's own copy, or null when they can't see it. */
async function presented(tx: Tx, s: Scope, video: string) {
  const [r] = await rows(tx, s, { video })
  const x = r ? await resolve(s, r) : null
  return x && r ? { ...x, own: r.own } : null
}
function chip(
  c: { id: string; title: string; handle: string | null; avatar: string | null } | null,
): ChannelChip | null {
  return c ? { id: c.id, title: c.title, handle: c.handle, avatar: c.avatar } : null
}

// Ops ----------------------------------------------------------------------------------------------

type Handler = (me: User, b: Record<string, unknown>) => Promise<unknown>
const progressSeen = new Map<string, number>()

const user: Record<string, Handler> = {
  async status(me) {
    return db.$transaction((tx) => statusOf(tx, me))
  },
  async home(me) {
    return db.$transaction(async (tx) => {
      const s = await scope(tx, me.id)
      const settings = await settingsOf(tx, me.id)
      const progress = await progressOf(tx, me.id)
      const all = await rows(tx, s, { state: 'done' })
      const watching = [...progress.values()]
        .filter(
          (p) =>
            !p.watched &&
            p.duration > 0 &&
            p.position / p.duration >= CONTINUE_MIN &&
            (p.position / p.duration) * 100 < settings.watchedAt,
        )
        .sort((a, b) => b.updated.getTime() - a.updated.getTime())
      const byVideo = new Map(all.map((r) => [r.video.id, r]))
      const cont: VideoCard[] = []
      for (const p of watching) {
        const r = byVideo.get(p.video)
        const x = r ? await resolve(s, r) : null
        if (x?.visible) cont.push(toCard(x, p))
        if (cont.length >= 12) break
      }
      const unwatched = all.filter((r) => !progress.get(r.video.id)?.watched).sort(sorter('newest'))
      const fresh = (await pageOf(s, unwatched, 0, archivedOnly, progress, 24)).items
      const sources = await tx.youtubeSource.findMany({ where: { owner: me.id } })
      const channelIds = new Set(
        sources.filter((x) => x.kind === 'channel' && x.remote).map((x) => x.remote!),
      )
      const unwatchedBy = new Map<string, number>()
      for (const r of unwatched)
        if (r.video.channel && (await resolve(s, r))?.visible) {
          channelIds.add(r.video.channel)
          unwatchedBy.set(r.video.channel, (unwatchedBy.get(r.video.channel) ?? 0) + 1)
        }
      for (const r of all) if (r.video.channel && r.own) channelIds.add(r.video.channel)
      const channels = (await tx.youtubeChannel.findMany({ where: { id: { in: [...channelIds] } } }))
        .map((c) => ({ ...chip(c)!, unwatched: unwatchedBy.get(c.id) ?? 0 }))
        .sort((a, b) => b.unwatched - a.unwatched || a.title.localeCompare(b.title))
      return {
        continue: cont,
        fresh,
        channels,
        status: await statusOf(tx, me),
        sources: sources.length,
        archived: all.filter((r) => r.own).length,
      } satisfies VideoHome
    })
  },
  async library(me, b) {
    const q = z
      .object({
        filter: z.enum(libraryFilters).default('all'),
        sort: z.enum(sorts).default('added'),
        after,
      })
      .parse(b)
    return db.$transaction(async (tx) => {
      const s = await scope(tx, me.id)
      const progress = await progressOf(tx, me.id)
      let list = await rows(tx, s, { state: 'done' })
      if (q.filter === 'unwatched') list = list.filter((r) => !progress.get(r.video.id)?.watched)
      if (q.filter === 'shorts') list = list.filter((r) => r.video.kind === 'short')
      if (q.filter === 'live') list = list.filter((r) => r.video.kind === 'live')
      if (q.filter === 'gone') list = list.filter((r) => r.video.goneSince)
      const keep = (x: Shown) => x.visible && (q.filter !== 'audio' || x.copy.preset === 'audio')
      return pageOf(s, list.sort(sorter(q.sort)), Number(q.after ?? 0), keep, progress)
    })
  },
  async search(me, b) {
    const q = z.object({ q: z.string().trim().min(1).max(200), after }).parse(b)
    return db.$transaction(async (tx) => {
      const s = await scope(tx, me.id)
      const progress = await progressOf(tx, me.id)
      const text = await tx.$queryRaw<
        { item: string }[]
      >`SELECT p.item FROM "Preview" p JOIN "Item" i ON p.item=i.id AND p.head=i.head WHERE to_tsvector('simple',p.content) @@ plainto_tsquery('simple',${q.q})`
      const hits = new Set(text.map((t) => t.item))
      const words = q.q.toLowerCase().split(/\s+/)
      const list = (await rows(tx, s))
        .filter((r) => {
          if ([r.own, ...r.others].some((c) => c?.item && hits.has(c.item))) return true
          const hay = (
            r.video.title +
            ' ' +
            r.video.channelName +
            ' ' +
            r.video.description
          ).toLowerCase()
          return words.every((w) => hay.includes(w))
        })
        .sort(sorter('newest'))
      const keep = (x: Shown) => !['ignored', 'deleted'].includes(x.copy.state)
      return pageOf(s, list, Number(q.after ?? 0), keep, progress)
    })
  },
  async channel(me, b) {
    const q = z
      .object({
        id: z.string().refine(isChannelId, 'Invalid channel'),
        tab: z.enum(['videos', 'shorts', 'live']).default('videos'),
        filter: z.enum(channelFilters).default('all'),
        sort: z.enum(sorts).default('newest'),
        after,
      })
      .parse(b)
    return db.$transaction(async (tx) => {
      const c = await tx.youtubeChannel.findUnique({ where: { id: q.id } })
      if (!c) throw unavailable('Channel unavailable')
      const s = await scope(tx, me.id)
      const progress = await progressOf(tx, me.id)
      const inChannel = new Set(
        (await tx.youtubeVideo.findMany({ where: { channel: q.id } })).map((v) => v.id),
      )
      // Channel pages count and filter by state, so every row is resolved up front.
      const visible: Shown[] = []
      for (const r of await rows(tx, s, { video: { in: [...inChannel] } })) {
        const x = await resolve(s, r)
        if (x) visible.push(x)
      }
      const source = (
        await tx.youtubeSource.findMany({ where: { owner: me.id, kind: 'channel', remote: q.id } })
      )[0]
      if (!visible.length && !source) throw unavailable('Channel unavailable')
      const kind = q.tab === 'videos' ? 'video' : q.tab === 'shorts' ? 'short' : 'live'
      let list = visible.filter((r) => r.video.kind === kind)
      const archived = (r: Shown) => r.visible
      if (q.filter === 'ignored') list = list.filter((r) => r.copy.state === 'ignored')
      else list = list.filter((r) => r.copy.state !== 'ignored')
      if (q.filter === 'archived') list = list.filter(archived)
      if (q.filter === 'notArchived') list = list.filter((r) => !archived(r))
      if (q.filter === 'unwatched')
        list = list.filter((r) => archived(r) && !progress.get(r.video.id)?.watched)
      if (q.filter === 'gone') list = list.filter((r) => r.video.goneSince)
      const playlists = await tx.youtubePlaylist.findMany({ where: { channel: q.id } })
      const ownPlaylists = new Set(
        (await tx.youtubeSource.findMany({ where: { owner: me.id, kind: 'playlist' } })).map(
          (p) => p.remote,
        ),
      )
      const entries = await tx.youtubePlaylistEntry.findMany({
        where: { playlist: { in: playlists.map((p) => p.id) }, removed: null },
      })
      return {
        channel: {
          ...chip(c)!,
          description: c.description,
          subscribers: num(c.subscribers),
          banner: c.banner,
          url: channelIdUrl(c.id),
        },
        source: source ? (await sourceInfos(tx, me.id, [source]))[0] : null,
        counts: {
          archived: visible.filter(archived).length,
          listed: visible.filter((r) => r.mine && r.copy.state !== 'ignored').length,
          bytes: visible
            .filter((r) => r.mine && r.copy.state === 'done')
            .reduce((n, r) => n + Number(r.copy.bytes ?? 0), 0),
        },
        playlists: playlists
          .filter((p) => ownPlaylists.has(p.id))
          .map((p) => ({
            id: p.id,
            title: p.title,
            count: entries.filter((e) => e.playlist === p.id).length,
          })),
        page: slice(list.sort(sorter(q.sort)), Number(q.after ?? 0), progress),
      } satisfies ChannelPage
    })
  },
  async playlist(me, b) {
    const q = z.object({ id: z.string().refine(isPlaylistId, 'Invalid playlist'), after }).parse(b)
    return db.$transaction(async (tx) => {
      const p = await tx.youtubePlaylist.findUnique({ where: { id: q.id } })
      if (!p) throw unavailable('Playlist unavailable')
      const source = (
        await tx.youtubeSource.findMany({ where: { owner: me.id, kind: 'playlist', remote: q.id } })
      )[0]
      const s = await scope(tx, me.id)
      const progress = await progressOf(tx, me.id)
      const entries = (
        await tx.youtubePlaylistEntry.findMany({ where: { playlist: q.id, removed: null } })
      ).sort((a, b) => a.position - b.position)
      const byVideo = new Map(
        (await rows(tx, s, { video: { in: entries.map((e) => e.video) } })).map((r) => [r.video.id, r]),
      )
      const list = entries.flatMap((e) => {
        const r = byVideo.get(e.video)
        return r ? [{ r, position: e.position }] : []
      })
      const start = Number(q.after ?? 0)
      const items: (VideoCard & { position: number })[] = []
      let i = start
      for (; i < list.length && items.length < LIMITS.page; i++) {
        const { r, position } = list[i]
        const x = await resolve(s, r)
        if (x) items.push({ ...toCard(x, progress.get(r.video.id)), position })
      }
      if (!source && !items.length) throw unavailable('Playlist unavailable')
      const channel = p.channel ? await tx.youtubeChannel.findUnique({ where: { id: p.channel } }) : null
      return {
        playlist: {
          id: p.id,
          title: p.title,
          description: p.description,
          channel: chip(channel),
          url: playlistUrl(p.id),
        },
        source: source ? (await sourceInfos(tx, me.id, [source]))[0] : null,
        page: { items, next: i < list.length ? String(i) : null },
      } satisfies PlaylistPage
    })
  },
  async video(me, b) {
    const q = z.object({ id: videoId, playlist: z.string().refine(isPlaylistId).optional() }).parse(b)
    return db.$transaction(async (tx) => {
      const v = await tx.youtubeVideo.findUnique({ where: { id: q.id }, include: { subtitles: true } })
      if (!v) throw missing()
      const s = await scope(tx, me.id)
      const shown = await presented(tx, s, v.id)
      if (!shown) throw missing()
      const progress = await progressOf(tx, me.id)
      const base = toCard({ ...shown, video: v }, progress.get(v.id))
      // The viewer's own state wins for actions, even when someone else's archived copy is shown.
      if (!shown.mine && shown.own) base.state = shown.own.state as VideoCard['state']
      const item = shown.visible ? await tx.item.findUnique({ where: { id: shown.copy.item! } }) : null
      const channel = v.channel ? await tx.youtubeChannel.findUnique({ where: { id: v.channel } }) : null
      let playlist: VideoDetail['playlist'] = null
      let upNext: VideoCard[] = []
      if (q.playlist) {
        const p = await tx.youtubePlaylist.findUnique({ where: { id: q.playlist } })
        const entries = (
          await tx.youtubePlaylistEntry.findMany({ where: { playlist: q.playlist, removed: null } })
        ).sort((a, b) => a.position - b.position)
        const at = entries.findIndex((e) => e.video === v.id)
        if (p && at >= 0) {
          playlist = { id: p.id, title: p.title, position: at + 1, count: entries.length }
          const next = entries.slice(at + 1).map((e) => e.video)
          const byVideo = new Map(
            (await rows(tx, s, { video: { in: next } })).map((r) => [r.video.id, r]),
          )
          for (const id of next) {
            const r = byVideo.get(id)
            const x = r ? await resolve(s, r) : null
            if (!x?.visible) continue
            upNext.push(toCard(x, progress.get(id)))
            if (upNext.length >= 8) break
          }
        }
      }
      if (!playlist && v.channel) {
        const ids = (await tx.youtubeVideo.findMany({ where: { channel: v.channel } })).map((x) => x.id)
        const list = (
          await rows(tx, s, { video: { in: ids.filter((x) => x !== v.id) }, state: 'done' })
        ).sort(sorter('newest'))
        const older = list.filter((r) => time(r.video.published) < time(v.published))
        const newer = list.filter((r) => time(r.video.published) >= time(v.published)).reverse()
        upNext = (await pageOf(s, [...older, ...newer], 0, archivedOnly, progress, 8)).items
      }
      const watchAfter = (x: unknown) =>
        Array.isArray(x) ? (x as { start: number; end: number }[]) : []
      return {
        ...base,
        description: v.description,
        tags: v.tags,
        likes: num(v.likes),
        chapters: watchAfter(v.chapters) as VideoDetail['chapters'],
        sponsor: watchAfter(v.sponsor) as VideoDetail['sponsor'],
        subtitles: v.subtitles
          .map((t) => ({ lang: t.lang, auto: t.auto, name: t.name, asset: t.clean }))
          .sort((a, b) => Number(a.auto) - Number(b.auto) || a.name.localeCompare(b.name)),
        file:
          item && shown.copy.item
            ? {
                item: item.id,
                name: item.name,
                size: Number(item.size),
                head: item.head,
                mount: item.mount,
                width: shown.copy.width,
                height: shown.copy.heightPx,
                vcodec: shown.copy.vcodec,
                acodec: shown.copy.acodec,
              }
            : null,
        comments: v.comments,
        channelInfo: chip(channel),
        playlist,
        upNext,
        url: watchUrl(v.id),
      } satisfies VideoDetail
    })
  },
  async downloads(me) {
    return db.$transaction(async (tx) => {
      const copies = await tx.youtubeCopy.findMany({
        where: { owner: me.id, state: { in: ['queued', 'downloading', 'failed', 'done'] } },
      })
      const recent = copies
        .filter((c) => c.state === 'done')
        .sort((a, b) => time(b.finished) - time(a.finished))
        .slice(0, 50)
      const shown = [...copies.filter((c) => c.state !== 'done'), ...recent]
      const videos = await videosOf(
        tx,
        shown.map((c) => c.video),
      )
      const sources = new Map(
        (await tx.youtubeSource.findMany({ where: { owner: me.id } })).map((x) => [x.id, x.title]),
      )
      const progress = await progressOf(tx, me.id)
      // Recent files the person has since moved to trash show as In trash, not as playable.
      const s = await scope(tx, me.id)
      const trashed = new Set<string>()
      for (const c of recent) if (await s.inTrash(c)) trashed.add(c.id)
      const row = (c: YoutubeCopy): DownloadRow[] => {
        const video = videos.get(c.video)
        if (!video) return []
        const gone = trashed.has(c.id)
        const card = toCard(
          { video, copy: c, mine: true, visible: c.state === 'done' && !gone, trashed: gone },
          progress.get(c.video),
        )
        return [
          {
            copy: c.id,
            video: card,
            state: c.state as DownloadRow['state'],
            priority: c.priority,
            attempts: c.attempts,
            error: c.error,
            reason: c.reason,
            source: c.source ? (sources.get(c.source) ?? null) : null,
            queued: iso(c.queued),
            finished: iso(c.finished),
            bytes: num(c.bytes),
            download: card.download,
          },
        ]
      }
      const queueOrder = (a: YoutubeCopy, b: YoutubeCopy) =>
        b.priority - a.priority || time(a.queued) - time(b.queued)
      return {
        active: copies.filter((c) => c.state === 'downloading').flatMap(row),
        queued: copies
          .filter((c) => c.state === 'queued')
          .sort(queueOrder)
          .flatMap(row),
        failed: copies
          .filter((c) => c.state === 'failed')
          .sort((a, b) => time(b.finished) - time(a.finished))
          .flatMap(row),
        done: recent.flatMap(row),
        status: await statusOf(tx, me),
      } satisfies Downloads
    })
  },
  async sources(me) {
    return db.$transaction(async (tx) => {
      const list = await tx.youtubeSource.findMany({
        where: { owner: me.id },
        orderBy: { created: 'desc' },
      })
      return { sources: await sourceInfos(tx, me.id, list) }
    })
  },
  async source(me, b) {
    const q = z.object({ id: anyId }).parse(b)
    return db.$transaction(
      async (tx) => (await sourceInfos(tx, me.id, [await ownSource(tx, me, q.id)]))[0],
    )
  },
  async settings(me) {
    return db.$transaction(async (tx) => {
      const s = await settingsOf(tx, me.id)
      return {
        folder: s.folder,
        folderName: await folderLabel(tx, me.id, s.folder),
        preset: s.preset as VideoSettings['preset'],
        height: s.height,
        subLangs: s.subLangs,
        autoSubs: s.autoSubs,
        autoplay: s.autoplay,
        sponsor: s.sponsor as VideoSettings['sponsor'],
        watchedAt: s.watchedAt,
        paused: s.paused,
        saved: !!(await tx.youtubeSettings.findUnique({ where: { user: me.id } })),
      } satisfies VideoSettings
    })
  },
  async saveSettings(me, b) {
    const q = z
      .object({
        folder: anyId.nullable(),
        preset: z.enum(presets),
        height: optionFields.height,
        subLangs: optionFields.subLangs.min(1),
        autoSubs: z.boolean(),
        autoplay: z.boolean(),
        sponsor: z.enum(sponsorModes),
        watchedAt: z.int().min(50).max(100),
      })
      .partial()
      .parse(b)
    await write(async (tx) => {
      if (q.folder) await destination(tx, me, q.folder)
      await tx.youtubeSettings.upsert({
        where: { user: me.id },
        create: { user: me.id, ...q },
        update: q,
      })
    })
    return user.settings(me, {})
  },
  async add(me, b) {
    const q = z
      .object({
        link: z.string().max(2048),
        mode: z.enum(['video', 'playlist']).default('video'),
        options: options.default({}),
      })
      .parse(b)
    const link = parseLink(q.link)
    if (!link) throw new Fault('Paste a link to a YouTube video, channel or playlist', 400, 'invalid')
    const data = sourceData(q.options)
    const result = await write(
      async (tx): Promise<{ kind: 'video'; id: string } | { kind: 'source'; source: YoutubeSource }> => {
        if (data.folder) await destination(tx, me, data.folder)
        if (link.kind === 'video' || (link.kind === 'videoInPlaylist' && q.mode === 'video')) {
          await queueVideo(tx, me, link.id, {
            priority: PRIORITY.single,
            folder: data.folder,
            preset: data.preset,
            height: data.height,
          })
          await enqueueJob(tx, 'yt-resolve', link.id)
          await event(tx, me.id, 'videoArchive')
          return { kind: 'video', id: link.id }
        }
        const kind = link.kind === 'channel' ? 'channel' : 'playlist'
        const input = link.kind === 'videoInPlaylist' ? link.playlist : link.canonical
        const remote =
          link.kind === 'channel'
            ? link.ref.type === 'id'
              ? link.ref.value
              : null
            : link.kind === 'playlist'
              ? link.id
              : link.list
        const existing = await tx.youtubeSource.findFirst({
          where: { owner: me.id, kind, OR: [{ input }, ...(remote ? [{ remote }] : [])] },
        })
        if (existing) return { kind: 'source', source: existing }
        check(
          (await tx.youtubeSource.count({ where: { owner: me.id } })) < LIMITS.sources,
          'You can archive from at most ' + LIMITS.sources + ' channels and playlists',
          409,
          'conflict',
        )
        const settings = await settingsOf(tx, me.id)
        const source = await tx.youtubeSource.create({
          data: {
            owner: me.id,
            kind,
            remote,
            input,
            preset: settings.preset,
            height: settings.height,
            autoSubs: settings.autoSubs,
            ...(kind === 'playlist' && { backfill: 'all', tabs: ['videos'] }),
            ...data,
          },
        })
        await enqueueJob(tx, 'yt-index', source.id)
        await event(tx, me.id, 'videoSubscribe')
        return { kind: 'source', source }
      },
    )
    if (result.kind === 'source')
      return { kind: 'source', source: await user.source(me, { id: result.source.id }) } as AddResult
    const page = (await db.$transaction(async (tx) => {
      const s = await scope(tx, me.id)
      const r = await rows(tx, s, { video: result.id })
      return pageOf(s, r, 0, anyShown, await progressOf(tx, me.id), 1)
    })) as Page<VideoCard>
    return { kind: 'video', video: page.items[0] } as AddResult
  },
  async archive(me, b) {
    const q = z.object({ ids: videoIds, folder: anyId.nullable().optional() }).parse(b)
    return write(async (tx) => {
      if (q.folder) await destination(tx, me, q.folder)
      const known = new Set((await ownCopies(tx, me, q.ids)).map((c) => c.video))
      // Only videos the person already has (listed by one of their sources, or archived once before).
      const allowed = q.ids.filter((id) => known.has(id))
      const priority = allowed.length === 1 ? PRIORITY.single : PRIORITY.upload
      for (const id of allowed) await queueVideo(tx, me, id, { priority, folder: q.folder })
      return { queued: allowed.length }
    })
  },
  async retry(me, b) {
    const q = z.object({ ids: videoIds }).parse(b)
    return write(async (tx) => {
      const failed = (await ownCopies(tx, me, q.ids)).filter((c) =>
        ['failed', 'deleted'].includes(c.state),
      )
      for (const c of failed)
        await queueVideo(tx, me, c.video, { priority: Math.max(c.priority, PRIORITY.upload) })
      return { queued: failed.length }
    })
  },
  async cancel(me, b) {
    const q = z.object({ ids: videoIds }).parse(b)
    return write(async (tx) => {
      const r = await tx.youtubeCopy.updateMany({
        where: { owner: me.id, video: { in: q.ids }, state: { in: ACTIVE } },
        data: { state: 'listed', lease: null, phase: null, progress: null, speed: null, eta: null },
      })
      return { canceled: r.count }
    })
  },
  async prioritize(me, b) {
    const q = z.object({ id: videoId }).parse(b)
    return write(async (tx) => {
      const r = await tx.youtubeCopy.updateMany({
        where: { owner: me.id, video: q.id, state: 'queued' },
        data: { priority: 3, due: new Date() },
      })
      if (!r.count) throw missing()
      return { ok: true }
    })
  },
  async ignore(me, b) {
    const q = z.object({ ids: videoIds, value: z.boolean().default(true) }).parse(b)
    return write(async (tx) => {
      const r = await tx.youtubeCopy.updateMany({
        where: q.value
          ? { owner: me.id, video: { in: q.ids }, state: { in: ['listed', 'failed', 'queued'] } }
          : { owner: me.id, video: { in: q.ids }, state: 'ignored' },
        data: { state: q.value ? 'ignored' : 'listed', lease: null },
      })
      return { changed: r.count }
    })
  },
  /** Moves archived files to Drive trash and stops them from being downloaded again. */
  async remove(me, b) {
    const q = z.object({ ids: videoIds }).parse(b)
    const copies = (await db.$transaction((tx) => ownCopies(tx, me, q.ids))).filter(
      (c) => c.state === 'done',
    )
    let removed = 0
    for (const c of copies) {
      if (c.item) await command(me, { op: 'trash', id: c.item }).catch(() => {})
      await write((tx) =>
        tx.youtubeCopy.update({
          where: { id: c.id },
          data: { state: 'deleted', item: null, mount: null },
        }),
      )
      removed++
    }
    return { removed }
  },
  /** Restores archived files the person moved to trash, so they show in Videos again. */
  async restore(me, b) {
    const q = z.object({ ids: videoIds }).parse(b)
    const copies = (await db.$transaction((tx) => ownCopies(tx, me, q.ids))).filter(
      (c) => c.state === 'done' && c.item,
    )
    let restored = 0
    for (const c of copies) {
      // The file, or a folder above it, may be the one in trash. Restore each trashed item from the
      // top down, since restoring needs edit access to a parent that is no longer in trash.
      const chain = await trashedChain(c.item!)
      let done = chain.length > 0
      for (const id of chain)
        done =
          (await command(me, { op: 'restore', id }).then(
            () => true,
            () => false,
          )) && done
      if (done) restored++
    }
    return { restored }
  },
  async pauseMine(me, b) {
    const q = z.object({ paused: z.boolean() }).parse(b)
    await write((tx) =>
      tx.youtubeSettings.upsert({
        where: { user: me.id },
        create: { user: me.id, paused: q.paused },
        update: { paused: q.paused },
      }),
    )
    return db.$transaction((tx) => statusOf(tx, me))
  },
  /** Saves where the person stopped. Frequent and private, so it writes no change-feed row. */
  async progress(me, b) {
    const q = z
      .object({
        id: videoId,
        position: z.number().min(0).max(LIMITS.seconds.max),
        duration: z.number().min(0).max(LIMITS.seconds.max),
      })
      .parse(b)
    const key = me.id + ':' + q.id
    const last = progressSeen.get(key) ?? 0
    if (Date.now() - last < 2000) return { ok: true, saved: false }
    if (progressSeen.size > 10000) progressSeen.clear()
    progressSeen.set(key, Date.now())
    return write(async (tx) => {
      const video = await tx.youtubeVideo.findUnique({ where: { id: q.id } })
      if (!video) throw missing()
      const settings = await settingsOf(tx, me.id)
      const prev = await tx.youtubeProgress.findUnique({
        where: { user_video: { user: me.id, video: q.id } },
      })
      const watched =
        !!prev?.watched ||
        (q.duration > 0 && (q.position / q.duration) * 100 >= settings.watchedAt) ||
        reachedEnding(video.chapters, q.position, q.duration)
      await tx.youtubeProgress.upsert({
        where: { user_video: { user: me.id, video: q.id } },
        create: { user: me.id, video: q.id, position: q.position, duration: q.duration, watched },
        update: { position: q.position, duration: q.duration, watched },
      })
      return { ok: true, saved: true, watched }
    })
  },
  async watched(me, b) {
    const q = z.object({ ids: videoIds, value: z.boolean() }).parse(b)
    return write(async (tx) => {
      for (const id of q.ids) {
        if (!(await tx.youtubeVideo.findUnique({ where: { id } }))) continue
        const prev = await tx.youtubeProgress.findUnique({
          where: { user_video: { user: me.id, video: id } },
        })
        const data = { watched: q.value, position: q.value ? (prev?.position ?? 0) : 0 }
        await tx.youtubeProgress.upsert({
          where: { user_video: { user: me.id, video: id } },
          create: { user: me.id, video: id, duration: prev?.duration ?? 0, ...data },
          update: data,
        })
      }
      return { ok: true }
    })
  },
  async updateSource(me, b) {
    const q = options.extend({ id: anyId }).parse(b)
    const { id, ...rest } = q
    await write(async (tx) => {
      const s = await ownSource(tx, me, id)
      const data = sourceData(rest)
      if (data.folder) await destination(tx, me, data.folder)
      // Other tabs need a new listing, which applies the backfill choice again (a listing with no
      // `checked` time counts as the first). A new choice alone applies to what's already listed.
      const relist = data.tabs !== undefined && data.tabs.join() !== s.tabs.join()
      const rechoose =
        (data.backfill !== undefined && data.backfill !== s.backfill) ||
        data.since !== undefined ||
        data.latest !== undefined
      const next = await tx.youtubeSource.update({
        where: { id },
        data: { ...data, ...(relist && { due: new Date(), checked: null }) },
      })
      if (relist) await enqueueJob(tx, 'yt-index', id)
      else if (rechoose && s.checked) {
        const listed = await tx.youtubeCopy.findMany({
          where: { owner: me.id, source: id, state: 'listed' },
        })
        const videos = await videosOf(
          tx,
          listed.map((c) => c.video),
        )
        const queue = chooseBackfill(
          next,
          listed.flatMap((c) => {
            const v = videos.get(c.video)
            return v
              ? [{ video: v.id, published: v.published, title: v.title, duration: v.duration }]
              : []
          }),
        )
        for (let i = 0; i < queue.length; i += 500)
          await tx.youtubeCopy.updateMany({
            where: { owner: me.id, source: id, video: { in: queue.slice(i, i + 500) }, state: 'listed' },
            data: {
              state: 'queued',
              priority: PRIORITY.backfill,
              due: new Date(),
              queued: new Date(),
              attempts: 0,
              error: null,
              reason: null,
            },
          })
      }
      await event(tx, me.id, 'videoSource')
    })
    return user.source(me, { id })
  },
  async checkNow(me, b) {
    const q = z.object({ id: anyId, full: z.boolean().default(false) }).parse(b)
    await write(async (tx) => {
      await ownSource(tx, me, q.id)
      await tx.youtubeSource.update({
        where: { id: q.id },
        data: { due: new Date(), ...(q.full && { fullChecked: null }) },
      })
      await enqueueJob(tx, 'yt-index', q.id)
    })
    return user.source(me, { id: q.id })
  },
  async pauseSource(me, b) {
    const q = z.object({ id: anyId, paused: z.boolean() }).parse(b)
    await write(async (tx) => {
      await ownSource(tx, me, q.id)
      await tx.youtubeSource.update({ where: { id: q.id }, data: { paused: q.paused } })
    })
    return user.source(me, { id: q.id })
  },
  /**
   * Stops archiving from a source. Downloaded videos stay (and lose their link to the source) unless
   * `trashFiles` moves them to Drive trash; videos that were only listed or queued are forgotten.
   */
  async removeSource(me, b) {
    const q = z.object({ id: anyId, trashFiles: z.boolean().default(false) }).parse(b)
    const done = await write(async (tx) => {
      await ownSource(tx, me, q.id)
      const copies = await tx.youtubeCopy.findMany({ where: { source: q.id } })
      await tx.youtubeCopy.deleteMany({
        where: { source: q.id, state: { in: ['listed', 'queued', 'downloading', 'failed', 'ignored'] } },
      })
      await tx.youtubeCopy.updateMany({ where: { source: q.id }, data: { source: null } })
      await tx.youtubeSource.delete({ where: { id: q.id } })
      await event(tx, me.id, 'videoUnsubscribe')
      return copies.filter((c) => c.state === 'done')
    })
    if (q.trashFiles && done.length) await user.remove(me, { ids: done.map((c) => c.video) })
    return { ok: true }
  },
}

// Administration -----------------------------------------------------------------------------------

/** Counts the cookies in a Netscape cookie file, or fails when it isn't one. */
export function countCookies(text: string) {
  let n = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.startsWith('#HttpOnly_') ? raw.slice('#HttpOnly_'.length) : raw
    if (!line.trim() || line.startsWith('#')) continue
    const fields = line.split('\t')
    check(
      fields.length === 7 && /^[A-Za-z0-9.-]+$/.test(fields[0]) && /^\d+$/.test(fields[4]),
      'This isn’t a Netscape cookies.txt file',
      400,
      'invalid',
    )
    n++
  }
  check(n > 0, 'This cookie file has no cookies', 400, 'invalid')
  return n
}
const admin: Record<string, Handler> = {
  async adminStatus() {
    return db.$transaction(async (tx) => {
      const instance = await tx.instance.findFirstOrThrow()
      const c = await configOf(tx)
      const sources = await tx.youtubeSource.findMany({ orderBy: { created: 'desc' } })
      const copies = await tx.youtubeCopy.findMany({
        where: { state: { in: ['done', 'failed', 'listed'] } },
      })
      const owners = new Map(
        (
          await tx.user.findMany({
            where: {
              id: { in: [...new Set(sources.map((s) => s.owner).concat(copies.map((x) => x.owner)))] },
            },
          })
        ).map((u) => [u.id, u.handle]),
      )
      const assets = await tx.youtubeAsset.aggregate({ _sum: { bytes: true } })
      const until = c.pausedUntil && c.pausedUntil > new Date() ? c.pausedUntil : null
      return {
        enabled: instance.youtube,
        config: {
          concurrency: c.concurrency,
          pauseMin: c.pauseMin,
          pauseMax: c.pauseMax,
          requestPause: c.requestPause,
          rateLimit: c.rateLimit,
          maxBytes: Number(c.maxBytes),
          maxSeconds: c.maxSeconds,
          dailyLimit: c.dailyLimit,
          autoUpdate: c.autoUpdate,
        },
        server: {
          paused: c.paused || !!until,
          admin: c.paused,
          until: iso(until),
          reason: until ? c.pauseReason : null,
        },
        tools: {
          version: c.toolVersion,
          checked: iso(c.toolChecked),
          error: c.toolError,
          ffmpeg: c.ffmpegVersion,
          runtime: c.runtime,
        },
        cookies: { loaded: !!c.cookies, at: iso(c.cookiesAt), count: c.cookieCount },
        sources: sources.map((s) => {
          const mine = copies.filter((x) => x.source === s.id)
          return {
            id: s.id,
            owner: owners.get(s.owner) ?? '',
            kind: s.kind as 'channel' | 'playlist',
            title: s.title || s.input,
            state: s.state,
            paused: s.paused,
            error: s.error,
            checked: iso(s.checked),
            counts: {
              listed: mine.filter((x) => x.state === 'listed').length,
              done: mine.filter((x) => x.state === 'done').length,
              failed: mine.filter((x) => x.state === 'failed').length,
              bytes: mine
                .filter((x) => x.state === 'done')
                .reduce((n, x) => n + Number(x.bytes ?? 0), 0),
            },
          }
        }),
        failures: copies
          .filter((x) => x.state === 'failed')
          .sort((a, b) => time(b.finished) - time(a.finished))
          .slice(0, 50)
          .map((x) => ({
            video: x.video,
            owner: owners.get(x.owner) ?? '',
            reason: x.reason,
            error: x.error,
            when: iso(x.finished),
          })),
        assetBytes: Number(assets._sum.bytes ?? 0),
        archivedBytes: copies
          .filter((x) => x.state === 'done')
          .reduce((n, x) => n + Number(x.bytes ?? 0), 0),
      } satisfies VideoAdmin
    })
  },
  async adminConfig(me, b) {
    const q = z
      .object({
        concurrency: z.int().min(1).max(4),
        pauseMin: z.int().min(0).max(600),
        pauseMax: z.int().min(0).max(3600),
        requestPause: z.number().min(0).max(60),
        rateLimit: z
          .string()
          .regex(/^\d+(\.\d+)?[KMG]?$/, 'Use a rate such as 8M')
          .nullable(),
        maxBytes: z.int().min(1000000).max(1e13),
        maxSeconds: z.int().min(60).max(LIMITS.seconds.max),
        dailyLimit: z.int().min(0).max(100000),
        autoUpdate: z.boolean(),
      })
      .partial()
      .parse(b)
    await write(async (tx) => {
      const c = await configOf(tx)
      const min = q.pauseMin ?? c.pauseMin,
        max = q.pauseMax ?? c.pauseMax
      check(min <= max, 'The shortest pause must be below the longest', 400, 'invalid')
      const data = { ...q, ...(q.maxBytes !== undefined && { maxBytes: BigInt(q.maxBytes) }) }
      await tx.youtubeConfig.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data })
      await event(tx, me.id, 'videoConfig')
    })
    return admin.adminStatus(me, {})
  },
  async adminCookies(me, b) {
    const q = z.object({ text: z.string().min(1).max(LIMITS.cookies) }).parse(b)
    const count = countCookies(q.text)
    await write(async (tx) => {
      const data = { cookies: q.text, cookiesAt: new Date(), cookieCount: count }
      await tx.youtubeConfig.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data })
      await event(tx, me.id, 'videoCookies')
    })
    return admin.adminStatus(me, {})
  },
  async adminClearCookies(me) {
    await write(async (tx) => {
      const data = { cookies: null, cookiesAt: null, cookieCount: 0 }
      await tx.youtubeConfig.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data })
      await event(tx, me.id, 'videoCookies')
    })
    return admin.adminStatus(me, {})
  },
  async adminUpdate(me) {
    await write(async (tx) => {
      await enqueueJob(tx, 'yt-tools', 'now')
      await event(tx, me.id, 'videoTools')
    })
    return { ok: true }
  },
  async adminPause(me, b) {
    const q = z.object({ paused: z.boolean(), clearBackoff: z.boolean().default(false) }).parse(b)
    await write(async (tx) => {
      const data = {
        paused: q.paused,
        ...(q.clearBackoff && { pausedUntil: null, pauseReason: null, backoffLevel: 0 }),
      }
      await tx.youtubeConfig.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data })
      await event(tx, me.id, q.paused ? 'videoPause' : 'videoResume')
    })
    return admin.adminStatus(me, {})
  },
  async adminPauseSource(me, b) {
    const q = z.object({ id: anyId, paused: z.boolean() }).parse(b)
    await write(async (tx) => {
      const r = await tx.youtubeSource.updateMany({ where: { id: q.id }, data: { paused: q.paused } })
      if (!r.count) throw unavailable('Source unavailable')
      await event(tx, me.id, 'videoSource')
    })
    return admin.adminStatus(me, {})
  },
  async adminRemoveSource(me, b) {
    const q = z.object({ id: anyId }).parse(b)
    await write(async (tx) => {
      if (!(await tx.youtubeSource.findUnique({ where: { id: q.id } })))
        throw unavailable('Source unavailable')
      await tx.youtubeCopy.deleteMany({
        where: { source: q.id, state: { in: ['listed', 'queued', 'downloading', 'failed', 'ignored'] } },
      })
      await tx.youtubeCopy.updateMany({ where: { source: q.id }, data: { source: null } })
      await tx.youtubeSource.delete({ where: { id: q.id } })
      await event(tx, me.id, 'videoUnsubscribe')
    })
    return admin.adminStatus(me, {})
  },
  async enable(me, b) {
    const q = z.object({ enabled: z.boolean() }).parse(b)
    await write(async (tx) => {
      await tx.instance.update({ where: { id: 1 }, data: { youtube: q.enabled } })
      await event(tx, me.id, q.enabled ? 'videosOn' : 'videosOff')
    })
    return admin.adminStatus(me, {})
  },
}

export async function videoCommand(me: User, body: unknown) {
  const raw = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<
    string,
    unknown
  >
  const op = typeof raw.op === 'string' ? raw.op : ''
  if (Object.hasOwn(admin, op)) {
    check(me.admin, 'Administrators only', 403, 'forbidden')
    return admin[op](me, raw)
  }
  if (!Object.hasOwn(user, op)) throw new Fault('Unknown operation', 400, 'invalid')
  const instance = await db.instance.findFirst()
  if (instance && !instance.youtube) throw forbidden('Videos are turned off')
  return user[op](me, raw)
}

/** Serves a stored thumbnail, image, subtitle file or comment list to someone who may see it. */
export async function videoAsset(me: User, id: string) {
  check(/^[a-f0-9-]{36}$/.test(id), 'Asset unavailable', 404, 'unavailable')
  const allowed = await db.$transaction(async (tx) => {
    const s = await scope(tx, me.id)
    const videos = new Set(
      (
        await tx.youtubeVideo.findMany({
          where: { OR: [{ thumb: id }, { thumbSmall: id }, { info: id }, { comments: id }] },
        })
      ).map((v) => v.id),
    )
    for (const t of await tx.youtubeSubtitle.findMany({ where: { OR: [{ key: id }, { clean: id }] } }))
      videos.add(t.video)
    for (const c of await tx.youtubeChannel.findMany({
      where: { OR: [{ avatar: id }, { banner: id }] },
    })) {
      if (await tx.youtubeSource.findFirst({ where: { owner: me.id, kind: 'channel', remote: c.id } }))
        return true
      for (const v of await tx.youtubeVideo.findMany({ where: { channel: c.id } })) videos.add(v.id)
    }
    if (!videos.size) return false
    for (const c of await s.candidates({ video: { in: [...videos] } }))
      if (c.owner === me.id || (await s.sees(c))) return true
    return false
  })
  if (!allowed) throw unavailable('Asset unavailable')
  return assetResponse(id)
}
