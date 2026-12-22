// @vitest-environment node
// The real operating system behind Settings → Agents, with child processes and the disk replaced by
// fakes. Nothing runs and nothing is read.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  exec: [] as { file: string; args: string[]; options: Record<string, unknown> }[],
  execResult: { error: null as unknown, stdout: '', stderr: '' },
  spawned: [] as { file: string; args: string[]; options: Record<string, unknown>; child: any }[],
  files: new Map<string, { file: boolean; mode: 'x' | 'r'; text?: string }>(),
}))

vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    execFile: (file: string, args: string[], options: Record<string, unknown>, done: Function) => {
      h.exec.push({ file, args, options })
      queueMicrotask(() => done(h.execResult.error, h.execResult.stdout, h.execResult.stderr))
    },
    spawn: (file: string, args: string[], options: Record<string, unknown>) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: vi.fn(),
        pid: 42 as number | undefined,
      })
      h.spawned.push({ file, args, options, child })
      return child
    },
  }
})
vi.mock('node:fs/promises', () => {
  const missing = () => Object.assign(Error('ENOENT'), { code: 'ENOENT' })
  return {
    constants: { X_OK: 1 },
    stat: async (path: string) => {
      const f = h.files.get(path)
      if (!f) throw missing()
      return { isFile: () => f.file }
    },
    access: async (path: string) => {
      if (h.files.get(path)?.mode !== 'x') throw Object.assign(Error('EACCES'), { code: 'EACCES' })
    },
    readFile: async (path: string) => {
      const f = h.files.get(path)
      if (f?.text === undefined) throw missing()
      return f.text
    },
  }
})
const { systemAgents } = await import('./agents')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const on = (value: string) => Object.defineProperty(process, 'platform', { ...platform, value })
afterEach(() => Object.defineProperty(process, 'platform', platform))
beforeEach(() => {
  on('darwin')
  h.exec.length = 0
  h.spawned.length = 0
  h.files.clear()
  h.execResult = { error: null, stdout: '', stderr: '' }
})

describe('run', () => {
  test('runs the program directly with the given environment and a timeout', async () => {
    h.execResult = { error: null, stdout: 'ok\n', stderr: '' }
    const env = { PATH: '/bin' }
    expect(await systemAgents().run('/bin/codex', ['--version'], { env, timeout: 1000 })).toEqual({
      code: 0,
      stdout: 'ok\n',
      stderr: '',
    })
    expect(h.exec[0]).toEqual({
      file: '/bin/codex',
      args: ['--version'],
      options: expect.objectContaining({ env, timeout: 1000, encoding: 'utf8' }),
    })
    expect(h.exec[0].options).not.toHaveProperty('shell')
  })
  test('a program that exits with an error resolves with its code and output', async () => {
    h.execResult = { error: Object.assign(Error('failed'), { code: 2 }), stdout: '', stderr: 'bad' }
    expect(await systemAgents().run('/bin/x', [], { env: {}, timeout: 1 })).toEqual({
      code: 2,
      stdout: '',
      stderr: 'bad',
    })
  })
  test('one that couldn’t run or timed out rejects', async () => {
    h.execResult = {
      error: Object.assign(Error('spawn ENOENT'), { code: 'ENOENT' }),
      stdout: '',
      stderr: '',
    }
    await expect(systemAgents().run('/bin/x', [], { env: {}, timeout: 1 })).rejects.toThrow(
      'spawn ENOENT',
    )
    h.execResult = {
      error: Object.assign(Error('killed'), { killed: true, signal: 'SIGTERM' }),
      stdout: '',
      stderr: '',
    }
    await expect(systemAgents().run('/bin/x', [], { env: {}, timeout: 1 })).rejects.toThrow('killed')
  })
})

describe('start', () => {
  test('keeps the end of the output and resolves with the exit code', async () => {
    const { done, kill } = systemAgents().start('/bin/claude', ['mcp', 'login', 'devdrive'], {
      PATH: '/bin',
    })
    const { child, options } = h.spawned[0]
    expect(options).toEqual({ env: { PATH: '/bin' }, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.emit('data', Buffer.from('x'.repeat(5000)))
    child.stderr.emit('data', Buffer.from('\nError: denied'))
    kill()
    expect(child.kill).toHaveBeenCalled()
    child.emit('close', 1)
    const result = await done
    expect(result.code).toBe(1)
    expect(result.output).toHaveLength(4000)
    expect(result.output.endsWith('\nError: denied')).toBe(true)
  })
  test('a program killed by a signal, or that can’t start, ends with -1', async () => {
    const a = systemAgents().start('/bin/a', [], {})
    h.spawned[0].child.emit('close', null)
    expect(await a.done).toEqual({ code: -1, output: '' })
    const b = systemAgents().start('/bin/b', [], {})
    h.spawned[1].child.emit('error', Error('spawn EACCES'))
    expect(await b.done).toEqual({ code: -1, output: 'spawn EACCES' })
  })
})

describe('on Windows', () => {
  beforeEach(() => on('win32'))
  test('commands run without a console window, quoted lines as they are', async () => {
    await systemAgents().run('cmd.exe', ['/c', '"x"'], { env: {}, timeout: 1, verbatim: true })
    expect(h.exec[0].options).toMatchObject({ windowsHide: true, windowsVerbatimArguments: true })
    systemAgents().start('codex.exe', ['mcp'], {})
    expect(h.spawned[0].options).toMatchObject({ windowsHide: true, windowsVerbatimArguments: false })
  })
  test('stopping ends everything the program started', () => {
    systemAgents().start('cmd.exe', [], { SystemRoot: 'D:\\Win' }).kill()
    expect(h.exec[0]).toMatchObject({
      file: 'D:\\Win\\System32\\taskkill.exe',
      args: ['/pid', '42', '/t', '/f'],
    })
    // One that never started has no process to look for.
    const { kill } = systemAgents().start('missing.exe', [], {})
    h.spawned[1].child.pid = undefined
    kill()
    expect(h.spawned[1].child.kill).toHaveBeenCalled()
  })
})

describe('files', () => {
  test('executable means a file that may be run', async () => {
    h.files.set('/bin/claude', { file: true, mode: 'x' })
    h.files.set('/bin/plain', { file: true, mode: 'r' })
    h.files.set('/bin/dir', { file: false, mode: 'x' })
    const s = systemAgents()
    expect(await s.executable('/bin/claude')).toBe(true)
    expect(await s.executable('/bin/plain')).toBe(false)
    expect(await s.executable('/bin/dir')).toBe(false)
    expect(await s.executable('/bin/missing')).toBe(false)
  })
  test('read gives the text, or null when it can’t', async () => {
    h.files.set('/home/.claude.json', { file: true, mode: 'r', text: '{}' })
    expect(await systemAgents().read('/home/.claude.json')).toBe('{}')
    expect(await systemAgents().read('/home/missing')).toBeNull()
  })
  test('uses this process’s environment and home folder', () => {
    const s = systemAgents()
    expect(s.env).toBe(process.env)
    expect(s.home).toMatch(/^\//)
  })
})
