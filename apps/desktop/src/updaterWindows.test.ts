// @vitest-environment node
// Updating on Windows: the manifest, and the download and install steps with the disk, network and
// installer replaced by in-memory fakes. Nothing touches the disk or runs.
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  files: new Map<string, string>(),
  denied: new Set<string>(),
  removed: [] as string[],
  made: [] as string[],
  entries: [] as string[],
  spawned: [] as { cmd: string; args: string[]; options: unknown; on: any; unref: any }[],
}))
vi.mock('node:fs/promises', () => ({
  constants: { F_OK: 0, W_OK: 2 },
  access: async (path: string) => {
    if (h.denied.has(path)) throw Error('denied')
  },
  mkdir: async (path: string) => void h.made.push(path),
  readdir: async () => h.entries,
  rm: async (path: string) => void h.removed.push(path),
}))
vi.mock('node:fs', async () => {
  const { Writable } = await import('node:stream')
  return {
    createWriteStream: (path: string) => {
      const chunks: Buffer[] = []
      return new Writable({
        write(chunk: Buffer, _encoding, done) {
          chunks.push(chunk)
          done()
        },
        final(done) {
          h.files.set(path, Buffer.concat(chunks).toString())
          done()
        },
      })
    },
  }
})
vi.mock('node:child_process', () => ({
  spawn: (cmd: string, args: string[], options: unknown) => {
    const child = { cmd, args, options, on: vi.fn(), unref: vi.fn() }
    h.spawned.push(child)
    return child
  },
}))
const { WINDOWS_RELEASES, windowsBlocker, windowsSteps } = await import('./updaterWindows')

const root = 'C:\\Users\\me\\AppData\\Roaming\\devdrive\\updates'
const folder = 'C:\\Users\\me\\AppData\\Local\\Programs\\devdrive'
const body = 'installer bytes'
const manifest = (version = '0.6.0', sha256 = createHash('sha256').update(body).digest('hex')) => ({
  version,
  commit: 'abc',
  publishedAt: '2026-12-22T10:00:00Z',
  exe: { name: `DevDrive-Setup-${version}-x64.exe`, size: body.length, sha256 },
})
const get = vi.fn(async () => new Response(body))
const steps = () => windowsSteps({ root, get, execPath: folder + '\\DevDrive.exe' })
beforeEach(() => {
  h.files.clear()
  h.denied.clear()
  h.removed.length = h.made.length = h.entries.length = h.spawned.length = 0
  get.mockClear()
})

describe('the manifest', () => {
  it('is the one the release workflow writes', () => {
    expect(WINDOWS_RELEASES.url).toMatch(/\/releases\/latest\/download\/latest-win\.json$/)
    expect(WINDOWS_RELEASES.parse(manifest())).toEqual(manifest())
  })
  it('is refused when the version, name or checksum don’t line up', () => {
    const m = manifest()
    for (const bad of [
      { ...m, version: 'dev' },
      { ...m, version: '0.6.1' },
      { ...m, exe: { ...m.exe, name: '..\\evil.exe' } },
      { ...m, exe: { ...m.exe, sha256: 'x' } },
      { ...m, exe: undefined },
    ])
      expect(() => WINDOWS_RELEASES.parse(bad)).toThrow()
  })
})

it('only a copy the installer set up, in a writable folder, updates itself', async () => {
  const ok = { packaged: true, installed: true, writable: true }
  expect(windowsBlocker(ok)).toBeNull()
  expect(windowsBlocker({ ...ok, packaged: false })).toBe('development')
  expect(windowsBlocker({ ...ok, installed: false })).toBe('uninstalled')
  expect(windowsBlocker({ ...ok, writable: false })).toBe('readonly')
  expect([await steps().installed(), await steps().writable()]).toEqual([true, true])
  h.denied.add(folder + '\\Uninstall DevDrive.exe').add(folder)
  expect([await steps().installed(), await steps().writable()]).toEqual([false, false])
})

describe('prepare', () => {
  const exe = root + '\\0.6.0\\DevDrive-Setup-0.6.0-x64.exe'
  it('clears earlier updates, then downloads and verifies the installer', async () => {
    h.entries.push('0.5.0')
    const progress = vi.fn()
    expect(await steps().prepare(manifest(), progress)).toBe(exe)
    expect(h.removed).toHaveLength(1)
    expect(h.made).toEqual([root + '\\0.6.0'])
    expect(h.files.get(exe)).toBe(body)
    expect(progress).toHaveBeenLastCalledWith(1)
    expect(get).toHaveBeenCalledWith(
      'https://github.com/owenqwenstarsky/devdrive/releases/download/v0.6.0/DevDrive-Setup-0.6.0-x64.exe',
      expect.anything(),
    )
  })
  it('refuses failed and altered downloads', async () => {
    get.mockResolvedValueOnce(new Response('', { status: 404 }))
    await expect(steps().prepare(manifest(), () => {})).rejects.toThrow('answered 404')
    await expect(steps().prepare(manifest('0.6.0', 'c'.repeat(64)), () => {})).rejects.toThrow(
      'checksum',
    )
  })
})

it('installs silently from outside the app’s folder, reopening only when asked', () => {
  const exe = root + '\\0.6.0\\setup.exe'
  steps().install(exe, true)
  steps().install(exe, false)
  const [a, b] = h.spawned
  expect(a).toMatchObject({
    cmd: exe,
    args: ['--updated', '/S', '--force-run'],
    options: { cwd: root + '\\0.6.0', detached: true, stdio: 'ignore' },
  })
  expect(b.args).toEqual(['--updated', '/S'])
  expect(a.unref).toHaveBeenCalled()
  // A blocked installer must not bring the quitting app down with an unhandled error.
  expect(a.on).toHaveBeenCalledWith('error', expect.any(Function))
  expect(a.on.mock.calls[0][1]()).toBeUndefined()
})
