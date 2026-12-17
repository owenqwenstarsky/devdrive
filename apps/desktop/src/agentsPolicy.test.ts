// Pure rules for setting up Claude Code and Codex: finding them, reading what they print, the server URL
// and the questions asked first.
import { describe, expect, test } from 'vitest'
import {
  claudeServer,
  codexServer,
  fallbackDirs,
  lastLine,
  loginCommand,
  mcpUrl,
  notFound,
  removeQuestion,
  searchPath,
  setupQuestion,
  SHELL_ARGS,
  shellOf,
  shellPath,
  versionOf,
} from './agentsPolicy'

const URL = 'https://drive.example.test/mcp'

describe('finding the CLIs', () => {
  test('the login shell is asked for PATH; an odd SHELL falls back to zsh', () => {
    expect(shellOf({ SHELL: '/opt/homebrew/bin/fish' })).toBe('/opt/homebrew/bin/fish')
    expect(shellOf({})).toBe('/bin/zsh')
    expect(shellOf({ SHELL: 'zsh' })).toBe('/bin/zsh')
    expect(shellOf({ SHELL: '/bin/zsh; rm -rf ~' })).toBe('/bin/zsh')
    expect(SHELL_ARGS[0]).toBe('-ilc')
  })
  test('PATH is read between the markers, whatever else the profile prints', () => {
    expect(shellPath('Welcome!\n__DEVDRIVE_PATH__/a:/b\n__DEVDRIVE_PATH__more')).toBe('/a:/b')
    expect(shellPath('no markers')).toBe('')
    expect(shellPath(undefined)).toBe('')
  })
  test('the search path is the shell’s, the app’s, then the usual places, absolute and without repeats', () => {
    expect(searchPath('/a:relative::/b', '/b:/usr/bin', '/Users/me')).toEqual([
      '/a',
      '/b',
      '/usr/bin',
      ...fallbackDirs('/Users/me'),
    ])
    expect(fallbackDirs('/Users/me')).toContain('/Users/me/.local/bin')
    expect(searchPath('', undefined, '/h')).toEqual(fallbackDirs('/h'))
  })
})

describe('what is configured', () => {
  test('Claude Code: the user-scope server in ~/.claude.json', () => {
    expect(
      claudeServer(JSON.stringify({ mcpServers: { devdrive: { type: 'http', url: URL } } })),
    ).toEqual({
      configured: true,
      url: URL,
      signedIn: null,
    })
    expect(claudeServer(JSON.stringify({ mcpServers: { devdrive: { command: 'x' } } }))).toEqual({
      configured: true,
      url: null,
      signedIn: null,
    })
    for (const text of [
      null,
      '',
      '{',
      '{}',
      '{"mcpServers":{"other":{}}}',
      '{"mcpServers":{"devdrive":1}}',
    ])
      expect(claudeServer(text)).toEqual({ configured: false, url: null, signedIn: null })
  })
  test('Codex: the server and its sign-in from `mcp get --json`', () => {
    const json = (auth: unknown, url: unknown = URL) =>
      JSON.stringify({
        name: 'devdrive',
        transport: { type: 'streamable_http', url },
        auth_status: auth,
      })
    expect(codexServer(json('oauth'))).toEqual({ configured: true, url: URL, signedIn: true })
    expect(codexServer(json('o_auth')).signedIn).toBe(true)
    expect(codexServer(json('not_logged_in')).signedIn).toBe(false)
    expect(codexServer(json('bearer_token')).signedIn).toBeNull()
    expect(codexServer(json('unsupported', 5))).toEqual({ configured: true, url: null, signedIn: null })
    expect(codexServer('not json')).toEqual({ configured: false, url: null, signedIn: null })
    expect(notFound("Error: No MCP server named 'devdrive' found.")).toBe(true)
    expect(notFound('permission denied')).toBe(false)
  })
  test('versions and errors are cut to one line', () => {
    expect(versionOf('2.1.351 (Claude Code)\nextra')).toBe('2.1.351 (Claude Code)')
    expect(versionOf('  ')).toBeNull()
    expect(lastLine('\x1b[31mfirst\x1b[0m\n  Error: \x1b[1mbad\x1b[0m  \n\n')).toBe('Error: bad')
    expect(lastLine('')).toBe('')
    expect(lastLine('x'.repeat(400))).toHaveLength(300)
    // In a terminal, links are left out, and a cursor move or a carriage return starts a new line.
    expect(lastLine('\x1b]8;;https://a.test/\x07https://a.test/\x1b]8;;\x07\r\n')).toBe(
      'https://a.test/',
    )
    expect(lastLine('see \x1b]8;;x\x1b\\the link\x1b]8;;\x1b\\\r\n\r\n')).toBe('see the link')
    expect(lastLine('Ask: \x1b[33G\x1b[0m\x1b[31mError: bad\x1b[0m\r\n')).toBe('Error: bad')
    expect(lastLine('\x1b[?25l50%\r100%\r\n')).toBe('100%')
  })
  test('Claude Code’s sign-in runs in a terminal from script; Codex’s runs as it is', () => {
    expect(loginCommand('claude', '/bin/claude', URL)).toEqual({
      file: '/usr/bin/script',
      args: ['-q', '/dev/null', '/bin/claude', 'mcp', 'login', 'devdrive'],
    })
    expect(loginCommand('codex', '/bin/codex', URL)).toEqual({
      file: '/bin/codex',
      args: ['mcp', 'login', 'devdrive'],
    })
  })
})

describe('mcpUrl', () => {
  test('takes the resource from the server’s metadata', () => {
    expect(mcpUrl({ resource: URL })).toBe(URL)
    expect(mcpUrl({ resource: 'http://localhost:3000/mcp' })).toBe('http://localhost:3000/mcp')
  })
  test.each([
    ['missing', {}],
    ['not metadata', null],
    ['not a string', { resource: 1 }],
    ['not a URL', { resource: 'mcp' }],
    ['another scheme', { resource: 'file:///etc/passwd' }],
    ['credentials', { resource: 'https://a:b@x.test/mcp' }],
    ['a query', { resource: 'https://x.test/mcp?x=1' }],
    ['a fragment', { resource: 'https://x.test/mcp#x' }],
    ['too long', { resource: 'https://x.test/' + 'a'.repeat(2100) }],
  ])('refuses %s', (_, metadata) => {
    expect(mcpUrl(metadata)).toBeNull()
  })
})

describe('questions', () => {
  test('setting up names the server and what it replaces', () => {
    const none = { configured: false, url: null, signedIn: null }
    expect(setupQuestion('claude', URL, none)).toEqual({
      message: 'Set up Claude Code to use DevDrive?',
      detail: expect.stringContaining(
        'pointing to ' + URL + '. Then sign in to DevDrive, here or in Claude Code.',
      ),
      button: 'Set up',
    })
    expect(
      setupQuestion('codex', URL, { configured: true, url: 'https://old.test/mcp', signedIn: true })
        .detail,
    ).toContain('It replaces the devdrive server Codex has now (https://old.test/mcp).')
    expect(
      setupQuestion('codex', URL, { configured: true, url: null, signedIn: null }).detail,
    ).toContain('It replaces the devdrive server Codex has now. ')
  })
  test('removing says it signs out', () => {
    expect(removeQuestion('codex')).toEqual({
      message: 'Remove DevDrive from Codex?',
      detail: expect.stringContaining('Signs Codex out of DevDrive'),
      button: 'Remove',
    })
  })
})
