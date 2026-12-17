// @vitest-environment jsdom
// The live provider with a ProseMirror editor attached to a Docs tab through the text extension:
// local typing is sent as steps, remote steps and cursors reach the editor, rejected text resets
// the editor, and the channel keeps unsent steps when the editor goes away.
import { afterEach, describe, expect, test } from 'vitest'
import type { AnyExtension } from '@tiptap/core'
import type { Plugin } from '@tiptap/pm/state'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import { applyOps, getPath, set, type Op } from '../model/ops'
import type { NativeFile } from '../model/v2'
import type { LiveSession } from '../session/types'
import { toRelPos } from '../review/anchors'
import { connectLive, type ConnectOptions } from './provider'
import {
  docFile,
  flushMicrotasks,
  manualClock,
  richDoc,
  schema,
  scriptedTransport,
  textOf,
  typeAt,
} from './live.test-utils'
import { parseDoc, sendableSteps } from './text'
import type { RoomEvent } from './transport'

const views: EditorView[] = []
afterEach(() => {
  for (const v of views.splice(0)) if (!v.isDestroyed) v.destroy()
})

function setup(opts: Partial<ConnectOptions> = {}, file: NativeFile = docFile('Hello')) {
  const net = scriptedTransport()
  const time = manualClock()
  const log = {
    state: null as LiveSession | null,
    remote: [] as Op[][],
    recovery: [] as { local: NativeFile; reason: string }[],
  }
  let model = file
  const p = connectLive({
    item: 'f1',
    kind: 'doc',
    client: 'me',
    user: { id: 'u1', handle: 'u1' },
    base: file,
    head: 1,
    transport: net.transport,
    clock: time.clock,
    random: () => 0.5,
    backoff: { base: 100, max: 1000 },
    onRemote: (ops) => {
      log.remote.push(ops)
      model = applyOps(model, ops).root
    },
    onState: (s) => (log.state = s),
    onReset: (f) => (model = f),
    onRecovery: (local, reason) => log.recovery.push({ local, reason }),
    ...opts,
  })
  return { p, net, time, log, model: () => model }
}

const hello = (seq = 0): RoomEvent => ({
  type: 'hello',
  generation: 1,
  seq,
  peers: [],
  edit: true,
  checkpoint: 0,
})

/** Mount a bare ProseMirror view with the live extension's plugins (as Tiptap would). */
function mount(ext: unknown, text = 'Hello') {
  const config = (ext as AnyExtension).config as { addProseMirrorPlugins: () => Plugin[] }
  const plugins = config.addProseMirrorPlugins.call({})
  const view = new EditorView(document.createElement('div'), {
    state: EditorState.create({ doc: parseDoc(schema, richDoc(text)), plugins }),
  })
  views.push(view)
  return view
}

const type = (view: EditorView, pos: number, text: string) =>
  view.dispatch(view.state.tr.insertText(text, pos))

describe('live text with an attached editor', () => {
  test('typing is sent as steps and confirmed by the sequenced update', async () => {
    const s = setup()
    s.net.emit(hello())
    await flushMicrotasks()
    const view = mount(s.p.session().textExtension!('t1'))
    view.hasFocus = () => true
    type(view, 6, '!')
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(1)
    const u = s.net.next()
    expect(u.req.text).toMatchObject({ tab: 't1', version: 0 })
    // The caret position is shared as presence.
    expect(s.net.presence.at(-1)).toMatchObject({
      client: 'me',
      location: { tab: 't1' },
      selection: { tab: 't1', anchor: { block: 'b1' } },
    })
    u.resolve({ ok: true, generation: 1, seq: 1 })
    s.net.emit({
      type: 'update',
      generation: 1,
      seq: 1,
      user: 'u1',
      client: 'me',
      clientSeq: 1,
      text: u.req.text,
    })
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(0)
    // Attached editors are updated directly, not through onRemote.
    expect(s.log.remote).toEqual([])
    expect(view.state.doc.textContent).toBe('Hello!')
  })

  test('remote steps are rebased under local typing and remote cursors are drawn', async () => {
    const s = setup()
    s.net.emit(hello())
    await flushMicrotasks()
    const view = mount(s.p.session().textExtension!('t1'))
    s.net.emit({ type: 'access', edit: false })
    type(view, 6, '!')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    s.net.emit({
      type: 'update',
      generation: 1,
      seq: 1,
      user: 'u2',
      client: 'other',
      clientSeq: 1,
      text: { tab: 't1', version: 0, steps: typeAt(richDoc('Hello'), 1, '>') },
    })
    await flushMicrotasks()
    expect(view.state.doc.textContent).toBe('>Hello!')
    // The local caret stays with its text.
    expect(view.state.selection.from).toBe(4)
    const at = toRelPos(view.state.doc, 2)!
    s.net.emit({
      type: 'presence',
      peer: {
        client: 'other',
        user: 'u2',
        name: 'Ann',
        color: '#3fc58a',
        selection: { tab: 't1', anchor: at, head: toRelPos(view.state.doc, 5)! },
      },
    })
    await flushMicrotasks()
    expect(view.dom.querySelector('.live-caret-label')?.textContent).toBe('Ann')
    expect(view.dom.querySelector('.live-selection')).not.toBeNull()
    // Cursors refresh on document changes too; another tab's cursor is not drawn.
    s.net.emit({
      type: 'presence',
      peer: {
        client: 'other',
        user: 'u2',
        name: 'Ann',
        color: '#3fc58a',
        selection: { tab: 't2', anchor: at, head: at },
      },
    })
    await flushMicrotasks()
    expect(view.dom.querySelector('.live-caret-label')).toBeNull()
    type(view, 1, 'x')
    expect(view.dom.querySelector('.live-caret-label')).toBeNull()
  })

  test('rejected text resets the editor to the shared text', async () => {
    const s = setup()
    s.net.emit(hello())
    await flushMicrotasks()
    const view = mount(s.p.session().textExtension!('t1'))
    type(view, 6, '!')
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'too_large', message: 'too big' })
    await flushMicrotasks()
    expect(view.state.doc.textContent).toBe('Hello')
    expect(textOf((s.log.recovery[0].local as { tabs: { doc: unknown }[] }).tabs[0].doc)).toBe('Hello!')
    // The editor already shows the shared text, so no model update is emitted.
    expect(s.log.remote).toEqual([])
    expect(s.p.session().pending).toBe(0)
  })

  test('closing the editor keeps unsent steps; a new editor picks them up and sends them', async () => {
    const s = setup()
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.emit({ type: 'access', edit: false })
    const ext = s.p.session().textExtension!('t1')
    const first = mount(ext)
    type(first, 6, '?')
    first.destroy()
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(1)
    const [snap] = s.p.pendingState().text
    expect(textOf(snap.base)).toBe('Hello')
    // A full replacement while the steps are unsent offers a recovery copy.
    s.net.emit({
      type: 'hello',
      generation: 1,
      seq: 2,
      peers: [],
      edit: true,
      checkpoint: 0,
      file: docFile('Other'),
    })
    await flushMicrotasks()
    expect(s.log.recovery.map((r) => r.reason)).toEqual(['replaced'])
    expect(textOf(getPath(s.model(), ['tabs', 't1', 'doc']))).toBe('Other')
    expect(s.p.session().pending).toBe(0)
  })

  test('mounting with unsent steps schedules a send; a second editor starts without them', async () => {
    const s = setup()
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.emit({ type: 'access', edit: false })
    const ext = s.p.session().textExtension!('t1')
    const a = mount(ext)
    type(a, 6, '!')
    a.destroy()
    s.net.emit({ type: 'access', edit: true })
    const b = mount(ext, 'Hello!')
    expect(sendableSteps(b.state)?.steps).toHaveLength(1)
    // Plugins built while an editor is attached start without the attached editor's steps.
    const config = (ext as AnyExtension).config as { addProseMirrorPlugins: () => Plugin[] }
    const other = EditorState.create({
      doc: b.state.doc,
      plugins: config.addProseMirrorPlugins.call({}),
    })
    expect(sendableSteps(other)).toBeNull()
    await flushMicrotasks()
    expect(s.net.next().req.text!.tab).toBe('t1')
    b.destroy()
  })

  test('a restart resets attached editors without local work', async () => {
    const s = setup()
    s.net.emit(hello())
    await flushMicrotasks()
    const view = mount(s.p.session().textExtension!('t1'))
    // An unchanged reset leaves the editor alone.
    s.net.emit({ type: 'reset', generation: 2, seq: 1, file: docFile('Hello') })
    await flushMicrotasks()
    expect(view.state.doc.textContent).toBe('Hello')
    s.net.emit({ type: 'reset', generation: 3, seq: 1, file: docFile('Restored') })
    await flushMicrotasks()
    expect(view.state.doc.textContent).toBe('Restored')
    expect(s.log.recovery).toEqual([])
    // A restore without the tab drops its channel (and a later one starts fresh).
    s.net.emit({ type: 'reset', generation: 4, seq: 1, file: docFile('X', ['t9']) })
    await flushMicrotasks()
    expect(view.state.doc.textContent).toBe('Restored')
    expect(s.p.session().textExtension!('t1')).not.toBeUndefined()
  })

  test('local work in another channel is kept in the recovery copy', async () => {
    const s = setup({}, docFile('Hello', ['t1', 't2']))
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.emit({ type: 'access', edit: false })
    // A channel for a tab that is not loaded contributes nothing.
    s.p.session().textExtension!('gone')
    const view = mount(s.p.session().textExtension!('t2'))
    type(view, 1, '#')
    s.p.send([set(['tabs', 't1', 'title'], 'Renamed')])
    s.net.emit({ type: 'reset', generation: 2, seq: 1, file: docFile('Restored', ['t1', 't2']) })
    await flushMicrotasks()
    const local = s.log.recovery[0].local as { tabs: { title: string; doc: unknown }[] }
    expect(local.tabs[0].title).toBe('Renamed')
    expect(textOf(local.tabs[1].doc)).toBe('#Hello')
  })
})
