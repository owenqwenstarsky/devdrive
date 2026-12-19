// yt-dlp for the worker: which binary to run, how to run it, and keeping it current.
//
// The image ships a pinned, checksum-verified yt-dlp at /opt/yt-dlp/yt-dlp (YT_DLP_VERSION). Once a
// day the worker checks yt-dlp's latest stable release, verifies SHA2-256SUMS against its signature
// with gpgv and the signing key pinned in this repository (docker/yt-dlp-signing-key.asc), checks the
// binary's checksum, smoke-tests it and switches to it. Updates live in the tools volume
// (TOOLS_ROOT/yt-dlp/<version>/yt-dlp) with the previous version kept; whichever of the update and
// the image's binary is newer runs, so a newer image wins over an older update.
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { YoutubeConfig } from '@prisma/client'
import { db, write } from '../../../../packages/database/src/client'
import { CONFIG_DEFAULTS } from '../../../../packages/domain/src/youtube'
import { fs } from '../../../../packages/storage/src/fs'
import type { Common } from '../../../../packages/youtube/src/args'
import {
  classify,
  messages,
  redact,
  summarize,
  type Reason,
} from '../../../../packages/youtube/src/errors'
import {
  toolEnv,
  type RunOptions,
  type RunResult,
  type Runner,
} from '../../../../packages/youtube/src/run'

export const toolsRoot = () => process.env.TOOLS_ROOT || '/data/tools'
const imageBinary = () => process.env.YT_DLP_PATH || '/opt/yt-dlp/yt-dlp'
const imageVersion = () => process.env.YT_DLP_VERSION || null
const keyFile = () => process.env.YT_DLP_KEY || '/opt/yt-dlp/signing-key.asc'
const VERSION = /^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/
/** A yt-dlp run that printed nothing for this long is stuck. */
export const STALL = 10 * 60000

export async function config(): Promise<YoutubeConfig> {
  return (await db.youtubeConfig.findUnique({ where: { id: 1 } })) ?? CONFIG_DEFAULTS
}
const exists = (p: string) =>
  fs()
    .lstat(p)
    .then(
      () => true,
      () => false,
    )

/** True when version `a` is newer than `b`. yt-dlp versions are dates with an optional build. */
export function newer(a: string | null, b: string | null) {
  if (!a) return false
  if (!b) return true
  const pa = a.split('.').map(Number),
    pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d > 0
  }
  return false
}
type State = { version: string; previous: string | null }
const toolDir = () => join(toolsRoot(), 'yt-dlp')
const statePath = () => join(toolDir(), 'current.json')
const binaryOf = (version: string) => join(toolDir(), version, 'yt-dlp')
async function readState(): Promise<State | null> {
  try {
    const s = JSON.parse((await fs().readFile(statePath())).toString()) as State
    return typeof s.version === 'string' && VERSION.test(s.version) ? s : null
  } catch {
    return null
  }
}
/** The yt-dlp to run: the newer of the tools volume's update and the image's own binary. */
export async function ytdlp(): Promise<{ path: string; version: string | null }> {
  const s = await readState()
  if (s && newer(s.version, imageVersion()) && (await exists(binaryOf(s.version))))
    return { path: binaryOf(s.version), version: s.version }
  return { path: imageBinary(), version: imageVersion() }
}

/** A yt-dlp failure with its class, and a message that is safe to store and show. */
export class YtError extends Error {
  constructor(
    readonly reason: Reason,
    message: string,
  ) {
    super(message)
  }
}
export function failure(r: RunResult) {
  if (r.killed === 'stalled' || r.killed === 'timeout')
    return new YtError('transient', 'yt-dlp stopped making progress.')
  const reason = classify(r.stderr)
  return new YtError(reason, summarize(r.stderr) || messages[reason])
}

/**
 * Runs yt-dlp in `dir`, its home and working directory. When the administrator uploaded cookies, the
 * run gets its own copy, readable only by the worker, because yt-dlp rewrites the file; the copy is
 * removed afterwards.
 */
export async function runYtdlp(
  run: Runner,
  dir: string,
  build: (c: Common) => string[],
  o: RunOptions = {},
): Promise<RunResult> {
  await fs().mkdir(dir, true)
  const c = await config()
  const cookies = c.cookies ? join(dir, 'cookies.txt') : null
  if (cookies) {
    await fs().writeFile(cookies, c.cookies!)
    await fs().chmod(cookies, 0o600)
  }
  try {
    const bin = await ytdlp()
    const args = build({
      node: process.execPath,
      cacheDir: join(toolsRoot(), 'cache'),
      requestPause: c.requestPause,
      rateLimit: c.rateLimit,
      cookies,
    })
    return await run(bin.path, args, { cwd: dir, env: toolEnv(dir), stallMs: STALL, ...o })
  } finally {
    if (cookies)
      await fs()
        .unlink(cookies)
        .catch(() => {})
  }
}
/** Runs yt-dlp for JSON (a listing or a probe) and parses it. Failures throw a YtError. */
export async function runJson(
  run: Runner,
  dir: string,
  build: (c: Common) => string[],
  signal?: AbortSignal,
): Promise<unknown> {
  const r = await runYtdlp(run, dir, build, { signal })
  if (r.code !== 0 || r.killed) throw failure(r)
  if (r.truncated) throw new YtError('unknown', 'The listing was too large.')
  try {
    return JSON.parse(r.stdout)
  } catch {
    throw new YtError('unknown', 'yt-dlp returned no metadata.')
  }
}

// Updates -----------------------------------------------------------------------------------------

const API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest'
const DOWNLOAD = 'https://github.com/yt-dlp/yt-dlp/releases/download/'
/** The standalone Linux build for this processor. They bundle Python and the YouTube scripts. */
export const assetFor = (arch: string = process.arch) =>
  arch === 'x64' ? 'yt-dlp_linux' : arch === 'arm64' ? 'yt-dlp_linux_aarch64' : null
/** The binary key packets of an ASCII-armored public key, which gpgv reads as a keyring. */
export function dearmor(text: string) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => l.startsWith('-----BEGIN PGP PUBLIC KEY BLOCK-----'))
  const end = lines.findIndex((l) => l.startsWith('-----END PGP PUBLIC KEY BLOCK-----'))
  if (start < 0 || end < start) throw Error('The signing key is missing')
  const body = lines.slice(start + 1, end)
  // Armor headers end at the first blank line; the checksum line starts with "=".
  const blank = body.findIndex((l) => !l.trim())
  const data = body.slice(blank + 1).filter((l) => l.trim() && !l.startsWith('='))
  const out = Buffer.from(data.join(''), 'base64')
  if (!out.length) throw Error('The signing key is missing')
  return out
}
async function fetchBytes(f: typeof fetch, url: string, max: number, timeout: number) {
  const r = await f(url, {
    headers: { 'user-agent': 'DevDrive', accept: url === API ? 'application/vnd.github+json' : '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout),
  })
  if (!r.ok || !r.body) throw Error('GitHub answered ' + r.status)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > max) throw Error('The download is larger than expected')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}
export type UpdateDeps = { fetch: typeof fetch; run: Runner }
async function record(data: Partial<YoutubeConfig>) {
  await write((tx) =>
    tx.youtubeConfig.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data }),
  )
}
/** False when the operator turned tool updates off (YOUTUBE_TOOL_UPDATES=0, off, false or no). */
export const updatesAllowed = (value = process.env.YOUTUBE_TOOL_UPDATES) =>
  !['0', 'off', 'false', 'no'].includes((value ?? '').trim().toLowerCase())
/** The version in `ffmpeg -version`'s first line, such as "5.1.6-0+deb12u1". */
export const ffmpegVersionOf = (stdout: string) =>
  /^ffmpeg version (\S+)/.exec(stdout.trim())?.[1] ?? null
/** ffmpeg's version (null when it doesn't run) and the JavaScript runtime yt-dlp is given. */
export async function environment(d: Pick<UpdateDeps, 'run'>) {
  const r = await d
    .run('ffmpeg', ['-version'], { cwd: tmpdir(), env: toolEnv(tmpdir()), timeoutMs: 30000 })
    .catch(() => null)
  return {
    ffmpegVersion: r && r.code === 0 ? ffmpegVersionOf(r.stdout) : null,
    runtime: 'node ' + process.version,
  }
}
/**
 * Checks for a new yt-dlp release and installs it once its signature and checksum check out.
 * Records the running version and any error on YoutubeConfig, with the ffmpeg and runtime versions.
 * `force` runs it even when the administrator turned automatic updates off; YOUTUBE_TOOL_UPDATES=0
 * (or off) turns updates off entirely.
 */
export async function updateTools(d: UpdateDeps, force = false) {
  await record(await environment(d))
  const c = await config()
  const current = await ytdlp()
  const checked = new Date()
  if (!updatesAllowed() || (!c.autoUpdate && !force))
    return record({ toolVersion: current.version, toolChecked: checked, toolError: null })
  const work = join(toolDir(), '.download')
  try {
    const asset = assetFor()
    if (!asset) throw Error('yt-dlp has no build for this processor')
    const release = JSON.parse((await fetchBytes(d.fetch, API, 1 << 20, 30000)).toString()) as {
      tag_name?: unknown
    }
    const tag = String(release.tag_name ?? '')
    if (!VERSION.test(tag)) throw Error('The latest release has an unexpected name')
    if (!newer(tag, current.version))
      return record({ toolVersion: current.version, toolChecked: checked, toolError: null })
    await fs().mkdir(toolDir(), true)
    await fs().rm(work)
    await fs().mkdir(work, true)
    const sums = await fetchBytes(d.fetch, DOWNLOAD + tag + '/SHA2-256SUMS', 1 << 16, 60000)
    const sig = await fetchBytes(d.fetch, DOWNLOAD + tag + '/SHA2-256SUMS.sig', 1 << 16, 60000)
    await fs().writeFile(join(work, 'SHA2-256SUMS'), sums)
    await fs().writeFile(join(work, 'SHA2-256SUMS.sig'), sig)
    await fs().writeFile(join(work, 'key.gpg'), dearmor((await fs().readFile(keyFile())).toString()))
    const verified = await d.run(
      'gpgv',
      ['--keyring', join(work, 'key.gpg'), join(work, 'SHA2-256SUMS.sig'), join(work, 'SHA2-256SUMS')],
      { cwd: work, env: toolEnv(work), timeoutMs: 60000 },
    )
    if (verified.code !== 0) throw Error('The release signature didn’t check out')
    const line = sums
      .toString()
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/))
      .find((p) => p[1] === asset || p[1] === '*' + asset)
    if (!line || !/^[a-f0-9]{64}$/.test(line[0])) throw Error('The release has no checksum for ' + asset)
    const binary = await fetchBytes(d.fetch, DOWNLOAD + tag + '/' + asset, 300 << 20, 15 * 60000)
    if (createHash('sha256').update(binary).digest('hex') !== line[0])
      throw Error('The download didn’t match its checksum')
    const target = binaryOf(tag)
    await fs().rm(dirname(target))
    await fs().mkdir(dirname(target), true)
    await fs().writeFile(target, binary)
    await fs().chmod(target, 0o755)
    const smoke = await d.run(target, ['--version'], {
      cwd: work,
      env: toolEnv(work),
      timeoutMs: 120000,
    })
    if (smoke.code !== 0 || smoke.stdout.trim() !== tag) throw Error('The new yt-dlp didn’t start')
    const previous = (await readState())?.version ?? null
    await fs().writeFile(statePath() + '.tmp', JSON.stringify({ version: tag, previous }))
    await fs().rename(statePath() + '.tmp', statePath())
    // Keep the new version and the one before it, for rolling back by hand.
    for (const e of await fs().readdir(toolDir()))
      if (e.kind === 'dir' && VERSION.test(e.name) && e.name !== tag && e.name !== previous)
        await fs().rm(join(toolDir(), e.name))
    await fs().rm(work)
    await record({ toolVersion: tag, toolChecked: checked, toolError: null })
  } catch (e) {
    await fs()
      .rm(work)
      .catch(() => {})
    await record({
      toolVersion: current.version,
      toolChecked: checked,
      toolError: redact((e as Error).message || 'The update failed').slice(0, 300),
    })
  }
}
