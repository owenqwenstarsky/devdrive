// Desktop self-update. The release workflow publishes each build to GitHub Releases with a
// latest-mac.json manifest. The app checks it, asks before updating, downloads the ZIP, checks its
// size and SHA-256, unpacks it, checks the bundle, and asks again before restarting. A detached
// helper swaps the .app bundle once the app has quit and, when asked to, opens the new version.
// The app is not signed with a Developer ID, so Squirrel/electron-updater can't be used.
//
// The checks, questions and states are the same on Windows; updaterWindows.ts has its manifest
// (latest-win.json) and its download and install steps.
//
// This module has no Electron imports: main.ts supplies dialogs, the tray and quitting, which keeps
// the decisions here testable in memory.
import { createHash } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { closeSync, createWriteStream, openSync } from 'node:fs'
import { access, constants, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { z } from 'zod'
import {
  RELEASE_REPO,
  compatibility,
  isNewer,
  parseVersion,
  type ServerVersion,
} from '../../../packages/contracts/src/version'
import type { DesktopUpdate } from '../../../packages/contracts/src/client'

export const BUNDLE_ID = 'local.devdrive.desktop'
export const MANIFEST_URL = `https://github.com/${RELEASE_REPO}/releases/latest/download/latest-mac.json`
export const releasePage = (version: string) =>
  `https://github.com/${RELEASE_REPO}/releases/tag/v${version}`
export const assetUrl = (version: string, name: string) =>
  `https://github.com/${RELEASE_REPO}/releases/download/v${version}/${encodeURIComponent(name)}`
/** How often a running app looks for a new release. */
export const CHECK_EVERY = 6 * 60 * 60 * 1000
/** Larger downloads are refused: the packaged app is far smaller. */
const MAX_SIZE = 1024 ** 3

/** One published file: its name, size and SHA-256. */
export const asset = (name: RegExp) =>
  z.object({
    name: z.string().regex(name),
    size: z.int().positive().max(MAX_SIZE),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
/** What every platform's manifest says about a release, besides its files. */
export const ReleaseFields = {
  version: z.string().refine((v) => !!parseVersion(v) && !v.startsWith('v'), 'Not a release version'),
  commit: z.string(),
  publishedAt: z.string(),
}
export type Release = { version: string; commit: string; publishedAt: string }
/** Where a platform's newest release is described, and how to read that. */
export type Releases<M extends Release> = { url: string; parse: (value: unknown) => M }

const Asset = asset(/^DevDrive-[0-9.]+-arm64\.(zip|dmg)$/)
const ManifestSchema = z
  .object({
    ...ReleaseFields,
    zip: Asset,
    dmg: Asset,
  })
  .refine((m) => m.zip.name === `DevDrive-${m.version}-arm64.zip`, 'ZIP does not match the version')
  .refine((m) => m.dmg.name === `DevDrive-${m.version}-arm64.dmg`, 'DMG does not match the version')
export type Manifest = z.infer<typeof ManifestSchema>
export const parseManifest = (value: unknown): Manifest => ManifestSchema.parse(value)
export const MAC_RELEASES: Releases<Manifest> = { url: MANIFEST_URL, parse: parseManifest }

/** The .app bundle that contains this executable, or null outside a bundle. */
export function bundlePath(execPath: string) {
  return /^(\/.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)?.[1] ?? null
}
export type Blocker = 'development' | 'platform' | 'translocated' | 'volume' | 'readonly' | 'uninstalled'
/** Why this copy of the app can't replace itself, or null when it can. */
export function installBlocker(input: {
  packaged: boolean
  platform: string
  bundle: string | null
  writable: boolean
}): Blocker | null {
  if (!input.packaged || !input.bundle) return 'development'
  if (input.platform !== 'darwin') return 'platform'
  // Gatekeeper runs quarantined apps opened from Downloads from a random read-only copy.
  if (input.bundle.includes('/AppTranslocation/')) return 'translocated'
  // Running straight from the mounted disk image.
  if (input.bundle.startsWith('/Volumes/')) return 'volume'
  if (!input.writable) return 'readonly'
  return null
}
export const blockerMessage: Record<Blocker, string> = {
  development: 'This copy of DevDrive was not installed from a release, so it can’t update itself.',
  platform: 'Automatic updates are only available on macOS and Windows.',
  translocated:
    'macOS is running DevDrive from a temporary location. Move DevDrive to your Applications folder, open it from there, and try again.',
  volume:
    'DevDrive is running from the disk image. Drag it to your Applications folder, open it from there, and try again.',
  readonly:
    'DevDrive can’t replace itself in its current folder. Install the new version from the release page instead.',
  uninstalled:
    'This copy of DevDrive was not set up by its installer, so it can’t update itself. Install the new version from the release page instead.',
}

/** Writes a download while counting and hashing it, and refuses anything that doesn't match. */
export async function receive(
  body: AsyncIterable<Uint8Array>,
  write: (chunk: Uint8Array) => unknown,
  expected: { size: number; sha256: string },
  progress: (fraction: number) => void = () => {},
) {
  const digest = createHash('sha256')
  let size = 0
  for await (const chunk of body) {
    size += chunk.length
    if (size > expected.size) throw Error('The download is larger than expected')
    digest.update(chunk)
    await write(chunk)
    progress(size / expected.size)
  }
  if (size !== expected.size) throw Error('The download was incomplete')
  if (digest.digest('hex') !== expected.sha256)
    throw Error('The download is damaged (checksum mismatch)')
}

/**
 * Runs after the app quits: waits for it to exit, moves the old bundle aside, moves the new one in,
 * puts the old one back if that fails, and optionally opens the result. Paths arrive as arguments,
 * never interpolated into the script.
 */
export const INSTALL_SCRIPT = `#!/bin/sh
pid="$1" app="$2" new="$3" relaunch="$4"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 600 ]; then echo "DevDrive did not quit; update not installed"; exit 1; fi
  sleep 0.2
done
old="$(dirname "$app")/.DevDrive-previous-$$.app"
mv "$app" "$old" || { echo "Could not move the current app aside"; exit 1; }
if mv "$new" "$app"; then
  rm -rf "$old"
  xattr -dr com.apple.quarantine "$app" 2>/dev/null
  echo "Installed"
else
  mv "$old" "$app"
  echo "Could not install the new version; kept the current one"
fi
if [ "$relaunch" = 1 ]; then open "$app"; fi
`

export type UpdateState<M extends Release = Release> =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'available'; manifest: M }
  | { kind: 'downloading'; manifest: M; fraction: number }
  /** `app` is what `install` takes: the new .app bundle on macOS, the installer on Windows. */
  | { kind: 'ready'; manifest: M; app: string }

export type UpdaterDeps<M extends Release = Manifest> = {
  /** Version of the running app. */
  version: string
  fetch: typeof fetch
  releases: Releases<M>
  /** Why the app can't replace itself, checked when the person chooses to update. */
  blocker: () => Promise<Blocker | null>
  /** Downloads the update into a fresh folder, verified, and returns the path `install` takes. */
  prepare: (manifest: M, progress: (fraction: number) => void) => Promise<string>
  /** Starts the detached helper or installer that replaces the app once this process exits. */
  install: (app: string, relaunch: boolean) => void
  quit: () => void
  ui: {
    /** Asks whether to update. */
    offer: (manifest: Release, current: string) => Promise<'update' | 'later'>
    /** Asks whether to restart now; otherwise the update installs when the app next quits. */
    ready: (manifest: Release) => Promise<'restart' | 'later'>
    upToDate: (current: string) => void
    blocked: (manifest: Release, blocker: Blocker) => void
    failed: (message: string) => void
    /** Called on every state change, for the tray menu and progress bar. */
    changed: (state: UpdateState) => void
  }
}

export type Updater = ReturnType<typeof createUpdater>
export function createUpdater<M extends Release>(deps: UpdaterDeps<M>) {
  let state: UpdateState<M> = { kind: 'idle' }
  let declined = ''
  let relaunch = false
  /** Set between agreeing to an update and the download starting, so it never runs twice. */
  let starting = false
  /** When the release server last answered. */
  let checked: string | undefined
  /** Why the last check or update started from Settings failed; dialogs report the others. */
  let problem: string | undefined
  const set = (next: UpdateState<M>) => {
    state = next
    deps.ui.changed(state)
  }

  async function latest() {
    const r = await deps.fetch(deps.releases.url, {
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    })
    if (!r.ok) throw Error('The update server answered ' + r.status)
    return deps.releases.parse(await r.json())
  }

  /** Fetches the manifest and moves to idle or available. A failure restores the earlier state. */
  async function lookup(): Promise<{ manifest?: M; error?: string }> {
    const before = state
    set({ kind: 'checking' })
    let manifest: M
    try {
      manifest = await latest()
    } catch (e) {
      set(before)
      return { error: 'Couldn’t check for updates. ' + (e as Error).message }
    }
    checked = new Date().toISOString()
    problem = undefined
    if (!isNewer(manifest.version, deps.version)) {
      set({ kind: 'idle' })
      return {}
    }
    set({ kind: 'available', manifest })
    return { manifest }
  }

  /** Looks for a newer release. Background checks ask once per version; manual checks always ask. */
  async function check(manual = false) {
    if (state.kind === 'checking' || state.kind === 'downloading') return
    if (state.kind === 'ready') {
      if (manual) await finish(state.manifest, state.app)
      return
    }
    const { manifest, error } = await lookup()
    if (error) {
      if (manual) deps.ui.failed(error)
      return
    }
    if (!manifest) {
      if (manual) deps.ui.upToDate(deps.version)
      return
    }
    if (!manual && declined === manifest.version) return
    if ((await deps.ui.offer(manifest, deps.version)) === 'update') await update(manifest)
    else declined = manifest.version
  }

  /**
   * Downloads and prepares the update the person agreed to. Quiet updates (from Settings) report
   * problems on the page and leave restarting to its button instead of asking.
   */
  async function update(manifest: M, quiet = false) {
    // An offer dialog left open while Settings already started the download, or the reverse.
    if (starting || state.kind === 'downloading' || state.kind === 'ready') return
    starting = true
    let blocker: Blocker | null
    try {
      blocker = await deps.blocker()
    } finally {
      starting = false
    }
    if (blocker) {
      if (!quiet) return deps.ui.blocked(manifest, blocker)
      problem = blockerMessage[blocker]
      return set(state)
    }
    set({ kind: 'downloading', manifest, fraction: 0 })
    let shown = 0
    let app: string
    try {
      app = await deps.prepare(manifest, (fraction) => {
        // Progress arrives for every network chunk, thousands per release. Each change rebuilds the
        // tray menu and redraws Settings, so only a new whole percent is passed on.
        const next = Math.min(1, fraction)
        if (Math.round(next * 100) === Math.round(shown * 100)) return
        shown = next
        set({ kind: 'downloading', manifest, fraction: next })
      })
    } catch (e) {
      const message = 'The update couldn’t be downloaded. ' + (e as Error).message
      if (quiet) problem = message
      set({ kind: 'available', manifest })
      return quiet ? undefined : deps.ui.failed(message)
    }
    set({ kind: 'ready', manifest, app })
    if (!quiet) await finish(manifest, app)
  }

  async function finish(manifest: M, app: string) {
    if ((await deps.ui.ready(manifest)) === 'restart') restart()
  }

  function restart() {
    if (state.kind !== 'ready') return
    relaunch = true
    deps.quit()
  }

  return {
    check,
    get state(): UpdateState<M> {
      return state
    },
    /** What Settings shows: the running version, the newest release and how far along it is. */
    snapshot(): DesktopUpdate {
      const manifest = state.kind === 'idle' || state.kind === 'checking' ? undefined : state.manifest
      return {
        current: deps.version,
        state: state.kind,
        ...(manifest && { latest: manifest.version, notes: releasePage(manifest.version) }),
        ...(state.kind === 'downloading' && { progress: state.fraction }),
        ...(checked && { checked }),
        ...(problem && { problem }),
      }
    },
    /** Settings › Check for Updates: looks for a release without any dialog. */
    async refresh() {
      if (state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'ready') return
      problem = undefined
      const { error } = await lookup()
      if (error) {
        problem = error
        set(state)
      }
    },
    /** Settings › Update: downloads the release found earlier; restarting is a separate step. */
    async install() {
      if (state.kind !== 'available') return
      problem = undefined
      set(state)
      await update(state.manifest, true)
    },
    /** Settings › Restart to Update: quits so the prepared update installs, then reopens. */
    restart,
    /** The tray action for the current state, the same thing a manual check would do. */
    act: () => (state.kind === 'available' ? update(state.manifest) : check(true)),
    /** Call when the app is about to exit: a prepared update is installed now. */
    quitting() {
      if (state.kind !== 'ready') return false
      deps.install(state.app, relaunch)
      return true
    },
    /** If a restart was refused (for example, to keep unsaved changes), install on a later quit. */
    stay() {
      relaunch = false
    },
  }
}

/** Tray menu label for an update state. */
export function menuLabel(state: UpdateState) {
  switch (state.kind) {
    case 'checking':
      return 'Checking for Updates…'
    case 'available':
      return `Update to ${state.manifest.version}…`
    case 'downloading':
      return `Downloading Update… ${Math.round(state.fraction * 100)}%`
    case 'ready':
      return 'Restart to Update'
    default:
      return 'Check for Updates…'
  }
}

/** Asks the signed-in server for its version. Null when it can't be reached or answers oddly. */
export async function serverVersion(get: typeof fetch, origin: string): Promise<ServerVersion | null> {
  try {
    const r = await get(origin + '/api/v1/version', {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    })
    if (!r.ok) return null
    const data = z
      .object({ version: z.string(), commit: z.string(), minDesktop: z.string() })
      .safeParse(await r.json())
    return data.success ? data.data : null
  } catch {
    return null
  }
}
/** Compatibility of this app with the signed-in server, for the mismatch warning. */
export async function serverCompatibility(get: typeof fetch, origin: string, app: string) {
  const server = await serverVersion(get, origin)
  return { server, result: compatibility({ app, server }) }
}

const run = (file: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { timeout: 120000 }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout).trim()),
    ),
  )

/** Removes leftovers from an earlier update, keeping the helper's log for troubleshooting. */
export async function clearUpdates(root: string) {
  const entries = await readdir(root).catch(() => [])
  for (const entry of entries)
    if (entry !== 'install.log') await rm(join(root, entry), { recursive: true, force: true })
}
/** Downloads one file of a release, refusing it unless it matches the manifest. */
export async function download(
  get: typeof fetch,
  version: string,
  file: { name: string; size: number; sha256: string },
  to: string,
  progress: (fraction: number) => void,
) {
  const r = await get(assetUrl(version, file.name), {
    redirect: 'follow',
    signal: AbortSignal.timeout(30 * 60 * 1000),
  })
  if (!r.ok || !r.body) throw Error('The update server answered ' + r.status)
  const out = createWriteStream(to, { mode: 0o600 })
  // Closed, not only written: Windows can't run a file that is still open for writing.
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', resolve)
    out.on('error', reject)
  })
  try {
    await receive(
      Readable.fromWeb(r.body as NodeReadableStream<Uint8Array>),
      (chunk) =>
        new Promise<void>((resolve, reject) => out.write(chunk, (e) => (e ? reject(e) : resolve()))),
      file,
      progress,
    )
  } finally {
    out.end()
  }
  await done
}

/** The real download, unpack and install steps on macOS, for main.ts. */
export function systemSteps(input: { root: string; get: typeof fetch; bundle: string | null }) {
  const { root, get, bundle } = input
  const cleanup = () => clearUpdates(root)
  return {
    cleanup,
    async writable() {
      if (!bundle) return false
      try {
        await access(dirname(bundle), constants.W_OK)
        await access(bundle, constants.W_OK)
        return true
      } catch {
        return false
      }
    },
    async prepare(manifest: Manifest, progress: (fraction: number) => void) {
      await cleanup()
      const dir = join(root, manifest.version)
      await mkdir(join(dir, 'unpacked'), { recursive: true })
      const zip = join(dir, manifest.zip.name)
      await download(get, manifest.version, manifest.zip, zip, progress)
      // ditto keeps the symlinks and permissions an app bundle depends on.
      await run('/usr/bin/ditto', ['-x', '-k', zip, join(dir, 'unpacked')])
      const apps = (await readdir(join(dir, 'unpacked'))).filter((f) => f.endsWith('.app'))
      if (apps.length !== 1) throw Error('The update does not contain the app')
      const app = join(dir, 'unpacked', apps[0])
      const plist = join(app, 'Contents', 'Info.plist')
      const field = (key: string) => run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])
      if ((await field('CFBundleIdentifier')) !== BUNDLE_ID) throw Error('The update is not DevDrive')
      if ((await field('CFBundleShortVersionString')) !== manifest.version)
        throw Error('The update has the wrong version')
      await rm(zip, { force: true })
      // Written now: install() runs while the app is exiting and must not wait for the disk.
      await writeFile(join(root, 'install.sh'), INSTALL_SCRIPT, { mode: 0o700 })
      return app
    },
    /** Synchronous, because it runs as the app exits. The helper's output goes to install.log. */
    install(app: string, relaunch: boolean) {
      if (!bundle) return
      const log = openSync(join(root, 'install.log'), 'a', 0o600)
      try {
        const child = spawn(
          '/bin/sh',
          [join(root, 'install.sh'), String(process.pid), bundle, app, relaunch ? '1' : '0'],
          { detached: true, stdio: ['ignore', log, log] },
        )
        child.unref()
      } finally {
        closeSync(log)
      }
    },
  }
}
