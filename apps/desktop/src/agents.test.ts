// @vitest-environment node
// Settings → Agents on the desktop, against a fake operating system: no program runs, no file is read
// and no request leaves the test.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createAgents, type Question, type Run, type System } from './agents'
import { SIGN_IN_TIMEOUT } from './agentsPolicy'

const HOME = '/Users/me'
const ORIGIN = 'https://drive.example.test'
const URL = ORIGIN + '/mcp'
const CLAUDE = HOME + '/.local/bin/claude'
const CODEX = '/opt/homebrew/bin/codex'
const SHELL_PATH = `__DEVDRIVE_PATH__${HOME}/.local/bin:/opt/homebrew/bin__DEVDRIVE_PATH__`

type Login = { resolve: (r: { code: number; output: string }) => void; kill: ReturnType<typeof vi.fn> }
let os: {
  bins: Set<string>
  files: Map<string, string>
  /** Answers by command line, such as "codex mcp get devdrive --json". Unlisted commands succeed. */
  answers: Map<string, Run | Error>
  calls: string[]
  envs: NodeJS.ProcessEnv[]
  shell: Run | Error
  logins: Login[]
}
let origin: string
let metadata: () => Promise<Response>
let answer: boolean
const questions: Question[] = []
const fetch = vi.fn((url: string) => {
  expect(url).toBe(ORIGIN + '/.well-known/oauth-protected-resource/mcp')
  return metadata()
})

const ok = (stdout = ''): Run => ({ code: 0, stdout, stderr: '' })
const name = (file: string) => file.split('/').at(-1)
const codexJson = (url = URL, auth = 'not_logged_in') =>
  ok(
    JSON.stringify({ name: 'devdrive', transport: { type: 'streamable_http', url }, auth_status: auth }),
  )
const claudeJson = (url = URL) => JSON.stringify({ mcpServers: { devdrive: { type: 'http', url } } })

const system: System = {
  platform: 'darwin',
  env: { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', HOME },
  home: HOME,
  async run(file, args, { env }) {
    if (file === '/bin/zsh') {
      if (os.shell instanceof Error) throw os.shell
      return os.shell
    }
    const line = [name(file), ...args].join(' ')
    os.calls.push(line)
    os.envs.push(env)
    const a = os.answers.get(line)
    if (a instanceof Error) throw a
    if (a) return a
    if (args[0] === '--version') return ok(name(file) + ' 1.0.0\n')
    return ok()
  },
  start(file, args) {
    os.calls.push([name(file), ...args].join(' '))
    let resolve!: Login['resolve']
    const done = new Promise<{ code: number; output: string }>((r) => (resolve = r))
    const kill = vi.fn(() => resolve({ code: -1, output: 'killed' }))
    os.logins.push({ resolve, kill })
    return { done, kill }
  },
  executable: async (path) => os.bins.has(path),
  read: async (path) => os.files.get(path) ?? null,
}
const agents = () =>
  createAgents({
    system,
    origin: () => origin,
    fetch: fetch as never,
    confirm: async (q) => {
      questions.push(q)
      return answer
    },
  })
/** The CLI commands run, without the version and status checks. */
const changes = () => os.calls.filter((c) => !/--version$|mcp get/.test(c))

beforeEach(() => {
  os = {
    bins: new Set([CLAUDE, CODEX]),
    files: new Map(),
    answers: new Map([
      [
        'codex mcp get devdrive --json',
        { code: 1, stdout: '', stderr: "Error: No MCP server named 'devdrive' found." },
      ],
    ]),
    calls: [],
    envs: [],
    shell: ok(SHELL_PATH),
    logins: [],
  }
  origin = ORIGIN
  metadata = async () => Response.json({ resource: URL })
  answer = true
  questions.length = 0
  fetch.mockClear()
})
afterEach(() => vi.useRealTimers())

describe('status', () => {
  test('finds both CLIs on the login shell’s PATH and reads what is configured', async () => {
    os.files.set(HOME + '/.claude.json', claudeJson())
    os.answers.set('codex mcp get devdrive --json', codexJson('https://other.test/mcp', 'oauth'))
    expect(await agents().act('status')).toEqual({
      url: URL,
      tools: [
        {
          tool: 'claude',
          path: CLAUDE,
          version: 'claude 1.0.0',
          configured: true,
          url: URL,
          signedIn: null,
          signingIn: false,
        },
        {
          tool: 'codex',
          path: CODEX,
          version: 'codex 1.0.0',
          configured: true,
          url: 'https://other.test/mcp',
          signedIn: true,
          signingIn: false,
        },
      ],
    })
    // The CLIs run with the shell's PATH, so `#!/usr/bin/env node` scripts find node.
    expect(os.envs[0].PATH?.split(':').slice(0, 4)).toEqual([
      HOME + '/.local/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
      '/bin',
    ])
  })

  test('without the CLIs, nothing runs and both show as not installed', async () => {
    os.bins.clear()
    const s = await agents().act('status')
    expect(s.tools.map((t) => [t.tool, t.path, t.configured])).toEqual([
      ['claude', null, false],
      ['codex', null, false],
    ])
    expect(os.calls).toEqual([])
  })

  test('a shell that fails still finds CLIs in the usual places', async () => {
    os.shell = Error('timed out')
    os.bins = new Set([HOME + '/.claude/local/claude'])
    const s = await agents().act('status')
    expect(s.tools[0].path).toBe(HOME + '/.claude/local/claude')
    expect(s.tools[1].path).toBeNull()
  })

  test('a CLI whose version or status check fails is still listed', async () => {
    os.answers.set('claude --version', { code: 1, stdout: '', stderr: 'broken' })
    os.answers.set('codex --version', Error('ENOENT'))
    os.answers.set('codex mcp get devdrive --json', Error('timed out'))
    const s = await agents().act('status')
    expect(s.tools.map((t) => [t.version, t.configured])).toEqual([
      [null, false],
      [null, false],
    ])
  })

  test.each([
    ['signed out', () => (origin = '')],
    ['an older server', () => (metadata = async () => new Response(null, { status: 404 }))],
    ['an unreachable server', () => (metadata = async () => Promise.reject(Error('offline')))],
    ['odd metadata', () => (metadata = async () => Response.json({ resource: 'file:///x' }))],
  ])('the server URL is null when %s', async (_, arrange) => {
    arrange()
    expect((await agents().act('status')).url).toBeNull()
  })

  test('the CLIs are looked up again only when Settings asks', async () => {
    const a = agents()
    await a.act('status')
    os.bins.delete(CODEX)
    expect((await a.act('cancel')).tools[1].path).toBe(CODEX)
    expect((await a.act('status')).tools[1].path).toBeNull()
  })
})

describe('setup', () => {
  test('asks, then adds the server with the agent’s own CLI', async () => {
    const s = await agents().act('setup', 'claude')
    expect(questions).toEqual([
      expect.objectContaining({ message: 'Set up Claude Code to use DevDrive?' }),
    ])
    expect(changes()).toEqual([`claude mcp add --transport http --scope user devdrive ${URL}`])
    expect(s.url).toBe(URL)
  })

  test('replaces a server set up for somewhere else', async () => {
    os.answers.set('codex mcp get devdrive --json', codexJson('https://old.test/mcp'))
    await agents().act('setup', 'codex')
    expect(questions[0].detail).toContain('(https://old.test/mcp)')
    expect(changes()).toEqual(['codex mcp remove devdrive', `codex mcp add devdrive --url ${URL}`])
  })

  test('does nothing when it already points here', async () => {
    os.files.set(HOME + '/.claude.json', claudeJson())
    await agents().act('setup', 'claude')
    expect(questions).toEqual([])
    expect(changes()).toEqual([])
  })

  test('changes nothing when the person cancels', async () => {
    answer = false
    await expect(agents().act('setup', 'codex')).rejects.toThrow(/^Canceled$/)
    expect(changes()).toEqual([])
  })

  test('a failing CLI reports its own last line', async () => {
    os.answers.set(`codex mcp add devdrive --url ${URL}`, {
      code: 2,
      stdout: '',
      stderr: 'thinking…\n\x1b[31mError: config is read-only\x1b[0m\n',
    })
    await expect(agents().act('setup', 'codex')).rejects.toThrow(
      'Codex couldn’t finish: Error: config is read-only',
    )
    os.answers.set(`codex mcp add devdrive --url ${URL}`, { code: 3, stdout: '', stderr: '' })
    await expect(agents().act('setup', 'codex')).rejects.toThrow('Codex couldn’t finish: exit 3')
  })

  test('needs a server that supports agents and an installed CLI', async () => {
    metadata = async () => new Response(null, { status: 404 })
    await expect(agents().act('setup', 'codex')).rejects.toThrow('doesn’t support agents yet')
    origin = ''
    await expect(agents().act('setup', 'codex')).rejects.toThrow('Connect to a DevDrive server first')
    origin = ORIGIN
    metadata = async () => Response.json({ resource: URL })
    os.bins.clear()
    await expect(agents().act('setup', 'claude')).rejects.toThrow(
      'Claude Code isn’t installed on this computer',
    )
    expect(changes()).toEqual([])
  })

  test('only Claude Code and Codex', async () => {
    const a = agents()
    await expect(a.act('setup')).rejects.toThrow('Choose Claude Code or Codex')
    await expect(a.act('setup', 'cursor' as never)).rejects.toThrow('Choose Claude Code or Codex')
  })
})

describe('remove', () => {
  test('asks, signs out, then removes the server', async () => {
    os.files.set(HOME + '/.claude.json', claudeJson('https://old.test/mcp'))
    await agents().act('remove', 'claude')
    expect(questions).toEqual([
      expect.objectContaining({ message: 'Remove DevDrive from Claude Code?' }),
    ])
    expect(changes()).toEqual(['claude mcp logout devdrive', 'claude mcp remove devdrive --scope user'])
  })

  test('a failed sign-out or an already removed server is fine', async () => {
    os.answers.set('codex mcp get devdrive --json', codexJson())
    os.answers.set('codex mcp logout devdrive', Error('crashed'))
    os.answers.set('codex mcp remove devdrive', {
      code: 1,
      stdout: '',
      stderr: "Error: No MCP server named 'devdrive' found.",
    })
    const s = await agents().act('remove', 'codex')
    expect(changes()).toEqual(['codex mcp logout devdrive', 'codex mcp remove devdrive'])
    expect(s.tools).toHaveLength(2)
  })

  test('other failures are reported', async () => {
    os.answers.set('codex mcp get devdrive --json', codexJson())
    os.answers.set('codex mcp remove devdrive', { code: 1, stdout: 'Permission denied', stderr: '' })
    await expect(agents().act('remove', 'codex')).rejects.toThrow(
      'Codex couldn’t finish: Permission denied',
    )
    os.answers.set('codex mcp remove devdrive', { code: 4, stdout: '', stderr: '' })
    await expect(agents().act('remove', 'codex')).rejects.toThrow('Codex couldn’t finish: exit 4')
  })

  test('nothing to remove, or canceled, changes nothing', async () => {
    await agents().act('remove', 'codex')
    expect(questions).toEqual([])
    os.files.set(HOME + '/.claude.json', claudeJson())
    answer = false
    await expect(agents().act('remove', 'claude')).rejects.toThrow(/^Canceled$/)
    expect(changes()).toEqual([])
  })
})

describe('sign-in', () => {
  beforeEach(() => os.answers.set('codex mcp get devdrive --json', codexJson()))

  test('runs the CLI’s login and waits for it', async () => {
    const a = agents()
    const signing = a.act('signIn', 'codex')
    await vi.waitFor(() => expect(os.logins).toHaveLength(1))
    expect(changes()).toEqual(['codex mcp login devdrive'])
    // Settings shows the sign-in as waiting, and another step must wait.
    // Cancel on Claude Code's card leaves Codex's sign-in alone.
    expect((await a.act('cancel', 'claude')).tools[1].signingIn).toBe(true)
    expect(os.logins[0].kill).not.toHaveBeenCalled()
    expect((await a.act('status')).tools.map((t) => t.signingIn)).toEqual([false, true])
    await expect(a.act('setup', 'claude')).rejects.toThrow('Wait for the current step to finish')
    os.logins[0].resolve({ code: 0, output: 'Logged in' })
    expect((await signing).tools[1].signingIn).toBe(false)
    // Steps are allowed again.
    os.files.set(HOME + '/.claude.json', claudeJson())
    await a.act('setup', 'claude')
  })

  test('Cancel stops the login', async () => {
    const a = agents()
    const signing = a.act('signIn', 'codex')
    const canceled = expect(signing).rejects.toThrow(/^Canceled$/)
    await vi.waitFor(() => expect(os.logins).toHaveLength(1))
    await a.act('cancel', 'codex')
    expect(os.logins[0].kill).toHaveBeenCalled()
    await canceled
    expect((await a.act('status')).tools[1].signingIn).toBe(false)
  })

  test('a failed login reports the CLI’s last line', async () => {
    const a = agents()
    const signing = a.act('signIn', 'codex')
    await vi.waitFor(() => expect(os.logins).toHaveLength(1))
    os.logins[0].resolve({ code: 1, output: 'Opening browser\nError: callback port in use\n' })
    await expect(signing).rejects.toThrow(
      'Codex couldn’t sign in: Error: callback port in use. You can also sign in from Codex itself',
    )
    const again = a.act('signIn', 'codex')
    await vi.waitFor(() => expect(os.logins).toHaveLength(2))
    os.logins[1].resolve({ code: 7, output: '' })
    await expect(again).rejects.toThrow('Codex couldn’t sign in: exit 7.')
  })

  test('Claude Code signs in inside a terminal, and its own error comes through', async () => {
    os.files.set(HOME + '/.claude.json', claudeJson())
    const a = agents()
    const signing = a.act('signIn', 'claude')
    await vi.waitFor(() => expect(os.logins).toHaveLength(1))
    expect(changes()).toEqual([`script -q /dev/null ${CLAUDE} mcp login devdrive`])
    // What the terminal shows when the browser's answer is refused, colors and link included.
    os.logins[0].resolve({
      code: 1,
      output:
        '^DStarting authentication for "devdrive"…\r\nIf the browser didn\'t open, visit:\r\n' +
        '  \x1b]8;;https://drive.example.test/authorize\x07https://drive.example.test/authorize\x1b]8;;\x07\r\n\r\n' +
        'Waiting for authorization… (^C to cancel)\r\n\x1b[1G\x1b[0JOr paste the redirect URL here: \x1b[33G' +
        '\x1b[0m\x1b[31mCouldn\'t complete authentication for "devdrive": HTTP 400: invalid_grant\x1b[0m\r\n\r\n',
    })
    await expect(signing).rejects.toThrow(
      'Claude Code couldn’t sign in: Couldn\'t complete authentication for "devdrive": HTTP 400: invalid_grant. You can also sign in from Claude Code itself.',
    )
  })

  test('gives up after five minutes', async () => {
    vi.useFakeTimers()
    const a = agents()
    const signing = a.act('signIn', 'codex')
    const failed = expect(signing).rejects.toThrow('Sign-in timed out')
    await vi.waitFor(() => expect(os.logins).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT)
    await failed
    expect(os.logins[0].kill).toHaveBeenCalled()
  })

  test.each([
    ['isn’t set up', () => os.answers.delete('codex mcp get devdrive --json')],
    [
      'points elsewhere',
      () => os.answers.set('codex mcp get devdrive --json', codexJson('https://old.test/mcp')),
    ],
    ['the server lacks agents', () => (metadata = async () => new Response(null, { status: 404 }))],
  ])('needs setting up first when it %s', async (_, arrange) => {
    arrange()
    await expect(agents().act('signIn', 'codex')).rejects.toThrow('Set up Codex for this server first')
    expect(os.logins).toEqual([])
  })
})
