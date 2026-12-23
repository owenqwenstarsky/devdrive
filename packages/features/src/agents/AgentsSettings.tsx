// Settings → Agents: connecting AI agents (MCP clients) such as Claude Code and Codex to DevDrive,
// and the agents connected now. On the desktop, Claude Code and Codex are set up with one click by
// running their own CLIs in the main process; on the web, the same commands are shown to copy.
import { useEffect, useState } from 'react'
import {
  Bot,
  CircleCheck,
  ExternalLink,
  LogIn,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Terminal,
  TriangleAlert,
  Unplug,
  X,
} from 'lucide-react'
import {
  action,
  type AgentAction,
  type AgentSetup,
  type AgentsInfo,
  type AgentsStatus,
  type AgentTool,
  type ConnectedAgent,
} from '../../../contracts/src/client'
import { AGENT_INSTALL, AGENT_NAMES, AGENT_TOOLS, typedCommands } from '../../../contracts/src/agents'
import { CopyField, day, Empty, Loading, when } from '../../../ui/src/Parts'
import { OauthApps } from './OauthApps'

export type Ask = (c: {
  title: string
  body: string
  label: string
  run: () => Promise<unknown>
}) => void
type Props = {
  run: (fn: () => Promise<unknown>) => Promise<void>
  ask: Ask
  note: (text: string) => void
  /** Administrators get a way to the switch that turns agents on. */
  admin: boolean
  /** The server has API keys, which can also connect an agent. */
  keys: boolean
  go: (url: string) => void
}

const ACCESS: Record<ConnectedAgent['scopes'][number], string> = {
  'drive.read': 'Read',
  'drive.write': 'Change files',
  'drive.share': 'Share',
  'sites.publish': 'Publish sites',
}
/** Connected agents that are probably this tool, by the name the agent gave itself. */
const named: Record<AgentTool, RegExp> = { claude: /claude/i, codex: /codex/i }
/** A desktop step the person canceled in its dialog isn't an error. */
const canceled = (e: unknown) => /Canceled$/.test((e as Error).message)

export type CardState = 'missing' | 'absent' | 'elsewhere' | 'signed-out' | 'connected'
/** Where one agent on this computer stands with this server. */
export function cardState(t: AgentSetup, url: string | null, agents: ConnectedAgent[]): CardState {
  if (!t.path) return 'missing'
  if (!t.configured) return 'absent'
  if (!url || t.url !== url) return 'elsewhere'
  // Codex knows whether it holds a sign-in; Claude Code doesn't say, so the server's list decides.
  const signedIn = t.signedIn ?? agents.some((a) => named[t.tool].test(a.name))
  return signedIn ? 'connected' : 'signed-out'
}

function Commands({ tool, url }: { tool: AgentTool; url: string }) {
  const c = typedCommands(tool, url)
  return (
    <div className="stack">
      <CopyField value={c.add} label={'command that adds DevDrive to ' + AGENT_NAMES[tool]} />
      <small>
        Then sign in with <code>{c.login}</code>
        {tool === 'claude' && (
          <>
            , or with <code>/mcp</code> inside Claude Code
          </>
        )}
        .
      </small>
    </div>
  )
}

function AgentCard({
  t,
  url,
  agents,
  act,
}: {
  t: AgentSetup
  url: string | null
  agents: ConnectedAgent[]
  act: (a: AgentAction, tool: AgentTool) => void
}) {
  const name = AGENT_NAMES[t.tool]
  const state = cardState(t, url, agents)
  const badge = {
    missing: <span className="badge">Not installed</span>,
    absent: <span className="badge">Not set up</span>,
    elsewhere: <span className="badge warn">Set up for another server</span>,
    'signed-out': <span className="badge warn">Not signed in</span>,
    connected: (
      <span className="badge ok">
        <CircleCheck /> Connected
      </span>
    ),
  }[state]
  return (
    <section className="card" aria-label={name}>
      <div className="card-head">
        <Terminal />
        <div>
          <h3>{name}</h3>
          <p>{t.version ?? (t.path ? t.path : 'Not found on this computer')}</p>
        </div>
        {badge}
      </div>
      {state === 'missing' && (
        <div className="stack">
          <p className="muted">
            Install {name}, then come back here.{' '}
            <a href={AGENT_INSTALL[t.tool]} target="_blank" rel="noreferrer">
              <ExternalLink /> How to install {name}
            </a>
          </p>
          {url && <Commands tool={t.tool} url={url} />}
        </div>
      )}
      {state === 'elsewhere' && (
        <p className="muted">
          {name}’s devdrive server points to{' '}
          {t.url ? <code>{t.url}</code> : 'something that isn’t a web address'}. Set it up again to use
          this server instead.
        </p>
      )}
      {state === 'signed-out' && (
        <p className="muted">
          {t.signingIn
            ? 'Finish signing in in your browser.'
            : name + ' is set up. Sign in now, or later from ' + name + ' itself.'}
        </p>
      )}
      {state === 'connected' && (
        <p className="muted">{name} can use your DevDrive, with the access you approved.</p>
      )}
      {state !== 'missing' && (
        <div className="row wrap">
          {(state === 'absent' || state === 'elsewhere') && (
            <button className="primary" disabled={!url} onClick={() => act('setup', t.tool)}>
              <PlugZap /> Set up
            </button>
          )}
          {state === 'signed-out' &&
            (t.signingIn ? (
              <button onClick={() => act('cancel', t.tool)}>
                <X /> Cancel sign-in
              </button>
            ) : (
              <button className="primary" onClick={() => act('signIn', t.tool)}>
                <LogIn /> Sign in
              </button>
            ))}
          {t.configured && (
            <button className="danger" disabled={t.signingIn} onClick={() => act('remove', t.tool)}>
              <Unplug /> Remove
            </button>
          )}
        </div>
      )}
    </section>
  )
}

export function AgentsSettings({ run, ask, note, admin, keys, go }: Props) {
  const [info, set] = useState<AgentsInfo>(),
    [local, setLocal] = useState<AgentsStatus>(),
    [working, setWorking] = useState<AgentTool>()
  const desktop = typeof window === 'undefined' ? undefined : window.desktop?.agents
  const load = async () => set(await action<AgentsInfo>('agents'))
  useEffect(() => {
    void run(load)
    // Looking for the CLIs takes a moment; the rest of the page doesn't wait for it.
    if (desktop) void run(async () => setLocal(await desktop('status')))
  }, [])
  /** A desktop step, then a fresh look at the server's list (a sign-in adds an agent there). */
  const act = (a: AgentAction, tool: AgentTool) => {
    if (a !== 'cancel') setWorking(tool)
    else if (local)
      // Canceling answers at once; the waiting sign-in then ends.
      setLocal({
        ...local,
        tools: local.tools.map((t) => (t.tool === tool ? { ...t, signingIn: false } : t)),
      })
    void run(async () => {
      try {
        // Show the sign-in as waiting right away; the main process answers when it finishes.
        if (a === 'signIn' && local)
          setLocal({
            ...local,
            tools: local.tools.map((t) => (t.tool === tool ? { ...t, signingIn: true } : t)),
          })
        setLocal(await desktop!(a, tool))
        await load()
        if (a === 'setup') note(AGENT_NAMES[tool] + ' is set up for DevDrive')
        if (a === 'remove') note('DevDrive removed from ' + AGENT_NAMES[tool])
        if (a === 'signIn') note(AGENT_NAMES[tool] + ' is signed in')
      } catch (e) {
        if (!canceled(e)) throw e
        setLocal(await desktop!('status'))
      } finally {
        if (a !== 'cancel') setWorking(undefined)
      }
    })
  }
  if (!info) return <Loading />
  if (!info.enabled)
    return (
      <Empty icon={Bot} title="AI agents are turned off">
        <p>An administrator of this server can turn them on in Administration → Instance.</p>
        {admin && <button onClick={() => go('/admin/instance')}>Open instance settings</button>}
      </Empty>
    )
  return (
    <div className="stack lg">
      <section className="card">
        <div className="card-head">
          <Bot />
          <div>
            <h3>Connect an agent</h3>
            <p>
              Coding agents such as Claude Code and Codex can read and change your drive through MCP.
              They act as you, with your access, and ask you to approve them first. You choose whether
              they may change files and share.
            </p>
          </div>
        </div>
        <label>
          Server address for agents
          <CopyField value={info.url} label="agent server address" />
          <small>
            Other MCP clients: add a remote (Streamable HTTP) server with this address. They sign in with
            OAuth.
          </small>
        </label>
        {keys && (
          <div className="row wrap">
            <small>
              For an agent that can’t open a browser, use an API key with the <code>mcp</code> scope.
            </small>
            <button className="small" onClick={() => go('/settings/keys')}>
              Create an API key
            </button>
          </div>
        )}
        {!desktop &&
          AGENT_TOOLS.map((tool) => (
            <div key={tool}>
              <h4>{AGENT_NAMES[tool]}</h4>
              <Commands tool={tool} url={info.url} />
            </div>
          ))}
      </section>
      {desktop && (
        <div>
          <div className="row">
            <h2 className="rows-title">On this computer</h2>
            <button
              className="small flat"
              aria-label="Check again"
              disabled={!!working}
              onClick={() => void run(async () => setLocal(await desktop('status')))}
            >
              <RefreshCw />
            </button>
          </div>
          {!local ? (
            <Loading label="Looking for Claude Code and Codex…" />
          ) : (
            <div className="stack">
              {!local.url && (
                <div className="callout warn" role="status">
                  <TriangleAlert />
                  <span>
                    This app couldn’t get the agent address from your server. Check your connection, or
                    ask the administrator to update DevDrive on the server.
                  </span>
                </div>
              )}
              {local.tools.map((t) => (
                <AgentCard key={t.tool} t={t} url={local.url} agents={info.agents} act={act} />
              ))}
            </div>
          )}
        </div>
      )}
      <div>
        <h2 className="rows-title">Connected agents</h2>
        {info.agents.length ? (
          <div className="rows">
            {info.agents.map((a) => (
              <div key={a.clientId}>
                {a.verified ? <ShieldCheck /> : <Bot />}
                <div className="main">
                  <strong>{a.name}</strong>
                  <small>
                    {a.verified
                      ? 'Identified by ' + a.verified
                      : a.by
                        ? 'OAuth application set up by ' + a.by
                        : 'Registered itself; name not verified'}{' '}
                    · {a.scopes.map((s) => ACCESS[s]).join(', ')}
                  </small>
                  <small>
                    Connected {day(a.connected)} · Last active {when(a.active)}
                  </small>
                </div>
                <button
                  className="small danger"
                  onClick={() =>
                    ask({
                      title: 'Disconnect ' + a.name + '?',
                      body:
                        a.name +
                        ' loses access to your DevDrive now. To use it again, approve it again when it asks.',
                      label: 'Disconnect',
                      run: async () => {
                        await action('disconnectAgent', { value: a.clientId })
                        await load()
                        note(a.name + ' disconnected')
                      },
                    })
                  }
                >
                  Disconnect
                </button>
              </div>
            ))}
          </div>
        ) : (
          <Empty icon={Bot} title="No agents connected" compact />
        )}
      </div>
      {info.apps && <OauthApps apps={info.apps} load={load} run={run} ask={ask} note={note} />}
    </div>
  )
}
