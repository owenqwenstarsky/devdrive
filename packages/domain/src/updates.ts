import { z } from 'zod'
import {
  DEV_VERSION,
  MIN_DESKTOP,
  RELEASE_REPO,
  isNewer,
  parseVersion,
  type ServerVersion,
  type UpdateStatus,
} from '../../contracts/src/version'

type Env = Record<string, string | undefined>

/** The version baked into this server's image by the release workflow; `dev` for any other build. */
export function serverVersion(env: Env = process.env): ServerVersion {
  const version = parseVersion(env.DEVDRIVE_VERSION)?.join('.') ?? DEV_VERSION
  const commit = /^[0-9a-f]{7,40}$/.test(env.DEVDRIVE_COMMIT ?? '') ? env.DEVDRIVE_COMMIT! : 'unknown'
  return { version, commit, minDesktop: MIN_DESKTOP }
}

const Release = z.object({
  tag_name: z.string(),
  html_url: z.url(),
  published_at: z.string().nullable(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
})
/** How long one answer from GitHub is reused. Keeps well under GitHub's anonymous rate limit. */
export const CHECK_INTERVAL = 6 * 60 * 60 * 1000
/** A failed check is retried sooner, but not on every page load. */
export const RETRY_INTERVAL = 15 * 60 * 1000

/**
 * Finds the newest DevDrive release for the administrator's update notice. Answers are cached;
 * failures are reported as `unreachable` rather than thrown, so the admin page always loads.
 * Setting DEVDRIVE_UPDATE_CHECK=0 stops all requests to GitHub.
 */
export function updateChecker(
  options: {
    fetch?: typeof fetch
    now?: () => number
    env?: Env
  } = {},
) {
  const get = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const now = options.now ?? Date.now
  const env = options.env ?? process.env
  let cache: { at: number; ttl: number; latest: UpdateStatus['latest'] } | undefined
  let inflight: Promise<UpdateStatus['latest']> | undefined

  async function latest(): Promise<UpdateStatus['latest']> {
    const r = await get('https://api.github.com/repos/' + RELEASE_REPO + '/releases/latest', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'DevDrive-update-check' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    })
    if (!r.ok) throw Error('GitHub answered ' + r.status)
    const release = Release.parse(await r.json())
    const version = parseVersion(release.tag_name)
    if (!version || release.draft || release.prerelease) throw Error('Not a release')
    return { version: version.join('.'), url: release.html_url, published: release.published_at ?? '' }
  }

  return async function status(): Promise<UpdateStatus> {
    const current = serverVersion(env)
    const base = { current: { version: current.version, commit: current.commit } }
    if (env.DEVDRIVE_UPDATE_CHECK === '0')
      return { ...base, latest: null, available: false, problem: 'disabled' }
    if (!cache || now() - cache.at >= cache.ttl) {
      inflight ??= latest()
        .then((found) => {
          cache = { at: now(), ttl: CHECK_INTERVAL, latest: found }
          return found
        })
        .catch(() => {
          cache = { at: now(), ttl: RETRY_INTERVAL, latest: null }
          return null
        })
        .finally(() => (inflight = undefined))
      await inflight
    }
    const found = cache!.latest
    if (!found) return { ...base, latest: null, available: false, problem: 'unreachable' }
    return { ...base, latest: found, available: isNewer(found.version, current.version) }
  }
}
