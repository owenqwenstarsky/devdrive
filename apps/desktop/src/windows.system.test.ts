// @vitest-environment node
// What the Windows code relies on, against real Windows: cmd.exe quoting, console windows, ending a
// process tree and files other programs have open. Runs only in the Windows job of a pull request
// (.github/actions/package-windows); everywhere else it is skipped. Stand-ins take the place of
// Claude Code and Codex: small .cmd files, and Node with a script that reports how it was started.
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createAgents, systemAgents } from './agents'
import { launch, launchInTerminal, withPath, type Command } from './agentsWindows'
import { checkReplaceable, inUse, replace } from './files'

const URL = 'https://drive.example.test:8443/a~b/mcp'

describe.skipIf(process.platform !== 'win32')('real Windows', { timeout: 60_000 }, () => {
  let root = '',
    bin = '',
    env: NodeJS.ProcessEnv = {}
  const script = (tool: string) => join(bin, tool + '.cmd')
  /** Has the next stand-in write to a fresh file and end with this exit code, or stay open. */
  const reporting = (name: string, exit: number | 'never') => {
    const file = join(root, name + '.json')
    return {
      env: { ...env, REPORT: file, REPORT_EXIT: String(exit) },
      read: () =>
        JSON.parse(readFileSync(file, 'utf8')) as { pid: number; tty: boolean; args: string[] },
      written: () => existsSync(file),
    }
  }
  const start = (c: Command, e: NodeJS.ProcessEnv) => systemAgents().start(c.file, c.args, e, c.verbatim)

  beforeAll(() => {
    root = mkdtempSync(join(realpathSync.native(process.env.RUNNER_TEMP ?? tmpdir()), 'devdrive-'))
    // Characters that are legal in a folder name and mean something to cmd.exe.
    bin = join(root, 'a & b (c) ^d')
    mkdirSync(bin)
    writeFileSync(
      join(root, 'report.cjs'),
      `const fs = require('node:fs')
if (process.argv.includes('--version')) { console.log('9.9.9'); process.exit(0) }
if (process.argv.includes('get')) { console.error("No MCP server named 'devdrive' found."); process.exit(1) }
const { REPORT, REPORT_EXIT } = process.env
const tty = !!process.stdin.isTTY && !!process.stdout.isTTY
fs.writeFileSync(REPORT + '.tmp', JSON.stringify({ pid: process.pid, tty, args: process.argv.slice(2) }))
fs.renameSync(REPORT + '.tmp', REPORT)
if (REPORT_EXIT === 'never') setInterval(() => {}, 1000)
else process.exit(Number(REPORT_EXIT))
`,
    )
    for (const tool of ['claude', 'codex'])
      writeFileSync(script(tool), `@echo off\r\n"${process.execPath}" "%~dp0..\\report.cjs" %*\r\n`)
    env = withPath(process.env, [bin, ...(process.env.PATH ?? '').split(';')])
  })
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

  test('a .cmd file gets its arguments unchanged and passes on its exit code', async () => {
    const report = reporting('run', 7)
    const args = ['mcp', 'add', '--transport', 'http', 'devdrive', URL]
    const c = launch(script('claude'), args, env)
    const r = await systemAgents().run(c.file, c.args, {
      env: report.env,
      timeout: 30_000,
      verbatim: c.verbatim,
    })
    expect(r).toEqual({ code: 7, stdout: '', stderr: '' })
    expect(report.read()).toMatchObject({ args, tty: false })
  })

  test('Settings finds the agents and sets one up', async () => {
    const report = reporting('setup', 0)
    const agents = createAgents({
      system: { ...systemAgents(), env: report.env, home: root },
      origin: () => 'https://drive.example.test',
      fetch: async () => Response.json({ resource: URL }),
      confirm: async () => true,
    })
    const { tools } = await agents.act('status')
    expect(tools.map((t) => [t.path, t.version])).toEqual([
      [script('claude'), '9.9.9'],
      [script('codex'), '9.9.9'],
    ])
    await agents.act('setup', 'codex')
    expect(report.read().args).toEqual(['mcp', 'add', 'devdrive', '--url', URL])
  })

  test('a .cmd file signs in inside a real terminal, and its exit code comes back', async () => {
    const report = reporting('terminal-cmd', 3)
    const c = launchInTerminal(script('claude'), ['mcp', 'login', 'devdrive'], env)
    const { code, output } = await start(c, report.env).done
    expect({ code, output, ...(report.written() && report.read()) }).toMatchObject({
      code: 3,
      tty: true,
      args: ['mcp', 'login', 'devdrive'],
    })
  })

  test('so does an .exe file', async () => {
    const report = reporting('terminal-exe', 4)
    // Node itself, reporting before it looks for a script called "mcp".
    const NODE_OPTIONS = '--require "' + join(root, 'report.cjs').replaceAll('\\', '/') + '"'
    const c = launchInTerminal(process.execPath, ['mcp', 'login', 'devdrive'], env)
    const { code, output } = await start(c, { ...report.env, NODE_OPTIONS }).done
    expect({ code, output, ...(report.written() && report.read()) }).toMatchObject({
      code: 4,
      tty: true,
      args: ['login', 'devdrive'],
    })
  })

  test.each([
    ['in the background', launch],
    ['in its own window', launchInTerminal],
  ])('Cancel ends a sign-in running %s, with everything it started', async (name, how) => {
    const report = reporting('cancel-' + how.name, 'never')
    const child = start(how(script('codex'), ['mcp', 'login', 'devdrive'], env), report.env)
    await vi.waitFor(() => expect(report.written()).toBe(true), { timeout: 30_000, interval: 100 })
    const { pid } = report.read()
    expect(() => process.kill(pid, 0)).not.toThrow()
    child.kill()
    await child.done
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), {
      timeout: 15_000,
      interval: 100,
    })
  })

  test('a file another program has open is noticed, and replaced once it is free', async () => {
    const file = join(root, 'open.txt')
    writeFileSync(file, 'old')
    await checkReplaceable(file)
    expect(readFileSync(file, 'utf8')).toBe('old')
    // Opened for reading only, without letting others delete or replace it, as Office does.
    const holder = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Read'); 'held'; [Console]::In.ReadLine(); $f.Close()",
      ],
      { env: { ...process.env, HELD: file }, stdio: ['pipe', 'pipe', 'inherit'] },
    )
    const ended = new Promise((resolve) => holder.on('close', resolve))
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.once('data', () => resolve())
        holder.once('close', () => reject(Error('PowerShell ended without opening the file')))
      })
      const refused = await checkReplaceable(file).then(
        () => null,
        (e: unknown) => e,
      )
      expect(refused).not.toBeNull()
      expect(inUse(refused)).toBe(true)
    } finally {
      // Let go while the replacement below is being retried.
      setTimeout(() => holder.stdin.end('\n'), 100)
    }
    writeFileSync(file + '.tmp', 'new')
    await replace(file + '.tmp', file).catch(async (e) => {
      // PowerShell can take longer to end than the retries last; the next sync would do this.
      if (!inUse(e)) throw e
      await ended
      await replace(file + '.tmp', file)
    })
    expect(readFileSync(file, 'utf8')).toBe('new')
    await ended
  })
})
