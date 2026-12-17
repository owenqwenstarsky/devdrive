// Pure rules for setting up coding agents (Claude Code and Codex) to use DevDrive: the fixed argument
// lists passed to their CLIs, where to look for them, and how to read what they print. agents.ts runs
// the commands; everything here is tested without spawning anything.
import { posix } from 'node:path'
import type { AgentTool } from '../../../packages/contracts/src/client'
import { agentCommands, AGENT_NAMES as NAMES, SERVER } from '../../../packages/contracts/src/agents'

export {
  AGENT_INSTALL as INSTALL,
  AGENT_NAMES as NAMES,
  AGENT_TOOLS as TOOLS,
  agentCommands as commands,
  SERVER,
} from '../../../packages/contracts/src/agents'
/** How long finding the CLIs, a version check and other short commands may take. */
export const SHELL_TIMEOUT = 5000
export const COMMAND_TIMEOUT = 20000
/** How long a sign-in may wait for the person to finish in the browser. */
export const SIGN_IN_TIMEOUT = 5 * 60 * 1000

export const CODEX_GET = ['mcp', 'get', SERVER, '--json']

/**
 * Claude Code signs in only in a terminal: without one, `claude mcp login` quits at once with "this
 * isn't an interactive terminal". So its sign-in runs in a pseudo-terminal from macOS's `script`,
 * which passes on the exit code and ends the sign-in when it is stopped. The browser finishes the
 * sign-in, so nothing is typed into the terminal.
 */
export const SCRIPT = '/usr/bin/script'
export function loginCommand(tool: AgentTool, bin: string, url: string) {
  const args = agentCommands(tool, url).login
  return tool === 'claude'
    ? { file: SCRIPT, args: ['-q', '/dev/null', bin, ...args] }
    : { file: bin, args }
}

/**
 * The login shell prints PATH between markers, so anything else a profile prints is ignored. Apps
 * started from the Finder don't get the PATH people set up in their shell.
 */
export const MARK = '__DEVDRIVE_PATH__'
export const SHELL_ARGS = ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`]
export function shellOf(env: NodeJS.ProcessEnv) {
  const shell = env.SHELL ?? ''
  return /^\/[\w./-]+$/.test(shell) ? shell : '/bin/zsh'
}
export function shellPath(output: string | undefined) {
  const m = new RegExp(MARK + '(.*?)' + MARK, 's').exec(output ?? '')
  return m ? m[1].trim() : ''
}
/** Where the CLIs usually install themselves, for when the shell can't be asked. */
export function fallbackDirs(home: string) {
  return [
    posix.join(home, '.local/bin'),
    posix.join(home, '.claude/local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    posix.join(home, '.npm-global/bin'),
    posix.join(home, '.bun/bin'),
    posix.join(home, '.volta/bin'),
  ]
}
/** The search path: the shell's, then the app's own, then the usual install places, without repeats. */
export function searchPath(shell: string, own: string | undefined, home: string) {
  const dirs = [...shell.split(':'), ...(own ?? '').split(':'), ...fallbackDirs(home)]
  return [...new Set(dirs.filter((d) => d.startsWith('/')))]
}

export type Configured = { configured: boolean; url: string | null; signedIn: boolean | null }
const NONE: Configured = { configured: false, url: null, signedIn: null }

/** Claude Code's user-scope server from ~/.claude.json (read only; Claude Code owns the file). */
export function claudeServer(text: string | null): Configured {
  if (!text) return NONE
  try {
    const server = (JSON.parse(text) as { mcpServers?: Record<string, unknown> }).mcpServers?.[SERVER]
    if (!server || typeof server !== 'object') return NONE
    const url = (server as { url?: unknown }).url
    return { configured: true, url: typeof url === 'string' ? url : null, signedIn: null }
  } catch {
    return NONE
  }
}

/** Codex's server from `codex mcp get devdrive --json`, with whether it holds an OAuth sign-in. */
export function codexServer(stdout: string): Configured {
  try {
    const s = JSON.parse(stdout) as { transport?: { url?: unknown }; auth_status?: unknown }
    const url = s.transport?.url
    const auth = s.auth_status
    return {
      configured: true,
      url: typeof url === 'string' ? url : null,
      signedIn: auth === 'oauth' || auth === 'o_auth' ? true : auth === 'not_logged_in' ? false : null,
    }
  } catch {
    return NONE
  }
}
/** Codex's answer when no server has the name. */
export const notFound = (output: string) => /No MCP server named/i.test(output)

/** The first line of `--version`, such as "2.1.351 (Claude Code)". */
export const versionOf = (stdout: string) => stdout.trim().split('\n')[0]?.slice(0, 100) || null

/**
 * The last line a CLI printed, for an error message. Colors and links are left out. In a terminal a
 * CLI may start a line by moving the cursor rather than with a line break, so a cursor move or a lone
 * carriage return also ends a line.
 */
export function lastLine(output: string) {
  const lines = output
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, (code) => (code.endsWith('m') ? '' : '\n'))
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean)
  return (lines.at(-1) ?? '').slice(0, 300)
}

/**
 * The server's MCP URL from its protected resource metadata. Only plain http(s) URLs without
 * credentials are accepted, since the URL is passed to another program.
 */
export function mcpUrl(metadata: unknown): string | null {
  const resource = (metadata as { resource?: unknown } | null)?.resource
  if (typeof resource !== 'string' || resource.length > 2048) return null
  try {
    const u = new URL(resource)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null
    return u.href
  } catch {
    return null
  }
}

/** What the app asks before changing an agent's settings. */
export function setupQuestion(tool: AgentTool, url: string, current: Configured) {
  const name = NAMES[tool]
  const replaces =
    current.configured && current.url !== url
      ? ` It replaces the ${SERVER} server ${name} has now${current.url ? ' (' + current.url + ')' : ''}.`
      : ''
  return {
    message: `Set up ${name} to use DevDrive?`,
    detail: `Adds a server named ${SERVER} to ${name}’s settings for all your projects, pointing to ${url}.${replaces} Then sign in to DevDrive, here or in ${name}.`,
    button: 'Set up',
  }
}
export function removeQuestion(tool: AgentTool) {
  const name = NAMES[tool]
  return {
    message: `Remove DevDrive from ${name}?`,
    detail: `Signs ${name} out of DevDrive and removes the ${SERVER} server from its settings. You can set it up again at any time.`,
    button: 'Remove',
  }
}
