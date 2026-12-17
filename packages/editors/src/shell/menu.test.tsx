// @vitest-environment jsdom
import { Bold } from 'lucide-react'
import { act, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CommandRegistry, type Command } from '../commands/registry'
import { MenuBar, menuOrder } from './MenuBar'
import { MenuButton, MenuPopup, Modal, menuEntries } from './Menu'
import { cleanup, click, key, mouse, render, settle } from './dom.test-utils'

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
})
afterEach(cleanup)

describe('menuEntries', () => {
  test('groups commands with separators, one level of submenus, and skips hidden ones', () => {
    const list = [
      cmd({ id: 'a', group: 'one' }),
      cmd({ id: 'hidden', group: 'one', hidden: true }),
      cmd({ id: 'b', group: 'two', submenu: 'Download' }),
      cmd({ id: 'c', group: 'two', submenu: 'Download' }),
      cmd({ id: 'd', group: 'one' }),
      cmd({ id: 'e' }),
      cmd({ id: 'other' }),
    ]
    const entries = menuEntries(list, (c) => c.id !== 'other')
    expect(entries.map((e) => (e.type === 'command' ? e.command.id : e.type))).toEqual([
      'a',
      'd',
      'separator',
      'submenu',
      'separator',
      'e',
    ])
    const sub = entries[3]
    expect(sub.type === 'submenu' && sub.label).toBe('Download')
    expect(
      sub.type === 'submenu' && sub.entries.map((e) => e.type === 'command' && e.command.id),
    ).toEqual(['b', 'c'])
  })
})

describe('Modal', () => {
  test('focuses the preferred control, traps Escape, closes on backdrop and restores focus', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const onClose = vi.fn()
    const v = await render(
      <Modal title="Hello" onClose={onClose} wide className="extra">
        <button>First</button>
        <button data-autofocus>Preferred</button>
      </Modal>,
    )
    const dialog = v.$('[role=dialog]')!
    expect(dialog.className).toBe('ed-dialog wide extra')
    expect(dialog.getAttribute('aria-labelledby')).toBe(v.$('h2')!.id)
    expect(document.activeElement?.textContent).toBe('Preferred')
    const esc = await key(document.activeElement!, 'Escape')
    expect(esc.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    await key(document.activeElement!, 'Tab')
    await mouse(dialog, 'mousedown')
    expect(onClose).toHaveBeenCalledTimes(1) // inside the dialog: not a backdrop press
    await mouse(v.$('.ed-overlay')!, 'mousedown')
    expect(onClose).toHaveBeenCalledTimes(2)
    await click(v.button('Close'))
    expect(onClose).toHaveBeenCalledTimes(3)
    await v.unmount()
    expect(document.activeElement).toBe(opener)
  })

  test('without a preferred control focuses the first focusable control in the body', async () => {
    const v = await render(
      <Modal title="Plain" onClose={() => {}}>
        <input aria-label="Name" />
      </Modal>,
    )
    expect(document.activeElement).toBe(v.$('input'))
  })
})

describe('MenuPopup', () => {
  function setup(extra: Partial<Command> = {}) {
    const ran: string[] = []
    const run = (id: string) => () => void ran.push(id)
    const list = [
      cmd({ id: 'apple', label: 'Apple', group: 'a', run: run('apple'), shortcut: 'Mod+B', icon: Bold }),
      cmd({ id: 'banana', label: 'Banana', group: 'a', checked: () => true, run: run('banana') }),
      cmd({ id: 'cherry', label: 'Cherry', group: 'a', checked: () => 'mixed', run: run('cherry') }),
      cmd({
        id: 'date',
        label: 'Date',
        group: 'a',
        enabled: () => 'Not today',
        run: run('date'),
        ...extra,
      }),
      cmd({ id: 'pdf', label: 'PDF', group: 'b', submenu: 'Export', run: run('pdf') }),
      cmd({ id: 'png', label: 'PNG', group: 'b', submenu: 'Export', run: run('png') }),
    ]
    const registry = registryWith(list)
    const entries = menuEntries(registry.all(), () => true)
    return { ran, registry, entries }
  }

  test('renders states, runs enabled items by click or keyboard and ignores disabled ones', async () => {
    const { ran, registry, entries } = setup()
    const onRun = vi.fn((c: Command) => void c.run())
    const onClose = vi.fn()
    const v = await render(
      <MenuPopup entries={entries} registry={registry} label="Things" onRun={onRun} onClose={onClose} />,
    )
    const apple = v.$('[data-command=apple]')!
    expect(document.activeElement).toBe(apple)
    expect(apple.getAttribute('aria-keyshortcuts')).toBeTruthy()
    expect(apple.querySelector('kbd')!.textContent).toBeTruthy()
    expect(apple.querySelector('svg')).not.toBeNull() // icon
    expect(v.$('[data-command=banana]')!.getAttribute('role')).toBe('menuitemcheckbox')
    expect(v.$('[data-command=banana]')!.getAttribute('aria-checked')).toBe('true')
    expect(v.$('[data-command=cherry]')!.getAttribute('aria-checked')).toBe('mixed')
    expect(v.$('[data-command=cherry] .ed-menu-check')!.textContent).toBe('–')
    const date = v.$('[data-command=date]')!
    expect(date.getAttribute('aria-disabled')).toBe('true')
    expect(date.title).toBe('Not today')
    expect(date.querySelector('.ed-menu-reason')!.textContent).toBe('Not today')
    await click(date)
    await key(date, 'Enter')
    expect(onRun).not.toHaveBeenCalled()
    await key(apple, ' ')
    await click(v.$('[data-command=banana]')!)
    expect(ran).toEqual(['apple', 'banana'])
    await key(apple, 'x') // another key on an item does nothing
    expect(onRun).toHaveBeenCalledTimes(2)
  })

  test('arrow keys, type-ahead, Escape, Tab and Left/Right close reasons', async () => {
    const { registry, entries } = setup()
    const onClose = vi.fn()
    const v = await render(
      <MenuPopup
        entries={entries}
        registry={registry}
        label="Things"
        onRun={() => {}}
        onClose={onClose}
        focusLast
      />,
    )
    const menu = v.$('[role=menu]')!
    expect(document.activeElement?.textContent).toContain('Export')
    await key(document.activeElement!, 'Home')
    expect(document.activeElement).toBe(v.$('[data-command=apple]'))
    await key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(v.$('[data-command=banana]'))
    await key(document.activeElement!, 'd')
    expect(document.activeElement).toBe(v.$('[data-command=date]'))
    await key(document.activeElement!, 'a') // wraps around
    expect(document.activeElement).toBe(v.$('[data-command=apple]'))
    await key(document.activeElement!, 'a', { ctrlKey: true }) // modifiers: no type-ahead
    expect(document.activeElement).toBe(v.$('[data-command=apple]'))
    await key(menu, 'Escape')
    await key(menu, 'Tab')
    await key(v.$('[data-command=apple]')!, 'ArrowLeft')
    await key(v.$('[data-command=apple]')!, 'ArrowRight')
    expect(onClose.mock.calls.map((c) => c[0])).toEqual(['escape', 'tab', 'left', 'right'])
    // A press outside the menu (not on an opener) closes it.
    const outside = document.createElement('div')
    document.body.append(outside)
    await mouse(outside, 'mousedown')
    const opener = document.createElement('button')
    opener.setAttribute('data-menu-opener', '')
    document.body.append(opener)
    await mouse(opener, 'mousedown')
    await mouse(v.$('[data-command=apple]')!, 'mousedown')
    expect(onClose.mock.calls.map((c) => c[0])).toEqual(['escape', 'tab', 'left', 'right', 'outside'])
  })

  test('submenus open by hover, click or keyboard and return focus or pass the close reason on', async () => {
    const { ran, registry, entries } = setup()
    const onClose = vi.fn()
    const v = await render(
      <MenuPopup
        entries={entries}
        registry={registry}
        label="Things"
        onRun={(c) => void c.run()}
        onClose={onClose}
      />,
    )
    const opener = v.$('[aria-haspopup=menu]')!
    expect(opener.getAttribute('aria-expanded')).toBe('false')
    await mouse(opener, 'mouseover')
    expect(v.$('.ed-menu-flyout')).not.toBeNull()
    await mouse(v.$('.ed-submenu')!, 'mouseout', { relatedTarget: document.body })
    expect(v.$('.ed-menu-flyout')).toBeNull()
    await click(opener)
    expect(v.$('.ed-menu-flyout')).not.toBeNull()
    expect(document.activeElement).toBe(v.$('[data-command=pdf]'))
    // Left closes the flyout and focuses its opener in the parent menu.
    await key(document.activeElement!, 'ArrowLeft')
    expect(v.$('.ed-menu-flyout')).toBeNull()
    expect(document.activeElement).toBe(opener)
    expect(onClose).not.toHaveBeenCalled()
    // ArrowRight on the opener opens the flyout instead of closing the parent.
    await key(opener, 'ArrowRight')
    expect(v.$('.ed-menu-flyout')).not.toBeNull()
    await key(document.activeElement!, 'Escape')
    expect(document.activeElement).toBe(opener)
    await key(opener, 'Enter')
    await key(document.activeElement!, 'Tab')
    expect(onClose).toHaveBeenCalledWith('tab')
    await key(opener, ' ')
    await key(opener, 'q') // other keys on the opener are left to the menu (type-ahead)
    await click(v.$('[data-command=png]')!)
    expect(ran).toEqual(['png'])
  })
})

describe('MenuButton', () => {
  test('opens by click or arrows, runs a command and restores focus, closes on Escape', async () => {
    const run = vi.fn()
    const registry = registryWith([cmd({ id: 'one', label: 'One' }), cmd({ id: 'two', label: 'Two' })])
    const entries = menuEntries(registry.all(), () => true)
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    const v = await render(
      <MenuButton label="More" entries={entries} registry={registry} onRun={run}>
        …
      </MenuButton>,
    )
    const button = v.$('button')!
    expect(button.className).toBe('flat')
    await mouse(button, 'mousedown')
    await click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await click(v.$('[data-command=two]')!)
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ id: 'two' }))
    expect(v.$('[role=menu]')).toBeNull()
    expect(document.activeElement).toBe(field)
    await key(button, 'ArrowUp')
    expect(document.activeElement).toBe(v.$('[data-command=two]'))
    await key(document.activeElement!, 'Escape')
    expect(v.$('[role=menu]')).toBeNull()
    expect(document.activeElement).toBe(button)
    await key(button, 'ArrowDown')
    expect(document.activeElement).toBe(v.$('[data-command=one]'))
    await click(button) // toggles closed
    expect(v.$('[role=menu]')).toBeNull()
    await key(button, 'x')
    expect(v.$('[role=menu]')).toBeNull()
    await click(button)
    await mouse(document.body, 'mousedown')
    expect(v.$('[role=menu]')).toBeNull()
  })
})

describe('MenuBar', () => {
  test('menu order per kind', () => {
    expect(menuOrder('doc')).toEqual(['file', 'edit', 'view', 'insert', 'format', 'tools', 'help'])
    expect(menuOrder('sheet')).toContain('data')
    expect(menuOrder('slides')).toEqual(expect.arrayContaining(['slide', 'arrange']))
  })

  function setup() {
    const ran: string[] = []
    const registry = registryWith([
      cmd({ id: 'file.a', label: 'Alpha', menu: 'file', run: () => void ran.push('a') }),
      cmd({ id: 'edit.b', label: 'Beta', menu: 'edit' }),
      cmd({ id: 'data.c', label: 'Gamma', menu: 'data' }),
      cmd({ id: 'help.d', label: 'Delta', menu: 'help', hidden: true }),
    ])
    return { ran, registry }
  }

  test('shows only menus with visible commands and moves between them with arrows', async () => {
    const { registry } = setup()
    const v = await render(<MenuBar registry={registry} kind="sheet" onRun={() => {}} />)
    const menus = v.$$('[role=menubar] > div > [role=menuitem]')
    expect(menus.map((m) => m.textContent)).toEqual(['File', 'Edit', 'Data'])
    expect(menus.map((m) => m.tabIndex)).toEqual([0, -1, -1])
    menus[0].focus()
    await key(menus[0], 'ArrowRight')
    expect(document.activeElement).toBe(menus[1])
    await key(menus[1], 'End')
    expect(document.activeElement).toBe(menus[2])
    await key(menus[2], 'a') // other keys are ignored by the bar
    expect(document.activeElement).toBe(menus[2])
  })

  test('opens, switches with Left/Right and hover, runs, and closes with Escape or Tab', async () => {
    const { ran, registry } = setup()
    const onRun = vi.fn((c: Command) => void c.run())
    const doc = document.createElement('input')
    document.body.append(doc)
    doc.focus()
    const v = await render(<MenuBar registry={registry} kind="sheet" onRun={onRun} />)
    const file = v.$('[data-menu=file]')!
    await mouse(file, 'mousedown')
    await click(file)
    expect(file.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(v.$('[data-command="file.a"]'))
    // With a menu open the bar itself ignores arrows (the popup handles them).
    await key(v.$('[role=menubar]')!, 'ArrowRight')
    await key(document.activeElement!, 'ArrowRight')
    expect(v.$('[data-menu=edit]')!.getAttribute('aria-expanded')).toBe('true')
    await key(document.activeElement!, 'ArrowLeft')
    await key(document.activeElement!, 'ArrowLeft') // wraps to the last menu
    expect(v.$('[data-menu=data]')!.getAttribute('aria-expanded')).toBe('true')
    await mouse(v.$('[data-menu=file]')!, 'mouseover')
    expect(file.getAttribute('aria-expanded')).toBe('true')
    await click(v.$('[data-command="file.a"]')!)
    expect(ran).toEqual(['a'])
    expect(document.activeElement).toBe(doc) // selection restored before running
    // Hovering with no menu open does nothing.
    await mouse(v.$('[data-menu=edit]')!, 'mouseover')
    expect(v.$('[role=menu]')).toBeNull()
    // Keyboard: ArrowUp opens on the last item, Escape returns to the menu button.
    await key(file, 'ArrowUp')
    expect(document.activeElement).toBe(v.$('[data-command="file.a"]'))
    await key(document.activeElement!, 'Escape')
    expect(v.$('[role=menu]')).toBeNull()
    expect(document.activeElement).toBe(file)
    // Escape on the closed menu button restores the document focus.
    await key(file, 'Escape')
    expect(document.activeElement).toBe(doc)
    await key(file, 'Escape') // nothing to restore
    // Tab closes and restores focus.
    await key(file, 'Enter')
    await key(document.activeElement!, 'Tab')
    expect(v.$('[role=menu]')).toBeNull()
    // Clicking the open menu's button closes it; an outside press closes too.
    await key(file, ' ')
    await click(file)
    expect(v.$('[role=menu]')).toBeNull()
    await key(file, 'ArrowDown')
    await mouse(document.body, 'mousedown')
    expect(v.$('[role=menu]')).toBeNull()
  })
})

describe('stateful parent', () => {
  test('a menu re-renders checked state when the registry bumps', async () => {
    function Host() {
      const [registry] = useState(() => {
        const r = new CommandRegistry()
        let on = false
        r.register([
          cmd({
            id: 'toggle',
            label: 'Toggle',
            menu: 'view',
            checked: () => on,
            run: () => void (on = !on),
          }),
        ])
        return r
      })
      return <MenuBar registry={registry} kind="doc" onRun={(c) => void registry.run(c.id)} />
    }
    const v = await render(<Host />)
    await click(v.$('[data-menu=view]')!)
    expect(v.$('[data-command=toggle]')!.getAttribute('aria-checked')).toBe('false')
    await click(v.$('[data-command=toggle]')!)
    await settle()
    await click(v.$('[data-menu=view]')!)
    expect(v.$('[data-command=toggle]')!.getAttribute('aria-checked')).toBe('true')
    await act(async () => {})
  })
})
