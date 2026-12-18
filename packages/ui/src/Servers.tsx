// Signed-in servers in the desktop app: the list in the account menu, adding and managing servers,
// and naming a server signed in before the app supported several. Every server has a name the
// person chose; the main process checks it and keeps the list.
import { useEffect, useState, type FormEvent } from 'react'
import { Check, Pencil, Plus, Server, SlidersHorizontal } from 'lucide-react'
import type { DesktopServer, DesktopServers } from '../../contracts/src/client'
import { Brand, Dialog } from './Shell'

/** Longest server name the main process accepts. */
export const NAME_LIMIT = 60
/** A server's address without the scheme, such as drive.example.com. */
export function serverHost(origin: string) {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}
/** What to call a server: its name, or its address until it has one. */
export const serverName = (s: DesktopServer) => s.name || serverHost(s.origin)

/** The name field used wherever a server is added, renamed or named. */
export function NameField({ defaultValue, label = 'Name' }: { defaultValue?: string; label?: string }) {
  return (
    <label>
      {label}
      <input
        required
        name="name"
        maxLength={NAME_LIMIT}
        autoComplete="off"
        placeholder="Work"
        defaultValue={defaultValue}
      />
      <small>Shown when you switch between servers.</small>
    </label>
  )
}

/**
 * The servers section of the account menu: every signed-in server (the active one checked), then
 * Add and Manage. Rendered straight into the menu so arrow keys move through it.
 */
export function ServerMenu({
  servers,
  add,
  manage,
}: {
  servers?: DesktopServers
  add: () => void
  manage: () => void
}) {
  const [error, fail] = useState('')
  return (
    <>
      <h3 className="menu-heading">Servers</h3>
      {servers?.servers.map((x) => {
        const active = x.origin === servers.active
        return (
          <button
            key={x.origin}
            aria-current={active || undefined}
            title={x.origin}
            onClick={() => {
              if (active) return
              fail('')
              window.desktop!.switchServer!(x.origin).catch((e: Error) => fail(e.message))
            }}
          >
            {active ? <Check /> : <Server />}
            <span className="menu-text">
              <span>{serverName(x)}</span>
              <small>{serverHost(x.origin)}</small>
            </span>
          </button>
        )
      })}
      {error && <p role="alert">{error}</p>}
      <button onClick={add}>
        <Plus />
        <span>Add server…</span>
      </button>
      <button onClick={manage}>
        <SlidersHorizontal />
        <span>Manage servers…</span>
      </button>
    </>
  )
}

/**
 * Signs in to another server. The browser opens to finish; the window then moves to the new server,
 * so the dialog only closes by itself when the server was the one already shown.
 */
export function AddServer({ active, close }: { active: string; close: () => void }) {
  const [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const values = new FormData(e.currentTarget)
    setBusy(true)
    fail('')
    try {
      const added = await window.desktop!.connect(String(values.get('url')), String(values.get('name')))
      if (added === active) close()
    } catch (e) {
      fail((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog title="Add server" close={close}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <label>
          Server URL
          <input required name="url" type="url" placeholder="https://drive.example.com" />
          <small>Your browser opens to finish signing in, then you return here.</small>
        </label>
        <NameField />
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Completing sign-in…' : 'Continue in browser ↗'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Renames servers and signs out of them. Signing out of the shown server uses `signOut`. */
export function ManageServers({
  servers,
  changed,
  signOut,
  add,
  close,
}: {
  servers?: DesktopServers
  /** Called with the new list after a rename or sign-out. */
  changed: (servers: DesktopServers) => void
  /** Signs out of the server the window shows. */
  signOut: () => void
  add: () => void
  close: () => void
}) {
  const [editing, edit] = useState(''),
    [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const desktop = window.desktop!
  async function attempt(run: () => Promise<void>) {
    setBusy(true)
    fail('')
    try {
      await run()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title="Servers" close={close}>
      <section className="stack">
        <div className="rows">
          {servers?.servers.map((x) => {
            const active = x.origin === servers.active
            if (editing === x.origin)
              return (
                <form
                  key={x.origin}
                  className="server-rename"
                  aria-label={'Rename ' + serverName(x)}
                  onSubmit={(e) => {
                    e.preventDefault()
                    const name = String(new FormData(e.currentTarget).get('name'))
                    void attempt(async () => {
                      changed(await desktop.renameServer!(x.origin, name))
                      edit('')
                    })
                  }}
                >
                  <NameField defaultValue={x.name ?? serverHost(x.origin)} />
                  <div className="dialog-actions">
                    <button type="button" onClick={() => edit('')}>
                      Cancel
                    </button>
                    <button className="primary" disabled={busy}>
                      Save
                    </button>
                  </div>
                </form>
              )
            return (
              <div key={x.origin}>
                <Server />
                <div className="main">
                  <strong>{serverName(x)}</strong>
                  <small className="muted">
                    {serverHost(x.origin)}
                    {active && ' · Current'}
                  </small>
                </div>
                <button
                  className="flat"
                  aria-label={'Rename ' + serverName(x)}
                  title="Rename"
                  disabled={busy}
                  onClick={() => {
                    fail('')
                    edit(x.origin)
                  }}
                >
                  <Pencil />
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    if (active) return signOut()
                    void attempt(async () => {
                      await desktop.logout(x.origin)
                      changed(await desktop.servers!())
                    })
                  }}
                >
                  Sign out
                </button>
              </div>
            )
          })}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <button onClick={add}>
            <Plus /> Add server
          </button>
          <button className="primary" onClick={close}>
            Done
          </button>
        </div>
      </section>
    </Dialog>
  )
}

/**
 * Asks once for a name for the server the window shows, when it was signed in before the app
 * supported several servers. Nothing else opens until it has one.
 */
export function NameServer({ done }: { done: () => Promise<void> }) {
  const [origin, setOrigin] = useState<string>(),
    [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  useEffect(() => {
    window.desktop!.instance().then(setOrigin, (e: Error) => fail(e.message))
  }, [])
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const name = String(new FormData(e.currentTarget).get('name'))
    setBusy(true)
    fail('')
    try {
      await window.desktop!.renameServer!(origin!, name)
      await done()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="login">
      <div className="art" />
      <form onSubmit={(e) => void submit(e)}>
        <Brand />
        <h1>Name this server</h1>
        <p>
          DevDrive can now stay signed in to several servers. Give{' '}
          <strong>{origin ? serverHost(origin) : '…'}</strong> a name so you can tell them apart.
        </p>
        {origin !== undefined && <NameField defaultValue={serverHost(origin)} />}
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy || origin === undefined}>
          {busy ? 'Saving…' : 'Continue'}
        </button>
      </form>
    </main>
  )
}
