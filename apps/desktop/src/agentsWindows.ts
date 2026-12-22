// Pure rules for running Claude Code and Codex on Windows. Programs there end in .exe, or in .cmd when
// npm installed them. Windows runs .cmd files only through cmd.exe, which reads its command line as
// code, so everything placed on such a line is checked against a short list of safe characters.
import { win32 } from 'node:path'
import type { AgentTool } from '../../../packages/contracts/src/client'

/** A program and its arguments. `verbatim` arguments are already quoted and must be passed as is. */
export type Command = { file: string; args: string[]; verbatim?: boolean }

/** An environment variable by name. Windows ignores the case of names; a copied object doesn't. */
export function variable(env: NodeJS.ProcessEnv, name: string) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())
  return (key && env[key]) || ''
}
/** The environment with another search path, whatever case the variable had. */
export function withPath(env: NodeJS.ProcessEnv, dirs: string[]): NodeJS.ProcessEnv {
  const rest = Object.entries(env).filter(([k]) => k.toLowerCase() !== 'path')
  return { ...Object.fromEntries(rest), Path: dirs.join(';') }
}
/** A program that comes with Windows, by its full path so nothing else can take its place. */
export const systemProgram = (env: NodeJS.ProcessEnv, name: string) =>
  win32.join(variable(env, 'SystemRoot') || 'C:\\Windows', 'System32', name)

/**
 * The person's PATH as saved in the registry. The app's own is from when it started, so this also
 * finds an agent installed since then.
 */
export const REG_ARGS = ['query', 'HKCU\\Environment', '/v', 'Path']
export function registryPath(stdout: string | undefined, env: NodeJS.ProcessEnv) {
  const value = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(stdout ?? '')?.[1] ?? ''
  return value.replace(/%([^%;]+)%/g, (whole, name: string) => variable(env, name) || whole)
}
/** Where the CLIs usually install themselves. */
export function fallbackDirs(env: NodeJS.ProcessEnv, home: string) {
  const local = variable(env, 'LOCALAPPDATA') || win32.join(home, 'AppData', 'Local')
  const roaming = variable(env, 'APPDATA') || win32.join(home, 'AppData', 'Roaming')
  return [
    win32.join(home, '.local', 'bin'),
    win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
    win32.join(local, 'Microsoft', 'WinGet', 'Links'),
    win32.join(roaming, 'npm'),
    win32.join(local, 'pnpm'),
    win32.join(local, 'Volta', 'bin'),
    win32.join(home, '.bun', 'bin'),
    win32.join(home, 'scoop', 'shims'),
    // Not an agent's place, but where the .cmd files find node.
    win32.join(variable(env, 'ProgramFiles') || 'C:\\Program Files', 'nodejs'),
  ]
}
/** The saved path, then the app's own, then the usual places: full paths only, without repeats. */
export function searchPath(saved: string, env: NodeJS.ProcessEnv, home: string) {
  const seen = new Set<string>()
  return [...saved.split(';'), ...variable(env, 'Path').split(';'), ...fallbackDirs(env, home)]
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => {
      const key = d.replace(/[\\/]+$/, '').toLowerCase()
      if (!/^[a-z]:[\\/]/i.test(d) || seen.has(key)) return false
      seen.add(key)
      return true
    })
}
/** The files that may be a tool's program in one folder, best first. */
export const programs = (dir: string, tool: AgentTool) =>
  ['.exe', '.cmd'].map((ext) => win32.join(dir, tool + ext))

const isScript = (file: string) => /\.(cmd|bat)$/i.test(file)
/** One command as cmd.exe reads it. Refuses anything cmd.exe could take for more than text. */
function line(file: string, args: string[]) {
  if (/["%\r\n]/.test(file)) throw Error('The program’s folder has characters Windows can’t run it from')
  if (!args.every((a) => /^[\w.:/[\]~@-]+$/.test(a)))
    throw Error('The server’s address has characters that can’t be passed on safely')
  return ['"' + file + '"', ...args].join(' ')
}
/** Has cmd.exe run a line: no AutoRun commands, no `!` expansion, only the outer quotes removed. */
const shell = (text: string) => ['/d', '/s', '/v:off', '/c', '"' + text + '"']

/** How to run a CLI in the background. */
export function launch(file: string, args: string[], env: NodeJS.ProcessEnv): Command {
  if (!isScript(file)) return { file, args }
  return { file: systemProgram(env, 'cmd.exe'), args: shell(line(file, args)), verbatim: true }
}
/**
 * How to run a CLI that needs a terminal: in a console window of its own, which closes when the CLI
 * ends. `start /wait` keeps its exit code only in ERRORLEVEL, so that is read afterwards: `call`
 * expands it a second time, once `start` is done.
 *
 * A .cmd file needs a second cmd.exe inside the window. The first one reads that whole line too, and
 * its quotes pair up so that the file's path falls outside them, where characters such as `&` need a
 * caret. The path arrives at the second one without the carets, in quotes.
 */
export function launchInTerminal(file: string, args: string[], env: NodeJS.ProcessEnv): Command {
  const cmd = systemProgram(env, 'cmd.exe')
  const text = line(file, args)
  const program = isScript(file)
    ? ['"' + cmd + '"', ...shell(text.replace(file, () => file.replace(/[&|<>()^]/g, '^$&')))].join(' ')
    : text
  return {
    file: cmd,
    args: shell('start "DevDrive sign-in" /wait ' + program + ' & call exit %^errorlevel%'),
    verbatim: true,
  }
}
