// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Item, MountSummary, State, TransferInfo } from '../../../contracts/src/client'
import { Shell } from '../../../ui/src/Shell'
import { day } from '../../../ui/src/Parts'
import { Drive } from '../drive/Drive'
import { collisions, crossing, destinations, filter, isRepository, link, targets } from '../drive/model'
import { describe as transferText } from '../drive/Transfers'
import { MountDialog } from './MountDialog'
import { MountSettings } from './MountSettings'
import { MountSync, describeSize } from './MountSync'

const uploads = vi.hoisted(() => [] as unknown[][])
vi.mock('../../../contracts/src/client', async (actual) => ({
  ...(await actual<object>()),
  upload: async (...args: unknown[]) => {
    uploads.push(args)
  },
}))

const base: Item = {
  id: 'root',
  name: 'Media',
  owner: 'mount:m',
  parent: null,
  head: 0,
  kind: 'folder',
  size: 0,
  level: 1,
  updated: '2026-01-01',
  trashed: null,
  tags: [],
  star: false,
  mount: 'm',
}
const file = (over: Partial<Item>): Item => ({
  ...base,
  id: 'f',
  name: 'clip.mp4',
  kind: 'file',
  parent: 'root',
  head: 1,
  size: 10,
  ...over,
})
const summary = (over: Partial<MountSummary> = {}): MountSummary => ({
  id: 'm',
  item: 'root',
  name: 'Media',
  writable: false,
  available: true,
  seen: '2026-01-01T00:00:00Z',
  level: 1,
  error: null,
  sync: true,
  ...over,
})
const state = (items: Item[], mounts: MountSummary[], admin = false): State => ({
  instance: { name: 'DevDrive', banner: '', quota: 0, retention: 30 },
  me: { id: 'me', handle: 'me', email: 'me@example.com', admin },
  items,
  mounts,
  cursor: 0,
  next: null,
  usage: { max: 0, used: 0 },
})
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const go = vi.fn()
const find = (sel: string) => host.querySelector<HTMLElement>(sel)
const text = () => host.textContent || ''
const click = (el: HTMLElement | null) => act(async () => el!.click())
const button = (label: string) =>
  [...host.querySelectorAll<HTMLElement>('button')].find((b) =>
    b.textContent?.trim().startsWith(label),
  ) ?? null
/** Sets a controlled field's value the way typing or choosing would. */
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const choose = (el: HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
async function render(s: State, parts: string[], tree = false) {
  await act(async () =>
    root.render(
      <Shell s={s} go={go} view={parts[0]} tree={vi.fn()} logout={vi.fn()}>
        <Drive
          s={s}
          go={go}
          parts={parts}
          tree={tree}
          refresh={async () => {}}
          run={async (fn) => void (await fn())}
          share={vi.fn()}
        />
      </Shell>,
    ),
  )
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  uploads.length = 0
})
afterEach(async () => {
  await act(() => root.unmount())
  host.remove()
  go.mockClear()
  vi.unstubAllGlobals()
})

describe('model', () => {
  const a = file({ id: 'a', name: 'A.txt' }),
    sub = { ...base, id: 'sub', name: 'Sub', parent: 'root' },
    mine = { ...base, id: 'mine', owner: 'me', mount: null }
  it('keeps mounted items out of Shared and My Drive root', () => {
    expect(filter([base, mine], 'shared', undefined, 'me', '', '', 'Name')).toEqual([])
    expect(filter([base, mine], 'files', undefined, 'me', '', '', 'Name')).toEqual([mine])
    expect(filter([base, a], 'mounts', undefined, 'me', '', '', 'Name')).toEqual([base])
  })
  it('offers writable destinations across storage, never inside what is moving', () => {
    const rw = summary({ writable: true, level: 2 }),
      ro = summary({ id: 'r', item: 'r0', name: 'Archive', writable: true, level: 1 })
    const drive: Item = { ...base, id: 'd', name: 'Docs', owner: 'me', mount: null, level: 3 }
    const inner: Item = { ...drive, id: 'd2', name: 'Inner', parent: 'd' }
    const other: Item = { ...base, id: 'r0', name: 'Archive', mount: 'r' }
    const items = [base, drive, inner, other]
    // Copying a My Drive folder: My Drive itself is not offered, writable mounts are.
    expect(targets(items, [rw, ro], 'me', [drive], true).map((t) => t.label)).toEqual(['Media'])
    // Moving it: My Drive stays a destination, but not the folder or anything inside it.
    const moving = targets(items, [rw, ro], 'me', [drive], false)
    expect(moving.map((t) => t.id)).toEqual([null, 'root'])
    expect(crossing([drive], moving[0])).toBe(false)
    expect(crossing([drive], moving[1])).toBe(true)
    // A read-only or unavailable mount is never a destination.
    expect(targets(items, [{ ...rw, available: false }], 'me', [drive], true)).toEqual([])
  })
  it('describes transfers in plain language', () => {
    const t: TransferInfo = {
      id: 't',
      kind: 'copy',
      state: 'copying',
      files: 3,
      folders: 1,
      bytes: 2048,
      doneFiles: 1,
      doneBytes: 1024,
      skipped: 0,
      error: null,
      created: '2026-01-01',
      updated: '2026-01-01',
      destination: null,
    }
    expect(transferText(t)).toMatch(/^Copying 1 of 3 files/)
    expect(transferText({ ...t, kind: 'move', state: 'failed', error: 'Not enough free space' })).toBe(
      'Couldn’t move: Not enough free space',
    )
    expect(transferText({ ...t, state: 'done', skipped: 2 })).toBe('Copied 3 files · 2 skipped')
  })
  it('lists Git repositories in mounted folders with the Repositories', () => {
    const work: Item = { ...base, id: 'w', name: 'app', parent: 'root', repo: 'work' }
    const bare: Item = { ...base, id: 'b', name: 'lib.git', parent: 'root', repo: 'bare' }
    const repo: Item = { ...base, id: 'r', name: 'mine', kind: 'repo', mount: null, owner: 'me' }
    expect(isRepository(work) && isRepository(bare) && isRepository(repo)).toBe(true)
    expect(isRepository(base) || isRepository(a)).toBe(false)
    expect(filter([base, a, work, bare, repo], 'repositories', undefined, 'me', '', '', 'Name')).toEqual(
      [work, bare, repo],
    )
    // A work tree is still a folder of files; a bare repository has none, so it opens as a repository.
    expect(link(work)).toBe('/files/w')
    expect(link(bare)).toBe('/repositories/b')
  })
  it('finds collisions case-insensitively and same-mount destinations', () => {
    expect(collisions([a], 'root', ['a.txt', 'b.txt'])).toEqual(['a.txt'])
    expect(destinations([base, sub, a, mine], [a]).map((x) => x.id)).toEqual(['root', 'sub'])
    expect(destinations([base, sub], [sub]).map((x) => x.id)).toEqual(['root'])
    expect(destinations([base, mine], [mine])).toEqual([])
  })
})

describe('mounted folders in Drive', () => {
  it('hides navigation when there is nothing to open', async () => {
    await render(state([], []), ['files'])
    expect(button('Mounted folders')).toBeNull()
    await render(state([base], [summary()]), ['files'])
    expect(button('Mounted folders')).toBeTruthy()
  })
  it('shows read-only folders without upload, creation or change actions', async () => {
    await render(state([base, file({})], [summary()]), ['files', 'root'])
    expect(text()).toContain('Read-only')
    expect(button('Upload')).toBeNull()
    expect(button('New')).toBeNull()
    await click(find('[aria-label="Actions for clip.mp4"]'))
    const menu = find('dialog .menu')!.textContent
    expect(menu).toContain('Download')
    // Share opens Notify and the member list; it never grants access to a mounted folder.
    expect(menu).toContain('Share')
    expect(menu).toContain('Copy to…')
    for (const hidden of ['Rename', 'Move', 'Move to trash', 'Duplicate'])
      expect(menu).not.toContain(hidden)
  })
  it('lets editors change files and copy them to other storage', async () => {
    const m = summary({ writable: true, level: 2 })
    await render(state([{ ...base, level: 2 }, file({ level: 2 })], [m]), ['files', 'root'])
    expect(button('Upload')).toBeTruthy()
    await click(find('[aria-label="Actions for clip.mp4"]'))
    const menu = find('dialog .menu')!.textContent
    for (const shown of ['Rename', 'Move', 'Move to trash', 'Duplicate', 'Copy to…', 'Share'])
      expect(menu).toContain(shown)
  })
  it('offers documents, spreadsheets and presentations, but not repositories, in writable mounts', async () => {
    const m = summary({ writable: true, level: 2 })
    await render(state([{ ...base, level: 2 }], [m]), ['files', 'root'])
    await click(button('New'))
    const kinds = [...host.querySelectorAll<HTMLInputElement>('dialog input[name=kind]')].map(
      (i) => i.value,
    )
    expect(kinds).toEqual(['folder', 'doc', 'sheet', 'slides'])
    expect(button('From template')).toBeTruthy()
  })
  it('marks Git repositories and opens work trees as repositories', async () => {
    const work: Item = { ...base, id: 'w', name: 'app', parent: 'root', repo: 'work' }
    const bare: Item = { ...base, id: 'b', name: 'lib.git', parent: 'root', repo: 'bare' }
    const plain: Item = { ...base, id: 'p', name: 'Photos', parent: 'root' }
    await render(state([base, work, bare, plain], [summary()]), ['files', 'root'])
    const label = (name: string) => find('[aria-label="' + name + '"] small span')!.textContent
    expect(label('app')).toBe('Git repository')
    expect(label('lib.git')).toBe('Git repository')
    expect(label('Photos')).toBe('Folder')
    await click(find('[aria-label="Actions for app"]'))
    await click(button('Open repository'))
    expect(go).toHaveBeenLastCalledWith('/repositories/w')
    await click(find('[aria-label="Actions for Photos"]'))
    expect(button('Open repository')).toBeNull()
  })
  it('reports an outage instead of an empty folder', async () => {
    await render(state([base], [summary({ available: false })]), ['files', 'root'])
    expect(text()).toContain('This folder is unavailable')
    expect(text()).toContain('Last connected')
    expect(button('Try again')).toBeTruthy()
    expect(text()).not.toContain('Nothing here yet')
  })
  it('offers permanent deletion only to administrators', async () => {
    const trashed = file({ trashed: '2026-01-02', level: 2 })
    await render(state([base, trashed], [summary({ writable: true, level: 2 })]), ['trash'])
    await click(find('[aria-label="Actions for clip.mp4"]'))
    expect(find('dialog .menu')!.textContent).not.toContain('Delete forever')
    await act(() => root.unmount())
    root = createRoot(host)
    await render(
      state([base, { ...trashed, level: 3 }], [summary({ writable: true, level: 3 })], true),
      ['trash'],
    )
    await click(find('[aria-label="Actions for clip.mp4"]'))
    expect(find('dialog .menu')!.textContent).toContain('Delete forever')
    expect(find('dialog .menu')!.textContent).toContain('Restore to…')
  })
  it('asks about name conflicts and applies the choice to the upload', async () => {
    const m = summary({ writable: true, level: 2 })
    await render(state([{ ...base, level: 2 }, file({ level: 2 })], [m]), ['files', 'root'])
    const input = find('input[type=file]') as HTMLInputElement
    const files = [new File(['x'], 'clip.mp4'), new File(['y'], 'other.mp4')]
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    expect(text()).toContain('An item named “clip.mp4” already exists')
    expect((find('input[value=keep]') as HTMLInputElement).checked).toBe(true)
    await click(find('input[value=replace]'))
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    await act(async () => {})
    expect(uploads.map((u) => [(u[0] as File).name, u[5]])).toEqual([
      ['clip.mp4', 'replace'],
      ['other.mp4', ''],
    ])
  })
})

describe('registration wizard', () => {
  it('blocks overlapping directories, suggests a name and registers read-only by default', async () => {
    const calls: Record<string, unknown>[] = []
    const reply: Record<string, unknown> = {
      roots: [{ name: 'media', available: true, writable: true }],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        calls.push(body)
        if (body.op === 'directories')
          return Response.json({
            root: 'media',
            path: body.path,
            name: body.path ? body.path.split('/').at(-1) : 'media',
            writable: true,
            mount: body.path === 'taken' ? 'Existing' : null,
            blocked: null,
            directories: body.path
              ? []
              : [
                  { name: 'Movies', path: 'Movies', mount: null, blocked: null },
                  { name: 'taken', path: 'taken', mount: 'Existing', blocked: null },
                ],
          })
        return Response.json(reply[body.op] ?? { ok: true })
      }),
    )
    const done = vi.fn()
    await act(async () => root.render(<MountDialog close={vi.fn()} done={done} />))
    await act(async () => {})
    await click(button('taken'))
    expect(text()).toContain('Already part of “Existing”')
    expect((button('Next') as HTMLButtonElement).disabled).toBe(true)
    await click(button('media'))
    await click(button('Movies'))
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect((find('input[maxlength="80"]') as HTMLInputElement).value).toBe('Movies')
    expect(text()).toContain('All administrators have access automatically')
    // A capacity is required before going on.
    expect((button('Next') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect(text()).toContain('All administrators have access automatically')
    await type(find('input[inputmode=decimal]') as HTMLInputElement, '2')
    await choose(find('select[aria-label="Capacity unit"]') as HTMLSelectElement, String(1024 ** 4))
    expect((button('Next') as HTMLButtonElement).disabled).toBe(false)
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect(text()).toContain('DevDrive will never change files in this directory')
    expect(text()).toContain('Capacity2 TB')
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect(calls.at(-1)).toMatchObject({
      op: 'register',
      root: 'media',
      path: 'Movies',
      name: 'Movies',
      writable: false,
      sync: true,
      capacityBytes: 2 * 1024 ** 4,
      members: [],
    })
    expect(text()).toContain('Desktop sync')
    expect(done).toHaveBeenCalled()
  })
})

describe('version settings', () => {
  it('edits version limits for writable mounts', async () => {
    const calls: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init: RequestInit) => {
        calls.push(JSON.parse(String(init.body)))
        return Response.json({ ok: true })
      }),
    )
    const row = {
      id: 'm',
      name: 'Media',
      root: 'media',
      path: 'Media',
      item: 'root',
      writable: true,
      hidden: false,
      watch: true,
      retention: 30,
      disabled: false,
      available: true,
      error: null,
      seen: '2026-01-01T00:00:00Z',
      checked: '2026-01-01T00:00:00Z',
      scanned: null,
      trashBytes: 0,
      members: [],
      scan: null,
      capacity: null,
      indexed: 0,
      trashCount: 0,
      failed: 0,
      trashWarning: false,
      links: false,
      versions: true,
      versionCount: 30,
      versionDays: 30,
      versionShare: 10,
      versionBytes: 0,
      sync: true,
      capacityBytes: 500 * 1024 ** 3,
    }
    await act(async () => root.render(<MountDialog edit={row} close={vi.fn()} done={vi.fn()} />))
    expect((find('input[inputmode=decimal]') as HTMLInputElement).value).toBe('500')
    expect(text()).toContain('Version history')
    const count = find('input[max="1000"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(count, '5')
      count.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Turning versions off explains where replaced content goes instead.
    const toggle = [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find((i) =>
      i.parentElement?.textContent?.includes('Keep replaced content'),
    )!
    await click(toggle)
    expect(text()).toContain('Replaced content goes to trash instead')
    await click(toggle)
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect(calls[0]).toMatchObject({
      op: 'update',
      versions: true,
      versionCount: 5,
      versionDays: 30,
      versionShare: 10,
      capacityBytes: 500 * 1024 ** 3,
    })
  })
})

describe('trash', () => {
  it('lists mounted and My Drive entries together with locations and expiry dates', async () => {
    const gone = file({
        id: 'gone',
        name: 'old.mov',
        trashed: '2026-03-01T00:00:00Z',
        expires: '2026-03-31T12:00:00Z',
      }),
      mine = file({
        id: 'mine',
        name: 'notes.txt',
        owner: 'me',
        parent: null,
        mount: null,
        trashed: '2026-03-01T00:00:00Z',
      })
    await render(state([base, gone, mine], [summary()]), ['trash'])
    expect(text()).toContain('old.mov')
    expect(text()).toContain('notes.txt')
    expect(text()).toContain('Deletes ' + day('2026-03-31T12:00:00Z'))
    // My Drive trash follows the instance retention (30 days here).
    expect(text()).toContain('Deletes ' + day(Date.parse('2026-03-01T00:00:00Z') + 30 * 86400000))
    const location = find('select[aria-label="Location"]') as HTMLSelectElement
    expect([...location.options].map((o) => o.text)).toEqual(['All locations', 'My Drive', 'Media'])
    await act(async () => {
      location.value = 'm'
      location.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(text()).toContain('old.mov')
    expect(text()).not.toContain('notes.txt')
    await act(async () => {
      location.value = 'drive'
      location.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(text()).not.toContain('old.mov')
    expect(text()).toContain('notes.txt')
  })
})

describe('desktop sync settings', () => {
  it('turns desktop sync off for a mount', async () => {
    const calls: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init: RequestInit) => {
        calls.push(JSON.parse(String(init.body)))
        return Response.json({ ok: true })
      }),
    )
    const edit = {
      id: 'm',
      name: 'Media',
      root: 'media',
      path: 'Media',
      item: 'root',
      writable: false,
      hidden: false,
      watch: true,
      retention: 30,
      disabled: false,
      available: true,
      error: null,
      seen: '2026-01-01T00:00:00Z',
      checked: '2026-01-01T00:00:00Z',
      scanned: null,
      trashBytes: 0,
      members: [],
      scan: null,
      capacity: null,
      indexed: 0,
      trashCount: 0,
      failed: 0,
      trashWarning: false,
      links: false,
      versions: false,
      versionCount: 30,
      versionDays: 30,
      versionShare: 10,
      versionBytes: 0,
      sync: true,
      capacityBytes: 3 * 1024 ** 4,
    }
    await act(async () => root.render(<MountDialog edit={edit} close={vi.fn()} done={vi.fn()} />))
    const toggle = [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find((i) =>
      i.parentElement?.textContent?.includes('Allow desktop sync'),
    )!
    expect(toggle.checked).toBe(true)
    await click(toggle)
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect(calls[0]).toMatchObject({ op: 'update', sync: false })
  })
})

describe('capacity', () => {
  const row = {
    id: 'm',
    name: 'Models',
    root: 'models',
    path: '',
    item: 'root',
    writable: true,
    hidden: false,
    watch: true,
    retention: 30,
    disabled: false,
    available: true,
    error: null,
    seen: '2026-01-01T00:00:00Z',
    checked: '2026-01-01T00:00:00Z',
    scanned: null,
    trashBytes: 0,
    members: [],
    scan: null,
    capacity: null,
    capacityBytes: null,
    indexed: 0,
    trashCount: 0,
    failed: 0,
    trashWarning: false,
    links: false,
    versions: true,
    versionCount: 30,
    versionDays: 30,
    versionShare: 10,
    versionBytes: 0,
    sync: true,
  }
  it('a mount registered before capacities were required must get one before saving', async () => {
    const calls: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init: RequestInit) => {
        calls.push(JSON.parse(String(init.body)))
        return Response.json({ ok: true })
      }),
    )
    await act(async () => root.render(<MountDialog edit={row} close={vi.fn()} done={vi.fn()} />))
    expect((button('Save changes') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect(calls).toEqual([])
    await type(find('input[inputmode=decimal]') as HTMLInputElement, '1.5')
    await act(async () => (find('dialog form') as HTMLFormElement).requestSubmit())
    expect(calls[0]).toMatchObject({ op: 'update', id: 'm', capacityBytes: 1.5 * 1024 ** 3 })
  })
  it('Administration flags mounts without a capacity and shows usage against it', async () => {
    const list = {
      roots: ['models'],
      mounts: [
        row,
        {
          ...row,
          id: 'n',
          name: 'Archive',
          writable: false,
          capacityBytes: 4 * 1024 ** 4,
          capacity: { total: 4 * 1024 ** 4, used: 1024 ** 4, free: 3 * 1024 ** 4 },
        },
      ],
      filesystems: [{ total: 4 * 1024 ** 4, used: 1024 ** 4, free: 3 * 1024 ** 4, mounts: ['Archive'] }],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(list)),
    )
    await act(async () =>
      root.render(
        <MountSettings
          s={state([base], [], true)}
          go={vi.fn()}
          run={async (fn) => void (await fn())}
          refresh={async () => {}}
          adding={false}
        />,
      ),
    )
    await act(async () => {})
    expect(text()).toContain(
      'No capacity set. Edit this mount to set one; until then nobody can change files in it.',
    )
    // Only the mount without a capacity is flagged.
    expect(text().match(/No capacity set/g)).toHaveLength(1)
    expect(text()).toContain('1 TB used of 4 TB · 3 TB free')
  })
})

describe('choosing mounted folders to sync', () => {
  const sizes: Record<string, unknown> = {
    root: {
      id: 'root',
      size: 3072,
      files: 3,
      complete: true,
      folders: [
        { id: 'app', name: 'app', size: 1024, files: 2, repo: 'work' },
        { id: 'sub', name: 'Sub', size: 2048, files: 1, repo: null },
      ],
    },
    r0: { id: 'r0', size: 10, files: 1, complete: false, folders: [] },
    sub: { id: 'sub', size: 2048, files: 1, complete: true, folders: [] },
    f0: { id: 'f0', size: 0, files: 0, complete: true, folders: [] },
  }
  const mounts = [
    summary({ writable: true, level: 2 }),
    summary({ id: 'r', item: 'r0', name: 'Archive' }),
    summary({ id: 'b', item: 'b0', name: 'Broken', level: 2 }),
    summary({ id: 'o', item: 'o0', name: 'Offline disk', available: false }),
    summary({ id: 'f', item: 'f0', name: 'Private', sync: false }),
  ]
  let asked: string[]
  beforeEach(() => {
    asked = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        expect(body.op).toBe('sizes')
        asked.push(body.id)
        return sizes[body.id]
          ? Response.json(sizes[body.id])
          : Response.json({ error: 'No' }, { status: 500 })
      }),
    )
  })
  const row = (name: string) =>
    [...host.querySelectorAll<HTMLElement>('.checklist .row')].find((r) =>
      r.querySelector('label')?.textContent?.endsWith(name),
    )!
  const box = (name: string) => row(name).querySelector<HTMLInputElement>('input[type=checkbox]')!
  const chosen = () => new FormData(find('form') as HTMLFormElement).getAll('folder')
  async function show(selected: string[]) {
    await act(async () =>
      root.render(
        <form>
          <MountSync s={state([], mounts)} selected={selected} />
        </form>,
      ),
    )
    await act(async () => {})
  }

  it('shows each mount with its indexed size before anything is chosen', async () => {
    await show([])
    expect(asked.sort()).toEqual(['b0', 'f0', 'r0', 'root'])
    expect(row('Media').textContent).toContain(describeSize({ size: 3072, files: 3 }))
    expect(row('Archive').textContent).toContain('At least ' + describeSize({ size: 10, files: 1 }))
    expect(row('Archive').textContent).toContain('Download only')
    expect(row('Media').textContent).not.toContain('Download only')
    expect(row('Broken').textContent).toContain('Size unavailable')
    expect(row('Offline disk').textContent).toContain('Offline')
    expect(box('Offline disk').disabled).toBe(true)
    expect(row('Offline disk').querySelector<HTMLButtonElement>('button')!.disabled).toBe(true)
    expect(row('Private').textContent).toContain('Sync is turned off')
    expect(box('Private').disabled).toBe(true)
    expect(chosen()).toEqual([])
  })

  it('chooses a whole mount, which covers every folder inside it', async () => {
    await show([])
    await click(row('Media').querySelector('button'))
    expect(row('app').querySelector('svg')).toBeTruthy()
    expect(row('Sub').textContent).toContain(describeSize({ size: 2048, files: 1 }))
    await click(box('Sub'))
    expect(chosen()).toEqual(['sub'])
    await click(box('Media'))
    expect(box('Sub').checked && box('Sub').disabled && box('app').disabled).toBe(true)
    // Folders inside a chosen mount are not sent separately.
    expect(chosen()).toEqual(['root'])
    await click(row('Sub').querySelector('button'))
    expect(asked.filter((id) => id === 'sub')).toEqual(['sub'])
    expect(text()).toContain('No folders inside.')
    await click(row('Media').querySelector('button'))
    expect(row('Sub')).toBeUndefined()
  })

  it('keeps choices in mounts that are offline or turned off, and reports folders that fail to load', async () => {
    await show(['f0', 'o0'])
    expect(chosen().sort()).toEqual(['f0', 'o0'])
    expect(box('Private').checked).toBe(true)
    await click(row('Broken').querySelector('button'))
    expect(text()).toContain('Couldn’t load folders.')
    // Opening it again tries again.
    await click(row('Broken').querySelector('button'))
    await click(row('Broken').querySelector('button'))
    expect(asked.filter((id) => id === 'b0')).toHaveLength(3)
  })

  it('shows nothing without mounted folders, and counts files in plain language', async () => {
    await act(async () => root.render(<MountSync s={state([], [])} selected={[]} />))
    expect(host.innerHTML).toBe('')
    expect(describeSize({ size: 0, files: 1 })).toMatch(/ · 1 file$/)
    expect(describeSize({ size: 0, files: 2 }, false)).toMatch(/^At least .* · 2 files$/)
  })
})
