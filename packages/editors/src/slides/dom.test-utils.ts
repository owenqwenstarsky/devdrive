// Shared DOM helpers for slides tests (jsdom): mounting with createRoot + act, pointer and key events,
// form-field input, and a full SlidesEditor harness with an in-memory session, registry and shell slots.
// Plain TypeScript (no JSX) so the coverage excludes match it as a *.test-utils.ts file.
import { act, createElement, useEffect, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { Item } from '../../../contracts/src/client'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import type { SlidesFile } from '../model/v2'
import type { AnchorAdapter, EditorHost } from '../session/types'
import { SlotsContext, type FindAdapter, type PanelSpec, type ShellSlots } from '../shell/slots'
import { SlidesEditor } from './Editor'
import { mockSession, type MockSession } from './testkit'

export function actEnvironment() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
}

/** Images "load" on the next microtask with a 4:3 natural size. */
export function stubImages(width = 1600, height = 1200) {
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    naturalWidth = width
    naturalHeight = height
    set src(_: string) {
      queueMicrotask(() => this.onload?.())
    }
  }
  vi.stubGlobal('Image', FakeImage)
}

const roots: Root[] = []

/** Mount into a fresh `.editor-root` host appended to the body. */
export function mount(node: ReactNode) {
  const host = document.createElement('div')
  host.className = 'editor-root'
  host.dataset.kind = 'slides'
  host.setAttribute('data-editor-root', '')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(node))
  return host
}

/** Unmount everything mounted with `mount` and clear the body (call from afterEach). */
export function unmountAll() {
  act(() => roots.splice(0).forEach((r) => r.unmount()))
  document.body.innerHTML = ''
}

export function pointer(
  el: Element | Window,
  type: string,
  x: number,
  y: number,
  extra: Record<string, unknown> = {},
) {
  const Ctor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
  act(() => {
    el.dispatchEvent(
      new Ctor(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra }),
    )
  })
}

export function drag(
  el: Element,
  stage: Element | Window,
  from: [number, number],
  to: [number, number],
  steps = 4,
  extra: Record<string, unknown> = {},
) {
  pointer(el, 'pointerdown', from[0], from[1], extra)
  for (let i = 1; i <= steps; i++)
    pointer(
      stage,
      'pointermove',
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
      extra,
    )
  pointer(stage, 'pointerup', to[0], to[1], extra)
}

export function key(el: Element | Window | Document, k: string, opts: KeyboardEventInit = {}) {
  let ev!: KeyboardEvent
  act(() => {
    ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts })
    el.dispatchEvent(ev)
  })
  return ev
}

export function click(el: Element | null | undefined, opts: MouseEventInit = {}) {
  if (!el) throw new Error('click: no element')
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...opts }))
  })
}

/** Set a form control's value through the native setter and fire input + change (React listens). */
export function setValue(el: Element | null | undefined, value: string | boolean) {
  if (!el) throw new Error('setValue: no element')
  act(() => {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      // A dispatched click toggles the box (jsdom runs activation behaviour) and React reads the new state.
      if (el.checked !== !!value) el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return
    }
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, String(value))
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

/** Fire a bare event (blur, focus, change, animationend…) inside act. */
export function fire(
  el: Element | Window | Document,
  type: string,
  init: EventInit = { bubbles: true },
) {
  act(() => {
    el.dispatchEvent(new Event(type, init))
  })
}

export function buttonNamed(root: ParentNode, name: string | RegExp) {
  return Array.from(root.querySelectorAll('button')).find((b) => {
    const label = `${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('title') ?? ''} ${b.textContent ?? ''}`
    return typeof name === 'string' ? label.includes(name) : name.test(label)
  })
}

export function paste(target: Element, data: Record<string, string>, files: File[] = []) {
  const e = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'clipboardData', {
    value: {
      getData: (t: string) => data[t] ?? '',
      setData: () => {},
      types: Object.keys(data),
      files,
      items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
    },
  })
  act(() => void target.dispatchEvent(e))
  return e
}

/** Give an element a layout box (jsdom has none). */
export function setRect(el: Element, left: number, top: number, width: number, height: number) {
  ;(el as HTMLElement).getBoundingClientRect = () =>
    ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect
}

/** Re-render when the mock session changes (the shell does this for real sessions). */
export function useSessionVersion(session: MockSession) {
  const [, setV] = useState(0)
  useEffect(() => {
    const l = () => setV((v) => v + 1)
    session.listeners.add(l)
    return () => void session.listeners.delete(l)
  }, [session])
}

/** Run a few rounds of microtasks/timers inside act. */
export async function flush(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

export const IMAGE_ID = '00000000-0000-4000-8000-0000000000b1'
export const item = (over: Partial<Item>): Item =>
  ({
    id: '00000000-0000-4000-8000-0000000000a1',
    name: 'Pitch.slides',
    parent: null,
    kind: 'slides',
    owner: 'u1',
    level: 3,
    head: 1,
    size: 0,
    updated: '2026-12-01',
    trashed: null,
    star: false,
    tags: [],
    ...over,
  }) as Item

export type EditorHarness = ReturnType<typeof setupEditor>

/** Mount the full SlidesEditor with an in-memory session, a real command registry and fake slots. */
export function setupEditor(
  file: SlidesFile,
  opts: {
    readOnly?: boolean
    slots?: Partial<ShellSlots>
    host?: Partial<EditorHost>
    pickAsset?: ShellSlots['pickAsset'] | null
  } = {},
) {
  const session = mockSession(file, { readOnly: opts.readOnly })
  const registry = new CommandRegistry()
  const panels = new Map<string, PanelSpec>()
  const opened: (string | null)[] = []
  const status = new Map<string, ReactNode>()
  const notes: { message: string; action?: { label: string; run: () => void } }[] = []
  let find: FindAdapter | null = null
  let anchors: AnchorAdapter | null = null
  let findOpened: (boolean | undefined)[] = []
  const slots: ShellSlots = {
    setStatus: (owner, content) =>
      void (content == null ? status.delete(owner) : status.set(owner, content)),
    registerPanel: (p) => {
      panels.set(p.id, p)
      return () => void panels.delete(p.id)
    },
    openPanel: (id) => void opened.push(id),
    activePanel: null,
    setFind: (a) => void (find = a),
    openFind: (r) => void findOpened.push(r),
    notify: (message, action) => void notes.push({ message, action }),
    pickAsset:
      opts.pickAsset === null
        ? undefined
        : (opts.pickAsset ??
          (async () => ({ id: IMAGE_ID, name: 'Harbour.jpg', head: 1, kind: 'file' }))),
    ...opts.slots,
  }
  const host = {
    item: item({}),
    state: { items: [item({ id: IMAGE_ID, name: 'Harbour.jpg', kind: 'file' })] },
    go: vi.fn(),
    run: vi.fn(async () => {}),
    refresh: vi.fn(async () => {}),
    share: vi.fn(),
    ...opts.host,
  } as unknown as EditorHost
  function App() {
    useSessionVersion(session)
    return createElement(
      RegistryContext.Provider,
      { value: registry },
      createElement(
        SlotsContext.Provider,
        { value: slots },
        createElement(SlidesEditor, { host, session, setAnchors: (a) => void (anchors = a) }),
      ),
    )
  }
  const el = mount(createElement(App))
  const run = async (id: string, arg?: string) => {
    let ok = false
    await act(async () => {
      ok = await registry.run(id, arg)
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    return ok
  }
  /**
   * Render a registered panel into its own host. It re-renders (from the editor's latest render
   * function) on session changes and on `refreshPanels()` (after editor-only state such as selection).
   */
  const panelRefreshers = new Set<() => void>()
  const panel = (id: string) => {
    if (!panels.get(id)) throw new Error(`panel ${id} not registered`)
    function Panel() {
      useSessionVersion(session)
      const [, setTick] = useState(0)
      useEffect(() => {
        const r = () => setTick((t) => t + 1)
        panelRefreshers.add(r)
        return () => void panelRefreshers.delete(r)
      }, [])
      return (panels.get(id)?.render() ?? null) as ReactNode
    }
    return mount(createElement(Panel))
  }
  const refreshPanels = () => act(() => panelRefreshers.forEach((r) => r()))
  const stage = () => el.querySelector<HTMLElement>('.sl-stage')!
  return {
    session,
    registry,
    panels,
    opened,
    notes,
    status,
    el,
    host,
    run,
    panel,
    refreshPanels,
    stage,
    find: () => find,
    findOpened: () => findOpened,
    resetFindOpened: () => void (findOpened = []),
    anchors: () => anchors,
  }
}
