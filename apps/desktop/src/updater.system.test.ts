// @vitest-environment node
// The updater's real download, unpack and install steps, with the disk, child processes and network
// replaced by in-memory fakes. Nothing touches the disk, runs a process or opens a connection.
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  dirs: new Map<string, string[]>(),
  files: new Map<string, { data: string; mode?: number }>(),
  removed: [] as string[],
  readonly: new Set<string>(),
  exec: [] as [string, string[]][],
  plist: {
    CFBundleIdentifier: 'local.devdrive.desktop',
    CFBundleShortVersionString: '0.1.60',
  } as Record<string, string>,
  unpacked: ['DevDrive.app'],
  spawned: [] as { cmd: string; args: string[]; options: Record<string, unknown>; unref: () => void }[],
  closed: [] as number[],
}))

vi.mock('node:fs/promises', () => ({
  constants: { W_OK: 2 },
  access: async (path: string) => {
    if (h.readonly.has(path)) throw Object.assign(Error('EACCES'), { code: 'EACCES' })
  },
  mkdir: async () => {},
  readdir: async (dir: string) => {
    const entries = h.dirs.get(dir)
    if (!entries) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
    return entries
  },
  rm: async (path: string) => void h.removed.push(path),
  writeFile: async (path: string, data: string, options: { mode: number }) =>
    void h.files.set(path, { data, mode: options.mode }),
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
          h.files.set(path, { data: Buffer.concat(chunks).toString() })
          done()
        },
      })
    },
    openSync: () => 7,
    closeSync: (fd: number) => void h.closed.push(fd),
  }
})
vi.mock('node:child_process', () => ({
  execFile: (
    file: string,
    args: string[],
    _options: unknown,
    done: (e: Error | null, out?: string) => void,
  ) => {
    h.exec.push([file, args])
    if (file === '/usr/bin/ditto') {
      h.dirs.set(args[3], h.unpacked)
      return done(null, '')
    }
    if (file === '/usr/bin/plutil') {
      const value = h.plist[args[1]]
      return value === undefined ? done(Error('No value')) : done(null, value + '\n')
    }
    done(Error('unexpected ' + file))
  },
  spawn: (cmd: string, args: string[], options: Record<string, unknown>) => {
    const child = { cmd, args, options, unref: vi.fn() }
    h.spawned.push(child)
    return child
  },
}))

const { systemSteps, INSTALL_SCRIPT } = await import('./updater')

const root = '/data/updates'
const body = 'zip bytes'
const manifest = (
  zip = { size: body.length, sha256: createHash('sha256').update(body).digest('hex') },
) => ({
  version: '0.1.60',
  commit: 'abc',
  publishedAt: '',
  zip: { name: 'DevDrive-0.1.60-arm64.zip', ...zip },
  dmg: { name: 'DevDrive-0.1.60-arm64.dmg', size: 1, sha256: 'b'.repeat(64) },
})
const get = vi.fn(async () => new Response(body))
const steps = (bundle: string | null = '/Applications/DevDrive.app') =>
  systemSteps({ root, get, bundle })

beforeEach(() => {
  h.dirs.clear()
  h.files.clear()
  h.removed.length = 0
  h.readonly.clear()
  h.exec.length = 0
  h.spawned.length = 0
  h.closed.length = 0
  h.unpacked = ['DevDrive.app']
  h.plist = { CFBundleIdentifier: 'local.devdrive.desktop', CFBundleShortVersionString: '0.1.60' }
  get.mockClear()
})

describe('cleanup', () => {
  it('removes leftovers but keeps the install log', async () => {
    h.dirs.set(root, ['0.1.59', 'install.sh', 'install.log'])
    await steps().cleanup()
    expect(h.removed).toEqual([root + '/0.1.59', root + '/install.sh'])
  })
  it('does nothing when there is no updates folder', async () => {
    await steps().cleanup()
    expect(h.removed).toEqual([])
  })
})

describe('writable', () => {
  it('needs both the bundle and its folder to be writable', async () => {
    expect(await steps().writable()).toBe(true)
    h.readonly.add('/Applications')
    expect(await steps().writable()).toBe(false)
    h.readonly.clear()
    h.readonly.add('/Applications/DevDrive.app')
    expect(await steps().writable()).toBe(false)
    expect(await steps(null).writable()).toBe(false)
  })
})

describe('prepare', () => {
  const dir = root + '/0.1.60'
  it('downloads, verifies, unpacks and checks the bundle', async () => {
    const progress = vi.fn()
    const app = await steps().prepare(manifest(), progress)
    expect(app).toBe(dir + '/unpacked/DevDrive.app')
    expect(get).toHaveBeenCalledWith(
      'https://github.com/owenqwenstarsky/devdrive/releases/download/v0.1.60/DevDrive-0.1.60-arm64.zip',
      expect.objectContaining({ redirect: 'follow' }),
    )
    expect(progress).toHaveBeenLastCalledWith(1)
    expect(h.files.get(dir + '/DevDrive-0.1.60-arm64.zip')!.data).toBe(body)
    expect(h.exec[0]).toEqual([
      '/usr/bin/ditto',
      ['-x', '-k', dir + '/DevDrive-0.1.60-arm64.zip', dir + '/unpacked'],
    ])
    expect(h.exec.slice(1).map(([, args]) => args[1])).toEqual([
      'CFBundleIdentifier',
      'CFBundleShortVersionString',
    ])
    expect(h.removed).toContain(dir + '/DevDrive-0.1.60-arm64.zip')
    expect(h.files.get(root + '/install.sh')).toEqual({ data: INSTALL_SCRIPT, mode: 0o700 })
  })
  it('refuses failed and altered downloads before unpacking', async () => {
    get.mockResolvedValueOnce(new Response('missing', { status: 404 }))
    await expect(steps().prepare(manifest(), () => {})).rejects.toThrow('answered 404')
    await expect(
      steps().prepare(manifest({ size: body.length, sha256: 'c'.repeat(64) }), () => {}),
    ).rejects.toThrow('checksum')
    expect(h.exec).toEqual([])
  })
  it('refuses archives without exactly one app', async () => {
    h.unpacked = []
    await expect(steps().prepare(manifest(), () => {})).rejects.toThrow('does not contain the app')
    h.unpacked = ['DevDrive.app', 'Other.app']
    await expect(steps().prepare(manifest(), () => {})).rejects.toThrow('does not contain the app')
  })
  it('refuses another app or the wrong version', async () => {
    h.plist.CFBundleIdentifier = 'com.example.other'
    await expect(steps().prepare(manifest(), () => {})).rejects.toThrow('not DevDrive')
    h.plist.CFBundleIdentifier = 'local.devdrive.desktop'
    h.plist.CFBundleShortVersionString = '0.1.59'
    await expect(steps().prepare(manifest(), () => {})).rejects.toThrow('wrong version')
    expect(h.files.has(root + '/install.sh')).toBe(false)
  })
})

describe('install', () => {
  it('starts the detached helper with every path as an argument', () => {
    steps().install('/data/updates/0.1.60/unpacked/DevDrive.app', true)
    const [child] = h.spawned
    expect(child.cmd).toBe('/bin/sh')
    expect(child.args).toEqual([
      root + '/install.sh',
      String(process.pid),
      '/Applications/DevDrive.app',
      '/data/updates/0.1.60/unpacked/DevDrive.app',
      '1',
    ])
    expect(child.options).toEqual({ detached: true, stdio: ['ignore', 7, 7] })
    expect(child.unref).toHaveBeenCalled()
    expect(h.closed).toEqual([7])
    steps().install('/x.app', false)
    expect(h.spawned[1].args[4]).toBe('0')
  })
  it('does nothing outside an app bundle', () => {
    steps(null).install('/x.app', true)
    expect(h.spawned).toEqual([])
  })
})
