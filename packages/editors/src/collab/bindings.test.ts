// @vitest-environment jsdom
// Remote caret labels: above the caret normally, inside the line in a table's first row, where the
// scrolling table wrapper (overflow-x: auto) would clip a label above the table.
import { describe, expect, test } from 'vitest'
import type { Node as PMNode } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import type { Peer } from '../session/types'
import { toRelPos } from '../review/anchors'
import { inFirstTableRow, peerDecorations } from './bindings'
import { docSchema, parseDoc } from './text'

const para = (id: string, text: string) => ({
  type: 'paragraph',
  attrs: { id },
  content: [{ type: 'text', text }],
})
const cell = (id: string, text: string) => ({ type: 'tableCell', content: [para(id, text)] })
const doc = parseDoc(docSchema(), {
  type: 'doc',
  content: [
    para('b0', 'Intro'),
    {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('c1', 'Name'), cell('c2', 'Role')] },
        { type: 'tableRow', content: [cell('c3', 'Ann'), cell('c4', 'Lead')] },
      ],
    },
  ],
})

function posOf(d: PMNode, text: string) {
  let found = -1
  d.descendants((n, pos) => {
    if (found < 0 && n.isText && n.text === text) found = pos
  })
  return found
}

function peerAt(text: string, name: string): Peer {
  const rel = toRelPos(doc, posOf(doc, text) + 1)!
  return {
    client: name,
    user: name,
    name,
    color: '#7dd3fc',
    selection: { tab: 't1', anchor: rel, head: rel },
  }
}

function labels(peers: Peer[]) {
  const view = new EditorView(document.createElement('div'), {
    state: EditorState.create({ doc }),
    decorations: () => peerDecorations(doc, 't1', peers),
  })
  const out = [...view.dom.querySelectorAll<HTMLElement>('.live-caret-label')].map((l) => ({
    name: l.textContent,
    inside: l.classList.contains('is-inside'),
  }))
  view.destroy()
  return out
}

describe('remote caret labels', () => {
  test('finds the first row of a table', () => {
    expect(inFirstTableRow(doc, posOf(doc, 'Intro') + 1)).toBe(false)
    expect(inFirstTableRow(doc, posOf(doc, 'Name') + 1)).toBe(true)
    expect(inFirstTableRow(doc, posOf(doc, 'Role') + 2)).toBe(true)
    expect(inFirstTableRow(doc, posOf(doc, 'Ann') + 1)).toBe(false)
  })

  test('label inside the line in the first row, above the caret elsewhere', () => {
    expect(
      labels([peerAt('Intro', 'Ben'), peerAt('Name', 'Cleo'), peerAt('Lead', 'Dan')]).sort((a, b) =>
        a.name!.localeCompare(b.name!),
      ),
    ).toEqual([
      { name: 'Ben', inside: false },
      { name: 'Cleo', inside: true },
      { name: 'Dan', inside: false },
    ])
  })
})
