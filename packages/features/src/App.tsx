'use client'
import { useEffect, useRef, useState } from 'react'
import { FileQuestion, Link2, LoaderCircle, RotateCcw, UserPlus } from 'lucide-react'
import {
  action,
  request,
  RequestError,
  snapshot,
  type State,
  type Item,
} from '../../contracts/src/client'
import { Brand, Shell, Dialog } from '../../ui/src/Shell'
import { Avatar, CopyField, Empty } from '../../ui/src/Parts'
import { instanceOrigin, readStored, writeStored } from '../../ui/src/platform'
import { Drive } from './drive/Drive'
import { driveViews, isEditorItem } from './drive/model'
import { Viewer } from './preview/Viewer'
import { Repository } from './git/Repository'
import { Editors } from '../../editors/src/Editors'
import { Settings } from './Settings'
export type Props = {
  s: State
  go: (url: string) => void
  refresh: () => Promise<void>
  run: (fn: () => Promise<unknown>) => Promise<void>
  parts: string[]
  share: (x: Item) => void
  /** The Drive location (folder or view) the current item was opened from, for Back. */
  back?: string
}
/** Sharing roles. Comment access is separate from edit and never implied by view. */
export type Role = 'view' | 'comment' | 'edit'
export type Grant = { email: string; edit: boolean; comment?: boolean }
export const roleOf = (g: Pick<Grant, 'edit' | 'comment'>): Role =>
  g.edit ? 'edit' : g.comment ? 'comment' : 'view'
export const roleLabels: Record<Role, string> = {
  view: 'Can view',
  comment: 'Can comment',
  edit: 'Can edit',
}
export type Open = Props & { x: Item }
/**
 * Reads an invitation link (`/join#code=…&email=…`). The code travels in the fragment, which
 * browsers never send to the server or write to its logs.
 */
export function readInvite(hash: string) {
  const p = new URLSearchParams(hash.replace(/^#/, ''))
  return { code: p.get('code') || '', email: p.get('email') || '' }
}
/** Where to go after signing in: the page the person was trying to open, or All files. */
export function afterSignIn(pathname: string) {
  return /^\/(login|join|consent|setup)?\/?$/.test(pathname) ? '/files' : pathname
}
/** Message for a failed sign-in or consent request. */
export function signInFailure(status: number, consent = false) {
  if (status === 429) return 'Too many attempts. Wait a minute, then try again.'
  if (status >= 500) return 'The server couldn’t complete sign-in. Try again shortly.'
  return consent ? 'Couldn’t complete authorization. Try again.' : 'Email or password is incorrect.'
}
function Login({ mode, refresh }: { mode: string; refresh: () => Promise<void> }) {
  const setup = mode === 'setup'
  const [invite] = useState(() =>
    mode === 'login' ? readInvite(location.hash) : { code: '', email: '' },
  )
  const [join, toggle] = useState(setup || !!invite.code),
    [error, fail] = useState(''),
    [busy, set] = useState(false),
    [reveal, revealSet] = useState(false)
  const desktop = mode === 'connect',
    consent = mode === 'consent'
  async function submit(form: HTMLFormElement, accept = true) {
    set(true)
    fail('')
    try {
      const values = Object.fromEntries(new FormData(form))
      if (desktop) {
        await window.desktop!.connect(String(values.url))
        await refresh()
        return
      }
      if (join) await request('setup', values)
      const query = location.search.slice(1)
      const r = await fetch('/api/auth/' + (consent ? 'oauth2/consent' : 'sign-in/email'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          ...(consent ? { accept } : { email: values.email, password: values.password }),
          oauth_query: query || undefined,
        }),
      })
      if (!r.ok) throw Error(signInFailure(r.status, consent))
      const result = await r.json()
      if (result.url && query) {
        location.assign(result.url)
        return
      }
      history.replaceState({}, '', afterSignIn(location.pathname))
      await refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      set(false)
    }
  }
  return (
    <main className="login">
      <div className="art" />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit(e.currentTarget)
        }}
      >
        <Brand />
        <h1>
          {desktop
            ? 'Connect to DevDrive'
            : consent
              ? 'Authorize DevDrive Desktop?'
              : setup
                ? 'Set up DevDrive'
                : join
                  ? 'Create your account'
                  : 'Welcome back'}
        </h1>
        {desktop ? (
          <>
            <p>Enter the address of your self-hosted instance.</p>
            <label>
              Instance URL
              <input required name="url" type="url" placeholder="https://drive.example.com" />
              <small>Your browser opens to finish signing in, then you return here.</small>
            </label>
          </>
        ) : consent ? (
          <p>
            Allow this computer to read and change your files, repositories and account settings while
            you’re offline.
          </p>
        ) : (
          <>
            {setup ? (
              <p>Create the first account. It becomes this server’s administrator.</p>
            ) : (
              join && <p>Use the invitation an administrator sent you. The email must match it.</p>
            )}
            {join && (
              <>
                <label>
                  Username
                  <input
                    required
                    name="handle"
                    autoComplete="username"
                    pattern="[a-z][a-z0-9\-]{1,38}"
                    title="2–39 lowercase letters, numbers and dashes, starting with a letter"
                  />
                  <small>Lowercase letters, numbers and dashes. Used in your Git URLs.</small>
                </label>
                <label>
                  {setup ? 'Setup code' : 'Invitation code'}
                  <input required name="code" type="password" defaultValue={invite.code} />
                  <small>
                    {setup
                      ? 'The BOOTSTRAP_SECRET value from the server configuration.'
                      : invite.code
                        ? 'Filled in from your invitation link.'
                        : 'Single-use and valid for 24 hours.'}
                  </small>
                </label>
              </>
            )}
            <label>
              Email
              <input
                required
                type="email"
                name="email"
                autoComplete="email"
                defaultValue={invite.email}
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type={reveal ? 'text' : 'password'}
                minLength={12}
                required
                autoComplete={join ? 'new-password' : 'current-password'}
              />
              {join && <small>At least 12 characters.</small>}
            </label>
            <label className="check password-toggle">
              <input type="checkbox" checked={reveal} onChange={(e) => revealSet(e.target.checked)} />
              Show password
            </label>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {desktop
            ? busy
              ? 'Completing sign-in…'
              : 'Continue in browser ↗'
            : consent
              ? 'Allow access'
              : join
                ? busy
                  ? 'Creating account…'
                  : 'Create account'
                : busy
                  ? 'Signing in…'
                  : 'Sign in'}
        </button>
        {consent ? (
          <button type="button" disabled={busy} onClick={(e) => submit(e.currentTarget.form!, false)}>
            Deny
          </button>
        ) : (
          !desktop &&
          !setup && (
            <button
              className="flat"
              type="button"
              onClick={() => {
                fail('')
                toggle(!join)
              }}
            >
              {join ? 'Already have an account? Sign in' : 'Have an invitation? Create an account'}
            </button>
          )
        )}
      </form>
    </main>
  )
}
export default function App() {
  const [s, set] = useState<State>(),
    [url, path] = useState(''),
    [mode, show] = useState(''),
    [tree, toggle] = useState(() => readStored('tree') === 'open'),
    [error, fail] = useState(''),
    [shared, share] = useState<Item>(),
    [members, membersSet] = useState<Grant[]>([])
  const [publicURL, setPublic] = useState('')
  const seq = useRef(0)
  const lastDrive = useRef<string | undefined>(undefined)
  const parts = url.split('/').filter(Boolean),
    [view = 'files', id] = parts
  // Remember the Drive location so an editor's Back returns to the same folder or view.
  if (driveViews.includes(view) && url) lastDrive.current = url
  function go(to: string) {
    history.pushState({}, '', to)
    path(to)
    share(undefined)
    window.scrollTo(0, 0)
  }
  async function refresh() {
    const n = ++seq.current
    if (window.desktop && !(await window.desktop.instance())) {
      show('connect')
      return
    }
    try {
      const data = await snapshot()
      if (n === seq.current) {
        set(data)
        path(location.pathname)
        show(location.pathname === '/consent' ? 'consent' : '')
      }
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) {
        set(undefined)
        show(
          window.desktop
            ? 'connect'
            : (await request<{ ready: boolean }>('setup')).ready
              ? 'login'
              : 'setup',
        )
      } else throw e
    }
  }
  async function run(fn: () => Promise<unknown>) {
    try {
      await fn()
    } catch (e) {
      // An expired session returns to sign-in; the current address is kept so sign-in comes back here.
      if (e instanceof RequestError && e.status === 401 && s) {
        await refresh().catch(() => fail((e as Error).message))
        return
      }
      fail((e as Error).message)
    }
  }
  useEffect(() => {
    void run(refresh)
    const pop = () => path(location.pathname)
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [])
  async function grants(x: Item) {
    setPublic('')
    membersSet((await action<{ grants: Grant[] }>('detail', { id: x.id })).grants)
    share(x)
  }
  if (mode) return <Login key={mode} mode={mode} refresh={refresh} />
  if (!s)
    return (
      <main className="center">
        <Brand />
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button
              onClick={() => {
                fail('')
                void run(refresh)
              }}
            >
              <RotateCcw /> Try again
            </button>
          </>
        ) : (
          <p className="row" role="status">
            <LoaderCircle className="spin" size={16} /> Loading your workspace…
          </p>
        )}
      </main>
    )
  const props: Props = { s, go, refresh, run, parts, share: (x) => run(() => grants(x)) }
  const x = s.items.find((t) => t.id === id && !t.trashed)
  const editing = !!x && isEditorItem(x)
  async function grant(item: Item, email: string, role: Role) {
    await action('share', { id: item.id, value: email, edit: role === 'edit', comment: role !== 'view' })
    await grants(item)
  }
  return (
    <Shell
      focused={editing}
      view={view}
      go={go}
      s={s}
      tree={() => {
        if (!['files', 'shared', 'recent', 'starred', 'trash'].includes(view)) go('/files')
        writeStored('tree', tree ? 'closed' : 'open')
        toggle(!tree)
      }}
      logout={() =>
        run(async () => {
          if (window.desktop) {
            await window.desktop.logout()
            location.reload()
            return
          } else
            await fetch('/api/auth/sign-out', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            })
          location.assign('/login')
        })
      }
    >
      {['admin', 'settings'].includes(view) ? (
        <Settings {...props} key={url} />
      ) : id && !x ? (
        <main>
          <Empty icon={FileQuestion} title="This item isn’t available">
            <p>It may have been moved to trash, deleted, or you no longer have access.</p>
            <button onClick={() => go('/files')}>Back to all files</button>
          </Empty>
        </main>
      ) : x && x.kind !== 'folder' ? (
        x.kind === 'repo' ? (
          <Repository {...props} x={x} key={x.id} />
        ) : x.kind === 'file' ? (
          <Viewer {...props} back={lastDrive.current} x={x} key={x.id + x.head} />
        ) : (
          <Editors {...props} back={lastDrive.current} x={x} key={x.id} />
        )
      ) : (
        <Drive {...props} tree={tree} key={url} />
      )}
      {error && (
        <Dialog title="Couldn’t finish" close={() => fail('')}>
          <p role="alert">{error}</p>
        </Dialog>
      )}
      {shared && (
        <Dialog title={'Share “' + shared.name + '”'} close={() => share(undefined)} wide>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              const form = e.currentTarget
              void run(async () => {
                await grant(shared, String(f.get('email')), (f.get('role') as Role) || 'view')
                form.reset()
              })
            }}
          >
            <label>
              Invite by account email
              <input type="email" name="email" required placeholder="name@example.com" />
            </label>
            <div className="row wrap">
              <label className="role">
                Access
                <select name="role" defaultValue="view" aria-label="Access for new person">
                  {(['view', 'comment', 'edit'] as Role[]).map((r) => (
                    <option key={r} value={r}>
                      {roleLabels[r]}
                    </option>
                  ))}
                </select>
              </label>
              <button className="primary end">
                <UserPlus /> Grant access
              </button>
            </div>
            <small>
              Commenters can view, comment and suggest changes. Editors can also change content.
            </small>
          </form>
          <section className="dialog-section">
            <h3>People with access</h3>
            {shared.owner === s.me.id && (
              <div className="member">
                <Avatar name={s.me.handle} />
                <div className="main">
                  <span>{s.me.handle} (you)</span>
                  <small>Owner</small>
                </div>
              </div>
            )}
            {members.length ? (
              members.map((m) => (
                <div className="member" key={m.email}>
                  <Avatar name={m.email} />
                  <div className="main">
                    <span>{m.email}</span>
                    <small>{roleLabels[roleOf(m)]}</small>
                  </div>
                  <select
                    className="small"
                    aria-label={'Access for ' + m.email}
                    value={roleOf(m)}
                    onChange={(e) => void run(() => grant(shared, m.email, e.target.value as Role))}
                  >
                    {(['view', 'comment', 'edit'] as Role[]).map((r) => (
                      <option key={r} value={r}>
                        {roleLabels[r]}
                      </option>
                    ))}
                  </select>
                  <button
                    className="small"
                    onClick={() =>
                      run(async () => {
                        await action('unshare', { id: shared.id, value: m.email })
                        await grants(shared)
                      })
                    }
                  >
                    Remove
                  </button>
                </div>
              ))
            ) : (
              <p className="muted">No one else has access yet. Folders share everything inside them.</p>
            )}
          </section>
          {shared.kind === 'file' && (
            <section className="dialog-section">
              <h3>Download link</h3>
              <p>Anyone with the link can download this version for 24 hours.</p>
              {publicURL && <CopyField value={publicURL} label="download link" />}
              <div className="row wrap">
                <button
                  onClick={() =>
                    run(async () => {
                      const { code } = await action<{ code: string }>('link', { id: shared.id })
                      setPublic((await instanceOrigin()) + '/api/v1/public/' + code)
                    })
                  }
                >
                  <Link2 /> {publicURL ? 'Create another link' : 'Create link'}
                </button>
                <button
                  className="flat danger end"
                  onClick={() =>
                    run(async () => {
                      await action('unlink', { id: shared.id })
                      setPublic('')
                    })
                  }
                >
                  Revoke all links
                </button>
              </div>
            </section>
          )}
        </Dialog>
      )}
    </Shell>
  )
}
