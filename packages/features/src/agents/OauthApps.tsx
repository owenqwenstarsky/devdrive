// OAuth applications in Settings → AI agents: a client ID and secret for MCP clients that ask for
// them. Claude Code, Codex and other clients that register themselves don't need one.
import { useState } from 'react'
import { AppWindow, CircleCheck } from 'lucide-react'
import { action, type NewOauthApp, type OauthApp } from '../../../contracts/src/client'
import { CopyField, day } from '../../../ui/src/Parts'
import type { Ask } from './AgentsSettings'

export function OauthApps({
  apps,
  load,
  run,
  ask,
  note,
}: {
  apps: OauthApp[]
  load: () => Promise<unknown>
  run: (fn: () => Promise<unknown>) => Promise<void>
  ask: Ask
  note: (text: string) => void
}) {
  const [made, setMade] = useState<NewOauthApp>(),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false)
  const create = (form: HTMLFormElement) => {
    const f = new FormData(form)
    setBusy(true)
    void run(async () => {
      try {
        setMade(
          await action<NewOauthApp>('createOauthApp', {
            name: String(f.get('name')).trim(),
            redirects: String(f.get('redirects')).split(/\s+/).filter(Boolean),
            secret: f.has('secret'),
          }),
        )
        setOpen(false)
        await load()
      } finally {
        setBusy(false)
      }
    })
  }
  return (
    <section className="card" aria-label="OAuth applications">
      <div className="card-head">
        <AppWindow />
        <div>
          <h3>OAuth applications</h3>
          <p>
            Only for MCP clients that ask for a client ID. Claude Code, Codex and most others sign in
            without one. Everyone on this server can connect through an application you create, and each
            person approves it first.
          </p>
        </div>
        {!open && (
          <button
            onClick={() => {
              setMade(undefined)
              setOpen(true)
            }}
          >
            New application
          </button>
        )}
      </div>
      {open && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            create(e.currentTarget)
          }}
        >
          <label>
            Name
            <input required name="name" maxLength={180} placeholder="e.g. Team assistant" />
            <small>People see this when they’re asked to approve it.</small>
          </label>
          <label>
            Redirect addresses
            <textarea
              required
              name="redirects"
              rows={3}
              className="mono"
              placeholder="https://client.example.com/oauth/callback"
            />
            <small>
              One per line, exactly as the client gives them (often called callback URLs). They must use
              https, except on this computer (http://localhost).
            </small>
          </label>
          <label className="check">
            <input type="checkbox" name="secret" defaultChecked /> Use a client secret
            <small className="muted">
              Turn this off if the client has no field for one, such as an app that runs on people’s
              computers.
            </small>
          </label>
          <div className="row">
            <button className="primary" disabled={busy}>
              {busy ? 'Creating…' : 'Create application'}
            </button>
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {made && (
        <div className="callout ok" role="status">
          <CircleCheck />
          <div>
            <strong>{made.app.name} is ready. Enter these in the client.</strong>
            <small>Client ID</small>
            <CopyField value={made.app.clientId} label="client ID" />
            {made.secret && (
              <>
                <small>Client secret. Copy it now, because it won’t be shown again.</small>
                <CopyField value={made.secret} label="client secret" />
              </>
            )}
          </div>
        </div>
      )}
      {apps.length > 0 && (
        <div className="rows">
          {apps.map((a) => (
            <div key={a.clientId}>
              <AppWindow />
              <div className="main">
                <strong>{a.name}</strong>
                <small>
                  Client ID <code>{a.clientId}</code>
                </small>
                <small>
                  {a.redirects.join(', ')} · {a.secret ? 'Uses a secret' : 'No secret'} · Created{' '}
                  {day(a.created)}
                </small>
              </div>
              <button
                className="small danger"
                onClick={() =>
                  ask({
                    title: 'Delete ' + a.name + '?',
                    body: 'Everyone who connected through it is signed out now. This can’t be undone.',
                    label: 'Delete',
                    run: async () => {
                      await action('deleteOauthApp', { value: a.clientId })
                      if (made?.app.clientId === a.clientId) setMade(undefined)
                      await load()
                      note(a.name + ' deleted')
                    },
                  })
                }
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
