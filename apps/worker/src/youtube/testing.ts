// Test helpers for the YouTube worker: a fake runner standing in for yt-dlp, ffprobe and gpgv, and a
// fake fetch. Nothing is spawned and nothing leaves the process.
import { posix } from 'node:path'
import type { MemoryFs } from '../../../../packages/storage/src/memory'
import type { RunOptions, RunResult, Runner } from '../../../../packages/youtube/src/run'
import type { Deps } from './deps'

export type Call = { command: string; args: string[]; options: RunOptions }
export type Handler = (call: Call) => Partial<RunResult> | Promise<Partial<RunResult>>

export const result = (r: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  killed: null,
  truncated: false,
  ...r,
})
export const json = (value: unknown): Partial<RunResult> => ({ stdout: JSON.stringify(value) })
export const fail = (stderr: string): Partial<RunResult> => ({ code: 1, stderr })

/** The URL a yt-dlp command line asks about: whatever follows `--`. */
export const target = (args: string[]) => args[args.indexOf('--') + 1] ?? ''

/** A runner that records each call and answers with `handler`. */
export function fakeRunner(handler: Handler = () => ({})) {
  const calls: Call[] = []
  const run: Runner = async (command, args, options = {}) => {
    const call = { command, args, options }
    calls.push(call)
    return result(await handler(call))
  }
  return { run, calls }
}

export type Route = (url: string, init?: RequestInit) => Response | Promise<Response>
/** A fetch that answers with `route` and records the addresses asked for. */
export function fakeFetch(route: Route = () => new Response(null, { status: 404 })) {
  const urls: string[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    urls.push(url)
    return route(url, init)
  }) as typeof globalThis.fetch
  return { fetch, urls }
}
export const image = (bytes = 'jpeg-bytes', type = 'image/jpeg') =>
  new Response(Buffer.from(bytes), { headers: { 'content-type': type } })

export function deps(handler?: Handler, route?: Route) {
  const runner = fakeRunner(handler)
  const fetcher = fakeFetch(route)
  const d: Deps = { run: runner.run, fetch: fetcher.fetch, sleep: async () => {} }
  return { d, calls: runner.calls, urls: fetcher.urls }
}

/** An info dictionary as `yt-dlp -J` prints it for one video. */
export function info(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: 'Video ' + id,
    description: 'About ' + id,
    channel_id: 'UC' + 'a'.repeat(22),
    channel: 'Creator',
    uploader_id: '@creator',
    timestamp: 1765000000,
    duration: 120,
    live_status: 'not_live',
    view_count: 10,
    like_count: 2,
    tags: ['tag'],
    availability: 'public',
    requested_formats: [
      { format_id: '137', vcodec: 'avc1', filesize: 9000 },
      { format_id: '140', vcodec: 'none', filesize: 1000 },
    ],
    ...extra,
  }
}
/** A flat channel-tab or playlist listing. */
export function listing(
  id: string,
  entries: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) {
  const channel = id.startsWith('UC')
  return {
    id,
    title: channel ? 'Creator - Videos' : 'Playlist ' + id,
    ...(channel && {
      channel_id: id,
      channel: 'Creator',
      uploader_id: '@creator',
      channel_follower_count: 500,
    }),
    description: 'Listing',
    thumbnails: channel
      ? [{ id: 'avatar_uncropped', url: 'https://yt3.googleusercontent.com/avatar' }]
      : [],
    entries,
    ...extra,
  }
}
export const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: 'Video ' + id,
  duration: 300,
  timestamp: 1765000000,
  view_count: 5,
  ...extra,
})

/** Writes a file into the in-memory filesystem, creating its folders. */
export function put(fs: MemoryFs, path: string, content: string | Buffer = '') {
  fs.dir(posix.dirname(path))
  return fs.file(path, content)
}
