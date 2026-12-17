// Shared harness for sheet panel tests: render into a jsdom host with a SheetCtx built from an in-memory
// file, a real calc engine and vi.fn callbacks. `apply` really applies ops (model/ops) so tests can assert
// on the resulting file, and re-renders the panel with the new file. Not used by production code.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi, type Mock } from 'vitest'
import { applyOps, type Op } from '../model/ops'
import type { SheetFile } from '../model/v2'
import { createEngine } from './calc/graph'
import { sheetFrom, type SheetSpec } from './calc/testkit'
import { SheetCtx, type SheetContext } from './context'
import { single } from './selection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export type Harness = {
  el: HTMLElement
  ctx: () => SheetContext
  file: () => SheetFile
  apply: Mock<(ops: Op[], label: string) => boolean>
  /** Re-render with a context patch (merged over the current one). */
  update: (patch?: Partial<SheetContext>) => void
  unmount: () => void
}

let mounted: { root: Root; host: HTMLElement }[] = []

/** Unmount everything rendered by `mountPanel`/`renderNode` (call from afterEach). */
export function cleanup() {
  for (const m of mounted) {
    act(() => m.root.unmount())
    m.host.remove()
  }
  mounted = []
}

export function renderNode(node: ReactNode) {
  const host = document.createElement('div')
  host.className = 'editor-root'
  host.dataset.kind = 'sheet'
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(node))
  return { el: host, root }
}

/** Budget table on tab t0 ("Budget"): Category / Amount with three records in A1:B4. */
export function budgetFile(extra: SheetSpec = {}): SheetFile {
  return sheetFrom(
    {
      Budget: {
        A1: 'Category',
        B1: 'Amount',
        A2: 'Travel',
        B2: '1200',
        A3: 'Hardware',
        B3: '3400',
        A4: 'Travel',
        B4: '50',
      },
      ...extra,
    },
    { rows: 20, cols: 6 },
  )
}

/**
 * Mount `make()` inside a SheetCtx. The context's `apply` applies ops to the file and re-renders unless
 * `applyResult` is false (blocked edit). `tabIndex` picks ctx.tab.
 */
export function mountPanel(
  make: () => ReactNode,
  initial: SheetFile,
  patch: Partial<SheetContext> = {},
  opts: { applyResult?: boolean; tabIndex?: number } = {},
): Harness {
  let file = initial
  let extra: Partial<SheetContext> = { ...patch }
  let tabId = initial.tabs[opts.tabIndex ?? 0].id
  const apply = vi.fn((ops: Op[], _label: string) => {
    if (opts.applyResult === false) return false
    file = applyOps(file, ops).root
    rerender()
    return true
  })
  const base = {
    user: 'u1',
    owner: true,
    readOnly: false,
    canComment: true,
    selection: single(1, 1),
    select: vi.fn(),
    notify: vi.fn(),
    openPanel: vi.fn(),
    activeFilter: undefined,
    filterView: null,
    setFilterView: vi.fn(),
    localFilter: undefined,
    setLocalFilter: vi.fn(),
    chart: null,
    setChart: vi.fn(),
    pivot: null,
    setPivot: vi.fn(),
    drilldown: null,
    setDrilldown: vi.fn(),
    geometry: {
      rowTop: (r: number) => r * 24,
      colLeft: (c: number) => c * 100,
      rowHeight: () => 24,
      colWidth: () => 100,
      zoom: 1,
    },
  } satisfies Partial<SheetContext>
  let current!: SheetContext
  const build = (): SheetContext => {
    const tab = file.tabs.find((t) => t.id === tabId) ?? file.tabs[0]
    tabId = tab.id
    current = {
      ...base,
      file,
      tab,
      engine: createEngine(file),
      apply,
      ...extra,
    } as SheetContext
    return current
  }
  const { el, root } = renderNode(<SheetCtx.Provider value={build()}>{make()}</SheetCtx.Provider>)
  function rerender() {
    act(() => root.render(<SheetCtx.Provider value={build()}>{make()}</SheetCtx.Provider>))
  }
  return {
    el,
    ctx: () => current,
    file: () => file,
    apply,
    update: (p = {}) => {
      extra = { ...extra, ...p }
      if (p.file) file = p.file
      if (p.tab) tabId = p.tab.id
      rerender()
    },
    unmount: () => act(() => root.unmount()),
  }
}

// ---- DOM drivers ---------------------------------------------------------------------------------------

/** Set a controlled input/textarea value the way React notices it. */
export function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

export function selectOption(el: HTMLSelectElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

export function toggle(el: HTMLInputElement) {
  act(() => el.click())
}

export function click(el: Element | null | undefined) {
  if (!el) throw new Error('click: element missing')
  act(() => (el as HTMLElement).click())
}

export function submit(form: HTMLFormElement | null) {
  if (!form) throw new Error('submit: form missing')
  act(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}

export function keyDown(el: Element, key: string, init: KeyboardEventInit = {}) {
  act(() =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })),
  )
}

/** First button whose trimmed text (or aria-label) equals/matches `name`. */
export function button(root: ParentNode, name: string | RegExp): HTMLButtonElement {
  const all = [...root.querySelectorAll<HTMLButtonElement>('button')]
  const hit = all.find((b) => {
    const label = (b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '').trim()
    const texts = [b.getAttribute('aria-label') ?? '', (b.textContent ?? '').trim()]
    return typeof name === 'string' ? texts.includes(name) : name.test(label)
  })
  if (!hit)
    throw new Error(
      `button ${String(name)} not found among: ${all.map((b) => b.textContent?.trim() || b.getAttribute('aria-label')).join(', ')}`,
    )
  return hit
}

export function queryButton(root: ParentNode, name: string | RegExp): HTMLButtonElement | undefined {
  try {
    return button(root, name)
  } catch {
    return undefined
  }
}

/** Control labelled by a <label> containing `text` (wrapping label) or with aria-label `text`. */
export function field<T extends HTMLElement = HTMLInputElement>(
  root: ParentNode,
  text: string | RegExp,
): T {
  const match = (s: string | null | undefined) =>
    s != null && (typeof text === 'string' ? s.trim().startsWith(text) : text.test(s))
  for (const c of root.querySelectorAll<HTMLElement>('input, select, textarea')) {
    if (match(c.getAttribute('aria-label'))) return c as T
  }
  for (const label of root.querySelectorAll('label')) {
    if (!match(label.textContent)) continue
    const inner = label.querySelector('input, select, textarea')
    if (inner) return inner as T
    const forId = label.getAttribute('for')
    if (forId) {
      const target = (label.ownerDocument ?? document).getElementById(forId)
      if (target) return target as T
    }
  }
  throw new Error(`field ${String(text)} not found`)
}

export function lastCall<T extends unknown[]>(fn: Mock<(...a: T) => unknown>): T {
  const calls = fn.mock.calls
  if (!calls.length) throw new Error('mock not called')
  return calls[calls.length - 1] as T
}
