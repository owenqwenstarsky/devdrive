// Helpers for rendering single Docs components (dialogs, popovers) around a headless editor.
// Not a test file and excluded from coverage.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { AnyExtension } from '@tiptap/core'
import type { Editor } from '@tiptap/react'
import type { RichNode } from '../model/richtext'
import { makeEditor } from './testing'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export type Rendered = {
  el: HTMLDivElement
  root: Root
  rerender: (node: ReactElement) => Promise<void>
  unmount: () => Promise<void>
}

/** Render `node` into a fresh container attached to the document. */
export async function render(node: ReactElement): Promise<Rendered> {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(node))
  return {
    el,
    root,
    rerender: async (n) => act(async () => root.render(n)),
    unmount: async () => {
      await act(async () => root.unmount())
      el.remove()
    },
  }
}

const hosts = new WeakMap<Editor, Element>()

/** A headless editor attached to the document (so focus and DOM queries work). */
export function attachedEditor(content?: RichNode, extra: AnyExtension[] = []): Editor {
  const e = makeEditor(content, extra) as unknown as Editor
  const host = e.view.dom.parentElement ?? e.view.dom
  document.body.appendChild(host)
  hosts.set(e, host)
  return e
}

/** Destroy an editor made by `attachedEditor` (if still alive) and detach its element. */
export function dispose(e: Editor) {
  if (!e.isDestroyed) e.destroy()
  hosts.get(e)?.remove()
}

/** Dispatch a keydown on `el` inside act. */
export const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
  })

/** Submit a form inside act. */
export const submit = (form: Element | null) =>
  act(async () => {
    if (!form) throw new Error('submit: form missing')
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })

/** Positions of nodes of `type` in document order. */
export function nodePositions(e: Editor, type: string) {
  const out: number[] = []
  e.state.doc.descendants((n, pos) => {
    if (n.type.name === type) out.push(pos)
  })
  return out
}
