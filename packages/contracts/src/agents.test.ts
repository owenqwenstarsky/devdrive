// The commands that connect Claude Code and Codex to a server: run by the desktop app, shown on the web.
import { describe, expect, test } from 'vitest'
import { agentCommands, AGENT_NAMES, AGENT_TOOLS, keyCommands, shellWord, typedCommands } from './agents'

const URL = 'https://drive.example.test/mcp'

describe('agentCommands', () => {
  test('Claude Code adds a user-scope HTTP server named devdrive', () => {
    expect(agentCommands('claude', URL)).toEqual({
      add: ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'devdrive', URL],
      login: ['mcp', 'login', 'devdrive'],
      logout: ['mcp', 'logout', 'devdrive'],
      remove: ['mcp', 'remove', 'devdrive', '--scope', 'user'],
    })
  })
  test('Codex adds a streamable HTTP server by URL', () => {
    expect(agentCommands('codex', URL)).toEqual({
      add: ['mcp', 'add', 'devdrive', '--url', URL],
      login: ['mcp', 'login', 'devdrive'],
      logout: ['mcp', 'logout', 'devdrive'],
      remove: ['mcp', 'remove', 'devdrive'],
    })
  })
  test('every tool has a name', () => {
    expect(AGENT_TOOLS.map((t) => AGENT_NAMES[t])).toEqual(['Claude Code', 'Codex'])
  })
})

test('keyCommands connect with an API key instead of signing in', () => {
  const { claude, codex } = keyCommands(URL, 'ddkey_abc')
  expect(claude).toBe(
    `claude mcp add --transport http --scope user devdrive ${URL} --header 'Authorization: Bearer ddkey_abc'`,
  )
  // Codex keeps only the variable's name, so the key never lands in its settings.
  expect(codex).toBe(
    `export DEVDRIVE_API_KEY=ddkey_abc && codex mcp add devdrive --url ${URL} --bearer-token-env-var DEVDRIVE_API_KEY`,
  )
})

describe('typedCommands', () => {
  test('are the same arguments as one line to paste', () => {
    expect(typedCommands('claude', URL)).toEqual({
      add: 'claude mcp add --transport http --scope user devdrive ' + URL,
      login: 'claude mcp login devdrive',
    })
    expect(typedCommands('codex', 'http://localhost:3000/mcp')).toEqual({
      add: 'codex mcp add devdrive --url http://localhost:3000/mcp',
      login: 'codex mcp login devdrive',
    })
  })
  test('anything a shell would read differently is quoted', () => {
    expect(shellWord('https://x.test/a b')).toBe("'https://x.test/a b'")
    expect(shellWord("it's;$(rm)")).toBe(`'it'\\''s;$(rm)'`)
    expect(typedCommands('codex', 'https://x.test/m?a=1&b=2').add).toBe(
      "codex mcp add devdrive --url 'https://x.test/m?a=1&b=2'",
    )
  })
})
