// Harness for the DocEditor tests that need to change the session model from outside the editor
// (remote edits, restores) and to observe undo/redo. Not a test file and excluded from coverage.
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import type { Capabilities, Item } from '../../../contracts/src/client'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import { applyOps, type Op } from '../model/ops'
import type { DocFile } from '../model/v2'
import type { AnchorAdapter, EditorHost, EditorSession, Location, Transaction } from '../session/types'
import { SlotsContext, type PanelSpec, type ShellSlots } from '../shell/slots'
import { DocEditor } from './Editor'
import { docFile, fullCaps, testItem, testState } from './editor.test-utils'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export type Mount5Options = {
  file?: DocFile
  caps?: Partial<Capabilities>
  readOnly?: boolean
  items?: Item[]
  live?: EditorSession<DocFile>['live']
  /** Location returned by session undo/redo (default: the first tab). */
  location?: (which: 'undo' | 'redo', model: DocFile) => Location | undefined
}

export type Mounted5 = {
  container: HTMLDivElement
  registry: CommandRegistry
  model: () => DocFile
  applied: Transaction[]
  undoCalls: string[]
  anchors: () => AnchorAdapter | null
  panels: Map<string, PanelSpec>
  notify: ReturnType<typeof vi.fn<(m: string, a?: { label: string; run: () => void }) => void>>
  openPanel: ReturnType<typeof vi.fn<(id: string | null) => void>>
  host: EditorHost
  editor: () => Editor
  run: (id: string, arg?: string) => Promise<void>
  /** Apply operations to the model as if they came from elsewhere (not through the editor). */
  push: (ops: Op[]) => Promise<void>
  /** Re-render with different session options (caps, readOnly, live). */
  rerender: (o: Partial<Pick<Mount5Options, 'caps' | 'readOnly' | 'live'>>) => Promise<void>
  renderPanel: (id: string) => Promise<HTMLDivElement>
  /** Render the latest status-bar content an owner set (for example 'doc-stats'). */
  renderStatus: (owner: string) => Promise<HTMLDivElement>
  unmount: () => Promise<void>
}

export async function mount5(opts: Mount5Options = {}): Promise<Mounted5> {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  const container = document.createElement('div')
  container.setAttribute('data-editor-root', '')
  document.body.appendChild(container)
  const registry = new CommandRegistry()
  const panels = new Map<string, PanelSpec>()
  const notify = vi.fn<(m: string, a?: { label: string; run: () => void }) => void>()
  const openPanel = vi.fn<(id: string | null) => void>()
  const status = new Map<string, ReactNode>()
  const slots: ShellSlots = {
    setStatus: (owner, content) => void (content ? status.set(owner, content) : status.delete(owner)),
    registerPanel: (panel) => {
      panels.set(panel.id, panel)
      return () => panels.delete(panel.id)
    },
    openPanel,
    activePanel: null,
    setFind: () => {},
    openFind: () => {},
    notify,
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
  const out = {
    model: () => initial,
    applied: [] as Transaction[],
    undoCalls: [] as string[],
    push: (_ops: Op[]) => {},
    setOpts: (_o: Partial<Mount5Options>) => {},
  }

  function Host() {
    const [model, setModel] = useState(initial)
    const [o, setO] = useState<Partial<Mount5Options>>({
      caps: opts.caps,
      readOnly: opts.readOnly,
      live: opts.live,
    })
    out.setOpts = (x) => setO((prev) => ({ ...prev, ...x }))
    const [stack, setStack] = useState<{ undo: Op[][]; redo: Op[][] }>({ undo: [], redo: [] })
    out.model = () => model
    out.push = (ops) => setModel((m) => applyOps(m, ops).root)
    const step = (which: 'undo' | 'redo') => {
      out.undoCalls.push(which)
      const list = stack[which]
      const last = list[list.length - 1]
      if (!last) return undefined
      setModel((m) => {
        const r = applyOps(m, last)
        setStack((s) =>
          which === 'undo'
            ? { undo: s.undo.slice(0, -1), redo: [...s.redo, r.inverse] }
            : { undo: [...s.undo, r.inverse], redo: s.redo.slice(0, -1) },
        )
        return r.root
      })
      return opts.location ? opts.location(which, model) : { tab: model.tabs[0].id }
    }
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
      undo: () => step('undo'),
      redo: () => step('redo'),
      canUndo: stack.undo.length > 0,
      canRedo: stack.redo.length > 0,
      caps: { ...fullCaps, ...o.caps } as Capabilities,
      readOnly: o.readOnly ?? false,
      save: { kind: 'idle' },
      sessionId: 's1',
      live: o.live,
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
  const root: Root = createRoot(container)
  await act(async () => root.render(wrap(createElement(Host))))
  await act(async () => new Promise((r) => setTimeout(r, 0)))
  const extra: { root: Root; el: HTMLDivElement }[] = []
  return {
    container,
    registry,
    model: () => out.model(),
    applied: out.applied,
    undoCalls: out.undoCalls,
    anchors: () => adapter,
    panels,
    notify,
    openPanel,
    host,
    editor: () => (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor,
    run: (id, arg) => act(async () => void (await registry.run(id, arg))),
    push: (ops) => act(async () => out.push(ops)),
    rerender: (x) => act(async () => out.setOpts(x)),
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
    renderStatus: async (owner) => {
      const el = document.createElement('div')
      document.body.appendChild(el)
      const r = createRoot(el)
      await act(async () => r.render(wrap(status.get(owner) ?? null)))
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
}
