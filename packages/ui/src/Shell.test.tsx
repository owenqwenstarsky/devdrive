// @vitest-environment jsdom
// The app frame: title bar and sidebar, the ⌘K palette, notifications, the help and account menus,
// keyboard shortcuts, About, and the Dialog and Confirm building blocks.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { item, mount, polyfillDialog, state } from '../../features/src/dom.test-utils'
import type { Item, State } from '../../contracts/src/client'
import { Confirm, Dialog, Shell } from './Shell'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
const go = vi.fn()
const logout = vi.fn()

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  delete window.desktop
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function open(
  items: Item[] = [],
  options: { admin?: boolean; focused?: boolean; banner?: string; item?: Item; view?: string } = {},
) {
  const s = state(items, options.admin)
  s.instance.banner = options.banner ?? ''
  s.instance.name = 'Team Drive'
  s.usage = { used: 1024, max: 4096 }
  await ui.render(
    <Shell
      s={s}
      go={go}
      view={options.view ?? 'recent'}
      item={options.item}
      logout={logout}
      focused={options.focused}
    >
      <p id="content">Content</p>
    </Shell>,
  )
}
const press = (init: KeyboardEventInit, target: EventTarget = window) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })
const dialog = () => ui.$('dialog')

it('shows the title bar and the sidebar with its pages and storage', async () => {
  await open([], { banner: 'data:image/png;base64,AA' })
  expect(ui.$('.workspace .brand')!.textContent).toBe('Team Drive')
  expect(ui.$<HTMLElement>('.workspace')!.style.backgroundImage).toBe('url("data:image/png;base64,AA")')
  expect(ui.$('.avatar')!.textContent).toBe('ME')
  expect(ui.$('.titlebar-title')!.textContent).toBe('Recent')
  expect(document.title).toBe('Recent · Team Drive')
  const nav = ui.$$('.sidebar-nav button')
  expect(nav.map((b) => b.textContent)).toEqual([
    'All files',
    'Repositories',
    'Recent',
    'Starred',
    'Shared',
    'Trash',
  ])
  expect(nav[2].getAttribute('aria-current')).toBe('page')
  expect(nav[0].getAttribute('aria-current')).toBeNull()
  await ui.click(nav[4])
  expect(go).toHaveBeenLastCalledWith('/shared')
  await ui.click(ui.$('.workspace'))
  expect(go).toHaveBeenLastCalledWith('/files')
  expect(ui.$('.storage')!.textContent).toContain('1 KB of 4 KB')
  expect(ui.$<HTMLProgressElement>('.storage progress')!.max).toBe(4096)
  expect(ui.$('#content')).not.toBeNull()
  // The web app has no back and forward buttons of its own; the browser has them.
  expect(ui.$('[aria-label=Back]')).toBeNull()
})

it('names the open item, or the section, in the title bar', async () => {
  await open([], { item: item({ name: 'Plan', kind: 'doc' }) })
  expect(ui.$('.titlebar-title')!.textContent).toBe('Plan')
  expect(document.title).toBe('Plan · Team Drive')
  for (const [view, name] of [
    ['settings', 'Settings'],
    ['admin', 'Administration'],
    ['somewhere', 'Team Drive'],
  ]) {
    await open([], { view })
    expect(ui.$('.titlebar-title')!.textContent).toBe(name)
  }
  expect(document.title).toBe('Team Drive')
})

it('hides and shows the sidebar, remembering the choice', async () => {
  localStorage.clear()
  await open()
  expect(ui.$('.app-frame')!.className).not.toContain('collapsed')
  await ui.click(ui.$('[aria-label="Hide sidebar"]'))
  expect(ui.$('.app-frame')!.className).toContain('collapsed')
  expect(localStorage.getItem('sidebar')).toBe('closed')
  await press({ key: String.fromCharCode(92), metaKey: true })
  expect(ui.$('.app-frame')!.className).not.toContain('collapsed')
  expect(localStorage.getItem('sidebar')).toBe('open')
})

it('opens the sidebar as a drawer in narrow windows, closing it after navigating', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  await open()
  await ui.click(ui.$('[aria-label="Hide sidebar"]'))
  expect(ui.$('.app-frame')!.className).toContain('drawer')
  expect(ui.$('.app-frame')!.className).not.toContain('collapsed')
  await ui.click(ui.$$('.sidebar-nav button')[1])
  expect(go).toHaveBeenLastCalledWith('/repositories')
  expect(ui.$('.app-frame')!.className).not.toContain('drawer')
  await ui.click(ui.$('[aria-label="Hide sidebar"]'))
  await ui.click(ui.$('.scrim'))
  expect(ui.$('.app-frame')!.className).not.toContain('drawer')
})

it('has no Sites page: sites are items in All files, found by search', async () => {
  const names = () => ui.$$('.sidebar-nav button').map((b) => b.textContent)
  const sites: State['sites'] = { url: 'https://sites.example.ts.net', enabled: true }
  const site = item({ id: 's1', name: 'Team page', kind: 'site', head: 0 })
  await ui.render(
    <Shell s={{ ...state([site]), sites }} go={go} view="files" logout={logout}>
      <p />
    </Shell>,
  )
  expect(names()).toEqual(['All files', 'Repositories', 'Recent', 'Starred', 'Shared', 'Trash'])
  await ui.click(ui.$('[aria-label=Search]'))
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 'team')
  expect(ui.$('dialog .menu button')!.textContent).toContain('Site')
  await ui.click(ui.$('dialog .menu button'))
  expect(go).toHaveBeenLastCalledWith('/sites/s1')
})

it('hides the sidebar while focused on an editor but keeps the title bar', async () => {
  await open([], { focused: true })
  expect(ui.$('.sidebar')).toBeNull()
  expect(ui.$('[aria-label="Hide sidebar"]')).toBeNull()
  expect(ui.$('.titlebar')).not.toBeNull()
  expect(ui.$('#content')!.textContent).toBe('Content')
})

it('gives the desktop app back and forward, and room for the macOS traffic lights', async () => {
  let onWindow: (w: { fullScreen: boolean }) => void = () => {}
  window.desktop = {
    connect: vi.fn(),
    instance: async () => '',
    logout: vi.fn(),
    sync: vi.fn(),
    platform: 'darwin',
    onWindow: (fn) => {
      onWindow = fn
      return () => {}
    },
  }
  const back = vi.spyOn(history, 'back').mockImplementation(() => {})
  const forward = vi.spyOn(history, 'forward').mockImplementation(() => {})
  await open()
  expect(ui.$('.titlebar')!.className).toBe('titlebar inset desktop')
  await ui.click(ui.$('[aria-label=Back]'))
  expect(back).toHaveBeenCalledTimes(1)
  await ui.click(ui.$('[aria-label=Forward]'))
  expect(forward).toHaveBeenCalledTimes(1)
  await press({ key: '[', metaKey: true })
  expect(back).toHaveBeenCalledTimes(2)
  await press({ key: ']', metaKey: true })
  expect(forward).toHaveBeenCalledTimes(2)
  // Full screen hides the traffic lights, so the bar takes back their space.
  await act(async () => onWindow({ fullScreen: true }))
  expect(ui.$('.titlebar')!.className).toBe('titlebar desktop')
  // Windows has its buttons at the other end.
  window.desktop = { ...window.desktop, platform: 'win32' }
  await ui.unmount()
  ui = mount()
  await open()
  expect(ui.$('.titlebar')!.className).toBe('titlebar inset-end desktop')
  await act(async () => onWindow({ fullScreen: true }))
  expect(ui.$('.titlebar')!.className).toBe('titlebar desktop')
  // Other platforms keep their own window frame.
  window.desktop = { ...window.desktop, platform: 'linux' }
  await ui.unmount()
  ui = mount()
  await open()
  expect(ui.$('.titlebar')!.className).toBe('titlebar desktop')
})

it('opens search with ⌘K or Ctrl+K unless something else handled the key', async () => {
  await open()
  expect(ui.$<HTMLElement>('.workspace')!.getAttribute('style')).toBeNull()
  await press({ key: 'k' })
  expect(dialog()).toBeNull()
  const handled = new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true })
  handled.preventDefault()
  await act(async () => window.dispatchEvent(handled))
  expect(dialog()).toBeNull()
  await press({ key: 'K', metaKey: true })
  expect(dialog()!.getAttribute('aria-label')).toBe('Search')
  // A second shortcut while a dialog is open is ignored.
  await press({ key: 'k', ctrlKey: true })
  expect(ui.$$('dialog')).toHaveLength(1)
  await ui.click(ui.$('dialog [aria-label=Close]'))
  await press({ key: 'k', ctrlKey: true })
  expect(dialog()).not.toBeNull()
})

it('finds pages and items, opening the first with Enter and moving with arrows', async () => {
  const items = [
    item({ id: 'd', name: 'Design doc', kind: 'doc' }),
    item({ id: 'r', name: 'design-repo', kind: 'repo' }),
    item({ id: 'f', name: 'Designs', kind: 'folder' }),
    item({ id: 'u', name: 'design.odd', kind: 'mystery' }),
    item({ id: 't', name: 'design trash', trashed: '2026-01-01' }),
  ]
  await open(items)
  await ui.click(ui.$('[aria-label=Search]'))
  const input = ui.$<HTMLInputElement>('[aria-label="Find files or pages"]')!
  // Everyone gets the drive pages and their own settings.
  expect(ui.$$('dialog .menu button span').map((s) => s.textContent)).toContain('Security & devices')
  expect(ui.$$('dialog .menu button span').map((s) => s.textContent)).not.toContain('Instance')
  await ui.type(input, 'DESIGN')
  const results = ui.$$('dialog .menu button')
  expect(
    results.map((b) => [b.querySelector('span')!.textContent, b.querySelector('small')!.textContent]),
  ).toEqual([
    ['Design doc', 'Document'],
    ['design-repo', 'Repository'],
    ['Designs', 'Folder'],
    ['design.odd', 'File'],
  ])
  // Arrow keys move through the input and results, wrapping at both ends.
  input.focus()
  await press({ key: 'ArrowDown' }, input)
  expect(document.activeElement).toBe(results[0])
  await press({ key: 'ArrowUp' }, results[0])
  expect(document.activeElement).toBe(input)
  await press({ key: 'ArrowUp' }, input)
  expect(document.activeElement).toBe(results[3])
  await press({ key: 'ArrowDown' }, results[3])
  expect(document.activeElement).toBe(input)
  await press({ key: 'Tab' }, input)
  expect(document.activeElement).toBe(input)
  await press({ key: 'Enter' }, input)
  expect(go).toHaveBeenLastCalledWith('/docs/d')
  expect(dialog()).toBeNull()

  // Enter with no results does nothing.
  await ui.click(ui.$('[aria-label=Search]'))
  expect(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]')!.value).toBe('')
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 'zzz')
  expect(ui.$('dialog [role=status]')!.textContent).toBe('No matching files or pages')
  await press({ key: 'Enter' }, ui.$('[aria-label="Find files or pages"]')!)
  expect(go).toHaveBeenCalledTimes(1)
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 'trash')
  await ui.click(ui.$('dialog .menu button'))
  expect(go).toHaveBeenLastCalledWith('/trash')
})

it('offers administration and sync pages to the people who have them', async () => {
  window.desktop = { connect: vi.fn(), instance: async () => '', logout: vi.fn(), sync: vi.fn() }
  await open([], { admin: true })
  await ui.click(ui.$('[aria-label=Search]'))
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 's')
  const names = ui.$$('dialog .menu button span').map((s) => s.textContent)
  expect(names).toEqual(expect.arrayContaining(['Sync', 'Users and invitations', 'Storage and quotas']))
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 'backups')
  expect(ui.$('dialog .menu button small')!.textContent).toBe('Administration')
  await ui.click(ui.$('dialog .menu button'))
  expect(go).toHaveBeenLastCalledWith('/admin/backups')
})

it('offers the desktop app page only to desktop builds that report their updates', async () => {
  window.desktop = { connect: vi.fn(), instance: async () => '', logout: vi.fn(), sync: vi.fn() }
  await open([], { admin: false })
  await ui.click(ui.$('[aria-label=Account]'))
  expect(ui.byText('Desktop app and updates')).toBeUndefined()
  await ui.click(ui.$('[aria-label=Search]'))
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 'updates')
  expect(ui.$$('dialog .menu button span').map((s) => s.textContent)).not.toContain(
    'Desktop app and updates',
  )

  window.desktop = { ...window.desktop, update: vi.fn(), onUpdate: vi.fn() }
  await open([], { admin: false })
  await ui.click(ui.$('[aria-label=Account]'))
  await ui.click(ui.byText('Desktop app and updates'))
  expect(go).toHaveBeenLastCalledWith('/settings/app')
  await ui.click(ui.$('[aria-label=Search]'))
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 'updates')
  await ui.click(ui.byText('Desktop app and updates', 'dialog .menu button'))
  expect(go).toHaveBeenLastCalledWith('/settings/app')
})

it('lists notifications, then the ten most recently updated items', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const { op } = JSON.parse(init.body as string)
      return new Response(JSON.stringify(op === 'preference' ? { value: 'mentions' } : []))
    }),
  )
  await open()
  await ui.click(ui.$('[aria-label=Notifications]'))
  expect(ui.$('.popover [aria-label=Activity]')!.textContent).toContain('You’re all caught up.')
  // Nothing has been updated, so the recent list is left out.
  expect(ui.$('.popover [aria-label="Recently updated"]')).toBeNull()
  // The bell closes its menu again.
  await ui.click(ui.$('[aria-label=Notifications]'))
  expect(ui.$('.popover')).toBeNull()

  const items = Array.from({ length: 12 }, (_, i) =>
    item({
      id: 'i' + i,
      name: 'Item ' + i,
      updated: `2026-01-${String(i + 1).padStart(2, '0')}T12:00:00Z`,
    }),
  )
  items.push(item({ id: 'gone', name: 'Gone', updated: '2027-01-01', trashed: '2027-01-02' }))
  await open(items)
  await ui.click(ui.$('[aria-label=Notifications]'))
  const rows = ui.$$('.popover [aria-label="Recently updated"] button')
  expect(rows).toHaveLength(10)
  expect(rows[0].querySelector('span')!.textContent).toBe('Item 11')
  expect(rows[0].querySelector('small')!.textContent).toBe(
    new Date('2026-01-12T12:00:00Z').toLocaleDateString(undefined, { dateStyle: 'medium' }),
  )
  // Arrow keys move through the menu.
  rows[0].focus()
  await press({ key: 'ArrowDown' }, rows[0])
  expect(document.activeElement).toBe(rows[1])
  await ui.click(rows[1])
  expect(go).toHaveBeenLastCalledWith('/preview/i10')
  vi.unstubAllGlobals()
})

it('offers account settings, administration, sync and sign out', async () => {
  await open()
  await ui.click(ui.$('[aria-label=Account]'))
  expect(ui.$('.profile')!.textContent).toBe('mememe@example.com')
  expect(ui.byText('Administration')).toBeUndefined()
  expect(ui.byText('Sync settings')).toBeUndefined()
  await ui.click(ui.byText('Security & devices'))
  expect(go).toHaveBeenLastCalledWith('/settings/security')
  expect(dialog()).toBeNull()

  window.desktop = { connect: vi.fn(), instance: async () => '', logout: vi.fn(), sync: vi.fn() }
  await open([], { admin: true })
  await ui.click(ui.$('[aria-label=Account]'))
  await ui.click(ui.byText('Sync settings'))
  expect(go).toHaveBeenLastCalledWith('/settings/sync')
  await ui.click(ui.$('[aria-label=Account]'))
  await ui.click(ui.byText('Administration'))
  expect(go).toHaveBeenLastCalledWith('/admin/instance')
  await ui.click(ui.$('[aria-label=Account]'))
  await ui.click(ui.byText('Sign out'))
  expect(logout).toHaveBeenCalled()
})

/** A desktop app signed in to Work (shown) and Home, keeping the list as the main process would. */
function servers() {
  const list = {
    active: 'https://work.test',
    servers: [
      { origin: 'https://work.test', name: 'Work' },
      { origin: 'https://home.test', name: 'Home' },
    ] as { origin: string; name?: string }[],
  }
  const desktop = {
    connect: vi.fn(async (url: string) => new URL(url).origin),
    instance: async () => list.active,
    logout: vi.fn(async (origin?: string) => {
      list.servers = list.servers.filter((x) => x.origin !== origin)
    }),
    sync: vi.fn(),
    servers: vi.fn(async () => structuredClone(list)),
    switchServer: vi.fn(async () => {}),
    renameServer: vi.fn(async (origin: string, name: string) => {
      if (name === 'Home') throw Error('You already have a server named Home')
      list.servers = list.servers.map((x) => (x.origin === origin ? { ...x, name } : x))
      return structuredClone(list)
    }),
  }
  window.desktop = desktop
  return { list, desktop }
}

it('lists the signed-in servers in the account menu and switches between them', async () => {
  const { desktop } = servers()
  await open()
  await ui.click(ui.$('[aria-label=Account]'))
  const rows = ui.$$('.menu > button[title]')
  expect(rows.map((b) => b.textContent)).toEqual(['Workwork.test', 'Homehome.test'])
  expect(rows[0].getAttribute('aria-current')).toBe('true')
  expect(rows[1].getAttribute('aria-current')).toBeNull()
  // With more than one server, Sign out names the one it leaves.
  expect(ui.byText('Sign out')!.textContent).toBe('Sign out of Work')
  await ui.click(rows[0])
  expect(desktop.switchServer).not.toHaveBeenCalled()
  await ui.click(rows[1])
  expect(desktop.switchServer).toHaveBeenCalledWith('https://home.test')
  desktop.switchServer.mockRejectedValueOnce(Error('Wait for the current sync to complete'))
  await ui.click(rows[1])
  expect(ui.$('.popover [role=alert]')!.textContent).toBe('Wait for the current sync to complete')
  await ui.click(ui.byText('Sign out of Work'))
  expect(logout).toHaveBeenCalled()
})

it('adds a server with a name; the window moves to it unless it was the one shown', async () => {
  const { desktop } = servers()
  await open()
  await ui.click(ui.$('[aria-label=Account]'))
  await ui.click(ui.byText('Add server…'))
  expect(dialog()!.getAttribute('aria-label')).toBe('Add server')
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=url]'), 'https://new.test/files')
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=name]'), 'New')
  desktop.connect.mockRejectedValueOnce(Error('Authorization canceled'))
  await ui.submit(ui.$('dialog form') as HTMLFormElement)
  expect(ui.$('dialog [role=alert]')!.textContent).toBe('Authorization canceled')
  await ui.submit(ui.$('dialog form') as HTMLFormElement)
  expect(desktop.connect).toHaveBeenLastCalledWith('https://new.test/files', 'New')
  // The main process reloads the window onto the new server; until then the dialog waits.
  expect(dialog()).not.toBeNull()
  expect(ui.byText('Completing sign-in…')!.disabled).toBe(true)

  await ui.unmount()
  ui = mount()
  await open()
  await ui.click(ui.$('[aria-label=Account]'))
  await ui.click(ui.byText('Add server…'))
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=url]'), 'https://work.test')
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=name]'), 'Work')
  await ui.submit(ui.$('dialog form') as HTMLFormElement)
  expect(dialog()).toBeNull()
})

it('manages servers: renaming, signing out of another server and of the shown one', async () => {
  const { desktop } = servers()
  await open()
  await ui.click(ui.$('[aria-label=Account]'))
  await ui.click(ui.byText('Manage servers…'))
  expect(dialog()!.getAttribute('aria-label')).toBe('Servers')
  const names = () => ui.$$('dialog .rows .main').map((r) => r.textContent)
  expect(names()).toEqual(['Workwork.test · Current', 'Homehome.test'])

  await ui.click(ui.$('[aria-label="Rename Work"]'))
  const field = ui.$<HTMLInputElement>('dialog input[name=name]')!
  expect(field.value).toBe('Work')
  await ui.type(field, 'Home')
  await ui.submit(ui.$('dialog form') as HTMLFormElement)
  expect(ui.$('dialog [role=alert]')!.textContent).toBe('You already have a server named Home')
  await ui.type(field, 'Office')
  await ui.submit(ui.$('dialog form') as HTMLFormElement)
  expect(desktop.renameServer).toHaveBeenLastCalledWith('https://work.test', 'Office')
  expect(names()).toEqual(['Officework.test · Current', 'Homehome.test'])

  const signOut = () =>
    ui.$$<HTMLButtonElement>('dialog .rows button').filter((b) => b.textContent === 'Sign out')
  await ui.click(signOut()[1])
  expect(desktop.logout).toHaveBeenCalledWith('https://home.test')
  expect(names()).toEqual(['Officework.test · Current'])
  expect(logout).not.toHaveBeenCalled()
  await ui.click(signOut()[0])
  expect(logout).toHaveBeenCalled()
  expect(dialog()).toBeNull()
})

it('says just Sign out with a single server', async () => {
  const { list } = servers()
  list.servers = [list.servers[0]]
  await open()
  await ui.click(ui.$('[aria-label=Account]'))
  expect(ui.byText('Sign out')!.textContent).toBe('Sign out')
})

it('opens dialogs modally, focuses the first field and closes on Escape', async () => {
  const close = vi.fn()
  await ui.render(
    <Dialog title="Rename" close={close} wide>
      <input type="hidden" name="h" />
      <input type="checkbox" />
      <input name="name" />
    </Dialog>,
  )
  const el = ui.$<HTMLDialogElement>('dialog')!
  expect(el.open).toBe(true)
  expect(el.className).toBe('wide')
  expect(ui.$('h2')!.textContent).toBe('Rename')
  expect(document.activeElement).toBe(ui.$('input[name=name]'))
  // A form dialog stays open when the backdrop is clicked, so nothing typed is lost.
  el.getBoundingClientRect = () => ({ left: 10, right: 20, top: 10, bottom: 20 }) as DOMRect
  await act(async () => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 2, clientY: 2 }))
  })
  expect(close).not.toHaveBeenCalled()
  await act(async () => {
    el.dispatchEvent(new Event('cancel'))
  })
  expect(close).toHaveBeenCalledTimes(1)
})

it('confirms or cancels a hard-to-undo action', async () => {
  const close = vi.fn()
  const onConfirm = vi.fn()
  await ui.render(
    <Confirm title="Delete?" confirm="Delete" danger close={close} onConfirm={onConfirm}>
      <p>Gone for good.</p>
    </Confirm>,
  )
  expect(ui.$('dialog p')!.textContent).toBe('Gone for good.')
  expect(ui.byText('Delete')!.className).toBe('primary danger')
  await ui.click(ui.byText('Cancel'))
  expect(close).toHaveBeenCalledTimes(1)
  expect(onConfirm).not.toHaveBeenCalled()
  await ui.click(ui.byText('Delete'))
  expect(close).toHaveBeenCalledTimes(2)
  expect(onConfirm).toHaveBeenCalledTimes(1)

  await ui.render(
    <Confirm title="Archive?" confirm="Archive" close={close} onConfirm={onConfirm}>
      <p>Later.</p>
    </Confirm>,
  )
  expect(ui.byText('Archive')!.className).toBe('primary')
})

it('closes a menu on Escape or a click outside, returning focus to its button', async () => {
  await open()
  const button = ui.$('[aria-label=Account]')!
  await ui.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(ui.byText('Security & devices', '.popover button'))
  await press({ key: 'Escape' }, document)
  expect(ui.$('.popover')).toBeNull()
  expect(document.activeElement).toBe(button)
  await ui.click(button)
  await act(async () => {
    ui.$('#content')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  expect(ui.$('.popover')).toBeNull()
  // Opening another menu replaces the first.
  await ui.click(button)
  await ui.click(ui.$('[aria-label=Help]'))
  expect(ui.$$('.popover').map((p) => p.getAttribute('aria-label'))).toEqual(['Help'])
})

it('helps: shortcuts, documentation, agents, Git, release notes, About and issue reports', async () => {
  const fetch = vi.fn(async () =>
    Response.json({ version: '0.3.12', commit: 'abcdef1234', minDesktop: '0.1.0' }),
  )
  vi.stubGlobal('fetch', fetch)
  const s = state()
  s.instance.agents = true
  await ui.render(
    <Shell s={s} go={go} view="files" logout={logout}>
      <p />
    </Shell>,
  )
  await ui.click(ui.$('[aria-label=Help]'))
  await ui.flush()
  expect(fetch).toHaveBeenCalledWith('/api/v1/version', expect.anything())
  const entries = () => ui.$$('.popover .menu > :is(button, a)')
  expect(entries().map((e) => e.textContent!.replace('?', '').trim())).toEqual([
    'Keyboard shortcuts',
    'Documentation',
    'Connect AI agents',
    'Clone with Git',
    'What’s new',
    'About DevDrive',
    'Report an issue',
  ])
  const links = ui.$$<HTMLAnchorElement>('.popover a')
  expect(links.map((a) => a.target)).toEqual(['_blank', '_blank', '_blank'])
  expect(links[0].href).toBe('https://github.com/owenqwenstarsky/devdrive#readme')
  expect(links[1].href).toBe('https://github.com/owenqwenstarsky/devdrive/releases')
  const issue = new URL(links[2].href)
  expect(issue.origin + issue.pathname).toBe('https://github.com/owenqwenstarsky/devdrive/issues/new')
  expect(issue.searchParams.get('body')).toContain('- Server: 0.3.12')
  expect(issue.searchParams.get('body')).not.toContain('Desktop app')
  await ui.click(ui.byText('Connect AI agents', '.popover button'))
  expect(go).toHaveBeenLastCalledWith('/settings/agents')
  expect(ui.$('.popover')).toBeNull()
  await ui.click(ui.$('[aria-label=Help]'))
  await ui.click(ui.byText('Clone with Git', '.popover button'))
  expect(go).toHaveBeenLastCalledWith('/settings/security')

  await ui.click(ui.$('[aria-label=Help]'))
  await ui.click(ui.byText('Keyboard shortcuts', '.popover button'))
  expect(ui.$('.popover')).toBeNull()
  expect(dialog()!.getAttribute('aria-label')).toBe('Keyboard shortcuts')
  const rows = ui.$$('.shortcuts dt').map((d) => d.textContent)
  expect(rows).toContain('Search files and jump to a page')
  expect(rows).toContain('All editor shortcuts')
  // Back and forward belong to the browser on the web.
  expect(rows).not.toContain('Back')
  await ui.click(ui.$('dialog [aria-label=Close]'))

  await ui.click(ui.$('[aria-label=Help]'))
  await ui.click(ui.byText('About DevDrive', '.popover button'))
  expect(dialog()!.getAttribute('aria-label')).toBe('About DevDrive')
  expect(ui.$('.about .details')!.textContent).toContain('0.3.12 · abcdef1')
  expect(ui.$('.about .details')!.textContent).not.toContain('Desktop app')
  // Only administrators can check a server for updates.
  expect(ui.byText('Check for updates')).toBeUndefined()
})

it('shows the desktop app’s version in About and says when it no longer fits the server', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ version: '0.4.2', commit: 'abc', minDesktop: '0.4.0' })),
  )
  window.desktop = {
    connect: vi.fn(),
    instance: async () => '',
    logout: vi.fn(),
    sync: vi.fn(),
    update: vi.fn(async () => ({ current: '0.3.9', state: 'idle' as const })),
    onUpdate: vi.fn(),
  }
  await open([], { admin: true })
  await ui.click(ui.$('[aria-label=Help]'))
  await ui.flush()
  const links = ui.$$<HTMLAnchorElement>('.popover a')
  const issue = new URL(links[links.length - 1].href)
  expect(issue.searchParams.get('body')).toContain('- Desktop app: 0.3.9')
  await ui.click(ui.byText('About DevDrive', '.popover button'))
  expect(ui.$('.about .details')!.textContent).toContain('Desktop app0.3.9')
  expect(ui.$('.about [role=status]')!.textContent).toContain('needs a newer desktop app')
  await ui.click(ui.byText('Check for updates'))
  expect(go).toHaveBeenLastCalledWith('/settings/app')
})

it('opens the shortcut sheet with ? unless someone is typing', async () => {
  await open()
  const input = document.createElement('input')
  ui.host.append(input)
  await press({ key: '?' }, input)
  expect(dialog()).toBeNull()
  await press({ key: '?' })
  expect(dialog()!.getAttribute('aria-label')).toBe('Keyboard shortcuts')
  // A click on the backdrop closes it; it has nothing to lose.
  const el = dialog()!
  el.getBoundingClientRect = () => ({ left: 10, right: 20, top: 10, bottom: 20 }) as DOMRect
  await act(async () => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 2, clientY: 2 }))
  })
  expect(dialog()).toBeNull()
})
