/**
 * Release versions and the compatibility contract between the server and the desktop app.
 *
 * CI cuts a release on every green push to master. scripts/release.mjs numbers it: the latest
 * release bumped by the change files in .changes/ that haven't shipped yet, or a patch when there
 * are none. Server images and the desktop app of one release share that version. Builds outside CI
 * report `dev` and never take part in version comparisons.
 *
 * Don't edit MIN_DESKTOP or MIN_SERVER by hand. To raise one, add a change file that says
 * `raises: min-desktop` or `raises: min-server` (AGENTS.md says when). The release workflow works
 * out the real minimums and stamps them over these lines in release builds. The values written
 * here are floors from before change files existed, and what development builds use.
 */

/** Oldest desktop app this server works with. A floor: release builds carry the real value. */
export const MIN_DESKTOP = '0.3.0'
/** Oldest server this desktop app works with. A floor: release builds carry the real value. */
export const MIN_SERVER = '0.4.0'
/** GitHub repository whose releases carry the server images and the desktop app. */
export const RELEASE_REPO = 'owenqwenstarsky/devdrive'
/** Version reported by builds that were not made by the release workflow. */
export const DEV_VERSION = 'dev'

export type Version = [major: number, minor: number, patch: number]
/** What `GET /api/v1/version` returns. It needs no sign-in. */
export type ServerVersion = { version: string; commit: string; minDesktop: string }
/** What `GET /api/v1/updates` returns to administrators. */
export type UpdateStatus = {
  current: { version: string; commit: string }
  /** Newest published release, or null when checking is turned off or failed. */
  latest: { version: string; url: string; published: string } | null
  available: boolean
  /** Why `latest` is null: turned off on this server, or the check failed. */
  problem?: 'disabled' | 'unreachable'
}

const PATTERN = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
/** Parses `1.2.3` or `v1.2.3`. Anything else, including `dev` and pre-releases, is null. */
export function parseVersion(value: unknown): Version | null {
  if (typeof value !== 'string') return null
  const m = PATTERN.exec(value.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}
/** Orders two release versions. Null when either one is not a release version. */
export function compareVersions(a: unknown, b: unknown): -1 | 0 | 1 | null {
  const x = parseVersion(a),
    y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}
/** True only when `candidate` is a release version strictly newer than `current`. */
export const isNewer = (candidate: unknown, current: unknown) =>
  compareVersions(candidate, current) === 1

/**
 * Whether a desktop app and a server can work together.
 * - `update-app`: the server needs a newer desktop app.
 * - `update-server`: the app needs a newer server.
 * - `unknown`: one side is a development build or reported nothing usable, so nothing is claimed.
 */
export function compatibility(input: {
  app: string
  server: Partial<ServerVersion> | null | undefined
  minServer?: string
}): 'ok' | 'update-app' | 'update-server' | 'unknown' {
  const { app, server, minServer = MIN_SERVER } = input
  if (!server || !parseVersion(app) || !parseVersion(server.version)) return 'unknown'
  if (compareVersions(app, server.minDesktop) === -1) return 'update-app'
  if (compareVersions(server.version, minServer) === -1) return 'update-server'
  return 'ok'
}
