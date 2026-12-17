// DOM helpers for shell and review component tests (jsdom + createRoot + act). Excluded from coverage.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export type View = {
  container: HTMLDivElement
  root: Root
  rerender: (node: ReactNode) => Promise<void>
  unmount: () => Promise<void>
  $: <T extends HTMLElement = HTMLElement>(selector: string) => T | null
  $$: <T extends HTMLElement = HTMLElement>(selector: string) => T[]
  /** First button (or role=menuitem etc.) whose trimmed text content equals or contains `text`. */
  button: (text: string, selector?: string) => HTMLButtonElement
}

const mounted = new Set<View>()

export async function render(node: ReactNode): Promise<View> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(node))
  const view: View = {
    container,
    root,
    rerender: async (next) => {
      await act(async () => root.render(next))
    },
    unmount: async () => {
      if (!mounted.has(view)) return
      mounted.delete(view)
      await act(async () => root.unmount())
      container.remove()
    },
    $: (selector) => container.querySelector(selector),
    $$: (selector) => Array.from(container.querySelectorAll(selector)),
    button: (text, selector = 'button') => {
      const all = Array.from(container.querySelectorAll<HTMLButtonElement>(selector))
      const hit =
        all.find((b) => (b.textContent ?? '').trim() === text) ??
        all.find((b) => (b.textContent ?? '').includes(text)) ??
        all.find((b) => b.getAttribute('aria-label') === text)
      if (!hit) throw new Error('No button "' + text + '" in ' + container.innerHTML.slice(0, 2000))
      return hit
    },
  }
  mounted.add(view)
  return view
}

/** Unmount everything rendered with render() (call in afterEach). */
export async function cleanup() {
  for (const v of [...mounted]) await v.unmount()
}

/** Let pending promises settle inside act (works with real or fake timers). */
export async function settle(rounds = 10) {
  await act(async () => {
    for (let i = 0; i < rounds; i++) await Promise.resolve()
  })
}

export async function click(el: Element) {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
  await settle()
}

export async function mouse(el: Element, type: string, init: MouseEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
  })
}

export async function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  let ev!: KeyboardEvent
  await act(async () => {
    ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
    el.dispatchEvent(ev)
  })
  return ev
}

/** Set an input/textarea/select value the way React notices, then fire input + change. */
export async function type(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

export async function submit(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await settle()
}
