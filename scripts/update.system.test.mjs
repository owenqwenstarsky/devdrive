// The real process and terminal helpers of scripts/update, with child processes and the terminal
// replaced by in-memory fakes.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ spawned: [], answer: 'y', closed: 0 }))
vi.mock('node:child_process', () => ({
  spawn: (cmd, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() })
    h.spawned.push({ cmd, args, options, child })
    return child
  },
}))
vi.mock('node:readline/promises', () => ({
  createInterface: () => ({
    question: async () => h.answer,
    close: () => void h.closed++,
  }),
}))

const { system } = await import('./update.mjs')
const last = () => h.spawned.at(-1)

beforeEach(() => {
  h.spawned.length = 0
  h.closed = 0
})
afterEach(() => vi.unstubAllEnvs())

describe('run', () => {
  it('shows the command’s output and adds environment variables', async () => {
    vi.stubEnv('KEEP', 'me')
    const done = system.run('docker', ['compose', 'pull'], { DEVDRIVE_VERSION: '0.1.5' })
    expect(last().options.stdio).toBe('inherit')
    expect(last().options.env).toMatchObject({ KEEP: 'me', DEVDRIVE_VERSION: '0.1.5' })
    last().child.emit('exit', 0)
    await expect(done).resolves.toBeUndefined()
  })
  it('fails with the command and exit code, or when it can’t start', async () => {
    const failed = system.run('git', ['fetch'])
    last().child.emit('exit', 128)
    await expect(failed).rejects.toThrow('git fetch exited with 128')
    const missing = system.run('docker', ['compose'])
    last().child.emit('error', Error('spawn docker ENOENT'))
    await expect(missing).rejects.toThrow('ENOENT')
  })
})

describe('capture', () => {
  it('returns standard output', async () => {
    const done = system.capture('git', ['rev-parse', 'HEAD'])
    expect(last().options.stdio).toEqual(['ignore', 'pipe', 'inherit'])
    last().child.stdout.write('abc')
    last().child.stdout.write('123\n')
    await new Promise((r) => setImmediate(r))
    last().child.emit('exit', 0)
    await expect(done).resolves.toBe('abc123\n')
  })
  it('fails like run does', async () => {
    const failed = system.capture('git', ['status'])
    last().child.emit('exit', 1)
    await expect(failed).rejects.toThrow('git status exited with 1')
    const missing = system.capture('git', ['status'])
    last().child.emit('error', Error('spawn git ENOENT'))
    await expect(missing).rejects.toThrow('ENOENT')
  })
})

describe('confirm', () => {
  const tty = process.stdin.isTTY
  afterEach(() => (process.stdin.isTTY = tty))
  it('accepts only yes, and closes the prompt', async () => {
    process.stdin.isTTY = true
    for (const [answer, expected] of [
      ['y', true],
      ['YES ', true],
      ['', false],
      ['no', false],
      ['yess', false],
    ]) {
      h.answer = answer
      expect(await system.confirm('Update now?')).toBe(expected)
    }
    expect(h.closed).toBe(5)
  })
  it('never assumes yes without a terminal', async () => {
    process.stdin.isTTY = false
    h.answer = 'y'
    expect(await system.confirm('Update now?')).toBe(false)
    expect(h.closed).toBe(0)
  })
})

it('reports the time and waits', async () => {
  expect(system.now()).toBeInstanceOf(Date)
  vi.useFakeTimers()
  const waited = system.sleep(3000)
  vi.advanceTimersByTime(3000)
  await expect(waited).resolves.toBeUndefined()
  vi.useRealTimers()
})
