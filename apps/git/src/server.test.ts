// @vitest-environment node
// The internal Git HTTP service: shared-secret check, the JSON RPC endpoint and smart-HTTP pack
// transport (ref advertisement and pack exchange). Requests and responses are in-memory streams;
// git itself and the listener are fakes.
import { PassThrough, Readable, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Fault } from '../../../packages/domain/src/policy'

const SECRET = 'x'.repeat(24)
const h = vi.hoisted(() => ({
  handler: undefined as undefined | ((req: unknown, res: unknown) => Promise<void>),
  listen: [] as unknown[],
  secretError: undefined as undefined | Error,
  procs: [] as any[],
}))
vi.mock('node:http', () => ({
  createServer: (handler: (req: unknown, res: unknown) => Promise<void>) => {
    h.handler = handler
    return { listen: (...args: unknown[]) => void h.listen.push(args) }
  },
}))
vi.mock('../../../packages/domain/src/git', () => ({
  gitSecret: () => {
    if (h.secretError) throw h.secretError
    return 'x'.repeat(24)
  },
}))
vi.mock('./ssh', () => ({ ssh: vi.fn() }))
vi.mock('./repository', () => ({
  execute: vi.fn(async (input: unknown) => ({ echo: input })),
  repository: vi.fn(async (id: string) => {
    if (id === 'bad') throw Error('Invalid id')
    return '/data/git/' + id
  }),
  pack: vi.fn(() => {
    const proc = {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: { resume: vi.fn() },
      kill: vi.fn(),
    }
    h.procs.push(proc)
    return proc
  }),
  mountedRepository: vi.fn(async (repo: { path: string }) => {
    if (repo.path === 'gone') throw Error('Missing repository')
    return '/mounts/media/' + repo.path + '/.git'
  }),
  packMounted: vi.fn(() => {
    const proc = {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: { resume: vi.fn() },
      kill: vi.fn(),
    }
    h.procs.push(proc)
    return proc
  }),
}))

const repository = await import('./repository')
const { ssh } = await import('./ssh')
const server = await import('./server')

class Res extends Writable {
  statusCode = 200
  headersSent = false
  headers: Record<string, string> = {}
  chunks: Buffer[] = []
  constructor() {
    super({
      write: (chunk: Buffer, _encoding, done) => {
        this.headersSent = true
        this.chunks.push(Buffer.from(chunk))
        done()
      },
    })
  }
  writeHead(status: number) {
    this.statusCode = status
    this.headersSent = true
    return this
  }
  setHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value
  }
  get text() {
    return Buffer.concat(this.chunks).toString()
  }
}
function request(url: string, body: string[] = [], authorization = SECRET) {
  return Object.assign(Readable.from(body.map((s) => Buffer.from(s))), {
    url,
    headers: { authorization },
  })
}
async function serve(req: Readable, handler = server.gitService(SECRET)) {
  const res = new Res()
  await handler(req as never, res as never)
  return res
}
const finished = (res: Res) => new Promise((r) => (res.writableFinished ? r(null) : res.on('finish', r)))

beforeEach(() => {
  vi.clearAllMocks()
  h.procs = []
  h.secretError = undefined
  delete process.env.SSH_HOST_KEY
})
afterEach(() => {
  delete process.env.SSH_HOST_KEY
})

describe('startup', () => {
  test('loading the module serves on port 4100 with the configured secret', async () => {
    expect(h.listen).toEqual([[4100]])
    const res = await serve(request('/rpc', ['{}'], 'wrong'), h.handler)
    expect(res.statusCode).toBe(403)
    const ok = await serve(request('/rpc', ['{}']), h.handler)
    expect(ok.text).toBe('{"echo":{}}')
  })

  test('SSH starts only when a host key is configured', () => {
    server.start()
    expect(ssh).not.toHaveBeenCalled()
    process.env.SSH_HOST_KEY = '/keys/host'
    server.start()
    expect(ssh).toHaveBeenCalledWith('/keys/host')
  })

  test('refuses to start without a valid secret', () => {
    h.listen = []
    h.secretError = Error('Configure Git secret')
    expect(() => server.start()).toThrow('Configure Git secret')
    expect(h.listen).toEqual([])
  })
})

describe('requests', () => {
  test('anything without the shared secret is refused', async () => {
    for (const auth of ['', 'wrong', SECRET + 'x']) {
      const res = await serve(request('/rpc', ['{}'], auth))
      expect(res.statusCode).toBe(403)
    }
    expect(repository.execute).not.toHaveBeenCalled()
    expect(repository.repository).not.toHaveBeenCalled()
  })

  test('RPC runs the JSON operation from a streamed body', async () => {
    const res = await serve(request('/rpc', ['{"id":"r1",', '"op":"browse"}']))
    expect(repository.execute).toHaveBeenCalledWith({ id: 'r1', op: 'browse' })
    expect(JSON.parse(res.text)).toEqual({ echo: { id: 'r1', op: 'browse' } })
  })

  test('RPC bodies over 32,000 characters, invalid JSON and failed operations return 409', async () => {
    const big = await serve(request('/rpc', ['{"x":"' + 'a'.repeat(32000) + '"}']))
    expect(big.statusCode).toBe(409)
    expect(repository.execute).not.toHaveBeenCalled()
    const invalid = await serve(request('/rpc', ['{nope']))
    expect(invalid.statusCode).toBe(409)
    vi.mocked(repository.execute).mockRejectedValueOnce(Error('conflict'))
    const failed = await serve(request('/rpc', ['{}']))
    expect(failed.statusCode).toBe(409)
    expect(failed.text).toBe('')
  })

  test('refusals the service explains carry their status and message', async () => {
    vi.mocked(repository.execute).mockRejectedValueOnce(new Fault('Missing file', 404))
    const res = await serve(request('/rpc', ['{}']))
    expect(res.statusCode).toBe(404)
    expect(JSON.parse(res.text)).toEqual({ error: 'Missing file' })
  })

  test('ref advertisement sends the service header line and closes git input', async () => {
    const res = await serve(request('/repo-id/git-upload-pack/info'))
    expect(repository.repository).toHaveBeenCalledWith('repo-id')
    expect(repository.pack).toHaveBeenCalledWith('/data/git/repo-id', false, [
      '--stateless-rpc',
      '--advertise-refs',
    ])
    expect(res.headers['content-type']).toBe('application/x-git-upload-pack-advertisement')
    const [proc] = h.procs
    expect(proc.stdin.writableEnded).toBe(true)
    expect(proc.stderr.resume).toHaveBeenCalled()
    proc.stdout.end('refs')
    await finished(res)
    expect(res.text).toBe('001e# service=git-upload-pack\n0000refs')
  })

  test('pack exchange pipes the request into git and git output back', async () => {
    const req = request('/repo-id/git-receive-pack/rpc', ['PACK', 'DATA'])
    const res = await serve(req)
    expect(repository.pack).toHaveBeenCalledWith('/data/git/repo-id', true, ['--stateless-rpc'])
    expect(res.headers['content-type']).toBe('application/x-git-receive-pack-result')
    const [proc] = h.procs
    const input: Buffer[] = []
    for await (const chunk of proc.stdin) input.push(chunk)
    expect(Buffer.concat(input).toString()).toBe('PACKDATA')
    expect(proc.kill).not.toHaveBeenCalled()
    proc.stdout.end('result')
    await finished(res)
    expect(res.text).toBe('result')
    await new Promise((r) => setImmediate(r))
    expect(proc.kill).toHaveBeenCalled()
  })

  test('git input errors (a client that disconnects) are ignored', async () => {
    await serve(request('/repo-id/git-upload-pack/rpc', ['x']))
    const [proc] = h.procs
    expect(() => proc.stdin.emit('error', Error('EPIPE'))).not.toThrow()
  })

  test('invalid repositories return 409', async () => {
    const res = await serve(request('/bad/git-upload-pack/info'))
    expect(res.statusCode).toBe(409)
    expect(repository.pack).not.toHaveBeenCalled()
  })

  test('a failure after the response started only ends it', async () => {
    vi.mocked(repository.pack).mockImplementationOnce(() => {
      const proc = {
        stdin: {
          end: () => {
            throw Error('spawn failed')
          },
        },
      }
      return proc as never
    })
    const res = await serve(request('/repo-id/git-upload-pack/info'))
    expect(res.statusCode).toBe(200)
    expect(res.writableEnded).toBe(true)
    expect(res.text).toBe('001e# service=git-upload-pack\n0000')
  })
})

describe('repositories in mounted folders', () => {
  const where = { root: 'media', path: 'code/app', bare: false, device: '1', inode: '42' }
  const header = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64')
  const mounted = (url: string, value: unknown = where, body: string[] = []) => {
    const req = request(url, body)
    ;(req.headers as Record<string, string>)['x-devdrive-repo'] = header(value)
    return req
  }

  test('clones run hardened upload-pack against the resolved Git directory', async () => {
    const res = await serve(mounted('/_mount/git-upload-pack/info'))
    expect(repository.mountedRepository).toHaveBeenCalledWith(where)
    expect(repository.repository).not.toHaveBeenCalled()
    expect(repository.pack).not.toHaveBeenCalled()
    expect(repository.packMounted).toHaveBeenCalledWith('/mounts/media/code/app/.git', [
      '--stateless-rpc',
      '--advertise-refs',
    ])
    expect(res.headers['content-type']).toBe('application/x-git-upload-pack-advertisement')
    h.procs[0].stdout.end('refs')
    await finished(res)
    expect(res.text).toBe('001e# service=git-upload-pack\n0000refs')
  })

  test('pushes are refused before anything is resolved', async () => {
    for (const mode of ['info', 'rpc']) {
      const res = await serve(mounted('/_mount/git-receive-pack/' + mode))
      expect(res.statusCode).toBe(409)
    }
    expect(repository.mountedRepository).not.toHaveBeenCalled()
    expect(repository.packMounted).not.toHaveBeenCalled()
    expect(repository.pack).not.toHaveBeenCalled()
  })

  test('a missing, malformed or oversized location is refused', async () => {
    const bad = [
      undefined,
      { ...where, root: '' },
      { ...where, bare: 'no' },
      { ...where, path: 'x'.repeat(5000) },
      { ...where, inode: undefined },
    ]
    for (const value of bad) {
      const req = request('/_mount/git-upload-pack/info')
      if (value !== undefined) (req.headers as Record<string, string>)['x-devdrive-repo'] = header(value)
      expect((await serve(req)).statusCode).toBe(409)
    }
    const garbage = request('/_mount/git-upload-pack/info')
    ;(garbage.headers as Record<string, string>)['x-devdrive-repo'] = 'not base64 json'
    expect((await serve(garbage)).statusCode).toBe(409)
    expect(repository.mountedRepository).not.toHaveBeenCalled()
  })

  test('a repository that cannot be resolved returns 409 without starting git', async () => {
    const res = await serve(mounted('/_mount/git-upload-pack/rpc', { ...where, path: 'gone' }))
    expect(res.statusCode).toBe(409)
    expect(repository.packMounted).not.toHaveBeenCalled()
  })

  test('the location header still needs the shared secret', async () => {
    const req = request('/_mount/git-upload-pack/info', [], 'wrong')
    ;(req.headers as Record<string, string>)['x-devdrive-repo'] = header(where)
    expect((await serve(req)).statusCode).toBe(403)
    expect(repository.mountedRepository).not.toHaveBeenCalled()
  })
})
