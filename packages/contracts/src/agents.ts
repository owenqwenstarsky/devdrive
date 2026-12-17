// Coding agents DevDrive sets up (Claude Code and Codex): the commands that connect them to a
// server's MCP endpoint. Shared by Settings → Agents on the web (shown to copy) and the desktop app
// (run with these exact arguments).
import type { AgentTool } from './client'

/** The name of the MCP server in each agent's settings. */
export const SERVER = 'devdrive'
export const AGENT_TOOLS: AgentTool[] = ['claude', 'codex']
export const AGENT_NAMES: Record<AgentTool, string> = { claude: 'Claude Code', codex: 'Codex' }
export const AGENT_INSTALL: Record<AgentTool, string> = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli',
}

/** Each step's arguments to the agent's CLI. The URL is the server's MCP endpoint. */
export function agentCommands(tool: AgentTool, url: string) {
  return tool === 'claude'
    ? {
        add: ['mcp', 'add', '--transport', 'http', '--scope', 'user', SERVER, url],
        login: ['mcp', 'login', SERVER],
        logout: ['mcp', 'logout', SERVER],
        remove: ['mcp', 'remove', SERVER, '--scope', 'user'],
      }
    : {
        add: ['mcp', 'add', SERVER, '--url', url],
        login: ['mcp', 'login', SERVER],
        logout: ['mcp', 'logout', SERVER],
        remove: ['mcp', 'remove', SERVER],
      }
}
/** One argument as a POSIX shell reads it: plain words as they are, anything else in single quotes. */
export const shellWord = (arg: string) =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", `'\\''`) + "'"
/** The setup and sign-in steps as someone types them in a terminal. */
export function typedCommands(tool: AgentTool, url: string) {
  const c = agentCommands(tool, url)
  const typed = (args: string[]) => [tool, ...args].map(shellWord).join(' ')
  return { add: typed(c.add), login: typed(c.login) }
}
