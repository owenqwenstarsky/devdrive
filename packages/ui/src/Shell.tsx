import {
  Search,
  Menu,
  Bell,
  Layers,
  ChevronRight,
  X,
  Folder,
  GitBranch,
  Clock3,
  Star,
  Users,
  Trash2,
  Shield,
  Monitor,
  Laptop,
  Settings,
  LogOut,
  File,
  CornerDownLeft,
  HardDrive,
  Globe,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { request, type Item, type Listing, type State } from '../../contracts/src/client'
import { Activity, openThread } from '../../editors/src/review/Activity'
import { views, routes, link } from '../../features/src/drive/model'
import { Avatar } from './Parts'
const pageIcons = [Folder, GitBranch, Clock3, Star, Users, HardDrive, Trash2]
/**
 * Navigation pages for this user. Mounted folders appear only when the user can open one, and Sites
 * only when the server has them set up and turned on.
 */
export function pages(s: State) {
  const list = views
    .map((name, i) => ({ name, route: routes[i], Icon: pageIcons[i] }))
    .filter((p) => p.route !== 'mounts' || !!s.mounts?.length || s.me.admin)
  // Sites aren't a Drive view; they appear after Repositories when the server offers them.
  if (s.sites?.enabled) list.splice(2, 0, { name: 'Sites', route: 'sites', Icon: Globe })
  return list
}
const kindNames: Record<string, string> = {
  folder: 'Folder',
  file: 'File',
  doc: 'Document',
  sheet: 'Spreadsheet',
  slides: 'Presentation',
  repo: 'Repository',
}
export function Brand({ name = 'DevDrive' }: { name?: string }) {
  return (
    <strong className="brand">
      <Layers size={31} color="#ff712d" strokeWidth={3} />
      <span>{name}</span>
    </strong>
  )
}
export function Dialog({
  title,
  close,
  children,
  wide,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog
      .querySelector<HTMLInputElement>('input:not([type=hidden], [type=radio], [type=checkbox])')
      ?.focus()
  }, [])
  return (
    <dialog ref={ref} onCancel={close} aria-label={title} className={wide ? 'wide' : undefined}>
      <div className="row dialog-heading">
        <h2>{title}</h2>
        <button className="flat end" aria-label="Close" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
/** Asks before an action that is hard to undo. The confirm button closes the dialog first. */
export function Confirm({
  title,
  children,
  confirm,
  danger,
  close,
  onConfirm,
}: {
  title: string
  children: ReactNode
  confirm: string
  danger?: boolean
  close: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog title={title} close={close}>
      <section className="stack">
        {children}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className={danger ? 'primary danger' : 'primary'}
            onClick={() => {
              close()
              onConfirm()
            }}
          >
            {confirm}
          </button>
        </div>
      </section>
    </Dialog>
  )
}
/** Settings and administration pages offered by the ⌘K palette. */
function settingsPages(admin: boolean) {
  const pages = [
    { name: 'Security & devices', url: '/settings/security', Icon: Shield, hint: 'Settings' },
    ...(typeof window !== 'undefined' && window.desktop
      ? [{ name: 'Sync', url: '/settings/sync', Icon: Monitor, hint: 'Settings' }]
      : []),
    // Settings shows this page only in desktop builds that report their updates.
    ...(typeof window !== 'undefined' && window.desktop?.update && window.desktop.onUpdate
      ? [{ name: 'Desktop app and updates', url: '/settings/app', Icon: Laptop, hint: 'Settings' }]
      : []),
  ]
  if (admin)
    for (const [page, name] of [
      ['instance', 'Instance'],
      ['users', 'Users and invitations'],
      ['storage', 'Storage and quotas'],
      ['git', 'Git access'],
      ['backups', 'Backups'],
      ['logs', 'Logs and activity'],
    ])
      pages.push({ name, url: '/admin/' + page, Icon: Settings, hint: 'Administration' })
  return pages
}
export type Go = (path: string) => void
export function Shell({
  s,
  go,
  view,
  tree,
  children,
  logout,
  focused,
}: {
  s: State
  go: Go
  view: string
  tree: () => void
  children: ReactNode
  logout: () => void
  /** Focused editing: Drive navigation collapses so the editor gets the whole window. */
  focused?: boolean
}) {
  const [modal, set] = useState(''),
    [q, query] = useState(''),
    [found, setFound] = useState<{ q: string; items: Item[] }>({ q: '', items: [] })
  // Server search covers file contents and mounted folders that aren't loaded yet. The server
  // applies current access to every suggestion.
  useEffect(() => {
    const term = q.trim()
    if (modal !== 'Search' || term.length < 2) return
    let live = true
    const timer = setTimeout(() => {
      request<Listing>('search?q=' + encodeURIComponent(term)).then(
        (r) => live && setFound({ q: term, items: r.items.filter((x) => !x.trashed).slice(0, 15) }),
        () => {},
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, modal])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      // An editor shortcut (for example ⌘K for links) already handled this key.
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        set('Search')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const entry = (x: Item, content = false) => ({
    name: x.name,
    url: link(x),
    Icon: x.kind === 'folder' ? Folder : x.kind === 'repo' ? GitBranch : File,
    hint: content ? 'Matches contents' : kindNames[x.kind] || 'File',
  })
  const needle = q.toLowerCase()
  const named = (x: { name: string }) => x.name.toLowerCase().includes(needle)
  const remote = found.q && found.q === q.trim() ? found.items : []
  const results =
    modal !== 'Search'
      ? []
      : [
          ...[
            ...pages(s).map(({ name, route, Icon }) => ({ name, url: '/' + route, Icon, hint: 'Page' })),
            ...settingsPages(s.me.admin),
            ...s.items.filter((x) => !x.trashed).map((x) => entry(x)),
          ].filter(named),
          // Server results add content matches and items in mounted folders not loaded here.
          ...remote.map((x) => entry(x, !named(x))),
        ]
          .filter((x, i, all) => all.findIndex((y) => y.url === x.url) === i)
          .slice(0, 15)
  const entries =
    modal === 'Search'
      ? results
      : modal !== 'Notifications'
        ? []
        : s.items
            .filter((x) => !x.trashed)
            .sort((a, b) => b.updated.localeCompare(a.updated))
            .slice(0, 10)
            .map((x) => ({
              name: x.name,
              url: link(x),
              Icon: Clock3,
              hint: new Date(x.updated).toLocaleDateString(undefined, { dateStyle: 'medium' }),
            }))
  function open(url: string) {
    set('')
    query('')
    go(url)
  }
  return (
    <>
      {!focused && (
        <header
          className="app-header"
          style={s.instance.banner ? { backgroundImage: 'url(' + s.instance.banner + ')' } : {}}
        >
          <button className="flat home" onClick={() => go('/files')}>
            <Brand name={s.instance.name} />
          </button>
          <button
            className="end search"
            aria-label="Search"
            title="Search (⌘K)"
            onClick={() => set('Search')}
          >
            <Search /> Search <kbd>⌘K</kbd>
          </button>
          <button
            className="flat"
            aria-label="Notifications"
            title="Notifications and recent updates"
            onClick={() => set('Notifications')}
          >
            <Bell />
          </button>
          <button
            className="avatar"
            aria-label="Account"
            title={s.me.email}
            onClick={() => set('Account')}
          >
            {s.me.handle.slice(0, 2).toUpperCase()}
          </button>
        </header>
      )}
      {!focused && (
        <nav className="workspace-nav" aria-label="Workspace">
          <button className="flat" onClick={tree} aria-label="Folders">
            <Menu />
          </button>
          {pages(s).map(({ name, route, Icon }) => (
            <button
              key={route}
              aria-current={route === view ? 'page' : undefined}
              className={route === view ? 'active' : ''}
              onClick={() => go('/' + route)}
            >
              <Icon />
              {name}
            </button>
          ))}
        </nav>
      )}
      {children}
      {modal && (
        <Dialog
          title={modal}
          close={() => {
            set('')
            query('')
          }}
        >
          {modal === 'Account' ? (
            <section className="menu">
              <div className="profile">
                <Avatar name={s.me.handle} />
                <div>
                  <strong>{s.me.handle}</strong>
                  <small>{s.me.email}</small>
                </div>
              </div>
              <button onClick={() => open('/settings/security')}>
                <Shield />
                Security & devices
              </button>
              {window.desktop && (
                <button onClick={() => open('/settings/sync')}>
                  <Monitor />
                  Sync settings
                </button>
              )}
              {window.desktop?.update && window.desktop.onUpdate && (
                <button onClick={() => open('/settings/app')}>
                  <Laptop />
                  Desktop app and updates
                </button>
              )}
              {s.me.admin && (
                <button onClick={() => open('/admin/instance')}>
                  <Settings />
                  Administration
                </button>
              )}
              <div className="menu-divider" />
              <button className="danger" onClick={logout}>
                <LogOut />
                Sign out
              </button>
            </section>
          ) : modal === 'Notifications' ? (
            <>
              <Activity
                host={{ go: open }}
                open={(n) =>
                  openThread((url) => {
                    set('')
                    go(url)
                  }, n)
                }
              />
              {!!entries.length && (
                <section className="menu" aria-label="Recently updated">
                  <h3>Recently updated</h3>
                  {entries.map(({ name, url, Icon, hint }) => (
                    <button key={url} onClick={() => open(url)}>
                      <Icon />
                      <span>{name}</span>
                      <small>{hint}</small>
                      <ChevronRight className="end" />
                    </button>
                  ))}
                </section>
              )}
            </>
          ) : (
            <section
              className="menu"
              onKeyDown={(e) => {
                if (modal !== 'Search' || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
                const options = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input,button'))
                const index = options.indexOf(e.target as HTMLElement)
                e.preventDefault()
                options[
                  (index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
                ].focus()
              }}
            >
              {modal === 'Search' && (
                <input
                  autoFocus
                  aria-label="Find files or pages"
                  value={q}
                  placeholder="Find files or jump to a page"
                  onChange={(e) => query(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && results[0]) open(results[0].url)
                  }}
                />
              )}
              {!entries.length && (
                <p role="status">
                  {modal === 'Search' ? 'No matching files or pages' : 'Nothing has been updated yet'}
                </p>
              )}
              {entries.map(({ name, url, Icon, hint }, i) => (
                <button key={url} onClick={() => open(url)}>
                  <Icon />
                  <span>{name}</span>
                  <small>{hint}</small>
                  {modal === 'Search' && i === 0 ? (
                    <CornerDownLeft className="end" />
                  ) : (
                    <ChevronRight className="end" />
                  )}
                </button>
              ))}
            </section>
          )}
        </Dialog>
      )}
    </>
  )
}
