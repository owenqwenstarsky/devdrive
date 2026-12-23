'use client'
// The OAuth consent screen. The desktop app gets a fixed explanation. AI agents (MCP clients) show
// who they are and let the person choose what they may do: read is required, changing files is
// offered by default, and sharing and publishing sites have to be ticked.
import { useEffect, useState } from 'react'
import { request } from '../../contracts/src/client'
import { Brand } from '../../ui/src/Shell'

/** Message for a failed sign-in or consent request. */
export function signInFailure(status: number, consent = false) {
  if (status === 429) return 'Too many attempts. Wait a minute, then try again.'
  if (status >= 500) return 'The server couldn’t complete sign-in. Try again shortly.'
  return consent ? 'Couldn’t complete authorization. Try again.' : 'Email or password is incorrect.'
}

/** Mirrors `ConsentClient` in packages/auth/src/agents.ts. */
export type ConsentClient = {
  clientId: string
  name: string
  kind: 'desktop' | 'agent'
  verified: string | null
  uri: string | null
  /** Handle of the person here who set it up as an OAuth application. */
  by?: string
  /** Sites are set up on this server, so Publish sites can be offered. Absent from older servers. */
  sites?: boolean
}
/** Agent scopes the consent screen explains, in the order shown. */
export const agentScopes = [
  {
    scope: 'drive.read',
    label: 'See your files',
    detail: 'Browse, search and read files, folders, comments and versions you can open.',
    required: true,
    initial: true,
  },
  {
    scope: 'drive.write',
    label: 'Change your files',
    detail: 'Create, edit, rename, move and trash files and folders, and comment.',
    required: false,
    initial: true,
  },
  {
    scope: 'drive.share',
    label: 'Share your files',
    detail: 'Give people access and create public links to files you own.',
    required: false,
    initial: false,
  },
  {
    scope: 'sites.publish',
    label: 'Publish sites',
    detail: 'Publish your sites to everyone who can open sites on this network, and take them down.',
    required: false,
    initial: false,
  },
] as const
/** The scopes to grant: requested agent scopes the person kept, plus requested non-agent scopes. */
export function grantedScopes(requested: string[], chosen: ReadonlySet<string>) {
  const agent = new Set<string>(agentScopes.map((s) => s.scope))
  return requested.filter((s) => !agent.has(s) || chosen.has(s))
}

export function Consent() {
  const [query] = useState(() => new URLSearchParams(location.search)),
    clientId = query.get('client_id') || 'desktop',
    requested = (query.get('scope') || '').split(' ').filter(Boolean)
  const offered = agentScopes.filter((s) => requested.includes(s.scope))
  // null for the desktop app, undefined while an agent's details load.
  const [client, setClient] = useState<ConsentClient | null | undefined>(
    clientId === 'desktop' ? null : undefined,
  )
  const [chosen, choose] = useState<Set<string>>(
    () => new Set(offered.filter((s) => s.initial || s.required).map((s) => s.scope)),
  )
  const [error, fail] = useState(''),
    [busy, set] = useState(false)
  useEffect(() => {
    if (clientId === 'desktop') return
    request<ConsentClient>('consent?client_id=' + encodeURIComponent(clientId)).then(setClient, () =>
      fail('This app isn’t registered with DevDrive. Start connecting it again.'),
    )
  }, [clientId])
  const agent = client?.kind === 'agent' ? client : null
  // Publish sites only where Sites are set up. A hidden choice is never ticked, so never granted.
  const shown = offered.filter((s) => s.scope !== 'sites.publish' || agent?.sites)
  async function submit(accept: boolean) {
    set(true)
    fail('')
    try {
      const oauth_query = location.search.slice(1)
      const r = await fetch('/api/auth/oauth2/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          accept,
          ...(agent && accept && { scope: grantedScopes(requested, chosen).join(' ') }),
          oauth_query: oauth_query || undefined,
        }),
      })
      if (!r.ok) throw Error(signInFailure(r.status, true))
      const result = await r.json()
      if (result.url) location.assign(result.url)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      set(false)
    }
  }
  const ready = client !== undefined
  return (
    <main className="login">
      <div className="art" />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit(true)
        }}
      >
        <Brand />
        {!agent ? (
          <>
            <h1>Authorize DevDrive Desktop?</h1>
            <p>
              Allow this computer to read and change your files, repositories and account settings while
              you’re offline.
            </p>
          </>
        ) : (
          <>
            <h1>Allow {agent.name} to use your DevDrive?</h1>
            <p>
              {agent.verified ? (
                <>
                  Published by <strong>{agent.verified}</strong>.
                </>
              ) : agent.by ? (
                <>
                  Set up on this server by <strong>{agent.by}</strong>. DevDrive can’t confirm who runs
                  it, so ask them if you’re not sure.
                </>
              ) : (
                'This app registered itself, so DevDrive can’t confirm its name.'
              )}{' '}
              {agent.uri && (
                <a href={agent.uri} target="_blank" rel="noreferrer noopener">
                  {new URL(agent.uri).host}
                </a>
              )}
            </p>
            <p>
              It acts as you, with your access to files, folders and repositories. Choose what it may do.
              You can disconnect it at any time in Settings.
            </p>
            <fieldset className="choices">
              <legend>Access</legend>
              {shown.map((s) => (
                <label className="check" key={s.scope}>
                  <input
                    type="checkbox"
                    name="scope"
                    value={s.scope}
                    checked={chosen.has(s.scope)}
                    disabled={s.required || busy}
                    onChange={(e) => {
                      const next = new Set(chosen)
                      if (e.target.checked) next.add(s.scope)
                      else next.delete(s.scope)
                      choose(next)
                    }}
                  />
                  <span>
                    {s.label}
                    <small>{s.detail}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy || !ready}>
          Allow access
        </button>
        <button type="button" disabled={busy || !ready} onClick={() => submit(false)}>
          Deny
        </button>
      </form>
    </main>
  )
}
