// The real git and file helpers of scripts/release.mjs, with child processes and files replaced by
// in-memory fakes.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ spawned: [], files: {} }))
vi.mock('node:child_process', () => ({
  spawn: (cmd, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    })
    h.spawned.push({ cmd, args, options, child })
    return child
  },
}))
vi.mock('node:fs/promises', () => ({
  readFile: async (path) => h.files[path],
  writeFile: async (path, text) => void (h.files[path] = text),
  appendFile: async (path, text) => void (h.files[path] = (h.files[path] ?? '') + text),
}))

const { system } = await import('./release.mjs')

it('runs git and collects its output and exit code', async () => {
  const done = system.git(['tag', '-l'])
  const { cmd, args, options, child } = h.spawned.at(-1)
  expect([cmd, args, options.stdio]).toEqual(['git', ['tag', '-l'], ['ignore', 'pipe', 'pipe']])
  child.stdout.write('v0.4.18\n')
  child.stderr.write('warning\n')
  await new Promise((r) => setImmediate(r))
  child.emit('close', 1)
  expect(await done).toEqual({ code: 1, stdout: 'v0.4.18\n', stderr: 'warning\n' })
})

it('fails when git cannot be started', async () => {
  const done = system.git(['status'])
  h.spawned.at(-1).child.emit('error', Error('spawn git ENOENT'))
  await expect(done).rejects.toThrow('ENOENT')
})

it('reads, writes and appends files, and logs to the console', async () => {
  await system.write('a', 'x')
  await system.append('a', 'y')
  expect(await system.read('a')).toBe('xy')
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  system.log('hello')
  expect(log).toHaveBeenCalledWith('hello')
  log.mockRestore()
  expect(system.env).toBe(process.env)
})
