// @vitest-environment jsdom
import { Bold, Palette } from 'lucide-react'
import { act, useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CommandRegistry, RegistryContext, type Command } from '../commands/registry'
import { CommandSearch, ShortcutHelp } from './CommandSearch'
import { PanelFrame, PanelState } from './Panel'
import { Announcer, SaveStatus, StatusBar, announcement } from './Status'
import { Toolbar, fitToolbar } from './Toolbar'
import {
  SlotsContext,
  useFind,
  usePanel,
  usePickAsset,
  useSlots,
  useStatus,
  type FindAdapter,
  type ShellSlots,
} from './slots'
import { createStore } from './store'
import { cleanup, click, key, mouse, render, settle, type } from './dom.test-utils'

const cmd = (over: Partial<Command> & { id: string }): Command => ({
  label: over.id,
  scope: 'global',
  requires: 'view',
  run: vi.fn(),
  ...over,
})
function registryWith(list: Command[]) {
  const r = new CommandRegistry()
  r.register(list)
  return r
}

beforeEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
})
afterEach(async () => {
  await cleanup()
  vi.unstubAllGlobals()
})

/* ───────────── Toolbar ───────────── */

describe('fitToolbar', () => {
  const items = [
    { id: 'a', priority: 2, width: 50 },
    { id: 'b', priority: 0, width: 50 },
    { id: 'c', priority: 1, width: 50 },
  ]
  test('keeps everything when unmeasured or when it all fits', () => {
    expect([...fitToolbar(items, 0)]).toEqual(['a', 'b', 'c'])
    expect([...fitToolbar(items, 200)]).toEqual(['a', 'b', 'c'])
  })
  test('keeps the highest-priority items that fit next to the More button', () => {
    expect([...fitToolbar(items, 44 + 52 + 52 + 1)]).toEqual(['b', 'c'])
    expect([...fitToolbar(items, 50)]).toEqual([])
  })
})

describe('Toolbar', () => {
  let observed: ((width: number) => void) | null = null
  beforeEach(() => {
    observed = null
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private cb: ResizeObserverCallback) {
          observed = (width) =>
            this.cb(
              [{ contentRect: { width } } as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            )
        }
        observe() {}
        disconnect() {}
      },
    )
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset?.measure ? 30 : 0
      },
    })
  })
  afterEach(() => {
    delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth
  })

  function controls() {
    const ran: [string, string | undefined][] = []
    const run = (id: string) => (arg?: string) => void ran.push([id, arg])
    let size = '11'
    const list: Command[] = [
      cmd({
        id: 'bold',
        label: 'Bold',
        icon: Bold,
        toolbar: 0,
        group: 'a',
        shortcut: 'Mod+B',
        run: run('bold'),
      }),
      cmd({
        id: 'italic',
        label: 'Italic',
        toolbar: 1,
        group: 'a',
        checked: () => 'mixed',
        run: run('italic'),
      }),
      cmd({
        id: 'under',
        label: 'Underline',
        toolbar: 2,
        group: 'a',
        checked: () => true,
        run: run('under'),
      }),
      cmd({
        id: 'font',
        label: 'Font',
        toolbar: 3,
        group: 'b',
        control: 'select',
        value: () => '',
        options: () => [
          { value: 'Inter', label: 'Inter' },
          { value: 'Mono', label: 'Mono' },
        ],
        run: run('font'),
      }),
      cmd({
        id: 'color',
        label: 'Text color',
        icon: Palette,
        toolbar: 4,
        group: 'b',
        control: 'color',
        value: () => '',
        run: run('color'),
      }),
      cmd({
        id: 'size',
        label: 'Font size',
        toolbar: 5,
        group: 'b',
        control: 'number',
        value: () => size,
        run: (v) => {
          size = v ?? size
          ran.push(['size', v])
        },
      }),
      cmd({ id: 'locked', label: 'Locked', toolbar: 6, enabled: () => 'Not here', run: run('locked') }),
      cmd({
        id: 'plain',
        label: 'Plain',
        toolbar: 7,
        control: 'color',
        value: () => '#ff0000',
        run: run('plain'),
      }),
      cmd({ id: 'nobar', label: 'Not in toolbar' }),
      cmd({ id: 'gone', label: 'Hidden', toolbar: 1, hidden: true }),
    ]
    return { ran, registry: registryWith(list) }
  }

  test('renders every control type with state, tooltips and separators', async () => {
    const { ran, registry } = controls()
    const v = await render(
      <Toolbar registry={registry} onRun={(c, arg) => void c.run(arg)} end={<button>Search</button>} />,
    )
    const bar = v.$('.ed-toolbar-items')!
    const bold = bar.querySelector<HTMLButtonElement>('[data-command=bold]')!
    expect(bold.title).toMatch(/^Bold \(.+B\)$/)
    expect(bold.getAttribute('aria-pressed')).toBeNull()
    expect(bar.querySelector('[data-command=italic]')!.getAttribute('aria-pressed')).toBe('mixed')
    expect(bar.querySelector('[data-command=italic]')!.textContent).toBe('Italic')
    expect(bar.querySelector('[data-command=under]')!.getAttribute('aria-pressed')).toBe('true')
    const locked = bar.querySelector<HTMLButtonElement>('[data-command=locked]')!
    expect(locked.title).toBe('Locked — Not here')
    expect(locked.getAttribute('aria-disabled')).toBe('true')
    await click(locked)
    expect(ran).toEqual([])
    await mouse(bold, 'mousedown')
    await click(bold)
    expect(ran).toEqual([['bold', undefined]])
    expect(bar.querySelectorAll('[role=separator]')).toHaveLength(2)
    expect(v.$('.ed-toolbar-end button')!.textContent).toBe('Search')
    expect(v.$('[data-command=gone]')).toBeNull()
    expect(v.$('[data-command=nobar]')).toBeNull()

    // Select with a mixed value: a placeholder option; choosing commits and restores focus.
    const doc = document.createElement('div')
    doc.tabIndex = 0
    document.body.append(doc)
    doc.focus()
    const font = bar.querySelector<HTMLSelectElement>('select[data-command=font]')!
    expect(font.options[0].textContent).toBe('—')
    await mouse(font, 'mousedown')
    font.focus()
    await type(font, 'Mono')
    expect(ran.at(-1)).toEqual(['font', 'Mono'])
    expect(document.activeElement).toBe(doc)

    // Color input: default black, transparent swatch for mixed values; plain color has no icon.
    const color = bar.querySelector<HTMLInputElement>('[data-command=color] input')!
    expect(color.value).toBe('#000000')
    expect(bar.querySelector('[data-command=plain] svg')).toBeNull()
    await mouse(color, 'mousedown')
    await type(color, '#00ff00')
    expect(ran.at(-1)).toEqual(['color', '#00ff00'])

    // Number: draft until Enter; Escape and blur drop the draft.
    const num = bar.querySelector<HTMLInputElement>('input[data-command=size]')!
    expect(num.value).toBe('11')
    num.focus()
    await key(num, 'Enter') // no draft: nothing happens
    await type(num, '14')
    expect(num.value).toBe('14')
    await key(num, 'Escape')
    expect(num.value).toBe('11')
    await type(num, '15')
    await key(num, 'Tab')
    await type(num, '16')
    await key(num, 'Enter')
    expect(ran.at(-1)).toEqual(['size', '16'])
    await type(num, '18')
    await act(() => num.blur())
    expect(num.value).toBe('16')
  })

  test('arrow keys move between controls but not inside inputs', async () => {
    const { registry } = controls()
    const v = await render(<Toolbar registry={registry} onRun={() => {}} end={<button>End</button>} />)
    const bar = v.$('[role=toolbar]')!
    const bold = v.$('.ed-toolbar-items [data-command=bold]')!
    bold.focus()
    await key(bold, 'ArrowRight')
    expect(document.activeElement).toBe(v.$('.ed-toolbar-items [data-command=italic]'))
    await key(document.activeElement!, 'End')
    expect(document.activeElement!.textContent).toBe('End')
    await key(document.activeElement!, 'x')
    expect(document.activeElement!.textContent).toBe('End')
    const num = v.$<HTMLInputElement>('.ed-toolbar-items input[data-command=size]')!
    num.focus()
    const ev = await key(num, 'ArrowLeft')
    expect(ev.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(num)
    const sel = v.$('.ed-toolbar-items select')!
    sel.focus()
    await key(sel, 'Home')
    expect(document.activeElement).toBe(sel)
    expect(bar).not.toBeNull()
  })

  test('narrow toolbars move the lowest-priority controls into a More menu', async () => {
    const { ran, registry } = controls()
    const v = await render(<Toolbar registry={registry} onRun={(c, arg) => void c.run(arg)} />)
    expect(v.$('[aria-label^="More tools"]')).toBeNull()
    await act(async () => observed!(40 + 44 + 3 * 32))
    const shown = v.$$('.ed-toolbar-items > [data-command]').map((e) => e.dataset.command)
    expect(shown).toEqual(['bold', 'italic', 'under'])
    const more = v.$<HTMLButtonElement>('[aria-label^="More tools"]')!
    expect(more.getAttribute('aria-label')).toBe('More tools (5)')
    await click(more)
    const items = v.$$('[role=menu] [data-command]').map((e) => e.dataset.command)
    expect(items).toEqual(['font', 'color', 'size', 'locked', 'plain'])
    await click(v.$('[role=menu] [data-command=plain]')!)
    expect(ran.at(-1)).toEqual(['plain', undefined])
  })
})

/* ───────────── Status ───────────── */

describe('Status', () => {
  test('SaveStatus hides when there is nothing to say and offers retry on errors', async () => {
    const empty = await render(<SaveStatus save={{ kind: 'idle' }} />)
    expect(empty.container.innerHTML).toBe('')
    const retry = vi.fn()
    const v = await render(
      <SaveStatus save={{ kind: 'error', message: 'Network down', retry }} head={3} />,
    )
    expect(v.$('.ed-save')!.dataset.tone).toBe('bad')
    await click(v.button('Retry'))
    expect(retry).toHaveBeenCalled()
    const live = await render(<SaveStatus save={{ kind: 'idle' }} live />)
    expect(live.$('.ed-save-label')!.textContent).toBe('Live')
  })

  test('Announcer re-announces only when the message changes', async () => {
    const v = await render(<Announcer message={undefined} />)
    expect(v.$('[role=status]')!.textContent).toBe('')
    await v.rerender(<Announcer message="Version 2 saved." />)
    expect(v.$('[role=status]')!.textContent).toBe('Version 2 saved.')
    await v.rerender(<Announcer message={undefined} />)
    expect(v.$('[role=status]')!.textContent).toBe('Version 2 saved.')
    expect(announcement({ kind: 'offline', at: 1 })).toMatch(/Offline/)
    expect(announcement({ kind: 'idle' }, true)).toBeUndefined()
  })

  test('StatusBar shows contributed items and drives the zoom command', async () => {
    const store = createStore(new Map<string, ReactNode>([['words', '12 words']]))
    let zoom = ''
    const registry = registryWith([
      cmd({
        id: 'view.zoom',
        label: 'Zoom',
        control: 'select',
        value: () => zoom,
        options: () => [
          { value: '100', label: '100%' },
          { value: '150', label: '150%' },
        ],
        run: (v) => void (zoom = v ?? zoom),
      }),
    ])
    const v = await render(
      <StatusBar store={store} registry={registry}>
        <span>extra</span>
      </StatusBar>,
    )
    expect(v.$('.ed-status-item')!.textContent).toBe('12 words')
    expect(v.$('.ed-status-end')!.textContent).toContain('extra')
    const select = v.$<HTMLSelectElement>('select[aria-label=Zoom]')!
    expect(select.options[0].textContent).toBe('—')
    await type(select, '150')
    await act(async () => registry.bump())
    expect(zoom).toBe('150')
    expect(v.$<HTMLSelectElement>('select[aria-label=Zoom]')!.value).toBe('150')
    await act(async () => store.set(new Map()))
    expect(v.$('.ed-status-item')).toBeNull()

    // Without a zoom command (or with a disabled one) the control is absent or disabled.
    const none = await render(<StatusBar store={store} registry={new CommandRegistry()} />)
    expect(none.$('select')).toBeNull()
    const ro = registryWith([
      cmd({ id: 'view.zoom', label: 'Zoom', options: () => [], requires: 'edit' }),
    ])
    ro.can = (r) => r === 'view'
    const disabled = await render(<StatusBar store={store} registry={ro} />)
    expect(disabled.$<HTMLSelectElement>('select')!.disabled).toBe(true)
  })
})

/* ───────────── Panel ───────────── */

describe('PanelFrame', () => {
  test('resizes by keyboard and pointer, persists width and closes with Escape', async () => {
    localStorage.setItem('devdrive-panel-width-right', '400')
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const onClose = vi.fn()
    const v = await render(
      <PanelFrame id="props" title="Properties" onClose={onClose}>
        <input aria-label="inside" />
      </PanelFrame>,
    )
    const aside = v.$('aside')!
    expect(aside.style.width).toBe('400px')
    const handle = v.$('[role=separator]')!
    const capture = vi.fn()
    handle.setPointerCapture = capture
    await key(handle, 'ArrowLeft')
    expect(handle.getAttribute('aria-valuenow')).toBe('416')
    await key(handle, 'ArrowRight', { shiftKey: true })
    expect(handle.getAttribute('aria-valuenow')).toBe('352')
    await key(handle, 'Home')
    expect(handle.getAttribute('aria-valuenow')).toBe('220')
    await key(handle, 'End')
    expect(handle.getAttribute('aria-valuenow')).toBe('640')
    const other = await key(handle, 'a')
    expect(other.defaultPrevented).toBe(false)
    expect(localStorage.getItem('devdrive-panel-width-right')).toBe('640')
    // Pointer drag (right panel grows when dragged left).
    const pointer = (type: string, clientX: number) =>
      act(async () => {
        const e = new MouseEvent(type, { bubbles: true, clientX })
        handle.dispatchEvent(e)
      })
    await pointer('pointermove', 0) // not dragging: ignored
    await pointer('pointerdown', 500)
    await pointer('pointermove', 600)
    expect(handle.getAttribute('aria-valuenow')).toBe('540')
    expect(capture).toHaveBeenCalled()
    await pointer('pointerup', 600)
    await pointer('pointermove', 0)
    expect(handle.getAttribute('aria-valuenow')).toBe('540')
    await pointer('pointerdown', 500)
    await pointer('pointercancel', 500)
    // Escape already handled by an inner control is left alone.
    const inner = v.$('input')!
    inner.addEventListener('keydown', (e) => e.preventDefault())
    await key(inner, 'Escape')
    expect(onClose).not.toHaveBeenCalled()
    await key(handle, 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
    await click(v.button('Close Properties'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  test('left panels resize the other way, ignore bad stored widths and survive storage errors', async () => {
    localStorage.setItem('devdrive-panel-width-left', '9999')
    const v = await render(
      <PanelFrame id="outline" title="Outline" side="left">
        x
      </PanelFrame>,
    )
    expect(v.$('aside')!.style.width).toBe('240px')
    expect(v.$('.ed-panel-head button')).toBeNull()
    const handle = v.$('[role=separator]')!
    await key(handle, 'ArrowLeft')
    expect(handle.getAttribute('aria-valuenow')).toBe('224')
    await key(handle, 'ArrowRight')
    expect(handle.getAttribute('aria-valuenow')).toBe('240')
    await key(handle, 'Escape') // no onClose: nothing
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    await key(handle, 'End')
    expect(handle.getAttribute('aria-valuenow')).toBe('640')
    const again = await render(
      <PanelFrame id="x" title="X">
        y
      </PanelFrame>,
    )
    expect(again.$('aside')!.style.width).toBe('340px')
    vi.restoreAllMocks()
  })

  test('PanelState roles', async () => {
    const v = await render(
      <>
        <PanelState kind="error">Bad</PanelState>
        <PanelState kind="empty">None</PanelState>
      </>,
    )
    expect(v.$$('.ed-panel-state').map((e) => e.getAttribute('role'))).toEqual(['alert', 'status'])
  })
})

/* ───────────── Command search ───────────── */

describe('CommandSearch', () => {
  function setup() {
    const list = [
      cmd({ id: 'format.bold', label: 'Bold', menu: 'format', shortcut: 'Mod+B' }),
      cmd({ id: 'format.italic', label: 'Italic', menu: 'format' }),
      cmd({ id: 'file.pdf', label: 'PDF', menu: 'file', submenu: 'Download' }),
      cmd({ id: 'locked', label: 'Locked thing', enabled: () => 'Not now' }),
      cmd({
        id: 'view.zoom',
        label: 'Zoom',
        menu: 'view',
        control: 'select',
        value: () => '100',
        options: () => [
          { value: '100', label: '100%' },
          { value: '150', label: '150%' },
        ],
      }),
      cmd({ id: 'empty.select', label: 'Empty select', control: 'select', options: () => [] }),
    ]
    return registryWith(list)
  }

  test('lists recent commands first, searches, navigates with arrows and runs', async () => {
    localStorage.setItem('devdrive-recent-commands', JSON.stringify(['format.italic', 'gone']))
    const registry = setup()
    const onRun = vi.fn()
    const v = await render(<CommandSearch registry={registry} onClose={() => {}} onRun={onRun} />)
    const input = v.$<HTMLInputElement>('[role=combobox]')!
    expect(document.activeElement).toBe(input)
    const labels = () => v.$$('[role=option] .ed-search-label').map((e) => e.textContent)
    expect(labels()[0]).toBe('Italic')
    expect(v.$$('[role=option] small')[0].textContent).toBe('Format')
    await type(input, 'pdf')
    expect(v.$('[role=option] small')!.textContent).toBe('File › Download')
    await type(input, 'zzzz')
    expect(v.$('[role=status]')!.textContent).toBe('No matching commands')
    await key(input, 'ArrowDown') // nothing to move through
    await key(input, 'Enter')
    expect(onRun).not.toHaveBeenCalled()
    await type(input, 'bold')
    expect(v.$('kbd')).not.toBeNull()
    await key(input, 'Enter')
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'format.bold' }))
    expect(JSON.parse(localStorage.getItem('devdrive-recent-commands')!)[0]).toBe('format.bold')
    await type(input, 'i')
    await key(input, 'ArrowDown')
    await key(input, 'ArrowUp')
    await key(input, 'ArrowUp')
    expect(input.getAttribute('aria-activedescendant')).toBe(v.$$('[role=option]').at(-1)!.id)
    await key(input, 'x') // other keys do nothing special
    const opts = v.$$('[role=option]')
    await mouse(opts[0], 'mouseover')
    expect(opts[0].getAttribute('aria-selected')).toBe('true')
    await mouse(opts[0], 'mousedown')
    await click(opts[0])
    expect(onRun).toHaveBeenCalledTimes(2)
  })

  test('disabled commands show their reason and do not run; selects continue to their options', async () => {
    const registry = setup()
    const onRun = vi.fn()
    const v = await render(<CommandSearch registry={registry} onClose={() => {}} onRun={onRun} />)
    const input = v.$<HTMLInputElement>('[role=combobox]')!
    await type(input, 'locked')
    const row = v.$('[role=option]')!
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.querySelector('.ed-search-reason')!.textContent).toBe('Not now')
    await key(input, 'Enter')
    expect(onRun).not.toHaveBeenCalled()
    // A select with no options runs directly.
    await type(input, 'empty select')
    await key(input, 'Enter')
    expect(onRun).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'empty.select' }))
    await type(input, 'zoom')
    await key(input, 'Enter')
    expect(v.$('h2')!.textContent).toBe('Zoom')
    expect(input.getAttribute('aria-label')).toBe('Choose zoom')
    expect(v.$$('[role=option] .ed-search-label').map((e) => e.textContent)).toEqual(['100%', '150%'])
    expect(v.$('[role=option] small')!.textContent).toBe('Current')
    await type(input, '15')
    await key(input, 'Enter')
    expect(onRun).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'view.zoom' }), '150')
    await type(input, '')
    await key(input, 'Backspace')
    expect(v.$('h2')!.textContent).toBe('Search commands')
    await key(input, 'Backspace') // not in options: nothing
    expect(v.$('h2')!.textContent).toBe('Search commands')
  })

  test('survives unreadable or unwritable recent-command storage', async () => {
    localStorage.setItem('devdrive-recent-commands', '{bad json')
    const registry = setup()
    const onRun = vi.fn()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    const v = await render(<CommandSearch registry={registry} onClose={() => {}} onRun={onRun} />)
    expect(v.$$('[role=option]').length).toBeGreaterThan(0)
    await key(v.$('[role=combobox]')!, 'Enter')
    expect(onRun).toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  test('ShortcutHelp groups shortcuts by menu', async () => {
    const registry = registryWith([
      cmd({ id: 'a', label: 'Bold', menu: 'format', shortcut: 'Mod+B', shortcuts: ['Mod+Shift+B'] }),
      cmd({ id: 'b', label: 'Loose', shortcut: 'Mod+L' }),
      cmd({ id: 'c', label: 'Hidden', shortcut: 'Mod+H', hidden: true }),
      cmd({ id: 'd', label: 'No shortcut', menu: 'file' }),
    ])
    const onClose = vi.fn()
    const v = await render(<ShortcutHelp registry={registry} onClose={onClose} />)
    expect(v.$$('section h3').map((h) => h.textContent)).toEqual(['Format', 'Other'])
    expect(v.$$('section')[0].querySelectorAll('kbd')).toHaveLength(2)
    expect(v.container.textContent).not.toContain('Hidden')
  })
})

/* ───────────── Slots and store ───────────── */

describe('slots', () => {
  test('defaults outside the shell are inert', async () => {
    let slots!: ShellSlots
    let picked: unknown = 'unset'
    function Probe() {
      slots = useSlots()
      const pick = usePickAsset()
      return <button onClick={async () => (picked = await pick())}>pick</button>
    }
    const v = await render(<Probe />)
    expect(slots.activePanel).toBeNull()
    slots.setStatus('x', 'y')
    slots.registerPanel({ id: 'p', title: 'P', render: () => null })()
    slots.openPanel('p')
    slots.setFind(null)
    slots.openFind()
    slots.notify('hi')
    await click(v.button('pick'))
    expect(picked).toBeNull()
  })

  test('hooks register status, panels, find adapters and the asset picker with the shell', async () => {
    const calls: unknown[][] = []
    const slots: ShellSlots = {
      setStatus: (o, c) => void calls.push(['status', o, c]),
      registerPanel: (p) => {
        calls.push(['panel', p.id, p.render()])
        return () => void calls.push(['unpanel', p.id])
      },
      openPanel: () => {},
      activePanel: null,
      setFind: (a) => void calls.push(['find', a]),
      openFind: () => {},
      notify: () => {},
      pickAsset: async (o) => ({ id: 'a1', name: String(o?.title), head: 1 }),
    }
    const adapter = { search: () => 0 } as unknown as FindAdapter
    let picked: unknown
    function Editor({ label }: { label: string }) {
      useStatus('words', label)
      usePanel({ id: 'props', title: 'Props', render: () => 'rendered ' + label })
      useFind(adapter)
      const pick = usePickAsset()
      return <button onClick={async () => (picked = await pick({ title: 'Logo' }))}>pick</button>
    }
    function Host() {
      const [label, setLabel] = useState('one')
      return (
        <SlotsContext.Provider value={slots}>
          <Editor label={label} />
          <button onClick={() => setLabel('two')}>change</button>
        </SlotsContext.Provider>
      )
    }
    const v = await render(<Host />)
    expect(calls).toEqual([
      ['status', 'words', 'one'],
      ['panel', 'props', 'rendered one'],
      ['find', adapter],
    ])
    await click(v.button('change'))
    expect(calls.at(-1)).toEqual(['status', 'words', 'two'])
    await click(v.button('pick'))
    expect(picked).toEqual({ id: 'a1', name: 'Logo', head: 1 })
    await v.unmount()
    expect(calls.slice(-3)).toEqual(
      expect.arrayContaining([
        ['status', 'words', null],
        ['unpanel', 'props'],
        ['find', null],
      ]),
    )
    await settle()
  })

  test('store skips identical values and supports updater functions', () => {
    const s = createStore(1)
    const l = vi.fn()
    const off = s.subscribe(l)
    s.set(1)
    expect(l).not.toHaveBeenCalled()
    s.set((v) => v + 1)
    expect(s.get()).toBe(2)
    expect(l).toHaveBeenCalledTimes(1)
    off()
    s.set(3)
    expect(l).toHaveBeenCalledTimes(1)
  })
})

describe('registry context', () => {
  test('Toolbar inside a provider still works with the passed registry', async () => {
    const registry = registryWith([cmd({ id: 'x', label: 'X', toolbar: 0 })])
    const v = await render(
      <RegistryContext.Provider value={registry}>
        <Toolbar registry={registry} onRun={() => {}} label="Custom" />
      </RegistryContext.Provider>,
    )
    expect(v.$('[role=toolbar]')!.getAttribute('aria-label')).toBe('Custom')
  })

  test('controls without value or option callbacks show empty placeholders', async () => {
    const registry = registryWith([
      cmd({ id: 'sel', label: 'Style', toolbar: 0, control: 'select' }),
      cmd({ id: 'num', label: 'Size', toolbar: 1, control: 'number' }),
    ])
    const v = await render(<Toolbar registry={registry} onRun={() => {}} />)
    const select = v.$<HTMLSelectElement>('.ed-toolbar-items select')!
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['—'])
    const num = v.$<HTMLInputElement>('.ed-toolbar-items input[type=number]')!
    expect(num.value).toBe('')
    expect(num.placeholder).toBe('—')
  })
})
