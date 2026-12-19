// @vitest-environment jsdom
// Settings pages beyond Settings.test.tsx: navigation, instance branding, storage defaults, Git and
// backup help, empty logs, SSH keys, sessions and desktops, desktop sync and desktop app updates.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Desktop, DesktopUpdate, Item } from '../../contracts/src/client'
import { fakeApi, item, mount, polyfillDialog, state, type Call } from './dom.test-utils'
import { Settings, describeAgent } from './Settings'

type Answers = Record<string, unknown>
let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Answers
const go = vi.fn()
const refresh = vi.fn(async () => {})
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
const admin = (over: Answers = {}) => ({
  users: [],
  events: [],
  jobs: [],
  storage: { _sum: { size: 1024 } },
  ...over,
})
const security = (over: Answers = {}) => ({ keys: [], sessions: [], devices: [], ...over })

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  // The storage page also lists mounted folders.
  answers = { admin: admin(), security: security(), list: { roots: [], mounts: [], filesystems: [] } }
  api = fakeApi((call: Call) => {
    const out = answers[call.body?.op]
    return typeof out === 'function' ? out(call) : (out ?? { ok: true })
  })
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  delete window.desktop
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function open(
  parts: string[],
  options: { admin?: boolean; banner?: string; items?: Item[] } = {},
) {
  const s = state(options.items ?? [], options.admin ?? true)
  s.instance = { name: 'DevDrive', banner: options.banner ?? '', quota: 0, retention: 30 }
  await ui.render(
    <Settings
      key={Math.random()}
      s={s}
      go={go}
      parts={parts}
      refresh={refresh}
      run={run}
      share={vi.fn()}
    />,
  )
}
const confirm = () => ui.click(ui.$('dialog .primary.danger'))

it('navigates between settings and administration pages', async () => {
  await open(['settings', 'security'])
  expect(ui.$$('aside button').map((b) => b.textContent)).toEqual([
    'Security & devices',
    'Administration',
  ])
  expect(ui.$('aside button')!.getAttribute('aria-current')).toBe('page')
  await ui.click(ui.byText('Administration'))
  expect(go).toHaveBeenLastCalledWith('/admin/instance')

  await open(['admin', 'logs'])
  expect(ui.$$('aside button').map((b) => b.textContent)).toEqual([
    'Instance',
    'Users',
    'Storage',
    'Git',
    'Sites',
    'Videos',
    'Backups',
    'Logs',
    'Your settings',
  ])
  await ui.click(ui.byText('Users'))
  expect(go).toHaveBeenLastCalledWith('/admin/users')
  await ui.click(ui.byText('Your settings'))
  expect(go).toHaveBeenLastCalledWith('/settings/security')

  // Others see no administration link, and are sent back from admin pages.
  await open(['settings', 'security'], { admin: false })
  expect(ui.byText('Administration')).toBeUndefined()
  await open(['admin', 'instance'], { admin: false })
  expect(ui.$('h1')!.textContent).toBe('Administration')
  expect(ui.$('.lede')).toBeNull()
  await ui.click(ui.byText('Go to your settings'))
  expect(go).toHaveBeenLastCalledWith('/settings/security')
})

it('shows a loading state until the page data arrives', async () => {
  let answer!: (v: unknown) => void
  answers.security = () => new Promise((r) => (answer = r))
  await open(['settings', 'security'])
  expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
  await act(async () => answer(security()))
  expect(ui.$('[role=status]')).toBeNull()
})

it('renames the instance and falls back to the old name when blank', async () => {
  let release!: () => void
  answers.config = () => new Promise<void>((r) => (release = r)).then(() => ({}))
  await open(['admin', 'instance'])
  expect(ui.$('dd')!.textContent).toBe(location.origin)
  expect(ui.$('.stack small.muted')!.textContent).toBe('Using the default artwork.')
  const name = ui.$<HTMLInputElement>('input[name=name]')!
  await ui.type(name, '  Team Drive ')
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  const save = ui.byText('Saving…')!
  expect(save.disabled).toBe(true)
  await act(async () => release())
  expect(api.posts().at(-1)).toEqual({
    op: 'config',
    name: 'Team Drive',
    banner: '',
    quota: 0,
    retention: 30,
  })
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(ui.$('.badge.ok')!.textContent).toBe(' Saved')
  expect(ui.byText('Save changes')!.disabled).toBe(false)
  // Editing again hides the Saved badge.
  await ui.type(name, 'Team Drive 2')
  expect(ui.$('.badge.ok')).toBeNull()

  answers.config = {}
  await ui.type(name, '   ')
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(api.posts().at(-1)).toMatchObject({ op: 'config', name: 'DevDrive' })
})

it('does not mark a failed save as saved', async () => {
  answers.config = Response.json({ error: 'Invalid name' }, { status: 400 })
  await open(['admin', 'instance'])
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(failures).toEqual(['Invalid name'])
  expect(ui.$('.badge.ok')).toBeNull()
  expect(ui.byText('Save changes')!.disabled).toBe(false)
})

it('previews, checks and removes a header banner', async () => {
  let fail = false
  vi.stubGlobal(
    'FileReader',
    class {
      result = ''
      onload = () => {}
      onerror = () => {}
      readAsDataURL(file: File) {
        queueMicrotask(() => {
          if (fail) return this.onerror()
          this.result = 'data:' + file.type + ';base64,AAAA'
          this.onload()
        })
      }
    },
  )
  await open(['admin', 'instance'])
  const input = ui.$<HTMLInputElement>('input[type=file]')!
  const pick = (file?: File) =>
    act(async () => {
      Object.defineProperty(input, 'files', { value: file ? [file] : [], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
  await pick()
  expect(run).toHaveBeenCalledTimes(1)
  await pick(new File(['x'], 'a.gif', { type: 'image/gif' }))
  expect(failures).toEqual(['Choose a PNG, JPEG or WebP image.'])
  await pick(new File([new Uint8Array(1_400_001)], 'big.png', { type: 'image/png' }))
  expect(failures.at(-1)).toBe('That image is 1.3 MB. Choose one under 1.3 MB.')
  fail = true
  await pick(new File(['x'], 'a.png', { type: 'image/png' }))
  expect(failures.at(-1)).toBe('Couldn’t read that image. Try another file.')
  fail = false
  await pick(new File(['x'], 'a.webp', { type: 'image/webp' }))
  expect(ui.$<HTMLImageElement>('img[alt="Banner preview"]')!.src).toBe('data:image/webp;base64,AAAA')
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(api.posts().at(-1)).toMatchObject({ op: 'config', banner: 'data:image/webp;base64,AAAA' })
  await ui.click(ui.byText('Use default artwork'))
  expect(ui.$('img')).toBeNull()
  expect(ui.$('.badge.ok')).toBeNull()
})

it('shows the saved banner', async () => {
  await open(['admin', 'instance'], { banner: 'data:image/png;base64,QQ==' })
  expect(ui.$<HTMLImageElement>('img[alt="Banner preview"]')!.getAttribute('src')).toBe(
    'data:image/png;base64,QQ==',
  )
})

it('saves the default quota and trash retention, keeping name and banner', async () => {
  answers.admin = admin({ storage: { _sum: { size: null } } })
  await open(['admin', 'storage'], { banner: 'data:x' })
  expect(ui.$('.stat strong')!.textContent).toBe('0 B')
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Default quota per account"]'), '5')
  await ui.type(ui.$<HTMLInputElement>('input[name=retention]'), '7')
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(api.posts().at(-1)).toEqual({
    op: 'config',
    name: 'DevDrive',
    banner: 'data:x',
    quota: 5 * 1024 ** 3,
    retention: 7,
  })
})

it('explains Git access and backups', async () => {
  await open(['admin', 'git'])
  expect(ui.$('.copy-field code')!.textContent).toBe(location.origin + '/git/owner/project.git')
  await open(['admin', 'backups'])
  expect(ui.$('.steps')!.textContent).toContain('scripts/backup')
})

it('says when there is no activity and lists jobs without details', async () => {
  await open(['admin', 'logs'])
  expect(ui.$('.empty h2')!.textContent).toBe('No activity yet')
  expect(ui.$('.rows')).toBeNull()
  answers.admin = admin({ jobs: [{ type: 'index' }, { type: 'preview', attempts: 2 }] })
  await open(['admin', 'logs'])
  const jobs = ui.$$('.rows > div')
  expect(jobs[0].querySelector('small')).toBeNull()
  expect(jobs[1].querySelector('small')!.textContent).toBe('2 attempts')
})

it('adds an SSH key that can push', async () => {
  await open(['settings', 'security'])
  expect(ui.$$('.empty h2').map((h) => h.textContent)).toEqual([
    'No Git credentials yet',
    'No browser sessions',
    'No connected desktops',
  ])
  await ui.click(ui.byText('SSH key'))
  expect(ui.byText('Add SSH key')).toBeDefined()
  await ui.type(ui.$<HTMLInputElement>('input[name=name]'), 'Laptop')
  await ui.type(ui.$<HTMLInputElement>('input[name=ssh]'), '  ssh-ed25519 AAAA me  ')
  await ui.click(ui.$('input[name=edit]'))
  answers.security = security({ keys: [{ id: 'k', label: 'Laptop', kind: 'ssh', write: false }] })
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(api.posts()).toContainEqual({
    op: 'ssh',
    name: 'Laptop',
    value: 'ssh-ed25519 AAAA me',
    edit: true,
  })
  expect(ui.$('.callout')).toBeNull()
  expect(ui.$('.notice')!.textContent).toContain('SSH key added')
  expect(ui.$('.rows small')!.textContent).toBe('SSH key · Read only')
})

it('revokes other sessions and desktops, or cancels', async () => {
  const ua = navigator.userAgent
  answers.security = security({
    keys: [{ id: 'k', label: 'Old' }],
    sessions: [
      { id: 's1', userAgent: ua, expiresAt: '2027-01-01T00:00:00Z' },
      { id: 's2', userAgent: ua },
      { id: 's3', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36' },
    ],
    devices: [{ id: 'd1', createdAt: '2026-01-01T00:00:00Z' }],
  })
  await open(['settings', 'security'])
  // Two sessions share this browser's user agent, so neither is marked as this browser.
  expect(ui.$('.badge.ok')).toBeNull()
  expect(ui.$$('.rows')[0].querySelector('small')!.textContent).toBe('HTTPS token')
  const sessions = ui.$$('.rows')[1].querySelectorAll('small')
  expect(sessions[1].textContent).toBe('Browser session')
  expect(sessions[2].title).toContain('Windows')

  const revokes = ui.$$<HTMLButtonElement>('.rows button')
  expect(revokes.map((b) => b.textContent)).toEqual(['Revoke', 'Revoke', 'Revoke', 'Revoke', 'Revoke'])
  await ui.click(revokes[3])
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Sign out this session?')
  expect(ui.$('dialog p')!.textContent).toBe('Chrome on Windows will need to sign in again.')
  await ui.click(ui.byText('Cancel', 'dialog button'))
  expect(ui.$('dialog')).toBeNull()
  expect(api.posts().map((p) => p.op)).toEqual(['security'])

  await ui.click(revokes[4])
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Disconnect all desktops?')
  await confirm()
  expect(api.posts()).toContainEqual({ op: 'revoke', id: 'd1' })
  expect(refresh).not.toHaveBeenCalled()
  expect(ui.$('.notice')!.textContent).toContain('Access revoked')
  await ui.click(ui.$('.notice [aria-label=Dismiss]'))
  expect(ui.$('.notice')).toBeNull()
})

it('controls desktop sync: pause, resume and choose folders', async () => {
  let current = {
    folders: ['f1'],
    root: '/Users/me/DevDrive',
    status: 'Up to date',
    paused: false,
    activity: ['Downloaded a.txt'],
  }
  const sync = vi.fn(async (folders?: string[], paused?: boolean) => {
    current = { ...current, ...(folders && { folders }), ...(paused !== undefined && { paused }) }
    return current
  })
  window.desktop = {
    sync,
    connect: vi.fn(),
    instance: async () => 'https://drive.test',
    logout: vi.fn(),
    servers: async () => ({ active: 'https://drive.test', servers: [] }),
  } as Desktop
  const items = [
    item({ id: 'f1', name: 'Work', kind: 'folder' }),
    item({ id: 'f2', name: 'Photos', kind: 'folder' }),
    item({ id: 'f3', name: 'Inner', kind: 'folder', parent: 'f1' }),
    item({ id: 'f4', name: 'Gone', kind: 'folder', trashed: '2026-01-01' }),
    item({ id: 'x', name: 'loose.txt' }),
  ]
  await open(['settings', 'sync'], { admin: false, items })
  expect(sync).toHaveBeenCalledWith()
  expect(api.calls).toEqual([])
  expect(ui.$$('aside button').map((b) => b.textContent)).toEqual(['Security & devices', 'Sync'])
  expect(ui.$('h3')!.textContent).toBe('Sync is on')
  expect(ui.$('.card p')!.textContent).toBe('Up to date')
  expect(ui.$('dd.mono')!.textContent).toBe('/Users/me/DevDrive')
  // Only the server the window shows syncs.
  expect(ui.$('.kv')!.textContent).toContain('Serverdrive.test')
  expect(ui.$('main')!.textContent).toContain('Only the server you’re viewing syncs.')
  expect(ui.$('.rows')!.textContent).toBe('Downloaded a.txt')
  const boxes = ui.$$<HTMLInputElement>('.checklist input')
  expect(boxes.map((b) => [b.value, b.checked])).toEqual([
    ['f1', true],
    ['f2', false],
  ])
  await ui.click(ui.byText('Pause'))
  expect(sync).toHaveBeenLastCalledWith(undefined, true)
  expect(ui.$('h3')!.textContent).toBe('Sync is paused')
  await ui.click(ui.byText('Resume'))
  expect(sync).toHaveBeenLastCalledWith(undefined, false)

  await ui.click(boxes[1])
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(sync).toHaveBeenLastCalledWith(['f1', 'f2'])
  expect(ui.$('.notice')!.textContent).toContain('Syncing 2 folders')
  await ui.click(boxes[0])
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(ui.$('.notice')!.textContent).toContain('Syncing 1 folder')
  await ui.click(boxes[1])
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(sync).toHaveBeenLastCalledWith([])
  expect(ui.$('.notice')!.textContent).toContain('No folders selected. Nothing will sync.')
})

it('explains sync with no folders and no transfers yet', async () => {
  window.desktop = {
    sync: vi.fn(async () => ({ folders: [], root: '/r', status: 'Paused', paused: true, activity: [] })),
    connect: vi.fn(),
    instance: async () => '',
    logout: vi.fn(),
  }
  await open(['settings', 'sync'], { admin: false })
  expect(ui.$('h3')!.textContent).toBe('Sync is paused')
  expect(ui.$('form.card')!.textContent).toContain('You don’t have any top-level folders yet.')
  expect(ui.$('main')!.textContent).toContain('No transfers yet.')
  // Desktop builds without several servers don't mention them.
  expect(ui.$('main')!.textContent).not.toContain('Only the server you’re viewing syncs.')
})

describe('desktop app updates', () => {
  let listener: ((u: DesktopUpdate) => void) | undefined
  const base: DesktopUpdate = { current: '0.2.5', state: 'idle' }
  const notes = 'https://github.com/o/r/releases/tag/v0.2.9'
  const update = vi.fn<NonNullable<Desktop['update']>>()
  const push = (u: Partial<DesktopUpdate>) => act(async () => listener!({ ...base, ...u }))
  beforeEach(() => {
    listener = undefined
    update.mockImplementation(async () => base)
    window.desktop = {
      sync: vi.fn(),
      connect: vi.fn(),
      instance: async () => 'https://drive.test',
      logout: vi.fn(),
      update,
      onUpdate: (fn) => {
        listener = fn
        return () => void (listener = undefined)
      },
    }
  })

  it('is a desktop page, left out by desktop builds that can’t report updates', async () => {
    await open(['settings', 'app'], { admin: false })
    expect(ui.$$('aside button').map((b) => b.textContent)).toEqual([
      'Security & devices',
      'Sync',
      'Desktop app',
    ])
    expect(ui.$('h1')!.textContent).toBe('Desktop app')
    window.desktop = { ...window.desktop!, update: undefined, onUpdate: undefined }
    await open(['settings', 'app'], { admin: false })
    expect(ui.$$('aside button').map((b) => b.textContent)).toEqual(['Security & devices', 'Sync'])
  })

  it('checks on request and walks through download and restart on the page', async () => {
    await open(['settings', 'app'], { admin: false })
    expect(update).toHaveBeenCalledWith()
    expect(ui.$('h3')!.textContent).toBe('DevDrive 0.2.5')
    expect(ui.$('.badge')).toBeNull()

    await ui.click(ui.byText('Check for Updates'))
    expect(update).toHaveBeenLastCalledWith('check')
    await push({ state: 'checking' })
    expect(ui.byText('Checking…')!.disabled).toBe(true)
    await push({ state: 'available', latest: '0.2.9', notes, checked: '2026-12-17T10:00:00Z' })
    expect(ui.$('.card-head p')!.textContent).toMatch(/^Last checked /)
    expect(ui.$('.callout')!.textContent).toContain('DevDrive 0.2.9 is available.')
    expect(ui.$<HTMLAnchorElement>('.callout a')!.href).toBe(notes)
    expect(ui.$('.callout a')!.textContent).toContain('What’s new in 0.2.9')
    // Checking again stays possible, for example when another release came out since.
    await ui.click(ui.byText('Check for Updates'))
    expect(update).toHaveBeenLastCalledWith('check')

    await ui.click(ui.byText('Update', '.callout button'))
    expect(update).toHaveBeenLastCalledWith('install')
    await push({ state: 'downloading', latest: '0.2.9', progress: 0.42 })
    expect(ui.$('.callout strong')!.textContent).toBe('Downloading DevDrive 0.2.9… 42%')
    expect(ui.$<HTMLProgressElement>('progress')!.value).toBeCloseTo(0.42)
    expect(ui.byText('Check for Updates')!.disabled).toBe(true)
    expect(ui.byText('Check for Updates')!.title).toBe('Wait for the download to finish')

    await push({ state: 'ready', latest: '0.2.9', notes })
    expect(ui.$('.callout.ok')!.textContent).toContain('DevDrive 0.2.9 is ready to install.')
    expect(ui.byText('Check for Updates')!.disabled).toBe(true)
    expect(ui.byText('Check for Updates')!.title).toBe('Restart to install the downloaded update first')
    await ui.click(ui.byText('Restart to Update'))
    expect(update).toHaveBeenLastCalledWith('restart')
  })

  it('says when the app is current, and explains problems', async () => {
    await open(['settings', 'app'], { admin: false })
    await push({ checked: '2026-12-17T10:00:00Z' })
    expect(ui.$('.badge.ok')!.textContent).toContain('Up to date')
    await push({ checked: '2026-12-17T10:00:00Z', problem: 'Couldn’t check for updates. offline' })
    expect(ui.$('.badge')).toBeNull()
    expect(ui.$('[role=alert]')!.textContent).toBe('Couldn’t check for updates. offline')
    expect(ui.byText('Check for Updates')!.disabled).toBe(false)
  })

  it('stops listening when the page closes', async () => {
    await open(['settings', 'app'], { admin: false })
    expect(listener).toBeDefined()
    await ui.unmount()
    expect(listener).toBeUndefined()
    ui = mount()
  })
})

it('names browsers and systems', () => {
  expect(describeAgent('Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/120 Safari/537 Edg/120')).toBe(
    'Edge on Windows',
  )
  expect(describeAgent('Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0')).toBe(
    'Firefox on Linux',
  )
  expect(describeAgent('Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537')).toBe(
    'Chrome on Android',
  )
  expect(describeAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17 Mobile Safari/604')).toBe(
    'Safari on iOS',
  )
  expect(describeAgent('curl/8.0')).toBe('Browser')
})
