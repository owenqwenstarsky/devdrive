// The process runner, against a fake child process (nothing is spawned).
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

class Child extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  signals: string[] = []
  kill(signal: string) {
    this.signals.push(signal)
    return true
  }
}
const h = vi.hoisted(() => ({ child: null as unknown as Child, calls: [] as unknown[][] }))
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => {
    h.calls.push(args)
    return h.child
  },
}))
const { KILL_GRACE, spawnRunner, toolEnv } = await import('./run')

beforeEach(() => {
  h.child = new Child()
  h.calls = []
})
afterEach(() => vi.useRealTimers())

test('runs with an argument array and a minimal environment', async () => {
  const p = spawnRunner('yt-dlp', ['--version'], { cwd: '/work' })
  h.child.stdout.emit('data', Buffer.from('2026.12.08\n'))
  h.child.emit('close', 0)
  expect(await p).toEqual({
    code: 0,
    stdout: '2026.12.08\n',
    stderr: '',
    killed: null,
    truncated: false,
  })
  const [command, args, options] = h.calls[0] as [
    string,
    string[],
    { env: Record<string, string>; cwd: string },
  ]
  expect(command).toBe('yt-dlp')
  expect(args).toEqual(['--version'])
  expect(options.cwd).toBe('/work')
  expect(Object.keys(options.env).sort()).toEqual(['HOME', 'LANG', 'PATH'])
  expect(options.env.HOME).toBe('/work')
})

test('toolEnv never passes the worker’s secrets on', () => {
  vi.stubEnv('DATABASE_URL', 'postgres://secret')
  try {
    expect(JSON.stringify(toolEnv('/h'))).not.toContain('secret')
  } finally {
    vi.unstubAllEnvs()
  }
})

test('splits output into lines across chunks and keeps the end of stderr', async () => {
  const lines: string[] = []
  const p = spawnRunner('x', [], { onLine: (l) => lines.push(l) })
  h.child.stdout.emit('data', Buffer.from('one\ntw'))
  h.child.stdout.emit('data', Buffer.from('o\r\nthree\rfour'))
  h.child.stderr.emit('data', Buffer.from('ERROR: bad\n'))
  h.child.emit('close', 1)
  const r = await p
  expect(lines).toEqual(['one', 'two', 'three', 'ERROR: bad'])
  expect(r).toMatchObject({ code: 1, stderr: 'ERROR: bad\n' })
  const big = spawnRunner('x', [])
  h.child = h.child as Child
  h.child.stderr.emit('data', Buffer.from('a'.repeat(70000) + 'END'))
  h.child.emit('close', 1)
  const tail = (await big).stderr
  expect(tail.length).toBe(65536)
  expect(tail.endsWith('END')).toBe(true)
})

test('drops stdout past the limit', async () => {
  const p = spawnRunner('x', [], { maxStdout: 4 })
  h.child.stdout.emit('data', Buffer.from('abc'))
  h.child.stdout.emit('data', Buffer.from('def'))
  h.child.emit('close', 0)
  expect(await p).toMatchObject({ stdout: 'abc', truncated: true })
})

test('kills a stalled process, then forces it', async () => {
  vi.useFakeTimers()
  const p = spawnRunner('x', [], { stallMs: 1000 })
  vi.advanceTimersByTime(500)
  h.child.stdout.emit('data', Buffer.from('still here\n'))
  vi.advanceTimersByTime(900)
  expect(h.child.signals).toEqual([])
  vi.advanceTimersByTime(200)
  expect(h.child.signals).toEqual(['SIGTERM'])
  vi.advanceTimersByTime(KILL_GRACE)
  expect(h.child.signals).toEqual(['SIGTERM', 'SIGKILL'])
  h.child.emit('close', null)
  expect(await p).toMatchObject({ killed: 'stalled', code: null })
})

test('a timeout or an abort kills it once', async () => {
  vi.useFakeTimers()
  const t = spawnRunner('x', [], { timeoutMs: 100 })
  vi.advanceTimersByTime(100)
  h.child.emit('close', null)
  expect((await t).killed).toBe('timeout')
  h.child = new Child()
  const c = new AbortController()
  const a = spawnRunner('x', [], { signal: c.signal })
  c.abort()
  c.abort()
  h.child.emit('close', null)
  expect((await a).killed).toBe('aborted')
  expect(h.child.signals).toEqual(['SIGTERM'])
  h.child = new Child()
  const already = spawnRunner('x', [], { signal: c.signal })
  h.child.emit('close', null)
  expect((await already).killed).toBe('aborted')
})

test('a command that can’t start rejects', async () => {
  const p = spawnRunner('missing', [])
  h.child.emit('error', Object.assign(Error('spawn missing ENOENT'), { code: 'ENOENT' }))
  await expect(p).rejects.toThrow('ENOENT')
})
