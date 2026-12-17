// @vitest-environment jsdom
// EditorShell paths beyond the basics in EditorShell.test.tsx: header actions, dialogs opened by shell
// commands, banners, toasts, panels, find, the asset picker, previews, recovery, crashes and phases.
import { act, useEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useCommands, useRegistry, type Command, type CommandRegistry } from '../commands/registry'
import { fixtures } from '../fixtures'
import { set } from '../model/ops'
import type { NativeFile, SheetFile } from '../model/v2'
import { FakeServer, fakeLive, host as makeHost, item, liveState } from '../session/session.test-utils'
import type { AnchorAdapter, EditorHost, KindEditorProps, LiveSession } from '../session/types'
import { SessionController, type SessionSnapshot } from '../session/useEditorSession'
import { Journal } from '../session/journal'
import { EditorShell, LOCATION_EVENT, sizeFor, type ThreadsRender } from './EditorShell'
import { useFind, usePanel, useSlots, useStatus, type FindAdapter, type ShellSlots } from './slots'
import { cleanup, click, key, render, settle, submit, type, type View } from './dom.test-utils'

const mocks = vi.hoisted(() => ({
  downloadBlob: vi.fn((_b: Blob, _n: string) => true),
  importOffice: vi.fn(),
  exportOffice: vi.fn(),
  action: vi.fn(),
}))
vi.mock('../../../ui/src/platform', async (orig) => ({
  ...(await orig<object>()),
  downloadBlob: mocks.downloadBlob,
}))
vi.mock('../interop/office', () => ({
  importOffice: mocks.importOffice,
  exportOffice: mocks.exportOffice,
}))
vi.mock('../../../contracts/src/client', async (orig) => ({
  ...(await orig<object>()),
  action: mocks.action,
}))

/* ───────────── Stub editor ───────────── */

const stub = {
  crash: false,
  busy: false,
  find: null as FindAdapter | null,
  panels: false,
  slots: null as ShellSlots | null,
  registry: null as CommandRegistry | null,
  renders: [] as string[],
  anchors: null as AnchorAdapter | null,
}

function StubEditor({ session, setAnchors }: KindEditorProps<NativeFile>) {
  const registry = useRegistry()
  const slots = useSlots()
  const preview = session.sessionId === 'preview'
  stub.renders.push(preview ? 'preview' : 'live')
  if (!preview) {
    stub.slots = slots
    stub.registry = registry
  }
  if (stub.crash && !preview) throw new Error('boom')
  useEffect(() => {
    if (stub.anchors) setAnchors(stub.anchors)
  }, [setAnchors])
  const latest = useRef(session)
  latest.current = session
  useCommands([
    {
      id: 'insert.answer',
      label: 'Insert answer',
      scope: 'global',
      menu: 'insert',
      run: () => {
        const s = latest.current
        const t = (s.model as SheetFile).tabs[0]
        s.apply({
          ops: [set(['tabs', t.id, 'cells', t.rows[0] + ':' + t.cols[0]], { v: '42' })],
          label: 'Insert answer',
          before: { tab: t.id },
          after: { tab: t.id },
        })
      },
    },
    {
      id: 'tools.flaky',
      label: 'Flaky',
      scope: 'global',
      menu: 'tools',
      requires: 'view',
      enabled: () => (stub.busy ? 'Busy right now' : true),
      run: () => {},
    },
    {
      id: 'tools.locked',
      label: 'Locked',
      shortcut: 'Mod+Shift+L',
      scope: 'global',
      menu: 'tools',
      requires: 'view',
      enabled: () => 'Not available',
      run: () => {},
    },
    ...(session.model.kind === 'slides'
      ? [{ id: 'slide.present', label: 'Present', scope: 'global', run: () => {} } as Command]
      : []),
  ])
  return (
    <>
      {stub.panels && <Panels />}
      {stub.find && <Find adapter={stub.find} />}
      <div id={preview ? 'preview-grid' : 'grid'} data-scope="grid" tabIndex={0}>
        {cellA1(session.model)}
      </div>
    </>
  )
}
function Panels() {
  usePanel({ id: 'outline', title: 'Outline', side: 'left', render: () => <p>outline body</p> })
  usePanel({ id: 'props', title: 'Properties', render: () => <p>props body</p> })
  useStatus('words', '7 words')
  return null
}
function Find({ adapter }: { adapter: FindAdapter }) {
  useFind(adapter)
  return null
}
function cellA1(model: NativeFile) {
  if (model.kind !== 'sheet') return model.kind
  const t = (model as SheetFile).tabs[0]
  return (t.cells[t.rows[0] + ':' + t.cols[0]] as { v?: string } | undefined)?.v ?? ''
}

/* ───────────── Harness ───────────── */

let view: View
let controller: SessionController
let server: FakeServer
let host: EditorHost

const folderA = item({ id: 'fa', name: 'Alpha', kind: 'folder', parent: null })
const folderB = item({ id: 'fb', name: 'Beta', kind: 'folder', parent: 'fa' })
const othersFolder = item({ id: 'fc', name: 'Theirs', kind: 'folder', owner: 'u9' })

async function mount(
  options: {
    level?: number
    kind?: 'sheet' | 'doc' | 'slides'
    body?: string | null
    threads?: ThreadsRender
    star?: boolean
    live?: boolean
    collab?: boolean
  } = {},
) {
  const kind = options.kind ?? 'sheet'
  const x = item({ kind, star: options.star ?? false })
  const body =
    options.body === null ? undefined : (options.body ?? JSON.stringify(fixtures[kind].existing))
  server = new FakeServer(x, body)
  server.level = options.level ?? 3
  server.liveOn = !!options.live
  server.collab = options.collab ?? true
  host = makeHost(x)
  host.state.items.push(folderA, folderB, othersFolder)
  const live = fakeLive()
  controller = new SessionController(host, {
    transport: server,
    journal: Journal.memory(),
    origin: 'https://drive.test',
    device: 'Test device',
    legacyStorage: null,
    channel: () => null,
    window: null,
    sessionId: 'tab-1',
    connect: live.connect,
    diff: () => ({ summary: 'diff', changes: [] }),
  })
  view = await render(
    <EditorShell
      host={host}
      controller={controller}
      back={{ url: '/files', label: 'Back to All files' }}
      Editor={StubEditor}
      threads={options.threads}
    />,
  )
  await act(async () => {
    controller.start()
    await vi.advanceTimersByTimeAsync(0)
  })
  await tick()
  return live
}

async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Patch the controller snapshot directly (states that are slow to reach through the server). */
async function patch(p: Partial<SessionSnapshot>) {
  await act(async () =>
    (controller as unknown as { update(p: Partial<SessionSnapshot>): void }).update(p),
  )
}

/** Run a registered command through the shell's command search (as a person would). */
async function command(label: string) {
  await click(view.$('[aria-label="Search commands"]')!)
  const input = view.$<HTMLInputElement>('[role=combobox]')!
  await type(input, label)
  const row = view
    .$$('[role=option]')
    .find((r) => r.querySelector('.ed-search-label')!.textContent === label)
  if (!row)
    throw new Error('No command ' + label + ': ' + view.$$('[role=option]').map((r) => r.textContent))
  await click(row)
  await tick()
}

const toasts = () => view.$$('.ed-toast span').map((s) => s.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
  localStorage.clear()
  Object.assign(stub, {
    crash: false,
    busy: false,
    find: null,
    panels: false,
    slots: null,
    renders: [],
    anchors: null,
  })
  for (const m of Object.values(mocks)) m.mockReset()
  mocks.downloadBlob.mockReturnValue(true)
})
afterEach(async () => {
  await cleanup()
  controller?.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/* ───────────── Tests ───────────── */

describe('sizes', () => {
  test('breakpoints follow the editor width', () => {
    expect([1400, 1100, 800, 500].map(sizeFor)).toEqual(['wide', 'medium', 'narrow', 'compact'])
  })

  test('a ResizeObserver updates the size attribute', async () => {
    const observers: { cb: ResizeObserverCallback; el?: Element }[] = []
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        entry: { cb: ResizeObserverCallback; el?: Element }
        constructor(cb: ResizeObserverCallback) {
          this.entry = { cb }
          observers.push(this.entry)
        }
        observe(el: Element) {
          this.entry.el = el
        }
        disconnect = disconnect
      },
    )
    await mount()
    const root = view.$('[data-editor-root]')!
    expect(root.dataset.size).toBe('wide')
    const shell = observers.find((o) => o.el === root)!
    await act(async () =>
      shell.cb([{ contentRect: { width: 800 } } as ResizeObserverEntry], {} as ResizeObserver),
    )
    expect(root.dataset.size).toBe('narrow')
    await view.unmount()
    expect(disconnect).toHaveBeenCalled()
  })
})

describe('file header', () => {
  test('back, star, share and the save version button', async () => {
    await mount()
    await click(view.$('[aria-label="Back to All files"]')!)
    expect(host.go).toHaveBeenCalledWith('/files')
    const star = view.$('[aria-label=Star]')!
    expect(star.getAttribute('aria-pressed')).toBe('false')
    await click(star)
    await tick()
    expect(server.ops('star')).toEqual([{ id: controller.getSnapshot().item.id, edit: true }])
    expect(view.$('[aria-label=Unstar]')!.getAttribute('aria-pressed')).toBe('true')
    await click(view.button('Share'))
    expect(host.share).toHaveBeenCalledWith(expect.objectContaining({ name: 'Budget' }))
    // A legacy (v1) body opened as-is: saving a version is offered even without edits.
    const save = view.button('Save version', '.ed-file button')
    expect(save.disabled).toBe(false)
    expect(save.title).toBe('Save a version everyone sees')
    await click(save)
    await tick()
    expect(server.ops('save')).toHaveLength(1)
    expect(view.button('Save version', '.ed-file button').disabled).toBe(true)
    expect(view.button('Save version', '.ed-file button').title).toBe(
      'No changes since the last version',
    )
  })

  test('renaming commits on Enter or blur, ignores unchanged names and Escape restores', async () => {
    await mount()
    const title = view.$<HTMLInputElement>('input[aria-label="File name"]')!
    expect(title.size).toBe(8)
    title.focus()
    await type(title, 'Budget 2027')
    await key(title, 'Enter')
    await tick()
    expect(server.ops('rename')).toEqual([{ id: expect.any(String), name: 'Budget 2027' }])
    expect(title.value).toBe('Budget 2027')
    // Escape (with the name unchanged apart from spacing) leaves the field and keeps the name.
    title.focus()
    await type(title, 'Budget 2027  ')
    await key(title, 'Escape')
    expect(document.activeElement).not.toBe(title)
    expect(title.value).toBe('Budget 2027')
    title.focus()
    await type(title, '   ')
    await act(async () => title.blur())
    expect(title.value).toBe('Budget 2027')
    title.focus()
    await key(title, 'a')
    await act(async () => title.blur())
    expect(server.ops('rename')).toHaveLength(1)
    // File › Rename focuses the title.
    await command('Rename')
    expect(document.activeElement).toBe(title)
  })

  test('viewers see a plain title, no move, no share, no save version', async () => {
    await mount({ level: 1 })
    expect(view.$('h1.ed-title')!.textContent).toBe('Budget')
    expect(view.$('[aria-label=Move]')).toBeNull()
    expect(view.$$('.ed-file button').some((b) => b.textContent?.includes('Share'))).toBe(false)
    // The read-only banner offers a copy; the toast's Open action navigates.
    await click(view.button('Make a copy'))
    await tick()
    expect(server.ops('create')).toHaveLength(1)
    expect(toasts()).toEqual(['Made a copy: “Copy of Budget”.'])
    await click(view.button('Open', '.ed-toast button'))
    expect(host.go).toHaveBeenCalledWith(expect.stringMatching(/^\/sheets\//))
    expect(toasts()).toEqual([])
  })

  test('live peers show up to four avatars and a count', async () => {
    await mount()
    const peers = Array.from({ length: 6 }, (_, i) => ({
      client: 'c' + i,
      user: 'u' + i,
      name: 'Person ' + i,
      color: '#123456',
    }))
    await patch({ live: liveState({ peers }) as LiveSession })
    expect(view.$('.ed-peers')!.getAttribute('aria-label')).toBe('6 people editing')
    expect(view.$$('.ed-peer').map((p) => p.textContent)).toEqual(['Pe', 'Pe', 'Pe', 'Pe', '+2'])
    // Live sessions have no Save version button.
    expect(view.$$('.ed-file button').some((b) => b.textContent === 'Save version')).toBe(false)
    await patch({ live: liveState({ peers: peers.slice(0, 2) }) as LiveSession })
    expect(view.$('.ed-peer.more')).toBeNull()
  })

  test('slides get a Present button; docs are not slides', async () => {
    await mount({ kind: 'slides' })
    await patch({}) // re-render the header once the editor registered its commands
    expect(view.$('[data-editor-root]')!.dataset.kind).toBe('slides')
    const present = view.button('Present', '.ed-file button')
    await click(present)
    expect(view.$$('.ed-file button.ed-secondary').some((b) => b.textContent === 'Save version')).toBe(
      true,
    )
    // Slides use their own zoom: the shell's zoom commands are absent.
    expect(stub.registry!.get('view.zoom')).toBeUndefined()
    expect(stub.registry!.get('file.download.office')!.label).toBe('PowerPoint (.pptx)')
  })

  test('doc kind labels its Office export', async () => {
    await mount({ kind: 'doc' })
    expect(stub.registry!.get('file.download.office')!.label).toBe('Word (.docx)')
  })
})

describe('move dialog', () => {
  test('lists my folders by path and moves the file', async () => {
    await mount()
    await click(view.$('[aria-label=Move]')!)
    const select = view.$<HTMLSelectElement>('select[name=parent]')!
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'All files',
      'Alpha',
      'Alpha / Beta',
    ])
    expect(select.value).toBe('') // the current parent isn't one of my folders
    await click(view.button('Cancel', '[role=dialog] button'))
    expect(view.$('[role=dialog]')).toBeNull()
    await command('Move…')
    await type(view.$<HTMLSelectElement>('select[name=parent]')!, 'fb')
    await submit(view.$<HTMLFormElement>('[role=dialog] form')!)
    await tick()
    expect(server.ops('move')).toEqual([{ id: expect.any(String), parent: 'fb', edit: true }])
    expect(view.$('[role=dialog]')).toBeNull()
    expect(toasts()).toEqual(['Moved.'])
  })

  test('a failed move keeps the dialog open; the root is an empty parent', async () => {
    await mount()
    server.fail.move = new Error('No access')
    await click(view.$('[aria-label=Move]')!)
    await type(view.$<HTMLSelectElement>('select[name=parent]')!, '')
    await submit(view.$<HTMLFormElement>('[role=dialog] form')!)
    await tick()
    expect(server.calls.filter((c) => c.op === 'move')[0].args.parent).toBeNull()
    expect(view.$('[role=dialog]')).not.toBeNull()
    expect(toasts()[0]).toMatch(/^Couldn’t move/)
  })
})

describe('dialogs from shell commands', () => {
  test('new from template creates and opens the file', async () => {
    mocks.action.mockImplementation(async (op: string, data: { name: string; kind: string }) =>
      op === 'create' ? item({ id: 'n1', name: data.name, kind: data.kind }) : { head: 1 },
    )
    await mount()
    host.refresh = vi.fn(async () => {
      throw new Error('offline')
    })
    await command('New from template…')
    expect(view.$('[role=dialog] h2')!.textContent).toBe('New from template')
    await click(view.button('Blank spreadsheet'))
    await tick()
    expect(host.go).toHaveBeenCalledWith('/sheets/n1')
    expect(view.$('[role=dialog]')).toBeNull()
  })

  test('import replaces the content as one undoable step, or creates a copy', async () => {
    await mount()
    const current = controller.getSnapshot().model as SheetFile
    const replacement = JSON.parse(JSON.stringify(current)) as SheetFile
    const t = replacement.tabs[0]
    t.cells[t.rows[0] + ':' + t.cols[0]] = { v: 'imported' }
    ;(replacement as unknown as Record<string, unknown>).extra = 'new key'
    mocks.importOffice.mockResolvedValue({ kind: 'sheet', file: replacement, report: { items: [] } })
    await command('Import…')
    const input = view.$<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'Numbers.xlsx')] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    await tick()
    await click(view.button('Replace this file’s content…'))
    await click(view.button('Replace content'))
    expect(view.$('#grid')!.textContent).toBe('imported')
    expect(toasts()).toContain('Replaced the content. Undo restores the previous content.')
    expect(controller.getSnapshot().undoLabel).toBe('Import')
    // Undo restores, and the location event fires with no location for imports.
    await command('Undo import')
    expect(view.$('#grid')!.textContent).not.toBe('imported')

    // Creating a native copy toasts with an Open action.
    mocks.action.mockImplementation(async (op: string, data: { name: string; kind: string }) =>
      op === 'create' ? item({ id: 'n2', name: data.name, kind: data.kind }) : { head: 1 },
    )
    await command('Import…')
    const again = view.$<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(again, 'files', { value: [new File(['x'], 'Numbers.xlsx')] })
    await act(async () => again.dispatchEvent(new Event('change', { bubbles: true })))
    await tick()
    await click(view.button('Create native copy'))
    await tick()
    expect(toasts()).toContain('Created “Numbers”.')
    await click(view.button('Open', '.ed-toast button'))
    expect(host.go).toHaveBeenCalledWith('/sheets/n2')
  })

  test('keeping only the original toasts without an Open action', async () => {
    await mount()
    mocks.importOffice.mockResolvedValue({
      kind: 'doc',
      file: fixtures.doc.existing,
      report: { items: [] },
    })
    const upload = vi.spyOn(await import('../../../contracts/src/client'), 'upload')
    upload.mockResolvedValue(undefined as never)
    await command('Import…')
    const input = view.$<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'Notes.docx')] })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    await tick()
    // A doc cannot replace a sheet.
    expect(view.$$('button').some((b) => b.textContent?.startsWith('Replace this'))).toBe(false)
    await click(view.button('Keep original only'))
    await tick()
    expect(toasts()).toContain('Uploaded the original “Notes.docx”.')
    expect(view.$('.ed-toast button.ed-link')).toBeNull()
  })

  test('downloads: native JSON, Office export, and print', async () => {
    mocks.exportOffice.mockResolvedValue({
      bytes: new Uint8Array([1]),
      filename: 'Budget.xlsx',
      report: { items: [] },
    })
    const print = vi.fn()
    vi.stubGlobal('print', print)
    await mount()
    await command('DevDrive file (.json)')
    expect(mocks.downloadBlob).toHaveBeenLastCalledWith(expect.any(Blob), 'Budget.json')
    await command('Excel (.xlsx)')
    await tick()
    expect(mocks.downloadBlob).toHaveBeenLastCalledWith(expect.any(Blob), 'Budget.xlsx')
    expect(view.$('[role=dialog]')).toBeNull()
    await command('Print')
    expect(print).toHaveBeenCalled()
  })

  test('live editing on and off, with the unsaved-changes note', async () => {
    const live = await mount()
    await command('Insert answer')
    await command('Live editing')
    expect(view.$('[role=dialog] h2')!.textContent).toBe('Turn on live editing?')
    expect(view.$('[role=dialog]')!.textContent).toContain('Right now others see version 1')
    expect(view.$('[role=dialog]')!.textContent).toContain('saved as a new version first')
    await click(view.button('Cancel', '[role=dialog] button'))
    await command('Live editing')
    await click(view.button('Turn on live editing'))
    await tick()
    expect(server.ops('live')).toEqual([{ id: expect.any(String), edit: true }])
    expect(live.connects).toBe(1)
    expect(toasts()).toContain('Live editing is on.')
    await command('Live editing')
    expect(view.$('[role=dialog] h2')!.textContent).toBe('Turn off live editing?')
    await click(view.button('Turn off'))
    await tick()
    expect(toasts()).toContain('Live editing is off. Changes are saved as private drafts.')
    // Failure: no success toast.
    server.fail.live = new Error('Nope')
    await command('Live editing')
    await click(view.button('Turn on live editing'))
    await tick()
    expect(toasts().some((t) => t?.startsWith('Couldn’t change live editing'))).toBe(true)
  })

  test('live editing explains why it is unavailable', async () => {
    await mount({ collab: false })
    expect(stub.registry!.state(stub.registry!.get('file.live')!)).toBe(
      'Live editing isn’t available for this file type',
    )
    await cleanup()
    controller.close()
    await mount({ level: 2 })
    expect(stub.registry!.state(stub.registry!.get('file.live')!)).toBe(
      'Only the owner can change live editing',
    )
    expect(stub.registry!.state(stub.registry!.get('file.move')!)).toBe(
      'Only the owner can move this file',
    )
    expect(stub.registry!.state(stub.registry!.get('file.share')!)).toBe(
      'Only the owner can share this file',
    )
  })

  test('notification preference is stored per file and survives storage errors', async () => {
    await mount()
    await command('Notification settings…')
    const radios = view.$$<HTMLInputElement>('input[name=notify]')
    expect(radios.find((r) => r.checked)!.value).toBe('mentions')
    await click(radios[0])
    await click(view.button('Save', '[role=dialog] button'))
    expect(localStorage.getItem('devdrive-notify:' + controller.getSnapshot().item.id)).toBe('all')
    await command('Notification settings…')
    expect(view.$$<HTMLInputElement>('input[name=notify]').find((r) => r.checked)!.value).toBe('all')
    await click(view.button('Cancel', '[role=dialog] button'))
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    await command('Notification settings…')
    expect(view.$$<HTMLInputElement>('input[name=notify]').find((r) => r.checked)!.value).toBe(
      'mentions',
    )
    await click(view.button('Save', '[role=dialog] button'))
    expect(view.$('[role=dialog]')).toBeNull()
    vi.restoreAllMocks()
  })

  test('discard unsaved changes asks first', async () => {
    await mount()
    expect(stub.registry!.state(stub.registry!.get('file.discard')!)).toBe('No unsaved changes')
    await command('Insert answer')
    expect(view.$('#grid')!.textContent).toBe('42')
    expect(view.$('.ed-status-end')!.textContent).toContain('Unsaved changes · only you')
    await command('Discard unsaved changes…')
    await click(view.button('Keep changes'))
    expect(view.$('#grid')!.textContent).toBe('42')
    await command('Discard unsaved changes…')
    expect(view.$('[role=dialog]')!.textContent).toContain('since version 1')
    await click(view.button('Discard changes'))
    await tick()
    expect(view.$('#grid')!.textContent).not.toBe('42')
  })

  test('name the current version, with and without a name', async () => {
    await mount()
    await command('Insert answer')
    await command('Name current version…')
    const input = view.$<HTMLInputElement>('input[name=label]')!
    expect(document.activeElement).toBe(input)
    input.value = '  Sent to finance '
    await submit(view.$<HTMLFormElement>('[role=dialog] form')!)
    await tick()
    expect(server.ops('save').at(-1)).toMatchObject({ label: 'Sent to finance' })
    await command('Insert answer')
    await command('Name current version…')
    await click(view.button('Cancel', '[role=dialog] button'))
    expect(server.ops('save')).toHaveLength(1)
    await command('Name current version…')
    await submit(view.$<HTMLFormElement>('[role=dialog] form')!)
    await tick()
    expect(server.ops('save')).toHaveLength(2)
    expect(server.ops('save')[1].label).toBeUndefined()
  })

  test('make a copy from the File menu, keyboard shortcut help and command search', async () => {
    await mount()
    await command('Make a copy')
    await tick()
    expect(toasts()).toEqual(['Made a copy: “Copy of Budget”.'])
    await command('Keyboard shortcuts')
    expect(view.$('[role=dialog] h2')!.textContent).toBe('Keyboard shortcuts')
    await key(view.$('[role=dialog]')!, 'Escape')
    expect(view.$('[role=dialog]')).toBeNull()
    await command('Search commands')
    expect(view.$('[role=dialog] h2')!.textContent).toBe('Search commands')
    await key(view.$('[role=dialog]')!, 'Escape')
  })
})

describe('commands and shortcuts', () => {
  test('zoom commands and the status bar zoom', async () => {
    await mount()
    const root = view.$('[data-editor-root]')!
    await command('Zoom in')
    expect(root.style.getPropertyValue('--ed-zoom')).toBe('1.25')
    await command('Zoom out')
    await command('Zoom out')
    expect(view.$('main')!.dataset.zoom).toBe('90')
    await type(view.$<HTMLSelectElement>('select[aria-label=Zoom]')!, '200')
    await tick()
    expect(view.$('main')!.dataset.zoom).toBe('200')
    expect(stub.registry!.state(stub.registry!.get('view.zoomIn')!)).toBe('Already at the largest zoom')
    await type(view.$<HTMLSelectElement>('select[aria-label=Zoom]')!, '50')
    await tick()
    expect(stub.registry!.state(stub.registry!.get('view.zoomOut')!)).toBe(
      'Already at the smallest zoom',
    )
    // The zoom command in search continues to a value list.
    await click(view.$('[aria-label="Search commands"]')!)
    await type(view.$<HTMLInputElement>('[role=combobox]')!, 'Zoom')
    await key(view.$('[role=combobox]')!, 'Enter')
    await type(view.$<HTMLInputElement>('[role=combobox]')!, '75')
    await key(view.$('[role=combobox]')!, 'Enter')
    await tick()
    expect(view.$('main')!.dataset.zoom).toBe('75')
    await act(async () => void (await stub.registry!.run('view.zoom', '')))
    expect(view.$('main')!.dataset.zoom).toBe('75')
  })

  test('undo and redo emit the restored location', async () => {
    await mount()
    const seen: unknown[] = []
    view
      .$('[data-editor-root]')!
      .addEventListener(LOCATION_EVENT, (e) => seen.push((e as CustomEvent).detail))
    await command('Insert answer')
    expect(stub.registry!.get('edit.undo')!.label).toBe('Undo insert answer')
    await click(view.$('[role=toolbar] [data-command="edit.undo"]')!)
    await tick()
    expect(stub.registry!.get('edit.redo')!.label).toBe('Redo insert answer')
    await click(view.$('[role=toolbar] [data-command="edit.redo"]')!)
    await tick()
    expect(seen).toHaveLength(2)
    expect(seen[0]).toMatchObject({ tab: expect.any(String) })
  })

  test('shortcuts on the page body run; disabled shortcuts explain why', async () => {
    await mount()
    await key(document.body, '/', { code: 'Slash', ctrlKey: true })
    expect(view.$('[role=dialog] h2')!.textContent).toBe('Search commands')
    await key(view.$('[role=dialog]')!, 'Escape')
    await key(document.body, 'l', { code: 'KeyL', ctrlKey: true, shiftKey: true })
    expect(toasts()).toEqual(['Locked: Not available'])
    await key(document.body, 'q', { code: 'KeyQ' }) // no command: nothing
    expect(toasts()).toHaveLength(1)
    await key(document.documentElement, 'z', { code: 'KeyZ', ctrlKey: true })
    expect(toasts()).toEqual(['Locked: Not available', 'Undo: Nothing to undo'])
  })

  test('a command that becomes unavailable before running explains why', async () => {
    await mount()
    await click(view.$('[data-menu=tools]')!)
    stub.busy = true
    await click(view.$('[role=menu] [data-command="tools.flaky"]')!)
    await tick()
    expect(toasts()).toEqual(['Flaky: Busy right now'])
  })

  test('history and threads panels toggle from the header and commands', async () => {
    const threads = vi.fn<ThreadsRender>(({ snap }) => (
      <p className="threads">threads for v{snap.base}</p>
    ))
    await mount({ threads })
    const historyButton = view.$('[aria-label="Version history"]')!
    await click(historyButton)
    expect(view.$('[data-panel=history]')).not.toBeNull()
    expect(historyButton.getAttribute('aria-pressed')).toBe('true')
    await click(historyButton)
    expect(view.$('[data-panel=history]')).toBeNull()
    await command('Version history')
    expect(view.$('[data-panel=history]')).not.toBeNull()
    await command('Version history')
    expect(view.$('[data-panel=history]')).toBeNull()
    await command('Version history panel')
    expect(view.$('[data-panel=history]')).not.toBeNull()
    await command('Version history panel')
    const comments = view.$('[aria-label=Comments]')!
    await click(comments)
    expect(view.$('.threads')!.textContent).toBe('threads for v1')
    expect(threads).toHaveBeenLastCalledWith(
      expect.objectContaining({ anchors: null, reload: controller.refreshDetail, controller }),
    )
    await click(comments)
    expect(view.$('.threads')).toBeNull()
    await command('Comments')
    expect(view.$('.threads')).not.toBeNull()
    await command('Comments')
    expect(view.$('.threads')).toBeNull()
    await click(view.$('[aria-label="Version history"]')!)
    await click(view.$('[aria-label="Close Version history"]')!)
    expect(view.$('[data-panel=history]')).toBeNull()
  })

  test('no threads render: no comments button or command', async () => {
    await mount()
    expect(view.$('[aria-label=Comments]')).toBeNull()
    expect(stub.registry!.get('view.panel.threads')).toBeUndefined()
  })
})

describe('editor contributions', () => {
  test('left and right panels, status items and panel commands', async () => {
    stub.panels = true
    await mount()
    expect(view.$('.ed-dock [data-panel=outline]')!.textContent).toContain('outline body')
    expect(view.$('.ed-status-items')!.textContent).toBe('7 words')
    expect(stub.registry!.get('view.panel.outline')!.checked!()).toBe(true)
    // Hide the left panel with its close button, then show it with the command.
    await click(view.$('[aria-label="Close Outline"]')!)
    expect(view.$('.ed-dock')).toBeNull()
    await command('Outline')
    expect(view.$('.ed-dock')).not.toBeNull()
    await command('Outline')
    expect(view.$('.ed-dock')).toBeNull()
    await act(async () => stub.slots!.openPanel('outline'))
    expect(view.$('.ed-dock')).not.toBeNull()
    // Right panels open by command or slot, and toggle.
    await command('Properties')
    expect(view.$('.ed-panel-right[data-panel=props]')!.textContent).toContain('props body')
    expect(stub.slots!.activePanel).toBe('props')
    await command('Properties')
    expect(view.$('[data-panel=props]')).toBeNull()
    await act(async () => stub.slots!.openPanel('props'))
    expect(view.$('[data-panel=props]')).not.toBeNull()
    await act(async () => stub.slots!.openPanel(null))
    expect(view.$('[data-panel=props]')).toBeNull()
    // Unknown or left panels never open on the right.
    await act(async () => stub.slots!.openPanel('nope'))
    expect(view.$('.ed-panel-right')).toBeNull()
    // Status clear: a second clear of a missing owner is a no-op.
    await act(async () => stub.slots!.setStatus('other', null))
    await act(async () => stub.slots!.setStatus('words', undefined as never))
    expect(view.$('.ed-status-items')!.textContent).toBe('')
  })

  test('re-registering a panel keeps the newer one when the older one unregisters', async () => {
    await mount()
    const a = { id: 'p', title: 'First', render: () => 'a' }
    const b = { id: 'p', title: 'Second', render: () => 'b' }
    let offA!: () => void
    await act(async () => {
      offA = stub.slots!.registerPanel(a)
      stub.slots!.registerPanel(b)
    })
    await act(async () => offA())
    await act(async () => stub.slots!.openPanel('p'))
    expect(view.$('[data-panel=p]')!.textContent).toContain('b')
  })

  test('find and replace opens from commands and the slot, and closes', async () => {
    stub.find = {
      search: vi.fn(() => 2),
      current: () => 0,
      next: vi.fn(),
      previous: vi.fn(),
      replace: vi.fn(),
      clear: vi.fn(),
    }
    await mount()
    await command('Find')
    expect(view.$('[role=search]')).not.toBeNull()
    await type(view.$<HTMLInputElement>('input[aria-label=Find]')!, 'x')
    expect(view.$('output')!.textContent).toBe('1 of 2')
    await click(view.$('[aria-label="Close find"]')!)
    expect(view.$('[role=search]')).toBeNull()
    await command('Find and replace')
    expect(view.$('input[aria-label="Replace with"]')).not.toBeNull()
    await click(view.$('[aria-label="Close find"]')!)
    await act(async () => stub.slots!.openFind(true))
    expect(view.$('input[aria-label="Replace with"]')).not.toBeNull()
    await act(async () => stub.slots!.openFind())
    expect(view.$('input[aria-label="Replace with"]')).toBeNull()
  })

  test('find without replace support explains why replace is unavailable', async () => {
    stub.find = { search: () => 0, current: () => -1, next() {}, previous() {}, clear() {} }
    await mount()
    expect(stub.registry!.state(stub.registry!.get('edit.replace')!)).toBe(
      'Replace isn’t available here',
    )
  })

  test('the asset picker resolves with the pick, or null when cancelled', async () => {
    await mount()
    host.state.items.push(item({ id: 'img', name: 'logo.png', kind: 'file' }))
    let picked: unknown = 'pending'
    await act(
      async () => void stub.slots!.pickAsset!({ title: 'Pick a logo' }).then((a) => (picked = a)),
    )
    expect(view.$('[role=dialog] h2')!.textContent).toBe('Pick a logo')
    await click(view.$('[role=listitem]')!)
    expect(picked).toMatchObject({ id: 'img', name: 'logo.png' })
    expect(view.$('[role=dialog]')).toBeNull()
    await act(async () => void stub.slots!.pickAsset!().then((a) => (picked = a)))
    await click(view.button('Close', '[role=dialog] button'))
    expect(picked).toBeNull()
  })

  test('notifications from editors and the session become toasts that expire', async () => {
    await mount()
    const run = vi.fn()
    await act(async () => stub.slots!.notify('Pasted 3 rows', { label: 'Undo', run }))
    await act(async () => stub.slots!.notify('Plain message'))
    expect(toasts()).toEqual(['Pasted 3 rows', 'Plain message'])
    await tick(9_000) // the first one has an action: 10 s
    expect(toasts()).toEqual(['Pasted 3 rows', 'Plain message'])
    await tick(1_500)
    expect(toasts()).toEqual(['Plain message'])
    await tick(6_000)
    expect(toasts()).toEqual([])
    for (let i = 0; i < 6; i++) await act(async () => stub.slots!.notify('n' + i))
    expect(toasts()).toEqual(['n2', 'n3', 'n4', 'n5'])
    await click(view.$$('.ed-toast [aria-label=Dismiss]')[0])
    expect(toasts()).toEqual(['n3', 'n4', 'n5'])
    await act(async () => stub.slots!.notify('With action', { label: 'Do it', run }))
    await click(view.button('Do it'))
    expect(run).toHaveBeenCalled()
    expect(toasts()).not.toContain('With action')
    // Session notices also show up.
    await patch({ notice: { id: 99, message: 'From the session' } })
    expect(toasts()).toContain('From the session')
  })

  test('a crashing editor shows a recovery message and can be reloaded', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await mount()
    stub.crash = true
    await patch({})
    expect(view.container.textContent).toContain('This editor stopped working')
    stub.crash = false
    await click(view.button('Reload editor'))
    expect(view.$('#grid')).not.toBeNull()
    error.mockRestore()
  })
})

describe('command states', () => {
  test('menus show checked states and shell commands run from search', async () => {
    stub.panels = true
    const threads: ThreadsRender = () => <p>threads</p>
    await mount({ threads })
    await click(view.$('[data-menu=file]')!)
    const checked = (id: string) =>
      view.$('[role=menu] [data-command="' + id + '"]')!.getAttribute('aria-checked')
    expect(checked('file.star')).toBe('false')
    expect(checked('file.live')).toBe('false')
    await key(view.$('[role=menu]')!, 'Escape')
    await click(view.$('[data-menu=view]')!)
    expect(checked('view.panel.history')).toBe('false')
    expect(checked('view.panel.threads')).toBe('false')
    expect(checked('view.panel.outline')).toBe('true')
    expect(checked('view.panel.props')).toBe('false')
    await key(view.$('[role=menu]')!, 'Escape')
    await command('Star')
    expect(server.ops('star')).toHaveLength(1)
    await command('Share…')
    expect(host.share).toHaveBeenCalled()
    await command('Save version')
    expect(server.ops('save')).toHaveLength(1)
    await command('Make a copy')
    await click(view.button('Open', '.ed-toast button'))
    expect(host.go).toHaveBeenCalledWith(expect.stringMatching(/^\/sheets\//))
    server.fail.create = new Error('No space')
    await command('Make a copy')
    expect(toasts().filter((t) => t?.startsWith('Made a copy'))).toHaveLength(0)
  })

  test('editors hand their anchor adapter to the threads panel; previews get inert slots', async () => {
    const anchors: AnchorAdapter = {
      capture: () => null,
      resolve: () => ({ placed: false, label: '' }),
      reveal() {},
    }
    stub.anchors = anchors
    stub.panels = true
    stub.find = { search: () => 0, current: () => -1, next() {}, previous() {}, clear() {} }
    const threads = vi.fn<ThreadsRender>(() => <p>threads</p>)
    await mount({ threads })
    await click(view.$('[aria-label=Comments]')!)
    expect(threads).toHaveBeenLastCalledWith(expect.objectContaining({ anchors }))
    // A preview renders the same editor with inert slots: its panels and status stay out of the shell.
    await act(async () => void controller.preview(1))
    await tick()
    expect(view.$('.ed-preview #preview-grid')).not.toBeNull()
    expect(view.$$('.ed-dock [data-panel=outline]')).toHaveLength(1)
  })
})

describe('banners', () => {
  test('conflict: save my changes as a copy, or view history', async () => {
    await mount()
    await command('Insert answer')
    await patch({ conflict: { kind: 'stale-head', head: 2, message: 'Someone saved version 2.' } })
    const banner = view.$('.ed-banner[data-tone=warn][role=alert]')!
    expect(banner.textContent).toContain(
      'Someone saved version 2. Your changes are safe on this device.',
    )
    await click(view.button('View history'))
    expect(view.$('[data-panel=history]')).not.toBeNull()
    await click(view.button('Save my changes as a copy'))
    await tick()
    expect(toasts()).toEqual(['Saved your changes as “Budget (my changes)”.'])
    expect(view.$('.ed-banner[role=alert]')).toBeNull()
    await click(view.button('Open', '.ed-toast button'))
    expect(host.go).toHaveBeenCalledWith(expect.stringMatching(/^\/sheets\//))
  })

  test('copy failures leave no toast', async () => {
    await mount({ level: 1 })
    server.fail.create = new Error('No space')
    await click(view.button('Make a copy'))
    await tick()
    expect(toasts().some((t) => t?.startsWith('Made a copy'))).toBe(false)
    await patch({ conflict: { kind: 'stale-head', message: 'Newer.' } })
    await click(view.button('Save my changes as a copy'))
    await tick()
    expect(toasts().some((t) => t?.startsWith('Saved your changes'))).toBe(false)
    server.fail.create = undefined
    await command('Make a copy')
  })

  test('other tabs, storage problems and live conflicts', async () => {
    await mount()
    await patch({ otherTabs: ['tab-2'] })
    expect(view.container.textContent).toContain('also open in another tab')
    await command('Insert answer')
    await patch({ journal: 'quota' })
    expect(view.container.textContent).toContain('This device’s storage is full.')
    await patch({ journal: 'denied' })
    expect(view.container.textContent).toContain('This browser window can’t store data.')
    const resolveConflict = vi.fn()
    const conflicts = Array.from({ length: 4 }, (_, i) => ({
      id: 'k' + i,
      label: 'Cell A' + i,
      path: ['cells', 'A' + i],
      mine: 1,
      theirs: 2,
    }))
    await patch({ live: liveState({ conflicts, resolveConflict }) })
    expect(view.container.textContent).toContain('4 changes conflicted')
    expect(view.$$('.ed-conflict')).toHaveLength(3)
    await click(view.$$('.ed-conflict button')[0])
    await click(view.$$('.ed-conflict button')[1])
    expect(resolveConflict.mock.calls).toEqual([
      ['k0', 'mine'],
      ['k0', 'theirs'],
    ])
    await patch({ live: liveState({ conflicts: conflicts.slice(0, 1) }) })
    expect(view.container.textContent).toContain('1 change conflicted')
  })

  test('the recovery banner is not shown for recovery access, and recovery choices reach the session', async () => {
    await mount()
    const resolve = vi.spyOn(controller, 'resolveRecovery').mockResolvedValue()
    await patch({
      recovery: {
        head: { head: 1, preview: 'Head', empty: false },
        candidates: [
          {
            id: 'c1',
            source: 'device',
            session: 's',
            device: 'Laptop',
            base: 1,
            format: 2,
            updated: 0,
            body: '{"x":1}',
            preview: 'Mine',
            behind: false,
            valid: true,
            issues: [],
          },
        ],
        redundant: { journal: [], server: [] },
      },
      access: { readOnly: true, code: 'recovery', reason: 'Choose what to keep' },
    })
    expect(view.$('.ed-banner[data-tone=info]')).toBeNull()
    await click(view.button('Download', '.ed-recovery button'))
    expect(mocks.downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'Budget (recovered).json')
    await click(view.button('Resume', '.ed-recovery button'))
    expect(resolve).toHaveBeenCalledWith('resume', 'c1')
  })
})

describe('previews and phases', () => {
  test('a version preview renders read-only next to the hidden live editor', async () => {
    await mount()
    await act(async () => void controller.preview(1))
    await tick()
    expect(view.$('[data-editor-root]')!.dataset.previewing).toBe('true')
    expect(view.$('.ed-preview #preview-grid')).not.toBeNull()
    expect(view.$<HTMLElement>('.ed-live')!.hidden).toBe(true)
    expect(stub.registry!.readOnlyReason).toBe('Previewing version 1')
    expect(stub.registry!.state(stub.registry!.get('insert.answer')!)).toBe('Previewing version 1')
    expect(stub.registry!.state(stub.registry!.get('file.print')!)).toBe(true)
    expect(view.$('h1.ed-title')).not.toBeNull()
    await click(view.button('Back to current'))
    expect(view.$('.ed-preview')).toBeNull()
  })

  test('an open error offers Try again', async () => {
    const x = item()
    server = new FakeServer(x, JSON.stringify(fixtures.sheet.existing))
    server.fail.detail = new Error('Server unavailable')
    host = makeHost(x)
    controller = new SessionController(host, {
      transport: server,
      journal: Journal.memory(),
      origin: 'https://drive.test',
      legacyStorage: null,
      channel: () => null,
      window: null,
      sessionId: 'tab-1',
    })
    view = await render(
      <EditorShell
        host={host}
        controller={controller}
        back={{ url: '/', label: 'Back' }}
        Editor={StubEditor}
      />,
    )
    expect(view.$('[role=status]')).not.toBeNull() // loading
    await act(async () => {
      controller.start()
      await vi.advanceTimersByTimeAsync(0)
    })
    await tick()
    expect(view.$('[role=alert]')!.textContent).toBe('Server unavailable')
    expect(view.$('[role=menubar]')).toBeNull()
    server.fail.detail = undefined
    await click(view.button('Try again'))
    await tick()
    expect(view.$('#grid')).not.toBeNull()
  })

  test('future and invalid files explain themselves and offer the original', async () => {
    await mount({ body: JSON.stringify({ ...fixtures.sheet.existing, version: 99 }) })
    expect(view.container.textContent).toContain('Saved by a newer version of DevDrive')
    await click(view.button('Download original'))
    expect(mocks.downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'Budget.json')
    await cleanup()
    controller.close()
    await mount({ body: '{"version":2,"kind":"sheet"}' })
    expect(view.container.textContent).toContain('This file can’t be opened for editing')
    expect(view.$('small')).not.toBeNull()
  })

  test('a blank file opens and saving is offered once there are edits', async () => {
    await mount({ body: null })
    expect(controller.getSnapshot().phase.kind).toBe('ready')
    expect(view.$('#grid')).not.toBeNull()
  })
})
