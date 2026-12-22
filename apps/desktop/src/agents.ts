// Settings → Agents on the desktop: finds Claude Code and Codex on this computer and sets them up to
// use DevDrive by running their own CLIs (`mcp add`, `mcp login`, `mcp remove`). Their settings files
// are never written; Claude Code's is only read to show what is configured. Commands run with fixed
// argument lists, never through a shell, and the URL comes from the signed-in server, never from
// the page.
import { execFile, spawn } from 'node:child_process'
import { access, constants, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type {
  AgentAction,
  AgentSetup,
  AgentsStatus,
  AgentTool,
} from '../../../packages/contracts/src/client'
import {
  claudeServer,
  CODEX_GET,
  codexServer,
  COMMAND_TIMEOUT,
  commands,
  lastLine,
  loginCommand,
  mcpUrl,
  NAMES,
  notFound,
  removeQuestion,
  searchPath,
  setupQuestion,
  SHELL_ARGS,
  SHELL_TIMEOUT,
  shellOf,
  shellPath,
  SIGN_IN_TIMEOUT,
  TOOLS,
  versionOf,
  type Configured,
} from './agentsPolicy'
import * as windows from './agentsWindows'
import type { Command } from './agentsWindows'

export type Run = { code: number; stdout: string; stderr: string }
/** What agents.ts needs from the operating system, replaced in tests. */
export type System = {
  platform: string
  /**
   * Runs a program to completion. Rejects when it can't start or runs past the timeout. `verbatim`
   * arguments are passed on Windows as they are, already quoted.
   */
  run(
    file: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; timeout: number; verbatim?: boolean },
  ): Promise<Run>
  /** Starts a long-running program; `done` resolves with its exit code and output. */
  start(
    file: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    verbatim?: boolean,
  ): { done: Promise<{ code: number; output: string }>; kill: () => void }
  executable(path: string): Promise<boolean>
  read(path: string): Promise<string | null>
  env: NodeJS.ProcessEnv
  home: string
}
export type Question = { message: string; detail: string; button: string }
export type AgentsDeps = {
  system: System
  /** The signed-in server's origin, or '' when signed out. */
  origin: () => string
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  /** Asks the person in a native dialog. */
  confirm: (q: Question) => Promise<boolean>
}

type Located = { env: NodeJS.ProcessEnv; bins: Partial<Record<AgentTool, string>> }

export function createAgents({ system, origin, fetch, confirm }: AgentsDeps) {
  let located: Promise<Located> | undefined
  let signing: { tool: AgentTool; kill: () => void; canceled: boolean } | undefined
  let busy = false
  const onWindows = system.platform === 'win32'

  /** Runs one of the CLIs in the background. */
  async function cli(bin: string, args: string[], env: NodeJS.ProcessEnv) {
    const c: Command = onWindows ? windows.launch(bin, args, env) : { file: bin, args }
    return system.run(c.file, c.args, { env, timeout: COMMAND_TIMEOUT, verbatim: c.verbatim })
  }

  async function findOnWindows(): Promise<Located> {
    const saved = await system
      .run(windows.systemProgram(system.env, 'reg.exe'), windows.REG_ARGS, {
        env: system.env,
        timeout: SHELL_TIMEOUT,
      })
      .catch(() => null)
    const dirs = windows.searchPath(
      windows.registryPath(saved?.stdout, system.env),
      system.env,
      system.home,
    )
    const bins: Located['bins'] = {}
    for (const tool of TOOLS)
      for (const file of dirs.flatMap((dir) => windows.programs(dir, tool)))
        if (await system.executable(file)) {
          bins[tool] = file
          break
        }
    return { env: windows.withPath(system.env, dirs), bins }
  }
  async function find(): Promise<Located> {
    if (onWindows) return findOnWindows()
    const shell = await system
      .run(shellOf(system.env), SHELL_ARGS, { env: system.env, timeout: SHELL_TIMEOUT })
      .catch(() => null)
    const dirs = searchPath(shellPath(shell?.stdout), system.env.PATH, system.home)
    const bins: Located['bins'] = {}
    for (const tool of TOOLS)
      for (const dir of dirs) {
        const file = posix.join(dir, tool)
        if (await system.executable(file)) {
          bins[tool] = file
          break
        }
      }
    return { env: { ...system.env, PATH: dirs.join(':') }, bins }
  }
  /** The CLIs, looked up again when Settings asks for a fresh status. */
  const locate = (fresh = false) => {
    if (fresh || !located) located = find()
    return located
  }

  /** The server's MCP URL, or null when signed out or the server predates agents. */
  async function serverUrl() {
    const base = origin()
    if (!base) return null
    try {
      const r = await fetch(base + '/.well-known/oauth-protected-resource/mcp', {
        signal: AbortSignal.timeout(COMMAND_TIMEOUT),
      })
      return r.ok ? mcpUrl(await r.json()) : null
    } catch {
      return null
    }
  }

  async function configured(tool: AgentTool, bin: string, env: NodeJS.ProcessEnv): Promise<Configured> {
    if (tool === 'claude')
      return claudeServer(
        await system.read((onWindows ? win32 : posix).join(system.home, '.claude.json')),
      )
    const r = await cli(bin, CODEX_GET, env).catch(() => ({ code: 1, stdout: '', stderr: '' }))
    return r.code === 0 ? codexServer(r.stdout) : { configured: false, url: null, signedIn: null }
  }

  async function inspect(tool: AgentTool, where: Located): Promise<AgentSetup> {
    const bin = where.bins[tool]
    const base = { tool, signingIn: signing?.tool === tool }
    if (!bin) return { ...base, path: null, version: null, configured: false, url: null, signedIn: null }
    const [version, state] = await Promise.all([
      cli(bin, ['--version'], where.env)
        .then((r) => (r.code === 0 ? versionOf(r.stdout) : null))
        .catch(() => null),
      configured(tool, bin, where.env),
    ])
    return { ...base, path: bin, version, ...state }
  }

  async function status(fresh = false): Promise<AgentsStatus> {
    const [url, where] = await Promise.all([serverUrl(), locate(fresh)])
    return { url, tools: await Promise.all(TOOLS.map((t) => inspect(t, where))) }
  }

  /** Runs one CLI step; a failure becomes an error with the CLI's own last line. */
  async function step(tool: AgentTool, bin: string, args: string[], env: NodeJS.ProcessEnv) {
    const r = await cli(bin, args, env)
    if (r.code !== 0)
      throw Error(
        NAMES[tool] + ' couldn’t finish: ' + (lastLine(r.stderr || r.stdout) || 'exit ' + r.code),
      )
    return r
  }

  /** Prerequisites for changing a tool's settings: the CLI, and (for setup) a server that supports agents. */
  async function ready(tool: AgentTool) {
    const where = await locate()
    const bin = where.bins[tool]
    if (!bin) throw Error(NAMES[tool] + ' isn’t installed on this computer')
    return { where, bin, current: await configured(tool, bin, where.env) }
  }

  async function setup(tool: AgentTool) {
    const url = await serverUrl()
    if (!url)
      throw Error(
        origin()
          ? 'Your DevDrive server doesn’t support agents yet. Ask its administrator to update it.'
          : 'Connect to a DevDrive server first',
      )
    const { where, bin, current } = await ready(tool)
    if (current.configured && current.url === url) return
    if (!(await confirm(setupQuestion(tool, url, current)))) throw Error('Canceled')
    const c = commands(tool, url)
    if (current.configured) await step(tool, bin, c.remove, where.env)
    await step(tool, bin, c.add, where.env)
  }

  async function remove(tool: AgentTool) {
    const { where, bin, current } = await ready(tool)
    if (!current.configured) return
    if (!(await confirm(removeQuestion(tool)))) throw Error('Canceled')
    const c = commands(tool, current.url ?? '')
    // Signing out first clears the stored sign-in; it fails harmlessly when there is none.
    await cli(bin, c.logout, where.env).catch(() => null)
    const r = await cli(bin, c.remove, where.env)
    if (r.code !== 0 && !notFound(r.stderr + r.stdout))
      throw Error(
        NAMES[tool] + ' couldn’t finish: ' + (lastLine(r.stderr || r.stdout) || 'exit ' + r.code),
      )
  }

  /** Runs the CLI's sign-in, which opens the browser, and waits for it (or a timeout, or Cancel). */
  async function signIn(tool: AgentTool) {
    const url = await serverUrl()
    const { where, bin, current } = await ready(tool)
    if (!url || !current.configured || current.url !== url)
      throw Error('Set up ' + NAMES[tool] + ' for this server first')
    const login: Command = onWindows
      ? windowsLogin(tool, bin, url, where.env)
      : loginCommand(tool, bin, url)
    const child = system.start(login.file, login.args, where.env, login.verbatim)
    const mine = { tool, kill: child.kill, canceled: false }
    signing = mine
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), SIGN_IN_TIMEOUT)
      })
      const result = await Promise.race([child.done, timeout])
      if (result === 'timeout') {
        child.kill()
        throw Error('Sign-in timed out. Try again, or sign in from ' + NAMES[tool] + ' itself.')
      }
      if (mine.canceled) throw Error('Canceled')
      if (result.code !== 0)
        throw Error(
          NAMES[tool] +
            ' couldn’t sign in: ' +
            (lastLine(result.output) || 'exit ' + result.code) +
            '. You can also sign in from ' +
            NAMES[tool] +
            ' itself.',
        )
    } finally {
      clearTimeout(timer)
      if (signing === mine) signing = undefined
    }
  }

  /** One step at a time (a sign-in waits for the browser); status and Cancel are always allowed. */
  async function exclusive(run: () => Promise<void>) {
    if (busy) throw Error('Wait for the current step to finish')
    busy = true
    try {
      await run()
    } finally {
      busy = false
    }
  }

  return {
    async act(action: AgentAction, tool?: AgentTool): Promise<AgentsStatus> {
      if (action === 'status') return status(true)
      if (action === 'cancel') {
        // Cancel on one tool's card never stops the other's sign-in.
        if (signing && (!tool || signing.tool === tool)) {
          signing.canceled = true
          signing.kill()
        }
        return status()
      }
      if (!tool || !TOOLS.includes(tool)) throw Error('Choose Claude Code or Codex')
      await exclusive(() =>
        action === 'setup' ? setup(tool) : action === 'signIn' ? signIn(tool) : remove(tool),
      )
      return status()
    },
  }
}

/** Claude Code signs in only in a terminal (see loginCommand); on Windows that is a console window. */
function windowsLogin(tool: AgentTool, bin: string, url: string, env: NodeJS.ProcessEnv) {
  const args = commands(tool, url).login
  return tool === 'claude' ? windows.launchInTerminal(bin, args, env) : windows.launch(bin, args, env)
}

/** The real operating system, for main.ts. */
export function systemAgents(): System {
  const onWindows = process.platform === 'win32'
  // Without windowsHide, every background command would flash a console window.
  const extra = (verbatim?: boolean) =>
    onWindows ? { windowsHide: true, windowsVerbatimArguments: !!verbatim } : {}
  return {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    run: (file, args, { env, timeout, verbatim }) =>
      new Promise((resolve, reject) =>
        execFile(
          file,
          args,
          { env, timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', ...extra(verbatim) },
          (error, stdout, stderr) => {
            const code = (error as { code?: unknown } | null)?.code
            // A program that ran and failed has a numeric exit code; anything else didn't run.
            if (error && typeof code !== 'number') return reject(error)
            resolve({ code: typeof code === 'number' ? code : 0, stdout, stderr })
          },
        ),
      ),
    start(file, args, env, verbatim) {
      const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], ...extra(verbatim) })
      let output = ''
      const keep = (chunk: Buffer) => (output = (output + chunk.toString()).slice(-4000))
      child.stdout?.on('data', keep)
      child.stderr?.on('data', keep)
      const done = new Promise<{ code: number; output: string }>((resolve) => {
        child.on('error', (e) => resolve({ code: -1, output: e.message }))
        child.on('close', (code) => resolve({ code: code ?? -1, output }))
      })
      const kill = () => {
        if (!onWindows || !child.pid) return void child.kill()
        // Ends the whole tree: the CLI may run under cmd.exe, in a console window of its own.
        const args = ['/pid', String(child.pid), '/t', '/f']
        execFile(windows.systemProgram(env, 'taskkill.exe'), args, { windowsHide: true }, () => {})
      }
      return { done, kill }
    },
    async executable(path) {
      try {
        if (!(await stat(path)).isFile()) return false
        await access(path, constants.X_OK)
        return true
      } catch {
        return false
      }
    },
    read: (path) => readFile(path, 'utf8').catch(() => null),
  }
}
