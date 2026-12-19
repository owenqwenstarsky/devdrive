// Runs yt-dlp, ffprobe and gpgv. Commands get an argument array (never a shell) and a minimal
// environment, so no secret from the worker's environment reaches them. A process that prints
// nothing for `stallMs` is killed, as is one whose `signal` aborts: SIGTERM first, then SIGKILL.
import { spawn } from 'node:child_process'

export type RunOptions = {
  cwd?: string
  env?: Record<string, string>
  /** Called with each complete output line, from stdout and stderr alike. */
  onLine?: (line: string) => void
  /** Kill the process when it prints nothing for this long. */
  stallMs?: number
  /** Kill the process after this long in all. */
  timeoutMs?: number
  signal?: AbortSignal
  /** Most stdout bytes kept; the rest is dropped and `truncated` is set. */
  maxStdout?: number
}
export type RunResult = {
  code: number | null
  stdout: string
  /** The end of stderr, at most 64 KB. */
  stderr: string
  /** Why the process was killed, if it was. */
  killed: 'stalled' | 'timeout' | 'aborted' | null
  truncated: boolean
}
export type Runner = (command: string, args: string[], options?: RunOptions) => Promise<RunResult>

const STDERR_KEEP = 65536
/** Time between SIGTERM and SIGKILL. */
export const KILL_GRACE = 20000

/** The environment every tool runs with: a search path, a home of its own and UTF-8 output. */
export function toolEnv(home: string): Record<string, string> {
  return { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8' }
}

export const spawnRunner: Runner = (command, args, o = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: o.cwd,
      env: o.env ?? toolEnv(o.cwd ?? '/tmp'),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const max = o.maxStdout ?? 256 * 1024 * 1024
    const out: Buffer[] = []
    let outBytes = 0,
      truncated = false,
      err = '',
      killed: RunResult['killed'] = null
    let hard: NodeJS.Timeout | undefined
    const kill = (why: NonNullable<RunResult['killed']>) => {
      if (killed) return
      killed = why
      child.kill('SIGTERM')
      hard = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE)
    }
    let stall: NodeJS.Timeout | undefined
    const alive = () => {
      if (!o.stallMs) return
      clearTimeout(stall)
      stall = setTimeout(() => kill('stalled'), o.stallMs)
    }
    const total = o.timeoutMs ? setTimeout(() => kill('timeout'), o.timeoutMs) : undefined
    const abort = () => kill('aborted')
    if (o.signal?.aborted) abort()
    o.signal?.addEventListener('abort', abort)
    const lines = () => {
      let rest = ''
      return (chunk: string) => {
        alive()
        if (!o.onLine) return
        const parts = (rest + chunk).split(/\r?\n|\r/)
        rest = parts.pop() ?? ''
        for (const line of parts) if (line) o.onLine(line)
      }
    }
    const outLines = lines(),
      errLines = lines()
    child.stdout.on('data', (d: Buffer) => {
      if (outBytes + d.length > max) truncated = true
      else {
        out.push(d)
        outBytes += d.length
      }
      outLines(d.toString('utf8'))
    })
    child.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString('utf8')).slice(-STDERR_KEEP)
      errLines(d.toString('utf8'))
    })
    alive()
    const done = () => {
      clearTimeout(stall)
      clearTimeout(total)
      clearTimeout(hard)
      o.signal?.removeEventListener('abort', abort)
    }
    child.on('error', (e) => {
      done()
      reject(e)
    })
    child.on('close', (code) => {
      done()
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: err, killed, truncated })
    })
  })
