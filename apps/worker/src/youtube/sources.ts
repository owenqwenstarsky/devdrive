// Channels and playlists people archive from (sources), and what YouTube knows about videos.
//
// Indexing a source lists it with yt-dlp's flat listing, records every video it lists and gives the
// owner a "listed" copy of each, then queues the ones to download:
// - The first listing, and the first after the owner changed what to download, applies the backfill
//   choice (all, since a date, the latest N or none) to everything listed.
// - Later listings queue only videos that weren't listed before, when "Keep downloading new uploads"
//   is on. They list the newest LIGHT_CHECK entries per tab, except a full listing once a week, which
//   also catches anything missed and sends archived videos that are gone from it to be rechecked.
// Title and length filters apply to everything queued automatically.
import { join } from 'node:path'
import type { User, YoutubeSource } from '@prisma/client'
import { db, write, type Tx } from '../../../../packages/database/src/client'
import { command } from '../../../../packages/domain/src/items'
import { fs } from '../../../../packages/storage/src/fs'
import { putAsset } from '../../../../packages/storage/src/youtubeAssets'
import { youtubeRoot } from '../../../../packages/storage/src/youtubeAssets'
import { listArgs, probeArgs } from '../../../../packages/youtube/src/args'
import { PERMANENT } from '../../../../packages/youtube/src/errors'
import {
  parseListing,
  parseVideo,
  type Entry,
  type ListingMeta,
} from '../../../../packages/youtube/src/info'
import {
  chooseBackfill,
  FULL_CHECK_DAYS,
  LIGHT_CHECK,
  passes,
  PRIORITY,
} from '../../../../packages/youtube/src/rules'
import {
  channelIdUrl,
  playlistUrl,
  tabUrl,
  thumbnailUrl,
  type ChannelTab,
} from '../../../../packages/youtube/src/urls'
import { fetchImage, saveChannel } from './assets'
import type { Deps } from './deps'
import { runJson, YtError } from './tools'

const day = 86400000
/** Rows written per transaction, so a 10,000-video channel never holds the write lock for long. */
const CHUNK = 500

export async function enqueue(tx: Tx, type: string, key: string, due = new Date()) {
  await tx.job.upsert({ where: { type_key: { type, key } }, create: { type, key, due }, update: {} })
}
const scratch = (name: string) => join(youtubeRoot(), 'tmp', name)

type Listing = { tab?: ChannelTab; meta: ListingMeta; entries: Entry[] }
/** Lists a source. Channel tabs that don't exist (a channel without Shorts) are skipped. */
async function list(d: Deps, s: YoutubeSource, full: boolean, signal?: AbortSignal) {
  const dir = scratch(s.id)
  try {
    if (s.kind === 'playlist') {
      // Playlists usually grow at the end, so they're always listed whole.
      const json = await runJson(
        d.run,
        dir,
        (c) => listArgs(c, s.remote ? playlistUrl(s.remote) : s.input),
        signal,
      )
      const parsed = parseListing(json)
      if (!parsed || parsed.meta.kind !== 'playlist')
        throw new YtError('unavailable', 'This playlist isn’t available.')
      return [parsed] as Listing[]
    }
    const base = s.remote ? channelIdUrl(s.remote) : s.input
    const out: Listing[] = []
    let missing: YtError | null = null
    for (const tab of s.tabs as ChannelTab[]) {
      try {
        const json = await runJson(
          d.run,
          dir,
          (c) => listArgs(c, tabUrl(base, tab), full ? undefined : LIGHT_CHECK),
          signal,
        )
        const parsed = parseListing(json, tab)
        if (parsed?.meta.kind === 'channel') out.push({ tab, ...parsed })
      } catch (e) {
        if (!(e instanceof YtError) || !/does not have an? \w+ tab/i.test(e.message)) throw e
        missing = e
      }
    }
    if (!out.length) throw missing ?? new YtError('unavailable', 'This channel isn’t available.')
    return out
  } finally {
    await fs()
      .rm(dir)
      .catch(() => {})
  }
}

export async function indexSource(d: Deps, id: string, signal?: AbortSignal) {
  const s = await db.youtubeSource.findUnique({ where: { id } })
  if (!s || s.paused) return
  const first = !s.checked
  const full = first || !s.fullChecked || s.fullChecked.getTime() < Date.now() - FULL_CHECK_DAYS * day
  let listings: Listing[]
  try {
    listings = await list(d, s, full, signal)
  } catch (e) {
    // Sources that can't be listed show why; the scheduler tries again at the next interval.
    if (e instanceof YtError && (PERMANENT.has(e.reason) || e.reason === 'unknown'))
      return write((tx) =>
        tx.youtubeSource.update({
          where: { id },
          data: { state: 'error', error: e.message, due: new Date(Date.now() + s.interval * 60000) },
        }),
      )
    throw e
  }
  const meta = listings[0].meta
  const duplicate = await db.youtubeSource.findFirst({
    where: { owner: s.owner, kind: s.kind, remote: meta.id, NOT: { id } },
  })
  if (duplicate)
    return write((tx) =>
      tx.youtubeSource.update({
        where: { id },
        data: { state: 'error', error: 'You already archive this ' + s.kind + '.', paused: true },
      }),
    )
  if (meta.kind === 'channel') await saveChannel(d, meta, full)
  else
    await write((tx) =>
      tx.youtubePlaylist.upsert({
        where: { id: meta.id },
        create: { id: meta.id, title: meta.title, description: meta.description, channel: meta.channel },
        update: {
          title: meta.title,
          description: meta.description,
          channel: meta.channel,
          refreshed: new Date(),
        },
      }),
    )
  // Every listed video, in listing order (newest first for channel tabs).
  const entries = new Map<string, Entry>()
  for (const l of listings) for (const e of l.entries) if (!entries.has(e.id)) entries.set(e.id, e)
  const all = [...entries.values()]
  const created: string[] = []
  for (let i = 0; i < all.length; i += CHUNK) {
    const part = all.slice(i, i + CHUNK)
    await write(async (tx) => {
      const ids = part.map((e) => e.id)
      const videos = new Map(
        (await tx.youtubeVideo.findMany({ where: { id: { in: ids } } })).map((v) => [v.id, v]),
      )
      for (const e of part) {
        const v = videos.get(e.id)
        if (!v)
          await tx.youtubeVideo.create({
            data: {
              id: e.id,
              title: e.title,
              duration: e.duration,
              published: e.published,
              views: e.views,
              channel: e.channel ?? (meta.kind === 'channel' ? meta.id : null),
              channelName: e.channelName || (meta.kind === 'channel' ? meta.title : ''),
              kind: e.kind,
              liveStatus: e.liveStatus,
            },
          })
        // Probed videos keep their exact details; listings only fill in what's missing.
        else if (v.approximate)
          await tx.youtubeVideo.update({
            where: { id: e.id },
            data: {
              title: e.title || v.title,
              duration: e.duration ?? v.duration,
              published: e.published ?? v.published,
              views: e.views ?? v.views,
              liveStatus: e.liveStatus ?? v.liveStatus,
              ...(e.kind !== 'video' && { kind: e.kind }),
              ...(!v.channel && e.channel && { channel: e.channel }),
            },
          })
      }
      const have = new Set(
        (await tx.youtubeCopy.findMany({ where: { owner: s.owner, video: { in: ids } } })).map(
          (c) => c.video,
        ),
      )
      const fresh = part.filter((e) => !have.has(e.id))
      if (fresh.length)
        await tx.youtubeCopy.createMany({
          data: fresh.map((e) => ({
            owner: s.owner,
            video: e.id,
            source: id,
            state: 'listed',
            preset: s.preset,
            height: s.height,
          })),
        })
      created.push(...fresh.map((e) => e.id))
      if (meta.kind === 'playlist')
        for (const [n, e] of part.entries())
          await tx.youtubePlaylistEntry.upsert({
            where: { playlist_video: { playlist: meta.id, video: e.id } },
            create: { playlist: meta.id, video: e.id, position: i + n },
            update: { position: i + n, removed: null },
          })
    })
  }
  // What to queue.
  const listedCopies = await db.youtubeCopy.findMany({
    where: { owner: s.owner, source: id, state: 'listed' },
  })
  const toQueue = first
    ? chooseBackfill(
        s,
        listedCopies.flatMap((c) => {
          const e = entries.get(c.video)
          return e
            ? [{ video: c.video, published: e.published, title: e.title, duration: e.duration }]
            : []
        }),
      )
    : s.follow
      ? created.filter((v) => passes(entries.get(v)!, s))
      : []
  const priority = first ? PRIORITY.backfill : PRIORITY.upload
  for (let i = 0; i < toQueue.length; i += CHUNK) {
    const part = toQueue.slice(i, i + CHUNK)
    await write((tx) =>
      tx.youtubeCopy.updateMany({
        where: { owner: s.owner, video: { in: part }, state: 'listed' },
        data: {
          state: 'queued',
          priority,
          due: new Date(),
          queued: new Date(),
          attempts: 0,
          error: null,
          reason: null,
        },
      }),
    )
  }
  await write(async (tx) => {
    // Playlist entries that are gone from a full listing.
    if (meta.kind === 'playlist')
      await tx.youtubePlaylistEntry.updateMany({
        where: { playlist: meta.id, removed: null, video: { notIn: all.map((e) => e.id) } },
        data: { removed: new Date() },
      })
    await tx.youtubeSource.update({
      where: { id },
      data: {
        remote: meta.id,
        title: meta.title || s.title,
        state: 'ready',
        error: null,
        checked: new Date(),
        due: new Date(Date.now() + s.interval * 60000),
        ...(full && { fullChecked: new Date(), count: all.length }),
      },
    })
    await enqueue(tx, 'yt-thumbs', id)
    // Archived videos missing from a full listing may have left YouTube.
    if (full) {
      const done = await tx.youtubeCopy.findMany({
        where: { source: id, state: 'done', video: { notIn: all.map((e) => e.id) } },
      })
      for (const c of done) await enqueue(tx, 'yt-recheck', c.video)
    }
  })
  await applyRetention(id)
}

/** Fills in a video that was added by its link: title, channel, length and a small thumbnail. */
export async function resolveVideo(d: Deps, id: string, signal?: AbortSignal) {
  const dir = scratch('resolve-' + id)
  try {
    const info = await runJson(d.run, dir, (c) => probeArgs(c, id, 'compatible', 360), signal)
    const meta = parseVideo(info)
    if (!meta) throw new YtError('unavailable', 'This video isn’t available.')
    await saveVideo(meta)
    if (meta.channel) await refreshLater(meta.channel)
    const v = await db.youtubeVideo.findUniqueOrThrow({ where: { id } })
    if (!v.thumbSmall && !v.thumb) {
      const image = await fetchImage(d, thumbnailUrl(id))
      if (image) {
        const asset = await putAsset(image.data, image.type)
        await write((tx) => tx.youtubeVideo.update({ where: { id }, data: { thumbSmall: asset } }))
      }
    }
  } catch (e) {
    // A video that can't be fetched shows why when its download runs.
    if (e instanceof YtError && PERMANENT.has(e.reason)) return markGone(id, e.reason, e.message)
    throw e
  } finally {
    await fs()
      .rm(dir)
      .catch(() => {})
  }
}
/** Records a probe's details on the video row. */
export async function saveVideo(meta: NonNullable<ReturnType<typeof parseVideo>>) {
  await write(async (tx) => {
    const v = await tx.youtubeVideo.findUnique({ where: { id: meta.id } })
    const data = {
      title: meta.title,
      description: meta.description,
      channel: meta.channel ?? v?.channel ?? null,
      channelName: meta.channelName || v?.channelName || '',
      published: meta.published ?? v?.published ?? null,
      approximate: meta.approximate,
      duration: meta.duration ?? v?.duration ?? null,
      // A watch page doesn't say it's a Short; the listing that found it does.
      kind: v?.kind === 'short' ? 'short' : meta.kind,
      liveStatus: meta.liveStatus,
      views: meta.views,
      likes: meta.likes,
      tags: meta.tags,
      chapters: meta.chapters.length ? meta.chapters : undefined,
      availability: meta.availability,
      goneSince: null,
      checked: new Date(),
    }
    await tx.youtubeVideo.upsert({
      where: { id: meta.id },
      create: { id: meta.id, ...data },
      update: data,
    })
    if (meta.channel && !(await tx.youtubeChannel.findUnique({ where: { id: meta.channel } })))
      await tx.youtubeChannel.create({
        data: { id: meta.channel, title: meta.channelName, handle: meta.handle },
      })
  })
}
/** Queues a channel refresh when its images are missing or it hasn't been refreshed for a week. */
export async function refreshLater(channel: string) {
  const c = await db.youtubeChannel.findUnique({ where: { id: channel } })
  if (c?.avatar && c.refreshed.getTime() > Date.now() - FULL_CHECK_DAYS * day) return
  await write((tx) => enqueue(tx, 'yt-channel', channel))
}
/** Refreshes a channel's name, description and images from the top of its Videos tab. */
export async function refreshChannel(d: Deps, channel: string, signal?: AbortSignal) {
  const dir = scratch('channel-' + channel)
  try {
    const json = await runJson(
      d.run,
      dir,
      (c) => listArgs(c, tabUrl(channelIdUrl(channel), 'videos'), 1),
      signal,
    )
    const parsed = parseListing(json, 'videos')
    if (parsed?.meta.kind === 'channel' && parsed.meta.id === channel)
      await saveChannel(d, parsed.meta, true)
  } catch (e) {
    if (!(e instanceof YtError && PERMANENT.has(e.reason))) throw e
  } finally {
    await fs()
      .rm(dir)
      .catch(() => {})
  }
}
async function markGone(id: string, reason: string, message: string) {
  // A removal because the uploader's account was terminated is told apart, since it's what people ask.
  const availability =
    reason === 'private'
      ? 'private'
      : reason !== 'removed'
        ? 'unavailable'
        : /terminated/i.test(message)
          ? 'terminated'
          : 'removed'
  await write(async (tx) => {
    const v = await tx.youtubeVideo.findUnique({ where: { id } })
    if (v)
      await tx.youtubeVideo.update({
        where: { id },
        data: { availability, goneSince: v.goneSince ?? new Date(), checked: new Date() },
      })
  })
}
/** Asks YouTube about one archived video that a full listing no longer shows. */
export async function recheck(d: Deps, id: string, signal?: AbortSignal) {
  const dir = scratch('recheck-' + id)
  try {
    const info = await runJson(d.run, dir, (c) => probeArgs(c, id, 'compatible', 360), signal)
    const meta = parseVideo(info)
    await write((tx) =>
      tx.youtubeVideo.updateMany({
        where: { id },
        data: { availability: meta?.availability ?? 'public', goneSince: null, checked: new Date() },
      }),
    )
  } catch (e) {
    if (e instanceof YtError && ['private', 'removed', 'unavailable'].includes(e.reason))
      return markGone(id, e.reason, e.message)
    throw e
  } finally {
    await fs()
      .rm(dir)
      .catch(() => {})
  }
}

/**
 * Retention: moves archived videos of a source to Drive trash once they fall outside "keep the
 * latest N", "keep N days" or "remove N days after watching". Trash keeps them recoverable for the
 * instance's retention period, and they're never downloaded again.
 */
export async function applyRetention(id: string) {
  const s = await db.youtubeSource.findUnique({ where: { id } })
  if (!s || (s.keepLatest == null && s.keepDays == null && s.watchedDays == null)) return 0
  const copies = await db.youtubeCopy.findMany({ where: { source: id, state: 'done' } })
  if (!copies.length) return 0
  const videos = new Map(
    (await db.youtubeVideo.findMany({ where: { id: { in: copies.map((c) => c.video) } } })).map((v) => [
      v.id,
      v,
    ]),
  )
  const published = (video: string) => videos.get(video)?.published?.getTime() ?? 0
  const remove = new Set<string>()
  if (s.keepLatest != null)
    for (const c of [...copies]
      .sort((a, b) => published(b.video) - published(a.video))
      .slice(s.keepLatest))
      remove.add(c.id)
  if (s.keepDays != null)
    for (const c of copies)
      if (published(c.video) && published(c.video) < Date.now() - s.keepDays * day) remove.add(c.id)
  if (s.watchedDays != null) {
    const watched = new Map(
      (
        await db.youtubeProgress.findMany({
          where: { user: s.owner, watched: true, video: { in: copies.map((c) => c.video) } },
        })
      ).map((p) => [p.video, p.updated.getTime()]),
    )
    for (const c of copies) {
      const at = watched.get(c.video)
      if (at !== undefined && at <= Date.now() - s.watchedDays * day) remove.add(c.id)
    }
  }
  if (!remove.size) return 0
  const owner = (await db.user.findUnique({ where: { id: s.owner } })) as User | null
  if (!owner) return 0
  for (const c of copies.filter((x) => remove.has(x.id))) {
    if (c.item) await command(owner, { op: 'trash', id: c.item }).catch(() => {})
    await write((tx) =>
      tx.youtubeCopy.update({
        where: { id: c.id },
        data: { state: 'deleted', item: null, mount: null },
      }),
    )
  }
  return remove.size
}
