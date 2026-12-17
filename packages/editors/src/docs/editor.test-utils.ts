// Shared harness for Docs UI tests: mounts the real DocEditor (jsdom, in memory) over a session that
// applies operation transactions to JSON with a simple undo stack, plus a fake registry and shell slots.
// Not a test file and excluded from coverage.
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import type { Capabilities, Item, State } from '../../../contracts/src/client'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import { blankDoc } from '../model/defaults'
import { applyOps, type Op } from '../model/ops'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import type { AnchorAdapter, EditorHost, EditorSession, Transaction } from '../session/types'
import { SlotsContext, type PanelSpec, type PickedAsset, type ShellSlots } from '../shell/slots'
import { DocEditor } from './Editor'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export const fullCaps: Capabilities = {
  level: 2,
  view: true,
  comment: true,
  suggest: true,
  edit: true,
  accept: true,
  share: false,
  owner: false,
  copy: true,
  download: true,
  present: true,
} as Capabilities

export const testItem: Item = {
  id: '00000000-0000-4000-8000-00000000d0c1',
  name: 'Notes',
  parent: null,
  kind: 'doc',
  owner: 'u1',
  level: 2,
  head: 1,
  size: 0,
  updated: '2026-12-01',
  trashed: null,
  star: false,
  tags: [],
}

export function testState(items: Item[] = []): State {
  return {
    me: { handle: 'ann', email: 'ann@example.com', id: 'u1', admin: false },
    items,
    instance: { name: 'DevDrive', banner: '', quota: 0, retention: 0 },
    usage: { max: 0, used: 0 },
    cursor: 0,
    next: null,
  } as State
}

/** A DocFile with one tab holding `content` (pageless unless `paged`). */
export function docFile(content: RichNode, opts: { paged?: boolean; tabs?: DocFile['tabs'] } = {}) {
  const f = blankDoc()
  f.page = { ...f.page, mode: opts.paged ? 'paged' : 'pageless' }
  f.tabs = opts.tabs ?? [{ id: 'tab1', title: 'Notes', doc: content }]
  return f
}

export type MountOptions = {
  file?: DocFile
  caps?: Partial<Capabilities>
  readOnly?: boolean
  items?: Item[]
  pickAsset?: ShellSlots['pickAsset']
  live?: EditorSession<DocFile>['live']
}

export type Mounted = {
  container: HTMLDivElement
  root: Root
  registry: CommandRegistry
  /** Latest model. */
  model: () => DocFile
  applied: Transaction[]
  anchors: () => AnchorAdapter | null
  panels: Map<string, PanelSpec>
  notify: ReturnType<typeof vi.fn<(m: string, a?: { label: string; run: () => void }) => void>>
  openPanel: ReturnType<typeof vi.fn<(id: string | null) => void>>
  openFind: ReturnType<typeof vi.fn<(replace?: boolean) => void>>
  setStatus: ReturnType<typeof vi.fn<(owner: string, content: ReactNode | null) => void>>
  host: EditorHost
  editor: () => Editor
  /** Run a registry command inside act. */
  run: (id: string, arg?: string) => Promise<void>
  /** Render a registered panel into a separate container (inside the same providers). */
  renderPanel: (id: string) => Promise<HTMLDivElement>
  unmount: () => Promise<void>
}

/** Mount the DocEditor. Remember to `await m.unmount()` in afterEach. */
export async function mountDocEditor(opts: MountOptions = {}): Promise<Mounted> {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  const container = document.createElement('div')
  container.setAttribute('data-editor-root', '')
  document.body.appendChild(container)
  const registry = new CommandRegistry()
  const panels = new Map<string, PanelSpec>()
  const notify = vi.fn<(m: string, a?: { label: string; run: () => void }) => void>()
  const openPanel = vi.fn<(id: string | null) => void>()
  const openFind = vi.fn<(replace?: boolean) => void>()
  const setStatus = vi.fn<(owner: string, content: ReactNode | null) => void>()
  const slots: ShellSlots = {
    setStatus,
    registerPanel: (panel) => {
      panels.set(panel.id, panel)
      return () => panels.delete(panel.id)
    },
    openPanel,
    activePanel: null,
    setFind: () => {},
    openFind,
    notify,
    ...(opts.pickAsset ? { pickAsset: opts.pickAsset } : {}),
  }
  const host: EditorHost = {
    item: testItem,
    state: testState(opts.items),
    go: vi.fn<(url: string) => void>(),
    run: async (fn) => void (await fn()),
    refresh: async () => {},
    share: () => {},
  }
  let adapter: AnchorAdapter | null = null
  const initial = opts.file ?? docFile({ type: 'doc', content: [{ type: 'paragraph' }] })
  const out = { model: () => initial, applied: [] as Transaction[] }

  function Host() {
    const [model, setModel] = useState(initial)
    const [stack, setStack] = useState<{ undo: Op[][]; redo: Op[][] }>({ undo: [], redo: [] })
    out.model = () => model
    const session: EditorSession<DocFile> = {
      model,
      apply: (tx) => {
        out.applied.push(tx)
        setModel((m) => {
          const r = applyOps(m, tx.ops)
          if (tx.history !== false) setStack((s) => ({ undo: [...s.undo, r.inverse], redo: [] }))
          return r.root
        })
      },
      undo: () => {
        const last = stack.undo[stack.undo.length - 1]
        if (!last) return undefined
        setModel((m) => {
          const r = applyOps(m, last)
          setStack((s) => ({ undo: s.undo.slice(0, -1), redo: [...s.redo, r.inverse] }))
          return r.root
        })
        return { tab: model.tabs[0].id }
      },
      redo: () => {
        const last = stack.redo[stack.redo.length - 1]
        if (!last) return undefined
        setModel((m) => {
          const r = applyOps(m, last)
          setStack((s) => ({ undo: [...s.undo, r.inverse], redo: s.redo.slice(0, -1) }))
          return r.root
        })
        return { tab: model.tabs[0].id }
      },
      canUndo: stack.undo.length > 0,
      canRedo: stack.redo.length > 0,
      caps: { ...fullCaps, ...opts.caps } as Capabilities,
      readOnly: opts.readOnly ?? false,
      save: { kind: 'idle' },
      sessionId: 's1',
      live: opts.live,
      onRemote: () => () => {},
    }
    return createElement(DocEditor, { host, session, setAnchors: (a) => (adapter = a) })
  }

  const wrap = (child: ReactNode) =>
    createElement(
      RegistryContext.Provider,
      { value: registry },
      createElement(SlotsContext.Provider, { value: slots }, child),
    )
  const root = createRoot(container)
  await act(async () => root.render(wrap(createElement(Host))))
  await act(async () => new Promise((r) => setTimeout(r, 0)))
  const extra: { root: Root; el: HTMLDivElement }[] = []

  const m: Mounted = {
    container,
    root,
    registry,
    model: () => out.model(),
    applied: out.applied,
    anchors: () => adapter,
    panels,
    notify,
    openPanel,
    openFind,
    setStatus,
    host,
    editor: () => (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor,
    run: (id, arg) => act(async () => void (await registry.run(id, arg))),
    renderPanel: async (id) => {
      const panel = panels.get(id)
      if (!panel) throw new Error('no panel ' + id)
      const el = document.createElement('div')
      document.body.appendChild(el)
      const r = createRoot(el)
      await act(async () => r.render(wrap(panel.render())))
      extra.push({ root: r, el })
      return el
    },
    unmount: async () => {
      for (const x of extra) {
        await act(async () => x.root.unmount())
        x.el.remove()
      }
      await act(async () => root.unmount())
      container.remove()
    },
  }
  return m
}

/** Positions where `text` starts in the editor's document. */
export function occurrences(e: Editor, text: string) {
  const found: number[] = []
  e.state.doc.descendants((n, pos) => {
    if (!n.isText) return
    for (let i = n.text!.indexOf(text); i >= 0; i = n.text!.indexOf(text, i + 1)) found.push(pos + i)
  })
  return found
}

/** Select the nth occurrence of `text`. */
export function selectText(e: Editor, text: string, nth = 0) {
  const from = occurrences(e, text)[nth]
  if (from === undefined) throw new Error('not found: ' + text)
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, from + text.length)))
}

export function caretAt(e: Editor, pos: number) {
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, pos)))
}

/** Flush pending effects/timers in act. */
export const flush = (ms = 0) => act(async () => new Promise((r) => setTimeout(r, ms)))

/** Click an element inside act. */
export const click = (el: Element | null | undefined) =>
  act(async () => {
    if (!el) throw new Error('click: element missing')
    ;(el as HTMLElement).click()
  })

/** Set a controlled input's value the way React notices, then fire input/change. */
export function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

export const type = (el: Element | null, value: string) =>
  act(async () => setValue(el as HTMLInputElement, value))

/** Find a button by its visible text or aria-label within `root`. */
export function button(root: ParentNode, label: string | RegExp): HTMLButtonElement | null {
  const all = [...root.querySelectorAll<HTMLButtonElement>('button')]
  const match = (s: string | null | undefined) =>
    s != null && (typeof label === 'string' ? s.trim() === label : label.test(s))
  return all.find((b) => match(b.textContent) || match(b.getAttribute('aria-label'))) ?? null
}

export type { PickedAsset }
