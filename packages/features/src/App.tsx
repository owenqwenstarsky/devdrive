'use client'
import { useEffect, useRef, useState } from 'react'
import { FileQuestion, LoaderCircle, MonitorPlay, RotateCcw, UserPlus } from 'lucide-react'
import {
  action,
  browse,
  request,
  RequestError,
  snapshot,
  type Listing,
  type State,
  type Item,
  type Member,
  type DesktopServers,
} from '../../contracts/src/client'
import { Brand, Shell, Dialog, WindowDrag } from '../../ui/src/Shell'
import { NameField, NameServer, serverHost, serverName } from '../../ui/src/Servers'
import { Avatar, Empty } from '../../ui/src/Parts'
import { readStored, writeStored } from '../../ui/src/platform'
import { Drive } from './drive/Drive'
import { driveViews, isEditorItem } from './drive/model'
import { Viewer } from './preview/Viewer'
import { MountedAccess, PublicLinks } from './drive/ShareParts'
import { Repository } from './git/Repository'
import { Editors } from '../../editors/src/Editors'
import { Settings } from './Settings'
import { Consent, signInFailure } from './Consent'
import { Sites } from './sites/Sites'
import { Videos } from './videos/Videos'
export type Props = {
  s: State
  go: (url: string) => void
  refresh: () => Promise<void>
  run: (fn: () => Promise<unknown>) => Promise<void>
  parts: string[]
  share: (x: Item) => void
  /** Current mounted folder page, when a mounted folder is open. */
  listing?: Omit<Listing, 'items'>
  /** Loads the next page of the open mounted folder. */
  more?: () => Promise<void>
  /** Loads a mounted folder's entries into the inventory without opening it. */
  explore?: (id: string) => Promise<void>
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
/** Views whose second path part names one of their own pages or records, never a Drive item. */
const pageViews = ['admin', 'settings', 'sites', 'videos']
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
export { signInFailure }
function Login({ mode, refresh }: { mode: string; refresh: () => Promise<void> }) {
  const setup = mode === 'setup'
  const [invite] = useState(() =>
    mode === 'login' ? readInvite(location.hash) : { code: '', email: '' },
  )
  const [join, toggle] = useState(setup || !!invite.code),
    [error, fail] = useState(''),
    [busy, set] = useState(false),
    [reveal, revealSet] = useState(false)
  const desktop = mode === 'connect'
  // The desktop app's other sign-ins: the Connect screen offers them, and fills in the server whose
  // sign-in needs renewing.
  const [known, knownSet] = useState<DesktopServers>()
  useEffect(() => {
    if (desktop && window.desktop?.servers) window.desktop.servers().then(knownSet, () => {})
  }, [])
  const renewing = known?.servers.find((x) => x.origin === known.active)
  const others = known?.servers.filter((x) => x !== renewing) ?? []
  async function submit(form: HTMLFormElement) {
    set(true)
    fail('')
    try {
      const values = Object.fromEntries(new FormData(form))
      if (desktop) {
        await window.desktop!.connect(String(values.url), String(values.name))
        await refresh()
        return
      }
      if (join) await request('setup', values)
      const query = location.search.slice(1)
      const r = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          email: values.email,
          password: values.password,
          oauth_query: query || undefined,
        }),
      })
      if (!r.ok) throw Error(signInFailure(r.status))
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
            : setup
              ? 'Set up DevDrive'
              : join
                ? 'Create your account'
                : 'Welcome back'}
        </h1>
        {desktop ? (
          <>
            <p>
              {renewing
                ? 'Sign in to ' + serverName(renewing) + ' again, or connect to another server.'
                : 'Enter the address of your self-hosted instance.'}
            </p>
            {/* Keyed so the fields pick up the server to renew once the list arrives. */}
            <div className="stack" key={renewing?.origin ?? ''}>
              <label>
                Instance URL
                <input
                  required
                  name="url"
                  type="url"
                  placeholder="https://drive.example.com"
                  defaultValue={renewing?.origin}
                />
                <small>Your browser opens to finish signing in, then you return here.</small>
              </label>
              <NameField defaultValue={renewing?.name} />
            </div>
          </>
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
            : join
              ? busy
                ? 'Creating account…'
                : 'Create account'
              : busy
                ? 'Signing in…'
                : 'Sign in'}
        </button>
        {desktop && others.length > 0 && (
          <section className="stack" aria-label="Other servers">
            <p>Or switch to a server you’re signed in to:</p>
            {others.map((x) => (
              <button
                key={x.origin}
                type="button"
                title={x.origin}
                onClick={() =>
                  window.desktop!.switchServer!(x.origin).catch((e: Error) => fail(e.message))
                }
              >
                {serverName(x)} · {serverHost(x.origin)}
              </button>
            ))}
          </section>
        )}
        {!desktop && !setup && (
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
        )}
      </form>
    </main>
  )
}
export default function App() {
  const [s, set] = useState<State>(),
    [url, path] = useState(''),
    [mode, show] = useState(''),
    // The sidebar's folder list starts open; people can fold it away.
    [tree, toggle] = useState(() => readStored('tree') !== 'closed'),
    [error, fail] = useState(''),
    [shared, share] = useState<Item>(),
    [members, membersSet] = useState<Grant[]>([]),
    [access, setAccess] = useState<{ members: Member[]; links: boolean }>({
      members: [],
      links: false,
    })
  // Mounted folder entries are fetched per folder rather than in the inventory snapshot.
  const [extra, setExtra] = useState<Map<string, Item>>(new Map()),
    [listing, setListing] = useState<Omit<Listing, 'items'>>(),
    [pending, setPending] = useState('')
  const seq = useRef(0),
    // Desktop app: whether the shown server has a name, checked once per page.
    named = useRef(false),
    extraRef = useRef(extra),
    stateRef = useRef(s)
  extraRef.current = extra
  stateRef.current = s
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
  /**
   * True when the path's id should be read through the mounted folder listing. Settings, admin and
   * sites paths name their own pages there (/settings/security), not Drive items.
   */
  function mountedTarget(
    view: string,
    target: string | undefined,
    items = stateRef.current?.items || [],
  ) {
    if (!target || pageViews.includes(view)) return false
    const known = extraRef.current.get(target) || items.find((t) => t.id === target)
    return known ? !!known.mount : true
  }
  async function merge(data: Listing, replace: boolean) {
    setExtra((cur) => {
      const next = new Map(cur)
      if (replace) for (const [k, v] of next) if (v.parent === data.folder) next.delete(k)
      for (const x of data.items) next.set(x.id, x)
      return next
    })
  }
  async function load(target: string, more = false) {
    const loaded = [...extraRef.current.values()].filter((x) => x.parent === target).length
    try {
      const data = await browse(
        target,
        more ? listing?.next || '' : '',
        more ? undefined : Math.max(500, loaded),
      )
      await merge(data, !more)
      setListing({ folder: data.folder, next: data.next, total: data.total, mount: data.mount })
    } catch (e) {
      // Unknown or inaccessible ids fall through to the unavailable state.
      if (!(e instanceof RequestError && [400, 403, 404].includes(e.status))) throw e
    }
  }
  async function refresh() {
    const n = ++seq.current
    if (window.desktop) {
      const instance = await window.desktop.instance()
      if (!instance) {
        show('connect')
        return
      }
      // A server signed in before the app supported several has no name yet: ask for one first.
      if (!named.current && window.desktop.servers) {
        const { servers } = await window.desktop.servers()
        if (!servers.find((x) => x.origin === instance)?.name) {
          show('name')
          return
        }
        named.current = true
      }
    }
    try {
      const data = await snapshot()
      if (n === seq.current) {
        set(data)
        stateRef.current = data
        path(location.pathname)
        show(location.pathname === '/consent' ? 'consent' : '')
        const [first = 'files', target] = location.pathname.split('/').filter(Boolean)
        if (mountedTarget(first, target, data.items)) await load(target!)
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
  // Sites used to have a page of their own; they're in All files now.
  useEffect(() => {
    if (view !== 'sites' || id) return
    history.replaceState({}, '', '/files')
    path('/files')
  }, [url])
  useEffect(() => {
    if (!s || !id || !mountedTarget(view, id)) return
    let live = true
    setPending(id)
    void run(() => load(id)).finally(() => live && setPending(''))
    return () => {
      live = false
    }
  }, [url, !!s])
  // External changes appear while browsing: poll the change cursor, and re-read an open
  // mounted folder from disk, which also covers hosts where filesystem watching is unavailable.
  useEffect(() => {
    if (!s || mode) return
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || document.querySelector('dialog[open]')) return
      void (async () => {
        const { cursor } = await request<{ cursor: number }>('changes?cursor')
        if (cursor !== stateRef.current?.cursor) await refresh()
        else if (id && mountedTarget(view, id)) await load(id)
      })().catch(() => {})
    }, 15000)
    return () => clearInterval(timer)
  }, [url, !!s, mode])
  async function grants(x: Item) {
    const d = await action<{ grants: Grant[]; members?: Member[]; links?: boolean }>('detail', {
      id: x.id,
    })
    membersSet(d.grants)
    // Mounted files allow public links only where an administrator turned them on.
    setAccess({ members: d.members ?? [], links: x.mount ? !!d.links : x.kind === 'file' })
    share(x)
  }
  if (mode === 'consent') return <Consent />
  if (mode === 'name')
    return (
      <>
        <WindowDrag />
        <NameServer done={refresh} />
      </>
    )
  if (mode)
    return (
      <>
        <WindowDrag />
        <Login key={mode} mode={mode} refresh={refresh} />
      </>
    )
  if (!s)
    return (
      <main className="center">
        <WindowDrag />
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
  const items = [...s.items.filter((t) => !extra.has(t.id)), ...extra.values()]
  const merged: State = { ...s, items }
  const open = items.find((t) => t.id === id),
    folder = open?.kind === 'folder' ? open.id : open?.parent
  const props: Props = {
    s: merged,
    go,
    refresh,
    run,
    parts,
    share: (x) => run(() => grants(x)),
    listing: listing?.folder === folder ? listing : undefined,
    more: () => (id ? load(id, true) : Promise.resolve()),
    explore: async (folder) => {
      try {
        await merge(await browse(folder), true)
      } catch (e) {
        if (!(e instanceof RequestError && e.status === 404)) throw e
      }
    },
  }
  const x = open && !open.trashed ? open : undefined
  const editing = !!x && isEditorItem(x)
  async function grant(item: Item, email: string, role: Role) {
    await action('share', { id: item.id, value: email, edit: role === 'edit', comment: role !== 'view' })
    await grants(item)
  }
  return (
    <Shell
      focused={editing}
      view={view}
      item={x}
      go={go}
      s={s}
      logout={() =>
        run(async () => {
          // The desktop app reloads the window onto the next signed-in server (or Connect) itself.
          if (window.desktop) {
            await window.desktop.logout()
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
      ) : view === 'sites' ? (
        id ? (
          <Sites {...props} back={lastDrive.current} key={id} />
        ) : (
          <main />
        )
      ) : view === 'videos' ? (
        s.videos?.enabled ? (
          <Videos {...props} />
        ) : (
          <main>
            <Empty icon={MonitorPlay} title="Videos are turned off">
              <p>An administrator can turn on YouTube archiving in Administration → Videos.</p>
              <button onClick={() => go('/files')}>Back to all files</button>
            </Empty>
          </main>
        )
      ) : id && !x && pending === id ? (
        <main className="center">
          <p className="row" role="status">
            <LoaderCircle className="spin" size={16} /> Loading folder…
          </p>
        </main>
      ) : id && !x ? (
        <main>
          <Empty icon={FileQuestion} title="This item isn’t available">
            <p>It may have been moved to trash, deleted, or you no longer have access.</p>
            <button onClick={() => go('/files')}>Back to all files</button>
          </Empty>
        </main>
      ) : x && (x.kind !== 'folder' || (x.repo && view === 'repositories')) ? (
        x.kind === 'repo' || x.repo ? (
          <Repository {...props} x={x} key={x.id} />
        ) : x.kind === 'file' ? (
          <Viewer {...props} back={lastDrive.current} x={x} key={x.id + x.head} />
        ) : (
          <Editors {...props} back={lastDrive.current} x={x} key={x.id} />
        )
      ) : (
        <Drive
          {...props}
          tree={tree}
          toggleTree={() => {
            writeStored('tree', tree ? 'closed' : 'open')
            toggle(!tree)
          }}
          key={url}
        />
      )}
      {error && (
        <Dialog title="Couldn’t finish" close={() => fail('')}>
          <p role="alert">{error}</p>
        </Dialog>
      )}
      {shared && (
        <Dialog title={'Share “' + shared.name + '”'} close={() => share(undefined)} wide>
          {shared.mount ? (
            <MountedAccess x={shared} me={s.me.id} members={access.members} run={run} />
          ) : (
            <>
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
                  <p className="muted">
                    No one else has access yet. Folders share everything inside them.
                  </p>
                )}
              </section>
            </>
          )}
          {shared.kind === 'file' && access.links && <PublicLinks x={shared} run={run} />}
          {shared.mount && shared.kind === 'file' && !access.links && (
            <p className="muted dialog-section">
              Public links are off for this mounted folder, or only administrators and Editors can create
              them.
            </p>
          )}
        </Dialog>
      )}
    </Shell>
  )
}
