// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { Editor, type AnyExtension } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import type { DocFile } from '../../../packages/editors/src/model/v2'
import { docExtensions } from '../../../packages/editors/src/docs/extensions'
import { MemoryNetwork } from '../../../packages/editors/src/collab/transport'
import { client, docFile, ITEM, room, settle, type Client } from './harness.test-utils'
import type { CollabServer } from './server'

const editors: Editor[] = []
afterEach(() => {
  for (const e of editors.splice(0)) e.destroy()
})

function mount(c: Client) {
  const ext = c.state!.textExtension!('t1') as AnyExtension
  const editor = new Editor({
    element: document.createElement('div'),
    // The Docs editor's own extension list, as the server's schema uses.
    extensions: docExtensions({ extra: [ext] }),
    content: (c.model as DocFile).tabs[0].doc,
  })
  // What the Docs editor does: mirror text into the session model without broadcasting it.
  editor.on('update', () => {
    const doc = c.model as DocFile
    c.model = {
      ...doc,
      tabs: doc.tabs.map((t) => (t.id === 't1' ? { ...t, doc: editor.getJSON() as never } : t)),
    }
  })
  editors.push(editor)
  return editor
}

async function pair(net?: MemoryNetwork) {
  const { server, store } = room(docFile('Hello world'))
  const a = client(server, 'alice', docFile('Hello world'))
  const b = client(server, 'bob', docFile('Hello world'), { net })
  await settle()
  return { server, store, a, b, ea: mount(a), eb: mount(b) }
}

const text = (e: Editor) => e.state.doc.textBetween(0, e.state.doc.content.size, '|')
async function serverDoc(server: CollabServer) {
  return ((await server.rooms.get(ITEM))!.file() as DocFile).tabs[0].doc
}

describe('Docs text through the room', () => {
  test('concurrent paragraph splits converge in editors, models and the server', async () => {
    const { server, a, b, ea, eb } = await pair()
    // Alice splits after "Hello"; Bob types at the end and splits after "Hel" at the same time.
    ea.commands.setTextSelection(6)
    ea.commands.splitBlock()
    eb.commands.setTextSelection(12)
    eb.commands.insertContent('!')
    eb.commands.setTextSelection(4)
    eb.commands.splitBlock()
    await settle(80)
    expect(ea.state.doc.toJSON()).toEqual(eb.state.doc.toJSON())
    expect(text(ea)).toBe('Hel|lo| world!')
    expect(await serverDoc(server)).toEqual(ea.state.doc.toJSON())
    expect((a.model as DocFile).tabs[0].doc).toEqual((b.model as DocFile).tabs[0].doc)
    expect(a.state?.pending).toBe(0)
    expect(b.state?.pending).toBe(0)
  })

  test('local undo reverts only local text after remote edits', async () => {
    const { ea, eb } = await pair()
    ea.commands.setTextSelection(1)
    ea.commands.insertContent('A ')
    await settle(40)
    eb.commands.setTextSelection(eb.state.doc.content.size - 1)
    eb.commands.insertContent(' B')
    await settle(40)
    expect(text(ea)).toBe('A Hello world B')
    ea.commands.undo()
    await settle(40)
    expect(text(ea)).toBe('Hello world B')
    expect(text(eb)).toBe('Hello world B')
  })

  test('typing while offline is sent after reconnecting and rebased over remote text', async () => {
    const net = new MemoryNetwork()
    const { server, b, ea, eb } = await pair(net)
    net.setOnline(false)
    await settle()
    eb.commands.setTextSelection(1)
    eb.commands.insertContent('Offline ')
    ea.commands.setTextSelection(ea.state.doc.content.size - 1)
    ea.commands.insertContent(' online')
    await settle(40)
    expect(b.state?.pending).toBeGreaterThan(0)
    expect(b.provider.pendingState().text).toHaveLength(1)
    net.setOnline(true)
    await settle(80)
    expect(text(ea)).toBe('Offline Hello world online')
    expect(text(eb)).toBe(text(ea))
    expect(await serverDoc(server)).toEqual(ea.state.doc.toJSON())
  })

  test('tabs without an editor still receive text through the session model', async () => {
    const { server } = room(docFile('Hello'))
    const a = client(server, 'alice', docFile('Hello'))
    const b = client(server, 'bob', docFile('Hello'))
    await settle()
    const ea = mount(a)
    ea.commands.setTextSelection(6)
    ea.commands.insertContent(' there')
    await settle(40)
    expect((b.model as DocFile).tabs[0].doc).toEqual(ea.state.doc.toJSON())
  })

  test('remote cursors render as labeled decorations', async () => {
    const { a, ea, eb } = await pair()
    ea.view.focus()
    ea.view.dispatch(ea.state.tr.setSelection(TextSelection.create(ea.state.doc, 2, 4)))
    // jsdom has no focus tracking for contenteditable; share the selection directly.
    a.state!.setPresence({
      selection: { tab: 't1', anchor: { block: 'b1', offset: 1 }, head: { block: 'b1', offset: 3 } },
    })
    await settle(40)
    const label = eb.view.dom.querySelector('.live-caret-label')
    expect(label?.textContent).toBe('alice')
    expect(eb.view.dom.querySelector('.live-selection')).not.toBeNull()
  })
})
