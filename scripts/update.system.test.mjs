// The real process and terminal helpers of scripts/update, with child processes and the terminal
// replaced by in-memory fakes.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ spawned: [], answer: 'y', closed: 0 }))
vi.mock('node:child_process', () => ({
  spawn: (cmd, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: options.stdio?.[2] === 'pipe' ? new PassThrough() : null,
    })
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
    last().child.emit('close', 0)
    await expect(done).resolves.toBeUndefined()
  })
  it('fails with the command and exit code, or when it can’t start', async () => {
    const failed = system.run('git', ['fetch'])
    last().child.emit('close', 128)
    await expect(failed).rejects.toThrow('git fetch exited with 128')
    const missing = system.run('docker', ['compose'])
    last().child.emit('error', Error('spawn docker ENOENT'))
    await expect(missing).rejects.toThrow('ENOENT')
  })
  it('with keepErrors, still shows errors and gives them to the caller', async () => {
    const shown = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      const failed = system.run('docker', ['compose', 'pull'], {}, { keepErrors: true })
      expect(last().options.stdio).toEqual(['inherit', 'inherit', 'pipe'])
      last().child.stderr.write('error getting credentials\n')
      await new Promise((r) => setImmediate(r))
      expect(shown).toHaveBeenCalledWith(Buffer.from('error getting credentials\n'))
      last().child.emit('close', 1)
      await expect(failed).rejects.toMatchObject({
        message: 'docker compose pull exited with 1',
        stderr: 'error getting credentials\n',
      })
      const ok = system.run('docker', ['compose', 'pull'], {}, { keepErrors: true })
      last().child.emit('close', 0)
      await expect(ok).resolves.toBeUndefined()
    } finally {
      shown.mockRestore()
    }
  })
  it('keeps only the end of a long error output', async () => {
    const shown = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      const failed = system.run('docker', ['compose', 'pull'], {}, { keepErrors: true })
      last().child.stderr.write('x'.repeat(20000))
      last().child.stderr.write('end')
      await new Promise((r) => setImmediate(r))
      last().child.emit('close', 1)
      const error = await failed.catch((e) => e)
      expect(error.stderr).toHaveLength(16384)
      expect(error.stderr.endsWith('end')).toBe(true)
    } finally {
      shown.mockRestore()
    }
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
