import {
  Search,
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
  FileText,
  Sheet,
  Presentation,
  CornerDownLeft,
  HardDrive,
  Globe,
  ArrowLeft,
  ArrowRight,
  PanelLeft,
  CircleHelp,
  Keyboard,
  BookOpen,
  Bot,
  Sparkles,
  Info,
  Bug,
  ExternalLink,
  MonitorPlay,
  type LucideIcon,
} from 'lucide-react'
import { createContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  bytes,
  request,
  type DesktopServers,
  type Item,
  type Listing,
  type State,
} from '../../contracts/src/client'
import { compatibility, RELEASE_REPO, type ServerVersion } from '../../contracts/src/version'
import { formatShortcut } from '../../editors/src/commands/shortcuts'
import { Activity, openThread } from '../../editors/src/review/Activity'
import { views, routes, link } from '../../features/src/drive/model'
import { Avatar } from './Parts'
import { readStored, writeStored } from './platform'
import { AddServer, ManageServers, ServerMenu, serverName } from './Servers'
const pageIcons = [Folder, GitBranch, Clock3, Star, Users, HardDrive, Trash2]
/**
 * Navigation pages for this user. Mounted folders appear only when the user can open one. Sites are
 * Drive items, so they're in All files rather than a page of their own.
 */
export function pages(s: State) {
  const list = views
    .map((name, i) => ({ name, route: routes[i], Icon: pageIcons[i] }))
    .filter((p) => p.route !== 'mounts' || !!s.mounts?.length || s.me.admin)
  // Videos (the YouTube archive) sits above Trash when the server has it turned on.
  if (s.videos?.enabled)
    list.splice(list.length - 1, 0, { name: 'Videos', route: 'videos', Icon: MonitorPlay })
  return list
}
const kindNames: Record<string, string> = {
  folder: 'Folder',
  file: 'File',
  doc: 'Document',
  sheet: 'Spreadsheet',
  slides: 'Presentation',
  repo: 'Repository',
  site: 'Site',
}
const kindIcons: Record<string, LucideIcon> = {
  folder: Folder,
  doc: FileText,
  sheet: Sheet,
  slides: Presentation,
  repo: GitBranch,
  site: Globe,
}
/** Where the people who run DevDrive keep its documentation, releases and issues. */
const REPO_URL = 'https://github.com/' + RELEASE_REPO
export const helpLinks = {
  docs: REPO_URL + '#readme',
  releases: REPO_URL + '/releases',
  issues: REPO_URL + '/issues/new',
}
export function Brand({ name = 'DevDrive' }: { name?: string }) {
  return (
    <strong className="brand">
      <Layers size={31} color="#ff712d" strokeWidth={3} />
      <span>{name}</span>
    </strong>
  )
}
/**
 * A strip across the top of the window that moves it, for screens without the title bar (sign-in,
 * loading). Only the macOS desktop app needs one: its system title bar is hidden.
 */
export function WindowDrag() {
  const [mac, setMac] = useState(false)
  // Read after mounting, so server rendering and the first client render agree.
  useEffect(() => setMac(window.desktop?.platform === 'darwin'), [])
  return mac ? <div className="window-drag" aria-hidden /> : null
}
export function Dialog({
  title,
  close,
  children,
  wide,
  className,
  light,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
  /** Extra classes, such as `palette` for the ⌘K search. */
  className?: string
  /** A click outside closes it. Only for dialogs with nothing to lose, never for forms. */
  light?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog
      .querySelector<HTMLInputElement>('input:not([type=hidden], [type=radio], [type=checkbox])')
      ?.focus()
  }, [])
  const classes = [wide && 'wide', className].filter(Boolean).join(' ')
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label={title}
      className={classes || undefined}
      // A click on the backdrop (the dialog element itself, outside its content) closes it.
      onMouseDown={(e) => {
        if (!light || e.target !== e.currentTarget) return
        const r = e.currentTarget.getBoundingClientRect()
        const inside =
          e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
        if (!inside) close()
      }}
    >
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
/**
 * A menu anchored under a button (its parent must be positioned). Closes on Escape, on a click outside it or its button,
 * and returns focus to its button.
 */
export function Popover({
  label,
  anchor,
  close,
  children,
  className,
}: {
  label: string
  anchor: RefObject<HTMLElement | null>
  close: () => void
  children: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const done = useRef(close)
  done.current = close
  useEffect(() => {
    const button = anchor.current
    function down(e: MouseEvent) {
      const target = e.target as Node
      if (ref.current?.contains(target) || button?.contains(target)) return
      done.current()
    }
    function key(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      done.current()
      button?.focus()
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    ref.current?.querySelector<HTMLElement>('button:not(:disabled), a[href]')?.focus()
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [])
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      className={'popover' + (className ? ' ' + className : '')}
      onKeyDown={(e) => {
        // Arrow keys move between the menu's buttons and links.
        if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
        const target = e.target as HTMLElement
        if (target.matches('select, input, textarea')) return
        const options = Array.from(
          e.currentTarget.querySelectorAll<HTMLElement>('.menu > button, .menu > a'),
        )
        if (!options.length) return
        e.preventDefault()
        const index = options.indexOf(target)
        options[(index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].focus()
      }}
    >
      {children}
    </div>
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
      ['videos', 'Videos and YouTube archiving'],
    ])
      pages.push({ name, url: '/admin/' + page, Icon: Settings, hint: 'Administration' })
  return pages
}
/**
 * The page or item named in the middle of the title bar, with its icon. An open item wins over its
 * view; pages with their own sections (settings, administration, sites) use their section name.
 */
export function titleOf(s: State, view: string, item?: Item): { name: string; Icon: LucideIcon } {
  if (item) return { name: item.name, Icon: kindIcons[item.kind] ?? File }
  const page = pages(s).find((p) => p.route === view)
  if (page) return { name: page.name, Icon: page.Icon }
  if (view === 'settings') return { name: 'Settings', Icon: Settings }
  if (view === 'admin') return { name: 'Administration', Icon: Settings }
  if (view === 'sites') return { name: 'Sites', Icon: Globe }
  return { name: s.instance.name, Icon: Layers }
}
/** "Sign out", naming the server when the desktop app is signed in to more than one. */
export function signOutLabel(servers?: DesktopServers) {
  const current = servers?.servers.find((x) => x.origin === servers.active)
  return servers && servers.servers.length > 1 && current
    ? 'Sign out of ' + serverName(current)
    : 'Sign out'
}
/** Shortcuts the app itself handles, for the shortcut sheet. Editors list their own with ⌘⌥/. */
function shortcutGroups(desktop: boolean): { title: string; keys: [string, string][] }[] {
  return [
    {
      title: 'Anywhere',
      keys: [
        ['Mod+K', 'Search files and jump to a page'],
        ['Mod+\\', 'Show or hide the sidebar'],
        ...(desktop
          ? ([
              ['Mod+[', 'Back'],
              ['Mod+]', 'Forward'],
            ] as [string, string][])
          : []),
        ['?', 'Show keyboard shortcuts'],
        ['Escape', 'Close a menu or dialog'],
      ],
    },
    {
      title: 'Documents, spreadsheets and presentations',
      keys: [
        ['Mod+/', 'Search editor commands'],
        ['Mod+Alt+/', 'All editor shortcuts'],
        ['Mod+S', 'Save a version'],
        ['Mod+F', 'Find'],
        ['Mod+Z', 'Undo'],
        ['Mod+Shift+Z', 'Redo'],
        ['Mod+P', 'Print'],
      ],
    },
  ]
}
/** Whether a key event comes from somewhere people type, where single-key shortcuts don't apply. */
function typing(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null
  return !!el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}
/** Back and forward availability, from the Navigation API where the browser has it. */
type NavigationLike = EventTarget & { canGoBack: boolean; canGoForward: boolean }
function useHistoryState() {
  const nav =
    typeof window === 'undefined'
      ? undefined
      : (window as unknown as { navigation?: NavigationLike }).navigation
  const [, tick] = useState(0)
  useEffect(() => {
    const update = () => tick((n) => n + 1)
    window.addEventListener('popstate', update)
    nav?.addEventListener('currententrychange', update)
    return () => {
      window.removeEventListener('popstate', update)
      nav?.removeEventListener('currententrychange', update)
    }
  }, [])
  // Without the Navigation API both stay available; the browser ignores a step it can't take.
  return { back: nav ? nav.canGoBack : true, forward: nav ? nav.canGoForward : true }
}
export type Go = (path: string) => void
type Menu = '' | 'account' | 'notifications' | 'help'
type Modal = '' | 'Search' | 'Keyboard shortcuts' | 'About DevDrive' | 'Servers' | 'Add server'
/** Content of the sidebar's Drive section, rendered into it by the Drive view. */
export const SidebarSlot = createContext<HTMLElement | null>(null)
export function Shell({
  s,
  go,
  view,
  item,
  children,
  logout,
  focused,
}: {
  s: State
  go: Go
  view: string
  /** The open item, named in the title bar. */
  item?: Item
  children: ReactNode
  logout: () => void
  /** Focused editing: the sidebar collapses so the editor gets the whole window. */
  focused?: boolean
}) {
  const desktop = typeof window !== 'undefined' ? window.desktop : undefined
  const [modal, setModal] = useState<Modal>(''),
    [menu, setMenu] = useState<Menu>(''),
    [q, query] = useState(''),
    [found, setFound] = useState<{ q: string; items: Item[] }>({ q: '', items: [] }),
    [collapsed, collapse] = useState(() => readStored('sidebar') === 'closed'),
    [drawer, setDrawer] = useState(false),
    [slot, setSlot] = useState<HTMLElement | null>(null),
    [fullScreen, setFullScreen] = useState(false),
    [server, setServer] = useState<ServerVersion | null>(null),
    [app, setApp] = useState(''),
    // Signed-in servers (desktop app), read when the account menu or the Servers dialog opens.
    [servers, setServers] = useState<DesktopServers>()
  const history = useHistoryState()
  /** Opens a dialog (or closes it with ''), closing any open menu. */
  function set(next: Modal) {
    setModal(next)
    if (next) setMenu('')
  }
  const anchors = {
    account: useRef<HTMLButtonElement>(null),
    notifications: useRef<HTMLButtonElement>(null),
    help: useRef<HTMLButtonElement>(null),
  }
  // macOS windows draw the traffic lights over the title bar, except in full screen.
  const inset = desktop?.platform === 'darwin' && !fullScreen
  useEffect(() => desktop?.onWindow?.((w) => setFullScreen(w.fullScreen)), [])
  const title = titleOf(s, view, item)
  useEffect(() => {
    document.title = title.name === s.instance.name ? title.name : title.name + ' · ' + s.instance.name
  }, [title.name, s.instance.name])
  // Versions for About and issue reports, read when Help first opens.
  useEffect(() => {
    if (menu !== 'help' && modal !== 'About DevDrive') return
    if (!server)
      request<ServerVersion>('version').then(
        (v) => setServer(v),
        () => {},
      )
    if (!app && desktop?.update)
      desktop.update().then(
        (u) => setApp(u.current),
        () => {},
      )
  }, [menu, modal])
  useEffect(() => {
    if ((menu === 'account' || modal === 'Servers' || modal === 'Add server') && desktop?.servers)
      desktop.servers().then(setServers, () => {})
  }, [menu, modal])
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
  function toggleSidebar() {
    if (typeof matchMedia !== 'undefined' && matchMedia('(max-width: 900px)').matches) {
      setDrawer(!drawer)
      return
    }
    writeStored('sidebar', collapsed ? 'open' : 'closed')
    collapse(!collapsed)
  }
  const toggle = useRef(toggleSidebar)
  toggle.current = toggleSidebar
  useEffect(() => {
    function key(e: KeyboardEvent) {
      // An editor shortcut (for example ⌘K for links) already handled this key.
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        set('Search')
      } else if (mod && e.key === '\\') {
        e.preventDefault()
        toggle.current()
      } else if (window.desktop && mod && (e.key === '[' || e.key === ']') && !typing(e)) {
        e.preventDefault()
        if (e.key === '[') window.history.back()
        else window.history.forward()
      } else if (e.key === '?' && !mod && !e.altKey && !typing(e)) {
        e.preventDefault()
        set('Keyboard shortcuts')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const entry = (x: Item, content = false) => ({
    name: x.name,
    url: link(x),
    Icon: kindIcons[x.kind] ?? File,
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
  const recent =
    menu !== 'notifications'
      ? []
      : s.items
          .filter((x) => !x.trashed)
          .sort((a, b) => b.updated.localeCompare(a.updated))
          .slice(0, 10)
          .map((x) => ({
            name: x.name,
            url: link(x),
            Icon: kindIcons[x.kind] ?? File,
            hint: new Date(x.updated).toLocaleDateString(undefined, { dateStyle: 'medium' }),
          }))
  function open(url: string) {
    set('')
    setMenu('')
    setDrawer(false)
    query('')
    go(url)
  }
  const show = (next: Menu) => setMenu(menu === next ? '' : next)
  const status = compatibility({ app, server })
  const issueUrl =
    helpLinks.issues +
    '?' +
    new URLSearchParams({
      body: [
        '**What happened**',
        '',
        '',
        '**What you expected**',
        '',
        '',
        '**Versions**',
        '- Server: ' + (server?.version ?? 'unknown'),
        ...(desktop ? ['- Desktop app: ' + (app || 'unknown')] : []),
        '- Browser: ' + (typeof navigator === 'undefined' ? 'unknown' : navigator.userAgent),
      ].join('\n'),
    })
  const external = (href: string, Icon: LucideIcon, label: string) => (
    <a href={href} target="_blank" rel="noreferrer" onClick={() => setMenu('')}>
      <Icon />
      <span>{label}</span>
      <ExternalLink className="end" />
    </a>
  )
  const sidebar = !focused && (
    <aside className="sidebar" aria-label="Sidebar">
      <button
        className="workspace"
        title={s.instance.name}
        onClick={() => open('/files')}
        style={s.instance.banner ? { backgroundImage: 'url(' + s.instance.banner + ')' } : undefined}
      >
        <Brand name={s.instance.name} />
      </button>
      <nav className="sidebar-nav" aria-label="Workspace">
        {pages(s).map(({ name, route, Icon }) => (
          <button
            key={route}
            aria-current={route === view ? 'page' : undefined}
            className={route === view ? 'active' : ''}
            onClick={() => open('/' + route)}
          >
            <Icon />
            <span>{name}</span>
          </button>
        ))}
      </nav>
      <div className="sidebar-slot" ref={setSlot} />
      <div className="sidebar-foot">
        <div className="storage" aria-label="Storage">
          <div className="row">
            <HardDrive />
            <span>Storage</span>
            <small className="end">
              {bytes(s.usage.used)} of {s.usage.max ? bytes(s.usage.max) : 'unlimited'}
            </small>
          </div>
          {s.usage.max > 0 && (
            <progress aria-label="Storage used" value={s.usage.used} max={s.usage.max} />
          )}
        </div>
      </div>
    </aside>
  )
  return (
    <div
      className={
        'app-frame' +
        (focused ? ' focused' : '') +
        (collapsed ? ' collapsed' : '') +
        (drawer ? ' drawer' : '')
      }
    >
      <header className={'titlebar' + (inset ? ' inset' : '') + (desktop ? ' desktop' : '')}>
        <div className="titlebar-start">
          {!focused && (
            <button
              className="icon"
              aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
              title={'Toggle sidebar (' + formatShortcut('Mod+\\') + ')'}
              onClick={toggleSidebar}
            >
              <PanelLeft />
            </button>
          )}
          {desktop && (
            <>
              <button
                className="icon"
                aria-label="Back"
                title={'Back (' + formatShortcut('Mod+[') + ')'}
                disabled={!history.back}
                onClick={() => window.history.back()}
              >
                <ArrowLeft />
              </button>
              <button
                className="icon"
                aria-label="Forward"
                title={'Forward (' + formatShortcut('Mod+]') + ')'}
                disabled={!history.forward}
                onClick={() => window.history.forward()}
              >
                <ArrowRight />
              </button>
            </>
          )}
        </div>
        <div className="titlebar-title" title={title.name}>
          <title.Icon aria-hidden />
          <span>{title.name}</span>
        </div>
        <div className="titlebar-end">
          <button
            className="search"
            aria-label="Search"
            title={'Search (' + formatShortcut('Mod+K') + ')'}
            onClick={() => set('Search')}
          >
            <Search />
            <span>Search</span>
            <kbd>{formatShortcut('Mod+K')}</kbd>
          </button>
          <div className="anchor">
            <button
              ref={anchors.notifications}
              className={'icon' + (menu === 'notifications' ? ' pressed' : '')}
              aria-label="Notifications"
              aria-expanded={menu === 'notifications'}
              title="Notifications and recent updates"
              onClick={() => show('notifications')}
            >
              <Bell />
            </button>
            {menu === 'notifications' && (
              <Popover
                label="Notifications"
                anchor={anchors.notifications}
                close={() => setMenu('')}
                className="notifications"
              >
                <Activity
                  host={{ go: open }}
                  open={(n) =>
                    openThread((url) => {
                      setMenu('')
                      go(url)
                    }, n)
                  }
                />
                {!!recent.length && (
                  <section className="menu" aria-label="Recently updated">
                    <h3>Recently updated</h3>
                    {recent.map(({ name, url, Icon, hint }) => (
                      <button key={url} onClick={() => open(url)}>
                        <Icon />
                        <span>{name}</span>
                        <small>{hint}</small>
                      </button>
                    ))}
                  </section>
                )}
              </Popover>
            )}
          </div>
          <div className="anchor">
            <button
              ref={anchors.help}
              className={'icon' + (menu === 'help' ? ' pressed' : '')}
              aria-label="Help"
              aria-expanded={menu === 'help'}
              title="Help"
              onClick={() => show('help')}
            >
              <CircleHelp />
            </button>
            {menu === 'help' && (
              <Popover label="Help" anchor={anchors.help} close={() => setMenu('')}>
                <section className="menu">
                  <button onClick={() => set('Keyboard shortcuts')}>
                    <Keyboard />
                    <span>Keyboard shortcuts</span>
                    <kbd className="end">?</kbd>
                  </button>
                  {external(helpLinks.docs, BookOpen, 'Documentation')}
                  {s.instance.agents !== undefined && (
                    <button onClick={() => open('/settings/agents')}>
                      <Bot />
                      <span>Connect AI agents</span>
                    </button>
                  )}
                  <button onClick={() => open('/settings/security')}>
                    <GitBranch />
                    <span>Clone with Git</span>
                  </button>
                  {external(helpLinks.releases, Sparkles, 'What’s new')}
                  <div className="menu-divider" />
                  <button onClick={() => set('About DevDrive')}>
                    <Info />
                    <span>About DevDrive</span>
                  </button>
                  {external(issueUrl, Bug, 'Report an issue')}
                </section>
              </Popover>
            )}
          </div>
          <div className="anchor">
            <button
              ref={anchors.account}
              className={'avatar' + (menu === 'account' ? ' pressed' : '')}
              aria-label="Account"
              aria-expanded={menu === 'account'}
              title={s.me.email}
              onClick={() => show('account')}
            >
              {s.me.handle.slice(0, 2).toUpperCase()}
            </button>
            {menu === 'account' && (
              <Popover label="Account" anchor={anchors.account} close={() => setMenu('')}>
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
                    <span>Security & devices</span>
                  </button>
                  {desktop && (
                    <button onClick={() => open('/settings/sync')}>
                      <Monitor />
                      <span>Sync settings</span>
                    </button>
                  )}
                  {desktop?.update && desktop.onUpdate && (
                    <button onClick={() => open('/settings/app')}>
                      <Laptop />
                      <span>Desktop app and updates</span>
                    </button>
                  )}
                  {s.me.admin && (
                    <button onClick={() => open('/admin/instance')}>
                      <Settings />
                      <span>Administration</span>
                    </button>
                  )}
                  {desktop?.servers && (
                    <>
                      <div className="menu-divider" />
                      <ServerMenu
                        servers={servers}
                        add={() => set('Add server')}
                        manage={() => set('Servers')}
                      />
                    </>
                  )}
                  <div className="menu-divider" />
                  <button className="danger" onClick={logout}>
                    <LogOut />
                    <span>{signOutLabel(servers)}</span>
                  </button>
                </section>
              </Popover>
            )}
          </div>
        </div>
      </header>
      <div className="app-body">
        {sidebar}
        {drawer && <div className="scrim" aria-hidden onClick={() => setDrawer(false)} />}
        <div className="app-content">
          <SidebarSlot.Provider value={focused ? null : slot}>{children}</SidebarSlot.Provider>
        </div>
      </div>
      {modal === 'Search' && (
        <Dialog
          title="Search"
          className="palette"
          light
          close={() => {
            set('')
            query('')
          }}
        >
          <section
            className="menu"
            onKeyDown={(e) => {
              if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
              const options = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input,button'))
              const index = options.indexOf(e.target as HTMLElement)
              e.preventDefault()
              options[
                (index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
              ].focus()
            }}
          >
            <div className="palette-input">
              <Search aria-hidden />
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
              <kbd>esc</kbd>
            </div>
            {!results.length && <p role="status">No matching files or pages</p>}
            {results.map(({ name, url, Icon, hint }, i) => (
              <button key={url} onClick={() => open(url)}>
                <Icon />
                <span>{name}</span>
                <small>{hint}</small>
                {i === 0 ? <CornerDownLeft className="end" /> : <ChevronRight className="end" />}
              </button>
            ))}
          </section>
        </Dialog>
      )}
      {modal === 'Servers' && (
        <ManageServers
          servers={servers}
          changed={setServers}
          signOut={() => {
            set('')
            logout()
          }}
          add={() => set('Add server')}
          close={() => set('')}
        />
      )}
      {modal === 'Add server' && <AddServer active={servers?.active ?? ''} close={() => set('')} />}
      {modal === 'Keyboard shortcuts' && (
        <Dialog title="Keyboard shortcuts" close={() => set('')} wide light>
          <div className="shortcuts">
            {shortcutGroups(!!desktop).map((g) => (
              <section key={g.title} aria-label={g.title}>
                <h3>{g.title}</h3>
                <dl>
                  {g.keys.map(([keys, what]) => (
                    <div key={keys}>
                      <dt>{what}</dt>
                      <dd>
                        <kbd>{keys.length === 1 ? keys : formatShortcut(keys)}</kbd>
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </Dialog>
      )}
      {modal === 'About DevDrive' && (
        <Dialog title="About DevDrive" close={() => set('')} light>
          <section className="about">
            <div className="row about-head">
              <span className="about-mark">
                <Layers />
              </span>
              <div>
                <strong>DevDrive</strong>
                <small>Self-hosted files, documents and Git</small>
              </div>
            </div>
            <dl className="details">
              <div>
                <dt>Server</dt>
                <dd>
                  {server
                    ? server.version + (server.commit ? ' · ' + server.commit.slice(0, 7) : '')
                    : '…'}
                </dd>
              </div>
              {desktop && (
                <div>
                  <dt>Desktop app</dt>
                  <dd>{app || '…'}</dd>
                </div>
              )}
              <div>
                <dt>Instance</dt>
                <dd>{s.instance.name}</dd>
              </div>
            </dl>
            {desktop && status === 'update-app' && (
              <p className="callout warn" role="status">
                This server needs a newer desktop app. Update from Desktop app and updates.
              </p>
            )}
            {desktop && status === 'update-server' && (
              <p className="callout warn" role="status">
                This server is older than this desktop app supports. Ask an administrator to update it.
              </p>
            )}
            <div className="dialog-actions">
              <a className="button" href={helpLinks.releases} target="_blank" rel="noreferrer">
                Release notes <ExternalLink />
              </a>
              {desktop?.update && desktop.onUpdate ? (
                <button className="primary" onClick={() => open('/settings/app')}>
                  Check for updates
                </button>
              ) : (
                s.me.admin && (
                  <button className="primary" onClick={() => open('/admin/instance')}>
                    Check for updates
                  </button>
                )
              )}
            </div>
          </section>
        </Dialog>
      )}
    </div>
  )
}
