// @vitest-environment node
// Finding and running Claude Code and Codex on Windows: the pure rules, then the same steps as on
// macOS against a fake Windows. No program runs and no file is read.
import { describe, expect, test, vi } from 'vitest'
import { createAgents, type System } from './agents'
import {
  fallbackDirs,
  launch,
  launchInTerminal,
  programs,
  registryPath,
  searchPath,
  variable,
  withPath,
} from './agentsWindows'

const HOME = 'C:\\Users\\me'
const CMD = 'C:\\Windows\\System32\\cmd.exe'
const NPM = HOME + '\\AppData\\Roaming\\npm'
const CLAUDE = HOME + '\\.local\\bin\\claude.exe'
const CODEX = NPM + '\\codex.cmd'
const URL = 'https://drive.example.test/mcp'
const env = { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows;"C:\\Tools"', USERPROFILE: HOME }

describe('the environment', () => {
  test('names are found whatever their case, and there is only ever one Path', () => {
    expect(variable({ PATH: 'x' }, 'Path')).toBe('x')
    expect(variable({}, 'Path')).toBe('')
    expect(withPath({ PATH: 'x', path: 'y', A: '1' }, ['C:\\a', 'C:\\b'])).toEqual({
      A: '1',
      Path: 'C:\\a;C:\\b',
    })
  })
  test('the saved Path is read from the registry, with its variables filled in', () => {
    const out = (type: string, value: string) =>
      `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    ${type}    ${value}\r\n\r\n`
    expect(registryPath(out('REG_EXPAND_SZ', '%userprofile%\\bin;%NOPE%\\x;C:\\a b'), env)).toBe(
      HOME + '\\bin;%NOPE%\\x;C:\\a b',
    )
    expect(registryPath(out('REG_SZ', 'C:\\a'), env)).toBe('C:\\a')
    expect(registryPath('ERROR: The system was unable to find it', env)).toBe('')
    expect(registryPath(undefined, env)).toBe('')
  })
  test('the search path has full paths only, without repeats', () => {
    const dirs = searchPath('C:\\saved;relative;;c:\\windows\\', env, HOME)
    expect(dirs.slice(0, 3)).toEqual(['C:\\saved', 'c:\\windows\\', 'C:\\Tools'])
    expect(dirs).toEqual(expect.arrayContaining([HOME + '\\.local\\bin', NPM]))
    expect(fallbackDirs({ LOCALAPPDATA: 'D:\\L', APPDATA: 'D:\\R' }, HOME)).toEqual(
      expect.arrayContaining(['D:\\L\\Programs\\OpenAI\\Codex\\bin', 'D:\\R\\npm']),
    )
    expect(programs('C:\\a', 'codex')).toEqual(['C:\\a\\codex.exe', 'C:\\a\\codex.cmd'])
  })
})

describe('running a CLI', () => {
  test('programs start directly; .cmd files through cmd.exe, already quoted', () => {
    expect(launch(CLAUDE, ['--version'], env)).toEqual({ file: CLAUDE, args: ['--version'] })
    expect(launch(CODEX, ['mcp', 'add', 'devdrive', '--url', URL], env)).toEqual({
      file: CMD,
      args: ['/d', '/s', '/v:off', '/c', `""${CODEX}" mcp add devdrive --url ${URL}"`],
      verbatim: true,
    })
    expect(launch(CODEX, [], {}).file).toBe(CMD)
  })
  test.each(['&calc', '|calc', '%PATH%', '^x', '"x', '<x', '>x', ' x', '(x)', '!x!', '\nx', ''])(
    'nothing cmd.exe could act on reaches its command line: %j',
    (text) => {
      const arg = text && 'https://drive.example.test/' + text
      expect(() => launch(CODEX, ['mcp', 'add', arg], env)).toThrow('can’t be passed on safely')
      expect(() => launchInTerminal(CLAUDE, ['mcp', 'add', arg], env)).toThrow('safely')
    },
  )
  test('nor a folder with a variable in its name', () => {
    expect(() => launch('C:\\%TEMP%\\codex.cmd', [], env)).toThrow('can’t run it from')
  })
  test('a terminal is a console window that is waited for', () => {
    const args = ['mcp', 'login', 'devdrive']
    const start = 'start "DevDrive sign-in" /wait '
    const end = ' & call exit %^errorlevel%'
    expect(launchInTerminal(CLAUDE, args, env)).toEqual({
      file: CMD,
      args: ['/d', '/s', '/v:off', '/c', `"${start}"${CLAUDE}" mcp login devdrive${end}"`],
      verbatim: true,
    })
    const script = NPM + '\\claude.cmd'
    expect(launchInTerminal(script, args, env).args.at(-1)).toBe(
      `"${start}"${CMD}" /d /s /v:off /c ""${script}" mcp login devdrive"${end}"`,
    )
    // The first cmd.exe sees the path outside quotes, so it must not act on what is in it.
    expect(launchInTerminal('C:\\a & (b)\\claude.cmd', args, env).args.at(-1)).toContain(
      '/c ""C:\\a ^& ^(b^)\\claude.cmd" mcp',
    )
  })
})

describe('Settings → Agents on Windows', () => {
  function windows() {
    const calls: { file: string; line: string; env: NodeJS.ProcessEnv; verbatim?: boolean }[] = []
    let configured = false
    const system: System = {
      platform: 'win32',
      env,
      home: HOME,
      async run(file, args, options) {
        if (file.endsWith('reg.exe'))
          return { code: 0, stdout: `  Path  REG_SZ  ${NPM}\r\n`, stderr: '' }
        const line = args.join(' ')
        calls.push({ file, line, ...options })
        if (/mcp get/.test(line))
          return configured
            ? { code: 0, stdout: JSON.stringify({ transport: { url: URL } }), stderr: '' }
            : { code: 1, stdout: '', stderr: "No MCP server named 'devdrive' found." }
        if (/mcp add/.test(line)) configured = true
        return { code: 0, stdout: '1.0.0\r\n', stderr: '' }
      },
      start: vi.fn(() => ({ done: Promise.resolve({ code: 0, output: '' }), kill: vi.fn() })),
      executable: async (path) => path === CLAUDE || path === CODEX,
      read: async (path) =>
        path === HOME + '\\.claude.json'
          ? JSON.stringify({ mcpServers: { devdrive: { url: URL } } })
          : null,
    }
    const agents = createAgents({
      system,
      origin: () => 'https://drive.example.test',
      fetch: async () => Response.json({ resource: URL }),
      confirm: async () => true,
    })
    return { agents, calls, system }
  }

  test('finds both, and runs each the way Windows needs', async () => {
    const { agents, calls } = windows()
    const { tools } = await agents.act('status')
    expect(tools.map((t) => [t.path, t.version, t.configured])).toEqual([
      [CLAUDE, '1.0.0', true],
      [CODEX, '1.0.0', false],
    ])
    expect(calls.find((c) => c.file === CLAUDE)).toMatchObject({ line: '--version' })
    expect(calls.filter((c) => c.file === CMD).every((c) => c.verbatim)).toBe(true)
    expect(calls[0].env.Path?.split(';')[0]).toBe(NPM)
  })
  test('sets up Codex and signs in, Claude Code in a window of its own', async () => {
    const { agents, calls, system } = windows()
    await agents.act('setup', 'codex')
    expect(calls.map((c) => c.line)).toContain(
      `/d /s /v:off /c ""${CODEX}" mcp add devdrive --url ${URL}"`,
    )
    await agents.act('signIn', 'codex')
    await agents.act('signIn', 'claude')
    const lines = vi.mocked(system.start).mock.calls.map((c) => [c[0], c[1].at(-1), c[3]])
    expect(lines).toEqual([
      [CMD, `""${CODEX}" mcp login devdrive"`, true],
      [
        CMD,
        `"start "DevDrive sign-in" /wait "${CLAUDE}" mcp login devdrive & call exit %^errorlevel%"`,
        true,
      ],
    ])
  })
  test('works from the usual places when the registry can’t be read', async () => {
    const { agents, system } = windows()
    const run = system.run
    system.run = async (file, args, options) => {
      if (file.endsWith('reg.exe')) throw Error('blocked')
      return run(file, args, options)
    }
    expect((await agents.act('status')).tools.map((t) => t.path)).toEqual([CLAUDE, CODEX])
  })
})
