// Small helpers for rendering single Docs components in jsdom (not a test file, excluded from coverage).
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import { SlotsContext, type ShellSlots } from '../shell/slots'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export type Rendered = {
  container: HTMLDivElement
  root: Root
  rerender: (node: ReactNode) => Promise<void>
  unmount: () => Promise<void>
}

/** Render `node` into a fresh container attached to the document, inside optional providers. */
export async function render(
  node: ReactNode,
  opts: { registry?: CommandRegistry; slots?: Partial<ShellSlots> } = {},
): Promise<Rendered> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const slots: ShellSlots = {
    setStatus: () => {},
    registerPanel: () => () => {},
    openPanel: () => {},
    activePanel: null,
    setFind: () => {},
    openFind: () => {},
    notify: () => {},
    ...opts.slots,
  }
  const wrap = (child: ReactNode) =>
    createElement(
      RegistryContext.Provider,
      { value: opts.registry ?? new CommandRegistry() },
      createElement(SlotsContext.Provider, { value: slots }, child),
    )
  await act(async () => root.render(wrap(node)))
  return {
    container,
    root,
    rerender: (n) => act(async () => root.render(wrap(n))),
    unmount: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

/** Rectangle helper (x, y, width, height). */
export const rect = (x: number, y: number, w: number, h: number) => new DOMRect(x, y, w, h)

/** Fire a pointer-ish mouse event (jsdom lacks a full PointerEvent constructor in places). */
export function pointer(
  target: EventTarget,
  type: string,
  init: MouseEventInit & { button?: number } = {},
) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init })
  target.dispatchEvent(e)
  return e
}

/** Fire a keydown event. */
export function key(target: EventTarget, k: string, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  return e
}
