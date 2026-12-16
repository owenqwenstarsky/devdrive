import { describe, expect, test } from 'vitest'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { Step } from '@tiptap/pm/transform'
import { history, undo } from '@tiptap/pm/history'
import {
  applySteps,
  collab,
  docSchema,
  getVersion,
  parseDoc,
  receiveDetached,
  receiveTransaction,
  restoreUnconfirmed,
  sendableSteps,
  unconfirmedFrom,
} from './text'
import { Transform } from '@tiptap/pm/transform'

const schema = docSchema()
const start = () =>
  parseDoc(schema, {
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { id: 'b1' }, content: [{ type: 'text', text: 'Hello world' }] },
    ],
  })

/** A minimal central authority: accepts steps only at the current version. */
function authority() {
  let doc = start()
  const log: { steps: unknown[]; client: string }[] = []
  return {
    get version() {
      return log.length
    },
    get doc() {
      return doc
    },
    receive(version: number, steps: Step[], client: string) {
      if (version !== log.length) return false
      const r = applySteps(
        schema,
        doc,
        steps.map((s) => s.toJSON()),
      )
      if (!r.ok) return false
      doc = r.doc
      log.push({ steps: steps.map((s) => s.toJSON()), client })
      return true
    },
    since(v: number) {
      return log.slice(v)
    },
  }
}

function peer(id: string) {
  let state = EditorState.create({ doc: start(), plugins: [history(), collab({ version: 0 })] })
  return {
    id,
    get state() {
      return state
    },
    apply(fn: (s: EditorState) => import('@tiptap/pm/state').Transaction) {
      state = state.apply(fn(state))
    },
    sync(server: ReturnType<typeof authority>) {
      // Pull, rebase, push until the server accepts.
      for (let i = 0; i < 5; i++) {
        const v = getVersion(state)
        for (const [n, entry] of server.since(v).entries()) {
          const steps = entry.steps.map((s) => Step.fromJSON(state.schema, s as never))
          state = state.apply(
            receiveTransaction(state, steps, entry.client === id ? steps.length : 0, v + n + 1, {
              mapSelectionBackward: true,
            }),
          )
        }
        const sendable = sendableSteps(state)
        if (!sendable) return
        if (server.receive(sendable.version, sendable.steps, id)) continue
      }
    },
  }
}

describe('central-authority text collaboration', () => {
  test('concurrent splits and typing converge after rebasing', () => {
    const server = authority()
    const a = peer('a'),
      b = peer('b')
    a.apply((s) => s.tr.split(6))
    b.apply((s) => s.tr.insertText('!', 12))
    b.apply((s) => s.tr.split(4))
    a.sync(server)
    b.sync(server)
    a.sync(server)
    expect(a.state.doc.eq(b.state.doc)).toBe(true)
    expect(a.state.doc.eq(server.doc)).toBe(true)
    expect(a.state.doc.textBetween(0, a.state.doc.content.size, '|')).toBe('Hel|lo| world!')
    expect(sendableSteps(a.state)).toBeNull()
  })

  test('remote steps are not added to local history: undo reverts only local typing', () => {
    const server = authority()
    const a = peer('a'),
      b = peer('b')
    a.apply((s) => s.tr.insertText('A ', 1))
    a.sync(server)
    b.sync(server)
    b.apply((s) => s.tr.insertText(' B', s.doc.content.size - 1))
    b.sync(server)
    a.sync(server)
    expect(a.state.doc.textContent).toBe('A Hello world B')
    let state = a.state
    undo(state, (tr) => (state = state.apply(tr)))
    expect(state.doc.textContent).toBe('Hello world B')
  })

  test('selection maps backward over remote inserts at the caret', () => {
    const server = authority()
    const a = peer('a'),
      b = peer('b')
    a.apply((s) => s.tr.setSelection(TextSelection.create(s.doc, 6)))
    b.apply((s) => s.tr.insertText('XX', 6))
    b.sync(server)
    a.sync(server)
    expect(a.state.selection.from).toBe(6)
  })

  test('detached documents rebase unconfirmed steps over remote ones', () => {
    const doc = start()
    const local = new Transform(doc).insert(1, schema.text('Hey '))
    const remote = new Transform(doc).insert(12, schema.text('!'))
    const r = receiveDetached(local.doc, unconfirmedFrom(local), remote.steps, 0)
    expect(r.doc.textContent).toBe('Hey Hello world!')
    expect(r.unconfirmed).toHaveLength(1)
    // Own steps coming back confirm without changing the document.
    const own = receiveDetached(
      r.doc,
      r.unconfirmed,
      r.unconfirmed.map((u) => u.step),
      1,
    )
    expect(own.unconfirmed).toHaveLength(0)
    expect(own.doc.textContent).toBe('Hey Hello world!')
  })

  test('journaled steps restore against their base document', () => {
    const doc = start()
    const tr = new Transform(doc).insert(1, schema.text('Saved '))
    const r = restoreUnconfirmed(
      schema,
      doc,
      tr.steps.map((s) => s.toJSON()),
    )
    expect(r.doc.textContent).toBe('Saved Hello world')
    expect(r.steps[0].inverted.apply(r.doc).doc!.eq(doc)).toBe(true)
  })

  test('applySteps refuses unknown or failing steps without partial effects', () => {
    const doc = start()
    expect(applySteps(schema, doc, [{ stepType: 'nope' }]).ok).toBe(false)
    expect(applySteps(schema, doc, [{ stepType: 'replace', from: 500, to: 500 }]).ok).toBe(false)
    expect(applySteps(schema, doc, []).ok).toBe(false)
  })
})
