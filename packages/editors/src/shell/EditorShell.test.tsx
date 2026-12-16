// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Detail, Item, State } from '../../../contracts/src/client'
import { useCommands, useRegistry, type CommandRegistry } from '../commands/registry'
import { fixtures } from '../fixtures'
import { set } from '../model/ops'
import type { NativeFile, SheetFile } from '../model/v2'
import { Journal } from '../session/journal'
import type { EditorHost, KindEditorProps } from '../session/types'
import { SessionController, type SessionTransport } from '../session/useEditorSession'
import { EditorShell } from './EditorShell'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const me = { id: 'u1', handle: 'ann', email: 'ann@example.com', admin: false }
const x: Item = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Budget',
  parent: null,
  kind: 'sheet',
  owner: 'u1',
  level: 3,
  head: 1,
  size: 0,
  updated: '2026-12-01',
  trashed: null,
  star: false,
  tags: [],
}

/** Minimal in-memory transport: one revision, accepts drafts. */
function transport(level: number): SessionTransport {
  const body = JSON.stringify(fixtures.sheet.existing)
  const detail = async (): Promise<Detail> => ({
    head: 1,
    body,
    drafts: [],
    comments: [],
    grants: [],
    revisions: [{ number: 1, created: '2026-12-01', size: 1 }],
    format: { head: 2, write: 2, read: [1, 2], collab: true },
    caps: {
      level,
      view: true,
      comment: level >= 2,
      suggest: level >= 2,
      edit: level >= 2,
      accept: level >= 2,
      share: level >= 3,
      owner: level >= 3,
      copy: true,
      download: true,
      present: true,
    },
    live: false,
  })
  const fail = async () => {
    throw new Error('not used in this test')
  }
  return {
    detail,
    draft: async (r) => ({ session: r.session, sequence: r.sequence, updated: '2026-12-01T00:00:00Z' }),
    save: fail,
    discardDraft: async () => {},
    label: async () => {},
    restoreVersion: fail,
    create: fail,
    rename: async (r) => ({ ...x, name: r.name }),
    star: async () => {},
    move: async (r) => ({ ...x, parent: r.parent }),
    live: async () => {},
    checkpoint: fail,
  } as SessionTransport
}

const ran = vi.fn()
let registry: CommandRegistry

/** Stand-in kind editor: registers a formatting command and an edit, shows cell A1. */
function StubEditor({ session }: KindEditorProps<NativeFile>) {
  registry = useRegistry()
  const latest = useRef(session)
  latest.current = session
  useCommands([
    {
      id: 'format.lineHeight',
      label: 'Line height',
      aliases: ['line spacing'],
      scope: 'global',
      menu: 'format',
      toolbar: 5,
      run: () => ran('lineHeight'),
    },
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
        })
      },
    },
  ])
  const t = (session.model as SheetFile).tabs[0]
  const cell = t.cells[t.rows[0] + ':' + t.cols[0]] as { v?: string } | undefined
  return (
    <div id="grid" data-scope="grid" tabIndex={0}>
      {cell?.v ?? ''}
    </div>
  )
}

let root: Root
let container: HTMLDivElement
let controller: SessionController

async function mount(level: number) {
  const state = { me, items: [x] } as unknown as State
  const host: EditorHost = {
    item: x,
    state,
    go: vi.fn(),
    run: async (fn) => void (await fn()),
    refresh: async () => {},
    share: vi.fn(),
  }
  controller = new SessionController(host, {
    transport: transport(level),
    journal: Journal.memory(),
    origin: 'https://drive.test',
    device: 'Test device',
    legacyStorage: null,
    channel: () => null,
    window: null,
    sessionId: 'tab-1',
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root.render(
      <EditorShell
        host={host}
        controller={controller}
        back={{ url: '/files', label: 'Back to All files' }}
        Editor={StubEditor}
      />,
    )
    controller.start()
    await vi.advanceTimersByTimeAsync(0)
  })
  await settle()
  expect(controller.getSnapshot().phase.kind).toBe('ready')
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

const $ = <T extends Element = HTMLElement>(selector: string) =>
  container.querySelector<T & HTMLElement>(selector)
const $$ = (selector: string) => Array.from(container.querySelectorAll<HTMLElement>(selector))

async function key(target: Element, init: KeyboardEventInit) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click()
    await vi.advanceTimersByTimeAsync(0)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  ran.mockReset()
  localStorage.clear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  controller.close()
  container.remove()
  vi.useRealTimers()
})

describe('editor shell', () => {
  test('renders menus and the toolbar from the registry', async () => {
    await mount(3)
    const menus = $$('[role=menubar] > div > [role=menuitem]').map((b) => b.textContent)
    expect(menus).toEqual(['File', 'Edit', 'View', 'Insert', 'Format', 'Tools', 'Help'])
    await click($('[data-menu=format]')!)
    const item = $('[role=menu] [data-command="format.lineHeight"]')!
    expect(item.textContent).toContain('Line height')
    expect(item.getAttribute('aria-disabled')).toBeNull()
    await click(item)
    expect(ran).toHaveBeenCalledWith('lineHeight')
    expect($('[role=menu]')).toBeNull()
    expect($('[role=toolbar] .ed-toolbar-items [data-command="format.lineHeight"]')).not.toBeNull()
  })

  test('command search finds a command by alias and runs it', async () => {
    await mount(3)
    const grid = $('#grid')!
    grid.focus()
    await key(grid, { key: '/', code: 'Slash', ctrlKey: true })
    const input = $<HTMLInputElement>('[role=combobox]')!
    expect(document.activeElement).toBe(input)
    await type(input, 'line spacing')
    const first = $('[role=option][aria-selected=true]')!
    expect(first.textContent).toContain('Line height')
    await key(input, { key: 'Enter', code: 'Enter' })
    expect(ran).toHaveBeenCalledWith('lineHeight')
    expect($('[role=dialog]')).toBeNull()
    expect(document.activeElement).toBe(grid)
  })

  test('keyboard only: search, run an edit, then undo it', async () => {
    await mount(3)
    const grid = $('#grid')!
    const original = grid.textContent
    grid.focus()
    await key(grid, { key: '/', code: 'Slash', ctrlKey: true })
    await type($<HTMLInputElement>('[role=combobox]')!, 'insert answer')
    await key($('[role=combobox]')!, { key: 'Enter', code: 'Enter' })
    expect($('#grid')!.textContent).toBe('42')
    expect(controller.getSnapshot().canUndo).toBe(true)
    expect(document.activeElement).toBe($('#grid'))
    await key(document.activeElement!, { key: 'z', code: 'KeyZ', ctrlKey: true })
    expect($('#grid')!.textContent).toBe(original)
    expect(controller.getSnapshot().canRedo).toBe(true)
  })

  test('viewers never see enabled edit commands', async () => {
    await mount(1)
    expect(controller.getSnapshot().access.readOnly).toBe(true)
    const editing = registry.all().filter((c) => (c.requires ?? 'edit') === 'edit')
    expect(editing.map((c) => c.id)).toEqual(
      expect.arrayContaining(['format.lineHeight', 'insert.answer', 'edit.undo']),
    )
    for (const c of editing) expect(registry.state(c), c.id).not.toBe(true)
    expect($('[data-command="format.lineHeight"]')!.getAttribute('aria-disabled')).toBe('true')
    await click($('[data-menu=insert]')!)
    expect($('[role=menu] [data-command="insert.answer"]')!.getAttribute('aria-disabled')).toBe('true')
    await click($('[role=menu] [data-command="insert.answer"]')!)
    const grid = $('#grid')!
    grid.focus()
    await key(grid, { key: 'z', code: 'KeyZ', ctrlKey: true })
    expect(controller.getSnapshot().dirty).toBe(false)
    // No Save version button for people who cannot edit.
    expect($$('.ed-file button').some((b) => b.textContent === 'Save version')).toBe(false)
  })
})
