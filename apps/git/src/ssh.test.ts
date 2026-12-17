// @vitest-environment node
// Git over SSH: only signed ed25519 public keys of user `git` that match a stored SSH credential get
// in, and only `git-upload-pack` / `git-receive-pack` for a well-formed repository path run, with the
// repository access check done by transport(). ssh2, the database and git are fakes.
import { EventEmitter } from 'node:events'
import { Duplex, PassThrough } from 'node:stream'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  servers: [] as { options: any; onClient: (client: any) => void; port?: number }[],
  credential: { id: 'cred' } as unknown,
  dbError: false,
  children: [] as any[],
}))
vi.mock('ssh2', () => ({
  default: {
    Server: class {
      options: unknown
      onClient: (client: unknown) => void
      port?: number
      constructor(options: unknown, onClient: (client: unknown) => void) {
        this.options = options
        this.onClient = onClient
        h.servers.push(this as never)
      }
      listen(port: number) {
        this.port = port
      }
    },
    utils: {
      parseKey: (data: Buffer) =>
        data.toString() === 'garbage'
          ? Error('Unsupported key')
          : { verify: (_blob: Buffer, signature: Buffer) => signature.toString() === 'valid' },
    },
  },
}))
vi.mock('node:fs', () => ({ readFileSync: (path: string) => Buffer.from('host key at ' + path) }))
vi.mock('../../../packages/database/src/client', () => ({
  db: {
    credential: {
      findFirst: vi.fn(async () => {
        if (h.dbError) throw Error('db down')
        return h.credential
      }),
    },
  },
}))
vi.mock('../../../packages/auth/src/server', () => ({ hash: (s: string) => 'hash:' + s }))
vi.mock('../../../packages/domain/src/git', () => ({
  transport: vi.fn(async (remote: string, _key: string, _kind: string, push: boolean) => {
    if (remote.startsWith('denied/')) throw Error('Invalid Git credential')
    if (remote.startsWith('_mount/'))
      return {
        id: 'm1',
        mount: { root: 'media', path: 'code/app', bare: false, device: '1', inode: '2' },
      }
    return { id: push ? 'item-push' : 'item-pull' }
  }),
}))
vi.mock('./repository', () => {
  const child = () => {
    const c = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    })
    h.children.push(c)
    return c
  }
  return {
    repository: vi.fn(async (id: string) => '/data/git/' + id),
    pack: vi.fn(child),
    mountedRepository: vi.fn(async (r: { path: string }) => '/mounts/media/' + r.path + '/.git'),
    packMounted: vi.fn(child),
  }
})

const { db } = await import('../../../packages/database/src/client')
const { transport } = await import('../../../packages/domain/src/git')
const repository = await import('./repository')
const { ssh } = await import('./ssh')

const KEY = Buffer.from('ed25519-public-key')
const IDENTITY = KEY.toString('base64')
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
}

function connect() {
  const client = new EventEmitter()
  h.servers.at(-1)!.onClient(client)
  const authenticate = async (over: Record<string, unknown> = {}) => {
    const ctx = {
      method: 'publickey',
      username: 'git',
      key: { algo: 'ssh-ed25519', data: KEY },
      blob: Buffer.from('blob'),
      signature: Buffer.from('valid'),
      hashAlgo: undefined,
      accept: vi.fn(),
      reject: vi.fn(),
      ...over,
    }
    client.emit('authentication', ctx)
    await flush()
    return ctx
  }
  const exec = async (command: string) => {
    client.emit('ready')
    const session = new EventEmitter()
    client.emit('session', () => session)
    // The SSH channel: what the client sends is readable, what it receives is written.
    const received: Buffer[] = []
    const channel = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        received.push(chunk)
        done()
      },
    })
    const stream = Object.assign(channel, { received, stderr: new PassThrough(), exit: vi.fn() })
    const accept = vi.fn(() => stream)
    const reject = vi.fn()
    session.emit('exec', accept, reject, { command })
    await flush()
    return { accept, reject, stream }
  }
  return { client, authenticate, exec }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.servers = []
  h.credential = { id: 'cred' }
  h.dbError = false
  h.children = []
  ssh('/keys/host')
})

test('listens on port 2222 with the configured host key', () => {
  const [server] = h.servers
  expect(server.port).toBe(2222)
  expect(server.options.hostKeys.map(String)).toEqual(['host key at /keys/host'])
})

describe('authentication', () => {
  test('only public keys of user git with ed25519 are considered', async () => {
    const { authenticate } = connect()
    for (const over of [
      { method: 'password' },
      { username: 'root' },
      { key: { algo: 'ssh-rsa', data: KEY } },
    ]) {
      const ctx = await authenticate(over)
      expect(ctx.reject).toHaveBeenCalledWith(['publickey'])
      expect(ctx.accept).not.toHaveBeenCalled()
    }
    expect(db.credential.findFirst).not.toHaveBeenCalled()
  })

  test('unparseable keys and bad signatures are rejected', async () => {
    const { authenticate } = connect()
    const garbage = await authenticate({ key: { algo: 'ssh-ed25519', data: Buffer.from('garbage') } })
    expect(garbage.reject).toHaveBeenCalledWith()
    const forged = await authenticate({ signature: Buffer.from('forged') })
    expect(forged.reject).toHaveBeenCalledWith()
    expect(forged.accept).not.toHaveBeenCalled()
    expect(db.credential.findFirst).not.toHaveBeenCalled()
  })

  test('the key query without a signature is answered so the client signs', async () => {
    const { authenticate, exec } = connect()
    const ctx = await authenticate({ signature: undefined })
    expect(ctx.accept).toHaveBeenCalled()
    expect(db.credential.findFirst).not.toHaveBeenCalled()
    // Not authenticated yet: no commands.
    const { reject, accept } = await exec("git-upload-pack 'team/app.git'")
    expect(reject).toHaveBeenCalled()
    expect(accept).not.toHaveBeenCalled()
  })

  test('a signed key is accepted only when it is a stored SSH credential', async () => {
    const { authenticate } = connect()
    const ok = await authenticate()
    expect(db.credential.findFirst).toHaveBeenCalledWith({
      where: { id: 'hash:' + IDENTITY, kind: 'ssh' },
    })
    expect(ok.accept).toHaveBeenCalled()
    h.credential = null
    const unknown = await authenticate()
    expect(unknown.reject).toHaveBeenCalled()
    expect(unknown.accept).not.toHaveBeenCalled()
    h.dbError = true
    const failed = await authenticate()
    expect(failed.reject).toHaveBeenCalled()
  })

  test('client errors are swallowed', () => {
    const { client } = connect()
    expect(() => client.emit('error', Error('ECONNRESET'))).not.toThrow()
  })
})

describe('commands', () => {
  test('clone runs upload-pack for the repository the key may read', async () => {
    const { authenticate, exec } = connect()
    await authenticate()
    const { accept, stream } = await exec("git-upload-pack '/team/app.git'")
    expect(transport).toHaveBeenCalledWith('team/app.git', IDENTITY, 'ssh', false)
    expect(repository.repository).toHaveBeenCalledWith('item-pull')
    expect(repository.pack).toHaveBeenCalledWith('/data/git/item-pull', false, [])
    expect(accept).toHaveBeenCalled()

    const [child] = h.children
    const errors: Buffer[] = []
    stream.stderr.on('data', (c: Buffer) => errors.push(c))
    child.stdout.write('pack data')
    child.stderr.write('progress')
    stream.push('want ref')
    await flush()
    expect(Buffer.concat(stream.received).toString()).toBe('pack data')
    expect(Buffer.concat(errors).toString()).toBe('progress')
    expect(child.stdin.read().toString()).toBe('want ref')

    child.emit('close', 0)
    expect(stream.exit).toHaveBeenCalledWith(0)
    await flush()
    stream.emit('close')
    expect(child.kill).toHaveBeenCalled()
  })

  test('push runs receive-pack and a killed git exits with 1', async () => {
    const { authenticate, exec } = connect()
    await authenticate()
    const { stream } = await exec("git-receive-pack 'team/app.git'")
    expect(transport).toHaveBeenCalledWith('team/app.git', IDENTITY, 'ssh', true)
    expect(repository.pack).toHaveBeenCalledWith('/data/git/item-push', true, [])
    const [child] = h.children
    expect(() => child.stdin.emit('error', Error('EPIPE'))).not.toThrow()
    child.emit('close', null)
    expect(stream.exit).toHaveBeenCalledWith(1)
  })

  test('repositories in mounted folders are cloned with hardened upload-pack', async () => {
    const { authenticate, exec } = connect()
    await authenticate()
    const id = '0b6f4c3e-9a51-4c5e-9d0e-3f1a2b3c4d5e'
    const { accept, stream } = await exec("git-upload-pack '_mount/" + id + ".git'")
    expect(transport).toHaveBeenCalledWith('_mount/' + id + '.git', IDENTITY, 'ssh', false)
    expect(repository.mountedRepository).toHaveBeenCalledWith({
      root: 'media',
      path: 'code/app',
      bare: false,
      device: '1',
      inode: '2',
    })
    expect(repository.repository).not.toHaveBeenCalled()
    expect(repository.pack).not.toHaveBeenCalled()
    expect(repository.packMounted).toHaveBeenCalledWith('/mounts/media/code/app/.git', [])
    expect(accept).toHaveBeenCalled()
    h.children[0].emit('close', 0)
    expect(stream.exit).toHaveBeenCalledWith(0)
  })

  test('a mounted repository that no longer resolves is refused without starting git', async () => {
    vi.mocked(repository.mountedRepository).mockRejectedValueOnce(Error('changed on the host'))
    const { authenticate, exec } = connect()
    await authenticate()
    const { reject, accept } = await exec(
      "git-upload-pack '_mount/0b6f4c3e-9a51-4c5e-9d0e-3f1a2b3c4d5e.git'",
    )
    expect(reject).toHaveBeenCalled()
    expect(accept).not.toHaveBeenCalled()
    expect(repository.packMounted).not.toHaveBeenCalled()
  })

  test('other commands and malformed repository paths are refused', async () => {
    const { authenticate, exec } = connect()
    await authenticate()
    for (const command of [
      'sh -c id',
      "git-upload-pack 'team/app'",
      "git-upload-pack '../../etc/passwd.git'",
      "git-upload-pack 'team/app.git'; rm -rf /",
      "git-upload-archive 'team/app.git'",
      "git-upload-pack 'Team/App.git'",
    ]) {
      const { reject, accept } = await exec(command)
      expect(reject).toHaveBeenCalled()
      expect(accept).not.toHaveBeenCalled()
    }
    expect(transport).not.toHaveBeenCalled()
  })

  test('repositories the key may not use are refused without starting git', async () => {
    const { authenticate, exec } = connect()
    await authenticate()
    const { reject, accept } = await exec("git-receive-pack 'denied/app.git'")
    expect(reject).toHaveBeenCalled()
    expect(accept).not.toHaveBeenCalled()
    expect(repository.pack).not.toHaveBeenCalled()
  })
})
