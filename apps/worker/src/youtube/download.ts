// Downloading one queued copy. Steps: re-check that it should still run, probe the video, check
// limits and free space, download into BLOB_ROOT/.youtube/work/<copy>, verify the file with ffprobe,
// store the assets, import the file into the destination folder as a Drive file (exactly like an
// upload, with the owner as the actor) and mark the copy archived.
//
// The copy's lease is renewed every 30 seconds while this runs. A renewal that finds the copy
// cancelled, or the owner, an administrator or a backoff pausing downloads, stops yt-dlp; partial
// files stay in the work directory so the next attempt resumes.
import { join } from 'node:path'
import type { User, YoutubeCopy } from '@prisma/client'
import { db, write } from '../../../../packages/database/src/client'
import { quota } from '../../../../packages/domain/src/access'
import { settingsOf } from '../../../../packages/domain/src/youtube'
import { fs } from '../../../../packages/storage/src/fs'
import { importFile } from '../../../../packages/storage/src/imports'
import { connect } from '../../../../packages/storage/src/mounted'
import { root } from '../../../../packages/storage/src/local'
import { workDir } from '../../../../packages/storage/src/youtubeAssets'
import {
  downloadArgs,
  extensionOf,
  parseProgress,
  phaseOf,
  probeArgs,
  type Phase,
} from '../../../../packages/youtube/src/args'
import { BACKOFF, messages, PERMANENT, redact } from '../../../../packages/youtube/src/errors'
import { formatsOf, parseVideo } from '../../../../packages/youtube/src/info'
import { estimateBytes, fileName, type Preset } from '../../../../packages/youtube/src/rules'
import { toolEnv } from '../../../../packages/youtube/src/run'
import { saveDownloadAssets, sponsorSegments } from './assets'
import type { Deps } from './deps'
import { destination } from './folders'
import { refreshLater, saveVideo } from './sources'
import { indexVideo } from './text'
import { config, failure, runJson, runYtdlp, YtError } from './tools'

export const LEASE = 90000
export const RENEW = 30000
const GB = 1024 ** 3
const ATTEMPTS = 6
/** Backoff after YouTube limits this server: 1 h, then 3 h, 12 h and 24 h. */
export const BACKOFF_HOURS = [1, 3, 12, 24]

/** Why a running download stopped early. */
export type Stop = 'canceled' | 'paused' | 'shutdown'

/** True when nothing pauses this owner's downloads right now. */
export async function mayRun(owner: string) {
  const [instance, c, settings] = await Promise.all([
    db.instance.findFirst(),
    config(),
    settingsOf(db, owner),
  ])
  if (instance && !instance.youtube) return false
  if (c.paused || (c.pausedUntil && c.pausedUntil > new Date())) return false
  return !settings.paused
}
/** Pauses all YouTube work after a bot check or rate limit, for longer each time it happens again. */
export async function backOff(reason: string) {
  await write(async (tx) => {
    const c = await tx.youtubeConfig.findUnique({ where: { id: 1 } })
    const level = Math.min(c?.backoffLevel ?? 0, BACKOFF_HOURS.length - 1)
    const data = {
      pausedUntil: new Date(Date.now() + BACKOFF_HOURS[level] * 3600000),
      pauseReason: reason,
      backoffLevel: level + 1,
    }
    await tx.youtubeConfig.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data })
  })
}
/** A ffprobe report on a finished file. */
export type FileInfo = {
  duration: number | null
  width: number | null
  height: number | null
  vcodec: string | null
  acodec: string | null
}
export async function probeFile(d: Deps, path: string, dir: string): Promise<FileInfo> {
  const r = await d.run(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
    {
      cwd: dir,
      env: toolEnv(dir),
      timeoutMs: 120000,
    },
  )
  if (r.code !== 0) throw new YtError('unknown', 'The downloaded file couldn’t be read.')
  const out = JSON.parse(r.stdout || '{}') as {
    format?: { duration?: string }
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number }[]
  }
  const streams = out.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video' && s.width)
  const audio = streams.find((s) => s.codec_type === 'audio')
  const duration = Number(out.format?.duration)
  return {
    duration: Number.isFinite(duration) ? duration : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    vcodec: video?.codec_name ?? null,
    acodec: audio?.codec_name ?? null,
  }
}

type Leased = YoutubeCopy & { lease: string }
/**
 * Runs one leased copy to the end. Errors are recorded on the copy, so this only throws when the
 * database itself fails.
 */
export async function downloadCopy(d: Deps, copy: Leased, signal: AbortSignal) {
  const where = { id: copy.id, lease: copy.lease }
  const stop = new AbortController()
  const abort = () => stop.abort(signal.reason)
  signal.addEventListener('abort', abort)
  const renew = setInterval(() => {
    void (async () => {
      const r = await db.youtubeCopy.updateMany({
        where: { ...where, state: 'downloading' },
        data: { due: new Date(Date.now() + LEASE) },
      })
      if (!r.count) stop.abort('canceled' satisfies Stop)
      else if (!(await mayRun(copy.owner))) stop.abort('paused' satisfies Stop)
    })().catch(() => {})
  }, RENEW)
  try {
    await run(d, copy, stop.signal)
  } catch (e) {
    const why = stop.signal.aborted ? (stop.signal.reason as Stop) : null
    if (why === 'canceled') return
    if (why) {
      // Paused or shutting down: back to the queue, keeping the partial download.
      await db.youtubeCopy.updateMany({
        where,
        data: { state: 'queued', lease: null, due: new Date(), phase: null, speed: null, eta: null },
      })
      return
    }
    await failed(copy, e)
  } finally {
    clearInterval(renew)
    signal.removeEventListener('abort', abort)
  }
}
/** Records a failure: back off, retry later, or give up with a reason people can act on. */
async function failed(copy: Leased, e: unknown) {
  const where = { id: copy.id, lease: copy.lease }
  const err =
    e instanceof YtError
      ? e
      : new YtError('unknown', redact(String((e as Error)?.message ?? e)).slice(0, 300))
  const clear = { lease: null, phase: null, progress: null, speed: null, eta: null }
  if (BACKOFF.has(err.reason)) {
    await backOff(err.reason)
    // Not the video's fault, so it doesn't count as an attempt.
    await db.youtubeCopy.updateMany({ where, data: { ...clear, state: 'queued', due: new Date() } })
    return
  }
  if (err.reason === 'upcoming') {
    await db.youtubeCopy.updateMany({
      where,
      data: { ...clear, state: 'queued', due: new Date(Date.now() + 3600000) },
    })
    return
  }
  const attempts = copy.attempts + 1
  const final = PERMANENT.has(err.reason) || attempts >= ATTEMPTS
  await db.youtubeCopy.updateMany({
    where,
    data: {
      ...clear,
      attempts,
      error: err.message || messages[err.reason],
      reason: err.reason,
      ...(final
        ? { state: 'failed', finished: new Date() }
        : { state: 'queued', due: new Date(Date.now() + 60000 * 2 ** attempts) }),
    },
  })
}

async function run(d: Deps, copy: Leased, signal: AbortSignal) {
  const where = { id: copy.id, lease: copy.lease }
  const owner = (await db.user.findUnique({ where: { id: copy.owner } })) as User | null
  const video = await db.youtubeVideo.findUnique({ where: { id: copy.video } })
  if (!owner || !video) {
    await db.youtubeCopy.updateMany({ where, data: { state: 'listed', lease: null } })
    return
  }
  const source = copy.source ? await db.youtubeSource.findUnique({ where: { id: copy.source } }) : null
  if (source?.paused) {
    await db.youtubeCopy.updateMany({
      where,
      data: { state: 'queued', lease: null, due: new Date(Date.now() + 3600000) },
    })
    return
  }
  const settings = await settingsOf(db, owner.id)
  const c = await config()
  const folder = await destination(owner, copy, source, video)
  const dir = workDir(copy.id)
  const preset = copy.preset as Preset
  // Probe: metadata, live status and what the download would choose.
  await phase(where, 'probing')
  const info = (await runJson(
    d.run,
    dir,
    (x) => probeArgs(x, copy.video, preset, copy.height),
    signal,
  )) as Record<string, unknown>
  const meta = parseVideo(info)
  if (!meta) throw new YtError('unavailable', messages.unavailable)
  await saveVideo(meta)
  if (meta.channel) await refreshLater(meta.channel)
  if (meta.liveStatus === 'is_live' || meta.liveStatus === 'is_upcoming')
    throw new YtError('upcoming', messages.upcoming)
  if (meta.duration && meta.duration > c.maxSeconds) throw new YtError('tooLong', messages.tooLong)
  const formats = formatsOf(info)
  const estimate = formats.bytes ?? estimateBytes(meta.duration, preset, copy.height)
  if (estimate > Number(c.maxBytes)) throw new YtError('tooLarge', messages.tooLarge)
  // Space: the work directory holds the parts and the merged file; the destination needs the file.
  const blob = await fs().statfs(root())
  if (blob.free < 2 * estimate + GB) throw new YtError('noSpace', messages.noSpace)
  if (folder.mount) {
    const m = await db.mount.findUniqueOrThrow({ where: { id: folder.mount } })
    if ((await fs().statfs(await connect(m))).free < estimate + GB)
      throw new YtError('noSpace', messages.noSpace)
  } else if (!(await db.$transaction((tx) => quota(tx, folder.owner, BigInt(estimate)))).allowed)
    throw new YtError('noSpace', 'This video would go over the storage quota.')
  // Download, writing progress at most every 2 seconds and never to the change feed.
  let current: Phase = 'video',
    last = 0
  const r = await runYtdlp(
    d.run,
    dir,
    (x) =>
      downloadArgs(x, {
        id: copy.video,
        dir,
        preset,
        height: copy.height,
        languages: source?.subLangs.length ? source.subLangs : settings.subLangs,
        autoSubs: source?.autoSubs ?? settings.autoSubs,
        comments: !!source?.comments,
        maxBytes: Number(c.maxBytes),
      }),
    {
      signal,
      onLine(line) {
        const next = phaseOf(line, formats.audio)
        if (next) current = next
        const p = parseProgress(line)
        if (!p && !next) return
        const f = p?.fraction ?? (current === 'merging' || current === 'finishing' ? 1 : null)
        const share = preset === 'audio' ? 1 : formats.videoShare
        const progress =
          f === null
            ? null
            : current === 'audio' && preset !== 'audio'
              ? share + f * (1 - share)
              : current === 'video'
                ? f * share
                : 1
        if (Date.now() - last < 2000 && !next) return
        last = Date.now()
        void db.youtubeCopy
          .updateMany({
            where,
            data: {
              phase: current,
              progress,
              speed: p?.speed ?? null,
              eta: p?.eta == null ? null : Math.round(p.eta),
            },
          })
          .catch(() => {})
      },
    },
  )
  if (r.killed === 'aborted') throw new Error('stopped')
  if (r.code !== 0 || r.killed) throw failure(r)
  const ext = extensionOf(preset)
  const file = join(dir, copy.video + '.' + ext)
  const st = await fs()
    .lstat(file)
    .catch(() => null)
  if (!st || st.kind !== 'file' || !st.size)
    throw new YtError('unknown', 'yt-dlp finished without a file.')
  // Verify the file plays: the right streams and about the right length.
  await phase(where, 'finishing')
  const probe = await probeFile(d, file, dir)
  if (!probe.acodec || (preset !== 'audio' && !probe.vcodec))
    throw new YtError('unknown', 'The downloaded file is missing its video or sound.')
  if (
    meta.duration &&
    probe.duration !== null &&
    Math.abs(probe.duration - meta.duration) > Math.max(2, meta.duration * 0.01)
  )
    throw new YtError('transient', 'The download was cut short.')
  // Assets, then SponsorBlock when the source or the person's player uses it.
  await saveDownloadAssets(dir, copy.video, info, { comments: !!source?.comments })
  const v = await db.youtubeVideo.findUniqueOrThrow({ where: { id: copy.video } })
  if (v.sponsor === null && (source?.sponsor || settings.sponsor !== 'off')) {
    const segments = await sponsorSegments(d, copy.video)
    if (segments)
      await write((tx) =>
        tx.youtubeVideo.update({ where: { id: copy.video }, data: { sponsor: segments } }),
      )
  }
  // Import into Drive; after this point the file exists, so the copy is archived even if cancelled.
  await phase(where, 'saving')
  const item = await importFile(owner.id, {
    parent: folder.id,
    name: fileName(meta.published, meta.title, ext),
    path: file,
  })
  const x = await db.item.findUniqueOrThrow({ where: { id: item } })
  await write(async (tx) => {
    await tx.youtubeCopy.update({
      where: { id: copy.id },
      data: {
        state: 'done',
        item,
        mount: x.mount,
        folder: folder.id,
        bytes: BigInt(st.size),
        width: probe.width,
        heightPx: probe.height,
        vcodec: probe.vcodec,
        acodec: probe.acodec,
        finished: new Date(),
        lease: null,
        phase: null,
        progress: null,
        speed: null,
        eta: null,
        error: null,
        reason: null,
      },
    })
    // A download that works ends the backoff ladder.
    await tx.youtubeConfig.updateMany({
      where: { id: 1, backoffLevel: { gt: 0 } },
      data: { backoffLevel: 0 },
    })
  })
  await indexVideo(item)
  await fs()
    .rm(dir)
    .catch(() => {})
}
async function phase(where: { id: string; lease: string }, p: Phase) {
  await db.youtubeCopy.updateMany({ where, data: { phase: p, progress: null, speed: null, eta: null } })
}
