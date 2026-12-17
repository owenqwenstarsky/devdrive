// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  CommandRegistry,
  RegistryContext,
  searchCommands,
  shortcutsOf,
  useCommands,
  useRegistry,
  useRegistryVersion,
  type Command,
} from './registry'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const c = (id: string, label: string, extra: Partial<Command> = {}): Command => ({
  id,
  label,
  scope: 'global',
  run: () => {},
  ...extra,
})

let root: Root | null = null
let host: HTMLDivElement | null = null
function mount(node: React.ReactNode) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(node))
}
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

describe('registry state and run', () => {
  test('comment-only commands explain themselves, enabled() reasons block running', async () => {
    const r = new CommandRegistry()
    const run = vi.fn()
    r.register([
      c('comment.add', 'Comment', { requires: 'comment', run }),
      c('edit.blocked', 'Blocked', { enabled: () => 'Select a cell first', run }),
    ])
    r.can = (need) => need === 'view'
    expect(r.state(r.get('comment.add')!)).toBe('You can’t comment on this file')
    r.can = () => true
    expect(r.state(r.get('edit.blocked')!)).toBe('Select a cell first')
    expect(await r.run('edit.blocked')).toBe(false)
    expect(await r.run('missing')).toBe(false)
    expect(await r.run('comment.add', 'arg')).toBe(true)
    expect(run).toHaveBeenCalledWith('arg')
  })

  test('all() lists fallbacks only while no primary command shares their ID; unregister ignores re-owned IDs', () => {
    const r = new CommandRegistry()
    const listener = vi.fn()
    const off = r.subscribe(listener)
    r.register([c('a', 'A fallback'), c('b', 'B fallback')], undefined, { fallback: true })
    const offFirst = r.register([c('a', 'A primary')])
    r.register([c('a', 'A newer primary')])
    expect(r.all().map((x) => x.label)).toEqual(['A newer primary', 'B fallback'])
    // The first owner no longer owns 'a', so unregistering it keeps the newer command.
    offFirst()
    expect(r.get('a')!.label).toBe('A newer primary')
    const before = r.snapshot()
    expect(listener).toHaveBeenCalled()
    off()
    r.bump()
    expect(r.snapshot()).toBe(before + 1)
    expect(listener).toHaveBeenCalledTimes(4)
  })

  test('shortcutsOf lists the primary shortcut first and skips missing ones', () => {
    expect(shortcutsOf(c('x', 'X'))).toEqual([])
    expect(shortcutsOf(c('x', 'X', { shortcut: 'Mod+B', shortcuts: ['Ctrl+B'] }))).toEqual([
      'Mod+B',
      'Ctrl+B',
    ])
    expect(shortcutsOf(c('x', 'X', { shortcuts: ['F2'] }))).toEqual(['F2'])
  })

  test('search ranks exact, prefix, alias-prefix and other matches and searches submenus', () => {
    const list = [
      c('z', 'Insert zebra', { submenu: 'Animals' }),
      c('b', 'Border', { aliases: ['frame'] }),
      c('f', 'Frame'),
      c('p', 'Frame picture'),
      c('o', 'Outline', { aliases: ['a frame line'] }),
    ]
    expect(searchCommands(list, 'frame').map((x) => x.id)).toEqual(['f', 'p', 'b', 'o'])
    expect(searchCommands(list, 'animals').map((x) => x.id)).toEqual(['z'])
    expect(searchCommands(list, '   ')).toHaveLength(5)
    expect(searchCommands(list, 'nothing here')).toEqual([])
  })
})

describe('React bindings', () => {
  test('useRegistry throws outside a provider', () => {
    function Bare() {
      useRegistry()
      return null
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => mount(<Bare />)).toThrow('Command registry missing')
    spy.mockRestore()
  })

  test('useCommands registers proxies that read the latest closures and unregisters on unmount', async () => {
    const r = new CommandRegistry()
    const seen: number[] = []
    let setCount!: (n: number) => void
    function Owner({ fallback }: { fallback?: boolean }) {
      const [count, set] = useState(0)
      setCount = set
      useCommands(
        [
          c('count.bold', 'Bold ' + count, {
            enabled: count > 1 ? () => 'Too many' : undefined,
            checked: () => (count % 2 ? 'mixed' : count > 0),
            value: () => String(count),
            options: () => [{ value: String(count), label: 'n' + count }],
            run: (arg) => void seen.push(count + Number(arg ?? 0)),
          }),
          c('count.plain', 'Plain'),
        ],
        { fallback },
      )
      return null
    }
    function Watcher() {
      const v = useRegistryVersion()
      return <span data-testid="v">{v}</span>
    }
    mount(
      <RegistryContext.Provider value={r}>
        <Owner />
        <Watcher />
      </RegistryContext.Provider>,
    )
    const bold = r.get('count.bold')!
    const plain = r.get('count.plain')!
    expect(bold.label).toBe('Bold 0')
    expect(bold.checked!()).toBe(false)
    expect(bold.value!()).toBe('0')
    expect(bold.options!()).toEqual([{ value: '0', label: 'n0' }])
    expect(bold.enabled!()).toBe(true)
    expect(plain.checked).toBeUndefined()
    expect(plain.value).toBeUndefined()
    expect(plain.options).toBeUndefined()
    expect(plain.enabled!()).toBe(true)

    act(() => setCount(1))
    // Same IDs: the registered proxy is reused but reads the new closure.
    expect(r.get('count.bold')).toBe(bold)
    expect(bold.label).toBe('Bold 1')
    expect(bold.checked!()).toBe('mixed')
    await act(async () => void (await r.run('count.bold', '10')))
    expect(seen).toEqual([11])
    const version = Number(host!.querySelector('[data-testid="v"]')!.textContent)
    expect(version).toBeGreaterThan(0)

    act(() => setCount(2))
    expect(bold.enabled!()).toBe('Too many')
    expect(await r.run('count.bold')).toBe(false)

    act(() => root!.unmount())
    root = null
    expect(r.get('count.bold')).toBeUndefined()
  })

  test('fallback registrations yield to primary commands', () => {
    const r = new CommandRegistry()
    r.register([c('count.plain', 'Editor plain')])
    function Owner() {
      useCommands([c('count.plain', 'Shell plain')], { fallback: true })
      return null
    }
    mount(
      <RegistryContext.Provider value={r}>
        <Owner />
      </RegistryContext.Provider>,
    )
    expect(r.get('count.plain')!.label).toBe('Editor plain')
    expect(r.all()).toHaveLength(1)
  })

  test('proxies tolerate live commands that lose optional fields or disappear', () => {
    const r = new CommandRegistry()
    let setStage!: (n: number) => void
    function Owner() {
      const [stage, set] = useState(0)
      setStage = set
      const list =
        stage === 0
          ? [c('x', 'X rich', { checked: () => true, value: () => 'v', options: () => [] })]
          : stage === 1
            ? [c('x', 'X plain')]
            : [c('y', 'Y')]
      useCommands(list)
      return null
    }
    mount(
      <RegistryContext.Provider value={r}>
        <Owner />
      </RegistryContext.Provider>,
    )
    const x = r.get('x')!
    expect(x.checked!()).toBe(true)
    act(() => setStage(1))
    // Same IDs: the proxy stays registered and reads the plain command, which lacks the fields.
    expect(r.get('x')).toBe(x)
    expect(x.label).toBe('X plain')
    expect(x.checked!()).toBe(false)
    expect(x.value!()).toBe('')
    expect(x.options!()).toEqual([])
    act(() => setStage(2))
    expect(r.get('x')).toBeUndefined()
    expect(r.get('y')!.label).toBe('Y')
    // A stale proxy resolves through the command it was created from.
    expect(x.label).toBe('X rich')
    expect(x.checked!()).toBe(true)
  })
})
