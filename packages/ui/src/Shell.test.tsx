// @vitest-environment jsdom
// The app frame: header and workspace navigation, the ⌘K palette, recent updates, the account menu,
// and the Dialog and Confirm building blocks.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { item, mount, polyfillDialog, state } from '../../features/src/dom.test-utils'
import type { Item, State } from '../../contracts/src/client'
import { Confirm, Dialog, Shell } from './Shell'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
const go = vi.fn()
const tree = vi.fn()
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
  options: { admin?: boolean; focused?: boolean; banner?: string } = {},
) {
  const s = state(items, options.admin)
  s.instance.banner = options.banner ?? ''
  s.instance.name = 'Team Drive'
  await ui.render(
    <Shell s={s} go={go} view="recent" tree={tree} logout={logout} focused={options.focused}>
      <p id="content">Content</p>
    </Shell>,
  )
}
const press = (init: KeyboardEventInit, target: EventTarget = window) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })
const dialog = () => ui.$('dialog')

it('shows the header and workspace navigation', async () => {
  await open([], { banner: 'data:image/png;base64,AA' })
  expect(ui.$('.brand')!.textContent).toBe('Team Drive')
  expect(ui.$<HTMLElement>('.app-header')!.style.backgroundImage).toBe('url("data:image/png;base64,AA")')
  expect(ui.$('.avatar')!.textContent).toBe('ME')
  const nav = ui.$$('.workspace-nav button')
  expect(nav.map((b) => b.textContent)).toEqual([
    '',
    'All files',
    'Repositories',
    'Recent',
    'Starred',
    'Shared',
    'Trash',
  ])
  expect(nav[3].getAttribute('aria-current')).toBe('page')
  expect(nav[1].getAttribute('aria-current')).toBeNull()
  await ui.click(nav[5])
  expect(go).toHaveBeenLastCalledWith('/shared')
  await ui.click(ui.$('[aria-label=Folders]'))
  expect(tree).toHaveBeenCalled()
  await ui.click(ui.$('.home'))
  expect(go).toHaveBeenLastCalledWith('/files')
  expect(ui.$('#content')).not.toBeNull()
})

it('offers Sites after Repositories only when the server has them turned on', async () => {
  const names = () => ui.$$('.workspace-nav button').map((b) => b.textContent)
  const render = (sites: State['sites'], view = 'recent') =>
    ui.render(
      <Shell s={{ ...state(), sites }} go={go} view={view} tree={tree} logout={logout}>
        <p />
      </Shell>,
    )
  await render(undefined)
  expect(names()).not.toContain('Sites')
  await render({ url: 'https://sites.example.ts.net', enabled: false })
  expect(names()).not.toContain('Sites')
  await render({ url: 'https://sites.example.ts.net', enabled: true }, 'sites')
  expect(names()).toEqual([
    '',
    'All files',
    'Repositories',
    'Sites',
    'Recent',
    'Starred',
    'Shared',
    'Trash',
  ])
  const sites = ui.$$('.workspace-nav button')[3]
  expect(sites.getAttribute('aria-current')).toBe('page')
  await ui.click(sites)
  expect(go).toHaveBeenLastCalledWith('/sites')
  // The ⌘K palette offers it too.
  await ui.click(ui.$('[aria-label=Search]'))
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Find files or pages"]'), 'sites')
  await ui.click(ui.$('dialog .menu button'))
  expect(go).toHaveBeenLastCalledWith('/sites')
})

it('hides navigation while focused on an editor', async () => {
  await open([], { focused: true })
  expect(ui.$('header')).toBeNull()
  expect(ui.$('nav')).toBeNull()
  expect(ui.$('#content')!.textContent).toBe('Content')
  expect(ui.$<HTMLElement>('.app-header')).toBeNull()
})

it('opens search with ⌘K or Ctrl+K unless something else handled the key', async () => {
  await open()
  expect(ui.$<HTMLElement>('.app-header')!.getAttribute('style')).toBeNull()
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
  expect(ui.$('dialog [aria-label=Activity]')!.textContent).toContain('You’re all caught up.')
  // Nothing has been updated, so the recent list is left out.
  expect(ui.$('dialog [aria-label="Recently updated"]')).toBeNull()
  await ui.click(ui.$('dialog [aria-label=Close]'))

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
  const rows = ui.$$('dialog [aria-label="Recently updated"] button')
  expect(rows).toHaveLength(10)
  expect(rows[0].querySelector('span')!.textContent).toBe('Item 11')
  expect(rows[0].querySelector('small')!.textContent).toBe(
    new Date('2026-01-12T12:00:00Z').toLocaleDateString(undefined, { dateStyle: 'medium' }),
  )
  // Arrow keys only move within search.
  await press({ key: 'ArrowDown' }, rows[0])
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
