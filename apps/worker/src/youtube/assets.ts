// Thumbnails, channel images, subtitles, info.json, comments and SponsorBlock segments. Each is
// stored once per YouTube video (or channel) and shared by everyone who archived it.
//
// Images are only fetched from YouTube's image hosts: video thumbnails from fixed i.ytimg.com
// addresses built from validated ids, channel images from yt3 addresses found in yt-dlp's metadata.
// Redirects are refused, and responses must be images of at most 5 MB.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { YoutubeChannel } from '@prisma/client'
import { db, write } from '../../../../packages/database/src/client'
import { fs } from '../../../../packages/storage/src/fs'
import { putAsset, removeAsset, type AssetType } from '../../../../packages/storage/src/youtubeAssets'
import type { SavedComment, SponsorSegment } from '../../../../packages/contracts/src/videos'
import type { ListingMeta } from '../../../../packages/youtube/src/info'
import { subtitleNames } from '../../../../packages/youtube/src/info'
import { thumbnailUrl } from '../../../../packages/youtube/src/urls'
import { cleanCues, serializeVtt } from '../../../../packages/youtube/src/vtt'
import type { Deps } from './deps'

const IMAGE_MAX = 5 * 1024 * 1024
const IMAGE_TYPES: Record<string, AssetType> = {
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'image/png': 'png',
}
const IMAGE_HOSTS =
  /^https:\/\/(i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\/|yt3\.ggpht\.com\/|yt3\.googleusercontent\.com\/)/

/** An image from YouTube's image hosts, or null when it can't be fetched or isn't an image. */
export async function fetchImage(d: Deps, url: string) {
  if (!IMAGE_HOSTS.test(url)) return null
  try {
    const r = await d.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
    const type = IMAGE_TYPES[(r.headers.get('content-type') ?? '').split(';')[0].trim()]
    if (!r.ok || !type || !r.body) return null
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length
      if (size > IMAGE_MAX) return null
      chunks.push(Buffer.from(chunk))
    }
    return size ? { data: Buffer.concat(chunks), type } : null
  } catch {
    return null
  }
}

/**
 * Fetches small thumbnails for listed videos that have none, a batch at a time with a short pause
 * between requests. Returns true when more are left.
 */
export async function fetchThumbs(d: Deps, source: string, batch = 50) {
  const copies = await db.youtubeCopy.findMany({ where: source === 'all' ? {} : { source } })
  const ids = [...new Set(copies.map((c) => c.video))]
  const missing = (await db.youtubeVideo.findMany({ where: { id: { in: ids }, thumbSmall: null } }))
    .filter((v) => !v.thumb)
    .map((v) => v.id)
  for (const id of missing.slice(0, batch)) {
    const image = await fetchImage(d, thumbnailUrl(id))
    if (image) {
      const asset = await putAsset(image.data, image.type)
      const r = await write((tx) =>
        tx.youtubeVideo.updateMany({ where: { id, thumbSmall: null }, data: { thumbSmall: asset } }),
      )
      if (!r.count) await removeAsset(asset)
    } else
      // Remember the failure so the batch moves on; the empty string is never served.
      await write((tx) =>
        tx.youtubeVideo.updateMany({ where: { id, thumbSmall: null }, data: { thumbSmall: '' } }),
      )
    await d.sleep(250)
  }
  return missing.length > batch
}

/** Saves a channel's metadata, and its avatar and banner when they're new or `refresh` is set. */
export async function saveChannel(
  d: Deps,
  meta: Pick<
    ListingMeta,
    'id' | 'title' | 'handle' | 'description' | 'subscribers' | 'avatar' | 'banner'
  >,
  refresh: boolean,
) {
  const existing = await db.youtubeChannel.findUnique({ where: { id: meta.id } })
  const data = {
    title: meta.title || existing?.title || '',
    handle: meta.handle ?? existing?.handle ?? null,
    description: meta.description || existing?.description || '',
    subscribers: meta.subscribers ?? existing?.subscribers ?? null,
    refreshed: new Date(),
  }
  await write((tx) =>
    tx.youtubeChannel.upsert({ where: { id: meta.id }, create: { id: meta.id, ...data }, update: data }),
  )
  for (const field of ['avatar', 'banner'] as const) {
    const url = meta[field]
    if (!url || (existing?.[field] && !refresh)) continue
    const image = await fetchImage(d, url)
    if (!image) continue
    const asset = await putAsset(image.data, image.type)
    const old = existing?.[field]
    await write((tx) => tx.youtubeChannel.update({ where: { id: meta.id }, data: { [field]: asset } }))
    if (old) await removeAsset(old).catch(() => {})
  }
  return db.youtubeChannel.findUniqueOrThrow({ where: { id: meta.id } }) as Promise<YoutubeChannel>
}

const SPONSOR_CATEGORIES = [
  'sponsor',
  'selfpromo',
  'interaction',
  'intro',
  'outro',
  'preview',
  'music_offtopic',
  'filler',
]
/**
 * SponsorBlock segments of a video, looked up by the first characters of the id's SHA-256 so the
 * service doesn't learn which video was asked for. Null when the service couldn't be reached.
 */
export async function sponsorSegments(d: Deps, id: string): Promise<SponsorSegment[] | null> {
  const prefix = createHash('sha256').update(id).digest('hex').slice(0, 4)
  const url =
    'https://sponsor.ajay.app/api/skipSegments/' +
    prefix +
    '?categories=' +
    encodeURIComponent(JSON.stringify(SPONSOR_CATEGORIES))
  try {
    const r = await d.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) })
    if (r.status === 404) return []
    if (!r.ok) return null
    const body = (await r.json()) as unknown
    const entry = (Array.isArray(body) ? body : []).find(
      (e): e is { segments: unknown } =>
        !!e && typeof e === 'object' && (e as { videoID?: unknown }).videoID === id,
    )
    const out: SponsorSegment[] = []
    for (const s of Array.isArray(entry?.segments) ? entry.segments : []) {
      const seg = (s as { segment?: unknown }).segment
      const category = (s as { category?: unknown }).category
      if (!Array.isArray(seg) || typeof category !== 'string' || !SPONSOR_CATEGORIES.includes(category))
        continue
      const [start, end] = seg.map(Number)
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start)
        out.push({ start, end, category })
    }
    return out.sort((a, b) => a.start - b.start).slice(0, 200)
  } catch {
    return null
  }
}

/** Top comments from an info.json written with --write-comments, without replies or ids. */
export function commentsOf(info: Record<string, unknown>): SavedComment[] {
  const list = Array.isArray(info.comments) ? info.comments : []
  const out: SavedComment[] = []
  for (const raw of list) {
    const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (c.parent !== undefined && c.parent !== 'root') continue
    const text = typeof c.text === 'string' ? c.text.slice(0, 5000) : ''
    if (!text) continue
    const n = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null
    const t = n(c.timestamp)
    out.push({
      author: typeof c.author === 'string' ? c.author.slice(0, 200) : '',
      text,
      likes: n(c.like_count),
      time: t === null ? null : new Date(t * 1000).toISOString(),
      replies: null,
    })
    if (out.length >= 100) break
  }
  return out
}

const exists = (p: string) =>
  fs()
    .lstat(p)
    .then(
      (s) => s.kind === 'file',
      () => false,
    )
/**
 * Stores what a download wrote beside the media file: the thumbnail, the gzipped info.json, each
 * subtitle track (original and cleaned) and, when asked, the top comments. Anything the video
 * already has is kept, so assets are written once per video.
 */
export async function saveDownloadAssets(
  dir: string,
  id: string,
  info: Record<string, unknown>,
  o: { comments: boolean },
) {
  const v = await db.youtubeVideo.findUniqueOrThrow({ where: { id }, include: { subtitles: true } })
  const data: Record<string, string> = {}
  const thumb = join(dir, id + '.jpg')
  if (!v.thumb && (await exists(thumb)) && (await fs().lstat(thumb)).size <= IMAGE_MAX)
    data.thumb = await putAsset(await fs().readFile(thumb), 'jpeg')
  const infoFile = join(dir, id + '.info.json')
  if (!v.info && (await exists(infoFile)))
    data.info = await putAsset(gzipSync(await fs().readFile(infoFile)), 'gzip')
  if (o.comments && !v.comments) {
    const comments = commentsOf(info)
    if (comments.length) data.comments = await putAsset(Buffer.from(JSON.stringify(comments)), 'json')
  }
  if (Object.keys(data).length) await write((tx) => tx.youtubeVideo.update({ where: { id }, data }))
  // Subtitles: "<id>.<lang>.vtt". A language with written subtitles is written; otherwise automatic.
  const names = subtitleNames(info)
  const prefix = id + '.'
  for (const e of await fs().readdir(dir)) {
    if (e.kind !== 'file' || !e.name.startsWith(prefix) || !e.name.endsWith('.vtt')) continue
    const lang = e.name.slice(prefix.length, -'.vtt'.length)
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(lang) || lang === 'live_chat') continue
    const auto = !names.has(lang) && names.has(lang + ':auto')
    if (v.subtitles.some((t) => t.lang === lang && t.auto === auto)) continue
    const raw = await fs().readFile(join(dir, e.name))
    if (raw.length > 20 * 1024 * 1024) continue
    const key = await putAsset(raw, 'vtt')
    const clean = await putAsset(Buffer.from(serializeVtt(cleanCues(raw.toString('utf8')))), 'vtt')
    await write((tx) =>
      tx.youtubeSubtitle.create({
        data: {
          video: id,
          lang,
          auto,
          name: names.get(auto ? lang + ':auto' : lang) ?? lang,
          key,
          clean,
        },
      }),
    )
  }
}
