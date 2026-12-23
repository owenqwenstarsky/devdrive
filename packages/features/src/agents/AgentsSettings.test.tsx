// @vitest-environment jsdom
// Settings → AI agents: the page on the web and on the desktop, and the administrator's switch.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentAction,
  AgentSetup,
  AgentsInfo,
  AgentsStatus,
  AgentTool,
  ConnectedAgent,
  Desktop,
} from '../../../contracts/src/client'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { Settings } from '../Settings'
import { cardState } from './AgentsSettings'

const URL = 'https://drive.example.test/mcp'
let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let info: AgentsInfo
const go = vi.fn()
const refresh = vi.fn(async () => {})
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
const claude: ConnectedAgent = {
  clientId: 'https://claude.example/client.json',
  name: 'Claude Code',
  kind: 'agent',
  verified: 'claude.example',
  uri: null,
  scopes: ['drive.read', 'drive.write'],
  connected: '2026-12-01T10:00:00Z',
  active: '2026-12-17T09:00:00Z',
}
const codex: ConnectedAgent = {
  ...claude,
  clientId: 'c2',
  name: 'Codex',
  verified: null,
  scopes: ['drive.read', 'drive.write', 'drive.share', 'sites.publish'],
}
const tool = (over: Partial<AgentSetup> & { tool: AgentTool }): AgentSetup => ({
  path: '/bin/' + over.tool,
  version: over.tool + ' 1.0.0',
  configured: false,
  url: null,
  signedIn: null,
  signingIn: false,
  ...over,
})

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  info = { enabled: true, url: URL, agents: [] }
  api = fakeApi((call: Call) => {
    if (call.body?.op === 'agents') return info
    if (call.body?.op === 'disconnectAgent') {
      info = { ...info, agents: info.agents.filter((a) => a.clientId !== call.body.value) }
      return { ok: true }
    }
    if (call.body?.op === 'security') return { keys: [], sessions: [], devices: [] }
    if (call.body?.op === 'admin')
      return { users: [], events: [], jobs: [], storage: { _sum: { size: 0 } } }
    if (call.body?.op === 'list') return { roots: [], mounts: [], filesystems: [] }
    return { ok: true }
  })
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  delete window.desktop
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function open(
  parts: string[],
  options: { admin?: boolean; agents?: boolean; apiKeys?: boolean } = {},
) {
  const s = state([], options.admin ?? false)
  s.instance = { name: 'DevDrive', banner: '', quota: 0, retention: 30 }
  s.apiKeys = options.apiKeys
  if ('agents' in options) s.instance.agents = options.agents
  await ui.render(
    <Settings
      key={Math.random()}
      s={s}
      go={go}
      parts={parts}
      refresh={refresh}
      run={run}
      share={vi.fn()}
    />,
  )
}
const ops = () => api.posts().map((b) => b.op)
const text = () => ui.host.textContent ?? ''

describe('the page', () => {
  it('is listed only by servers that support agents', async () => {
    await open(['settings', 'agents'])
    expect(ui.$$('aside button').map((b) => b.textContent)).toEqual(['Security & devices'])
    expect(ops()).toEqual(['security'])

    await open(['settings', 'agents'], { agents: true })
    expect(ui.$$('aside button').map((b) => b.textContent)).toEqual(['Security & devices', 'AI agents'])
    expect(ui.$('h1')!.textContent).toBe('AI agents')
    // The page loads its own data; the security list isn't fetched.
    expect(ops()).toEqual(['security', 'agents'])
  })

  it('on the web, shows the address and the commands to paste', async () => {
    await open(['settings', 'agents'], { agents: true })
    const fields = ui.$$('.copy-field code').map((c) => c.textContent)
    expect(fields).toEqual([
      URL,
      'claude mcp add --transport http --scope user devdrive ' + URL,
      'codex mcp add devdrive --url ' + URL,
    ])
    expect(text()).toContain('claude mcp login devdrive')
    expect(text()).toContain('No agents connected')
    expect(ui.byText('Set up')).toBeUndefined()
  })

  it('offers API keys and OAuth applications only on servers that have them', async () => {
    await open(['settings', 'agents'], { agents: true })
    expect(text()).not.toContain('OAuth applications')
    expect(ui.byText('Create an API key')).toBeUndefined()
    info = { ...info, apps: [], agents: [{ ...codex, by: 'ada' }] }
    await open(['settings', 'agents'], { agents: true, apiKeys: true })
    expect(text()).toContain('OAuth applications')
    expect(text()).toContain('OAuth application set up by ada')
    await ui.click(ui.byText('Create an API key'))
    expect(go).toHaveBeenLastCalledWith('/settings/keys')
  })

  it('when turned off, says so and points administrators to the switch', async () => {
    info = { ...info, enabled: false }
    await open(['settings', 'agents'], { agents: false })
    expect(text()).toContain('AI agents are turned off')
    expect(ui.$('.copy-field')).toBeNull()
    expect(ui.byText('Open instance settings')).toBeUndefined()

    await open(['settings', 'agents'], { agents: false, admin: true })
    await ui.click(ui.byText('Open instance settings'))
    expect(go).toHaveBeenCalledWith('/admin/instance')
  })

  it('lists connected agents with their access and disconnects one after asking', async () => {
    info = { ...info, agents: [claude, codex] }
    await open(['settings', 'agents'], { agents: true })
    const rows = ui.$$('.rows > div')
    expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual(['Claude Code', 'Codex'])
    expect(rows[0].textContent).toContain('Identified by claude.example · Read, Change files')
    expect(rows[1].textContent).toContain(
      'Registered itself; name not verified · Read, Change files, Share, Publish sites',
    )
    expect(rows[0].textContent).toContain('Last active')

    await ui.click(rows[1].querySelector('button'))
    expect(ui.$('dialog')!.textContent).toContain('Disconnect Codex?')
    await ui.click(ui.$('dialog .primary.danger'))
    expect(api.posts().at(-2)).toEqual({ op: 'disconnectAgent', value: 'c2' })
    expect(ui.$$('.rows > div')).toHaveLength(1)
    expect(text()).toContain('Codex disconnected')
  })
})

describe('on the desktop', () => {
  let local: AgentsStatus
  let calls: [AgentAction, AgentTool | undefined][]
  let answer: (action: AgentAction, tool?: AgentTool) => Promise<AgentsStatus>
  beforeEach(() => {
    calls = []
    local = {
      url: URL,
      tools: [tool({ tool: 'claude' }), tool({ tool: 'codex', path: null, version: null })],
    }
    answer = async () => local
    window.desktop = {
      sync: vi.fn(),
      connect: vi.fn(),
      instance: async () => 'https://drive.example.test',
      logout: vi.fn(),
      agents: vi.fn((action: AgentAction, t?: AgentTool) => {
        calls.push([action, t])
        return answer(action, t)
      }),
    } as Desktop
  })
  const card = (name: string) => ui.$(`section[aria-label="${name}"]`)!

  it('shows each agent on this computer and sets one up', async () => {
    await open(['settings', 'agents'], { agents: true })
    expect(ui.$$('aside button').map((b) => b.textContent)).toEqual([
      'Security & devices',
      'Sync',
      'AI agents',
    ])
    expect(calls).toEqual([['status', undefined]])
    expect(card('Claude Code').textContent).toContain('Not set up')
    expect(card('Claude Code').textContent).toContain('claude 1.0.0')
    // Not installed: an install link and the commands to run afterwards.
    expect(card('Codex').textContent).toContain('Not installed')
    expect(card('Codex').querySelector('a')!.getAttribute('href')).toBe(
      'https://developers.openai.com/codex/cli',
    )
    expect(card('Codex').querySelector('.copy-field code')!.textContent).toBe(
      'codex mcp add devdrive --url ' + URL,
    )
    // On the desktop the commands aren't repeated in the first card.
    expect(ui.$$('.copy-field')).toHaveLength(2)

    answer = async () =>
      (local = {
        ...local,
        tools: [tool({ tool: 'claude', configured: true, url: URL }), local.tools[1]],
      })
    await ui.click(card('Claude Code').querySelector<HTMLElement>('button.primary'))
    expect(calls.at(-1)).toEqual(['setup', 'claude'])
    expect(card('Claude Code').textContent).toContain('Not signed in')
    expect(text()).toContain('Claude Code is set up for DevDrive')
    // The server's list is fetched again after each step.
    expect(ops().filter((o) => o === 'agents')).toHaveLength(2)
  })

  it('signs in, shows the wait, and can cancel', async () => {
    local.tools[1] = tool({ tool: 'codex', configured: true, url: URL, signedIn: false })
    let finish!: (s: AgentsStatus) => void
    let fail!: (e: Error) => void
    await open(['settings', 'agents'], { agents: true })
    answer = (action) =>
      action === 'signIn'
        ? new Promise((resolve, reject) => ((finish = resolve), (fail = reject)))
        : Promise.resolve(local)
    await ui.click(card('Codex').querySelector<HTMLElement>('button.primary'))
    expect(calls.at(-1)).toEqual(['signIn', 'codex'])
    expect(card('Codex').textContent).toContain('Finish signing in in your browser.')
    expect(ui.$<HTMLButtonElement>('[aria-label="Check again"]')!.disabled).toBe(true)
    expect(ui.byText('Remove', 'section[aria-label="Codex"] button')!.disabled).toBe(true)

    await ui.click(ui.byText('Cancel sign-in'))
    expect(calls.at(-1)).toEqual(['cancel', 'codex'])
    expect(card('Codex').textContent).not.toContain('Finish signing in')
    // The canceled sign-in isn't an error.
    await act(async () => fail(Error("Error invoking remote method 'drive': Error: Canceled")))
    expect(failures).toEqual([])
    expect(calls.at(-1)).toEqual(['status', undefined])

    // Signing in again, this time to the end.
    await ui.click(card('Codex').querySelector<HTMLElement>('button.primary'))
    local = {
      ...local,
      tools: [local.tools[0], tool({ tool: 'codex', configured: true, url: URL, signedIn: true })],
    }
    await act(async () => finish(local))
    expect(card('Codex').textContent).toContain('Connected')
    expect(text()).toContain('Codex is signed in')
  })

  it('removes, and reports real failures', async () => {
    local.tools[0] = tool({ tool: 'claude', configured: true, url: 'https://old.example/mcp' })
    await open(['settings', 'agents'], { agents: true })
    expect(card('Claude Code').textContent).toContain('Set up for another server')
    expect(card('Claude Code').textContent).toContain('https://old.example/mcp')
    await ui.click(ui.byText('Remove'))
    expect(calls.at(-1)).toEqual(['remove', 'claude'])
    expect(text()).toContain('DevDrive removed from Claude Code')

    answer = async () => {
      throw Error('Claude Code couldn’t finish: config is read-only')
    }
    await ui.click(ui.byText('Set up'))
    expect(failures).toEqual(['Claude Code couldn’t finish: config is read-only'])
  })

  it('checks again on request, and warns when the server gives no address', async () => {
    local.url = null
    await open(['settings', 'agents'], { agents: true })
    expect(text()).toContain('couldn’t get the agent address')
    expect(ui.byText('Set up')!.disabled).toBe(true)
    await ui.click(ui.$('[aria-label="Check again"]'))
    expect(calls).toEqual([
      ['status', undefined],
      ['status', undefined],
    ])
  })

  it('an older desktop app without agent setup gets the commands instead', async () => {
    delete window.desktop!.agents
    await open(['settings', 'agents'], { agents: true })
    expect(ui.$$('.copy-field')).toHaveLength(3)
    expect(ui.$('section[aria-label="Codex"]')).toBeNull()
  })
})

describe('cardState', () => {
  const t = (over: Partial<AgentSetup> = {}) =>
    tool({ tool: 'claude', configured: true, url: URL, ...over })
  it('reads where an agent stands', () => {
    expect(cardState(t({ path: null }), URL, [])).toBe('missing')
    expect(cardState(t({ configured: false }), URL, [])).toBe('absent')
    expect(cardState(t({ url: 'https://x/mcp' }), URL, [])).toBe('elsewhere')
    expect(cardState(t(), null, [])).toBe('elsewhere')
    expect(cardState(t({ signedIn: false }), URL, [claude])).toBe('signed-out')
    expect(cardState(t({ signedIn: true }), URL, [])).toBe('connected')
  })
  it('Claude Code doesn’t say whether it signed in, so the server’s list decides', () => {
    expect(cardState(t(), URL, [])).toBe('signed-out')
    expect(cardState(t(), URL, [codex])).toBe('signed-out')
    expect(cardState(t(), URL, [claude])).toBe('connected')
  })
})

describe('the instance switch', () => {
  it('turns agents off and on, and isn’t shown by older servers', async () => {
    const s = (agents?: boolean) => open(['admin', 'instance'], { admin: true, agents })
    api.fetch.mockClear()
    await s(true)
    const box = ui.$<HTMLInputElement>('input[name=agents]')!
    expect(box.checked).toBe(true)
    await act(async () => box.click())
    await ui.submit(ui.$<HTMLFormElement>('form.card'))
    expect(api.posts().at(-1)).toEqual({
      op: 'config',
      name: 'DevDrive',
      banner: '',
      quota: 0,
      retention: 30,
      agents: false,
    })

    await s(false)
    expect(ui.$<HTMLInputElement>('input[name=agents]')!.checked).toBe(false)

    await open(['admin', 'instance'], { admin: true })
    expect(ui.$('input[name=agents]')).toBeNull()
    await ui.submit(ui.$<HTMLFormElement>('form.card'))
    expect(api.posts().at(-1)).not.toHaveProperty('agents')
  })

  it('other admin pages leave the setting alone', async () => {
    await open(['admin', 'storage'], { admin: true, agents: false })
    await ui.submit(ui.$<HTMLFormElement>('form.card'))
    expect(api.posts().at(-1)).not.toHaveProperty('agents')
  })

  it('disconnecting an agent reads well in the activity log', async () => {
    const { actionLabels } = await import('../Settings')
    expect(actionLabels.disconnectAgent).toBe('Disconnected an AI agent')
  })
})
