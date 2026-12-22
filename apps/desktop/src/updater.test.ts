import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { MIN_SERVER, RELEASE_REPO } from '../../../packages/contracts/src/version'
import {
  INSTALL_SCRIPT,
  MAC_RELEASES,
  MANIFEST_URL,
  assetUrl,
  bundlePath,
  createUpdater,
  installBlocker,
  menuLabel,
  parseManifest,
  receive,
  serverCompatibility,
  serverVersion,
  type Manifest,
  type UpdaterDeps,
} from './updater'

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const manifest = (version = '0.1.60'): Manifest => ({
  version,
  commit: 'abc',
  publishedAt: '2026-12-17T10:00:00Z',
  zip: { name: `DevDrive-${version}-arm64.zip`, size: 10, sha256: 'a'.repeat(64) },
  dmg: { name: `DevDrive-${version}-arm64.dmg`, size: 20, sha256: 'b'.repeat(64) },
})

describe('parseManifest', () => {
  it('accepts the manifest the release workflow writes', () => {
    expect(parseManifest(manifest())).toEqual(manifest())
  })
  it('rejects versions, names and checksums that do not line up', () => {
    const bad = [
      { ...manifest(), version: 'v0.1.60' },
      { ...manifest(), version: 'dev' },
      { ...manifest(), zip: { ...manifest().zip, name: 'DevDrive-0.1.59-arm64.zip' } },
      { ...manifest(), dmg: { ...manifest().dmg, name: '../evil.dmg' } },
      { ...manifest(), zip: { ...manifest().zip, sha256: 'xyz' } },
      { ...manifest(), zip: { ...manifest().zip, size: 0 } },
      { ...manifest(), zip: { ...manifest().zip, size: 2 * 1024 ** 3 } },
      { version: '0.1.60' },
    ]
    for (const m of bad) expect(() => parseManifest(m)).toThrow()
  })
  it('points at this repository', () => {
    expect(MANIFEST_URL).toBe(
      `https://github.com/${RELEASE_REPO}/releases/latest/download/latest-mac.json`,
    )
    expect(assetUrl('0.1.60', 'DevDrive-0.1.60-arm64.zip')).toBe(
      `https://github.com/${RELEASE_REPO}/releases/download/v0.1.60/DevDrive-0.1.60-arm64.zip`,
    )
  })
})

describe('where the app can update itself', () => {
  it('finds the bundle from the executable', () => {
    expect(bundlePath('/Applications/DevDrive.app/Contents/MacOS/DevDrive')).toBe(
      '/Applications/DevDrive.app',
    )
    expect(bundlePath('/Users/a/Apps/My Drive.app/Contents/MacOS/DevDrive')).toBe(
      '/Users/a/Apps/My Drive.app',
    )
    expect(bundlePath('/usr/local/bin/electron')).toBeNull()
  })
  const ok = { packaged: true, platform: 'darwin', bundle: '/Applications/DevDrive.app', writable: true }
  it('allows an installed, writable copy', () => expect(installBlocker(ok)).toBeNull())
  it('explains every case it refuses', () => {
    expect(installBlocker({ ...ok, packaged: false })).toBe('development')
    expect(installBlocker({ ...ok, bundle: null })).toBe('development')
    expect(installBlocker({ ...ok, platform: 'linux' })).toBe('platform')
    expect(
      installBlocker({ ...ok, bundle: '/private/var/folders/x/AppTranslocation/1/d/DevDrive.app' }),
    ).toBe('translocated')
    expect(installBlocker({ ...ok, bundle: '/Volumes/DevDrive 0.1.60/DevDrive.app' })).toBe('volume')
    expect(installBlocker({ ...ok, writable: false })).toBe('readonly')
  })
})

describe('receive', () => {
  const chunks = async function* (...parts: string[]) {
    for (const p of parts) yield new TextEncoder().encode(p)
  }
  const body = new TextEncoder().encode('hello world')
  it('writes a matching download and reports progress', async () => {
    const written: string[] = []
    const progress = vi.fn()
    await receive(
      chunks('hello ', 'world'),
      (c) => written.push(new TextDecoder().decode(c)),
      { size: body.length, sha256: sha(body) },
      progress,
    )
    expect(written.join('')).toBe('hello world')
    expect(progress).toHaveBeenLastCalledWith(1)
  })
  it('refuses short, long and altered downloads', async () => {
    const expected = { size: body.length, sha256: sha(body) }
    await expect(receive(chunks('hello'), () => {}, expected)).rejects.toThrow('incomplete')
    await expect(receive(chunks('hello world!'), () => {}, expected)).rejects.toThrow('larger')
    await expect(receive(chunks('hello World'), () => {}, expected)).rejects.toThrow('checksum')
  })
  it('stops writing as soon as a download runs long', async () => {
    const write = vi.fn()
    await expect(
      receive(chunks('hello world', 'and more'), write, { size: body.length, sha256: sha(body) }),
    ).rejects.toThrow()
    expect(write).toHaveBeenCalledTimes(1)
  })
})

describe('install helper', () => {
  it('takes every path as an argument and restores the old app on failure', () => {
    expect(INSTALL_SCRIPT).toContain('pid="$1" app="$2" new="$3" relaunch="$4"')
    expect(INSTALL_SCRIPT).toContain('mv "$old" "$app"')
    expect(INSTALL_SCRIPT).toContain('kill -0 "$pid"')
    expect(INSTALL_SCRIPT).not.toContain('/Applications')
  })
})

function harness(over: Partial<UpdaterDeps> = {}, ui: Partial<UpdaterDeps['ui']> = {}) {
  const states: string[] = []
  const deps: UpdaterDeps = {
    version: '0.1.57',
    fetch: vi.fn(async () => Response.json(manifest())),
    releases: MAC_RELEASES,
    blocker: vi.fn(async () => null),
    prepare: vi.fn(async (_m, progress) => {
      progress(0.5)
      progress(1)
      return '/tmp/updates/0.1.60/unpacked/DevDrive.app'
    }),
    install: vi.fn(),
    quit: vi.fn(),
    ...over,
    ui: {
      offer: vi.fn(async () => 'update' as const),
      ready: vi.fn(async () => 'restart' as const),
      upToDate: vi.fn(),
      blocked: vi.fn(),
      failed: vi.fn(),
      changed: (s) => states.push(menuLabel(s)),
      ...ui,
    },
  }
  return { deps, states, updater: createUpdater(deps) }
}

describe('createUpdater', () => {
  it('asks, downloads, asks again, then installs and reopens on quit', async () => {
    const { deps, states, updater } = harness()
    await updater.check()
    expect(deps.fetch).toHaveBeenCalledWith(MANIFEST_URL, expect.anything())
    expect(deps.ui.offer).toHaveBeenCalledWith(manifest(), '0.1.57')
    expect(deps.ui.ready).toHaveBeenCalledWith(manifest())
    expect(deps.quit).toHaveBeenCalled()
    expect(states).toEqual([
      'Checking for Updates…',
      'Update to 0.1.60…',
      'Downloading Update… 0%',
      'Downloading Update… 50%',
      'Downloading Update… 100%',
      'Restart to Update',
    ])
    expect(updater.quitting()).toBe(true)
    expect(deps.install).toHaveBeenCalledWith('/tmp/updates/0.1.60/unpacked/DevDrive.app', true)
  })
  it('downloads nothing until the person agrees', async () => {
    const { deps, updater } = harness({}, { offer: vi.fn(async () => 'later' as const) })
    await updater.check()
    expect(deps.prepare).not.toHaveBeenCalled()
    expect(updater.state.kind).toBe('available')
    expect(updater.quitting()).toBe(false)
    expect(deps.install).not.toHaveBeenCalled()
  })
  it('asks once per version in the background, but always when asked or a newer one appears', async () => {
    const offer = vi.fn(async () => 'later' as const)
    let version = '0.1.60'
    const { deps, updater } = harness(
      { fetch: vi.fn(async () => Response.json(manifest(version))) },
      { offer },
    )
    await updater.check()
    await updater.check()
    expect(offer).toHaveBeenCalledTimes(1)
    await updater.check(true)
    expect(offer).toHaveBeenCalledTimes(2)
    version = '0.1.61'
    await updater.check()
    expect(offer).toHaveBeenCalledTimes(3)
    expect(deps.prepare).not.toHaveBeenCalled()
  })
  it('installs without reopening when the restart is postponed', async () => {
    const { deps, updater } = harness({}, { ready: vi.fn(async () => 'later' as const) })
    await updater.check()
    expect(deps.quit).not.toHaveBeenCalled()
    expect(updater.state.kind).toBe('ready')
    updater.quitting()
    expect(deps.install).toHaveBeenCalledWith(expect.any(String), false)
  })
  it('does not reopen later when a restart was cancelled to keep unsaved work', async () => {
    const { deps, updater } = harness()
    await updater.check()
    updater.stay()
    updater.quitting()
    expect(deps.install).toHaveBeenCalledWith(expect.any(String), false)
  })
  it('offers the prepared update again from the tray without downloading twice', async () => {
    const ready = vi.fn().mockResolvedValueOnce('later').mockResolvedValueOnce('restart')
    const { deps, updater } = harness({}, { ready })
    await updater.check()
    await updater.act()
    expect(deps.prepare).toHaveBeenCalledTimes(1)
    expect(deps.fetch).toHaveBeenCalledTimes(1)
    expect(deps.quit).toHaveBeenCalledTimes(1)
  })
  it('updates straight from the tray once an update was found', async () => {
    const offer = vi.fn(async () => 'later' as const)
    const { deps, updater } = harness({}, { offer })
    await updater.check()
    await updater.act()
    expect(offer).toHaveBeenCalledTimes(1)
    expect(deps.prepare).toHaveBeenCalledTimes(1)
  })
  it('says when the app is current, only when asked', async () => {
    const fetch = vi.fn(async () => Response.json(manifest('0.1.57')))
    const { deps, updater } = harness({ fetch })
    await updater.check()
    expect(deps.ui.upToDate).not.toHaveBeenCalled()
    await updater.check(true)
    expect(deps.ui.upToDate).toHaveBeenCalledWith('0.1.57')
    expect(deps.ui.offer).not.toHaveBeenCalled()
  })
  it('never offers an older release', async () => {
    const { deps, updater } = harness({ version: '0.2.0' })
    await updater.check(true)
    expect(deps.ui.offer).not.toHaveBeenCalled()
  })
  it('reports failed checks only when asked, and recovers', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(Response.json({ version: '9.9.9' }))
      .mockResolvedValue(Response.json(manifest()))
    const { deps, updater } = harness({ fetch })
    await updater.check()
    expect(deps.ui.failed).not.toHaveBeenCalled()
    await updater.check(true)
    await updater.check(true)
    expect(deps.ui.failed).toHaveBeenCalledTimes(2)
    expect(updater.state.kind).toBe('idle')
    await updater.check()
    expect(deps.ui.offer).toHaveBeenCalled()
  })
  it('sends people to the release page when it cannot replace itself', async () => {
    const { deps, updater } = harness({ blocker: vi.fn(async () => 'volume' as const) })
    await updater.check()
    expect(deps.ui.blocked).toHaveBeenCalledWith(manifest(), 'volume')
    expect(deps.prepare).not.toHaveBeenCalled()
  })
  it('keeps the update available after a failed download', async () => {
    const { deps, updater } = harness({
      prepare: vi.fn(async () => Promise.reject(Error('checksum mismatch'))),
    })
    await updater.check()
    expect(deps.ui.failed).toHaveBeenCalledWith(expect.stringContaining('checksum mismatch'))
    expect(updater.state.kind).toBe('available')
    expect(updater.quitting()).toBe(false)
  })
  it('ignores checks while one is already running', async () => {
    let release!: (r: Response) => void
    const fetch = vi.fn(() => new Promise<Response>((r) => (release = r)))
    const { updater } = harness({ fetch })
    const first = updater.check()
    await updater.check(true)
    expect(fetch).toHaveBeenCalledTimes(1)
    release(Response.json(manifest()))
    await first
  })
})

describe('updating from Settings', () => {
  /** Every dialog shown so far. */
  const dialogs = (deps: UpdaterDeps) =>
    [deps.ui.offer, deps.ui.ready, deps.ui.upToDate, deps.ui.blocked, deps.ui.failed].flatMap(
      (fn): unknown[][] => vi.mocked(fn).mock.calls,
    )
  it('checks, downloads and waits for the restart button without a single dialog', async () => {
    const { deps, updater } = harness()
    expect(updater.snapshot()).toEqual({ current: '0.1.57', state: 'idle' })
    await updater.refresh()
    expect(updater.snapshot()).toEqual({
      current: '0.1.57',
      state: 'available',
      latest: '0.1.60',
      notes: `https://github.com/${RELEASE_REPO}/releases/tag/v0.1.60`,
      checked: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    })
    const progress: (number | undefined)[] = []
    deps.ui.changed = () => progress.push(updater.snapshot().progress)
    await updater.install()
    expect(progress).toEqual([undefined, 0, 0.5, 1, undefined])
    expect(updater.snapshot()).toMatchObject({ state: 'ready', latest: '0.1.60' })
    expect(deps.quit).not.toHaveBeenCalled()
    expect(dialogs(deps)).toEqual([])
    updater.restart()
    expect(deps.quit).toHaveBeenCalledTimes(1)
    updater.quitting()
    expect(deps.install).toHaveBeenCalledWith('/tmp/updates/0.1.60/unpacked/DevDrive.app', true)
  })
  it('checks again while an update waits, and moves to a newer release', async () => {
    let version = '0.1.60'
    const { deps, updater } = harness({ fetch: vi.fn(async () => Response.json(manifest(version))) })
    await updater.refresh()
    expect(updater.snapshot().latest).toBe('0.1.60')
    version = '0.1.61'
    await updater.refresh()
    expect(updater.snapshot()).toMatchObject({ state: 'available', latest: '0.1.61' })
    await updater.install()
    expect(deps.prepare).toHaveBeenCalledWith(manifest('0.1.61'), expect.any(Function))
  })
  it('says the app is current by the check time alone', async () => {
    const { deps, updater } = harness({ fetch: vi.fn(async () => Response.json(manifest('0.1.57'))) })
    await updater.refresh()
    expect(updater.snapshot()).toEqual({ current: '0.1.57', state: 'idle', checked: expect.any(String) })
    expect(dialogs(deps)).toEqual([])
  })
  it('shows failures on the page and clears them on the next attempt', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValue(Response.json(manifest()))
    const { deps, updater } = harness({ fetch })
    await updater.refresh()
    expect(updater.snapshot()).toEqual({
      current: '0.1.57',
      state: 'idle',
      problem: 'Couldn’t check for updates. offline',
    })
    await updater.refresh()
    expect(updater.snapshot().problem).toBeUndefined()
    expect(dialogs(deps)).toEqual([])
  })
  it('keeps the update available after a failed download and explains why', async () => {
    const { deps, updater } = harness({
      prepare: vi.fn(async () => Promise.reject(Error('checksum mismatch'))),
    })
    await updater.refresh()
    await updater.install()
    expect(updater.snapshot()).toMatchObject({
      state: 'available',
      problem: 'The update couldn’t be downloaded. checksum mismatch',
    })
    expect(dialogs(deps)).toEqual([])
  })
  it('explains why a copy cannot replace itself', async () => {
    const { deps, updater } = harness({ blocker: vi.fn(async () => 'translocated' as const) })
    await updater.refresh()
    await updater.install()
    expect(updater.snapshot()).toMatchObject({
      state: 'available',
      problem: expect.stringContaining('Applications folder'),
    })
    expect(deps.prepare).not.toHaveBeenCalled()
    expect(dialogs(deps)).toEqual([])
  })
  it('passes on download progress once per whole percent', async () => {
    const { deps, updater } = harness({
      prepare: vi.fn(async (_m, progress) => {
        // A 300 MB release arrives in thousands of chunks.
        for (let i = 1; i <= 5000; i++) progress(i / 5000)
        return '/tmp/updates/0.1.60/unpacked/DevDrive.app'
      }),
    })
    await updater.refresh()
    const progress: number[] = []
    deps.ui.changed = (s) =>
      void (s.kind === 'downloading' && progress.push(Math.round(s.fraction * 100)))
    await updater.install()
    expect(progress).toEqual(Array.from({ length: 101 }, (_, i) => i))
    expect(updater.state.kind).toBe('ready')
  })
  it('does nothing out of turn', async () => {
    const { deps, updater } = harness()
    await updater.install()
    updater.restart()
    expect(deps.prepare).not.toHaveBeenCalled()
    expect(deps.quit).not.toHaveBeenCalled()
    await updater.refresh()
    await updater.install()
    await updater.refresh()
    await updater.install()
    expect(deps.fetch).toHaveBeenCalledTimes(1)
    expect(deps.prepare).toHaveBeenCalledTimes(1)
  })
  it('downloads once when Settings and the background offer both say update', async () => {
    let agree!: (choice: 'update') => void
    const offer = vi.fn(() => new Promise<'update'>((r) => (agree = r)))
    const { deps, updater } = harness({}, { offer, ready: vi.fn(async () => 'later' as const) })
    const background = updater.check()
    await vi.waitFor(() => expect(offer).toHaveBeenCalled())
    await updater.install()
    agree('update')
    await background
    expect(deps.prepare).toHaveBeenCalledTimes(1)
    expect(deps.ui.ready).not.toHaveBeenCalled()
    expect(updater.state.kind).toBe('ready')
  })
})

describe('server compatibility', () => {
  const answer = (body: unknown, status = 200) => vi.fn(async () => Response.json(body, { status }))
  it('reads the public version endpoint without following redirects', async () => {
    const get = answer({ version: '0.1.57', commit: 'abc', minDesktop: '0.1.0' })
    expect(await serverVersion(get, 'https://drive.example')).toEqual({
      version: '0.1.57',
      commit: 'abc',
      minDesktop: '0.1.0',
    })
    expect(get).toHaveBeenCalledWith(
      'https://drive.example/api/v1/version',
      expect.objectContaining({ redirect: 'error' }),
    )
  })
  it('treats old servers, errors and odd answers as unknown', async () => {
    expect(await serverVersion(answer({ error: 'Unknown route' }, 404), 'https://d')).toBeNull()
    expect(await serverVersion(answer({ version: 1 }), 'https://d')).toBeNull()
    expect(
      await serverVersion(
        vi.fn(async () => Promise.reject(Error('offline'))),
        'https://d',
      ),
    ).toBeNull()
    expect((await serverCompatibility(answer({}, 500), 'https://d', '0.1.57')).result).toBe('unknown')
  })
  it('warns in both directions', async () => {
    const needsNewApp = answer({ version: '0.3.0', commit: 'a', minDesktop: '0.3.0' })
    expect((await serverCompatibility(needsNewApp, 'https://d', '0.2.9')).result).toBe('update-app')
    const old = answer({ version: '0.0.1', commit: 'a', minDesktop: '0.0.0' })
    const expected = String(MIN_SERVER) === '0.0.0' ? 'ok' : 'update-server'
    expect((await serverCompatibility(old, 'https://d', '9.0.0')).result).toBe(expected)
  })
})
