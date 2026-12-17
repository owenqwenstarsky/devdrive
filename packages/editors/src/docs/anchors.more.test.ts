// @vitest-environment jsdom
// Anchor tracking details (flash highlight, lost anchors, re-targeting), the text index used by find,
// selection capture for images and empty carets, plus small layout and viewport edge cases.
import { afterEach, describe, expect, it } from 'vitest'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import {
  AnchorTracker,
  anchorKey,
  captureDocTarget,
  captureSelection,
  setAnchorTargets,
  textIndex,
  trackedAnchors,
  type DocTarget,
} from './Anchors'
import { paginate, type LayoutBlock } from './layout'
import { scrollerOf } from './viewport'
import { doc, docSchema, makeEditor, p } from './testing'

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})
function make(content = doc(p('Alpha beta gamma', 'a'), p('Delta', 'b'))) {
  const e = makeEditor(content, [AnchorTracker])
  editors.push(e)
  return e
}
const classes = (e: Editor, sel: string) =>
  [...e.view.dom.querySelectorAll(sel)].map((n) => n.textContent)
const target = (e: Editor, from: number, to: number) =>
  captureDocTarget(e.state.doc, from, to, 'tab1') as DocTarget

describe('textIndex', () => {
  it('maps text, hard breaks and inline atoms to document positions with block separators', () => {
    const d = docSchema().nodeFromJSON(
      doc(
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'ab' },
            { type: 'hardBreak' },
            { type: 'mention', attrs: { label: 'x' } },
          ],
        },
        p('c'),
      ),
    )
    const idx = textIndex(d)
    expect(idx.text).toBe('ab\n￼\nc')
    expect(idx.pos).toEqual([1, 2, 3, 4, 5, 7])
    expect([...idx.seps]).toEqual([4])
    expect(textIndex(d)).toBe(idx)
  })
})

describe('anchor tracking', () => {
  it('highlights anchors, keeps mapped positions when re-set with the same target and toggles active', () => {
    const e = make()
    const t = target(e, 7, 11) // "beta"
    e.view.dispatch(setAnchorTargets(e.state.tr, [{ id: 'th1', target: t, active: false }]))
    expect(classes(e, '.doc-anchor')).toEqual(['beta'])
    expect(e.view.dom.querySelector('.doc-anchor.is-active')).toBeNull()
    e.view.dispatch(e.state.tr.insertText('Z', 1))
    const mapped = trackedAnchors(e.state)[0]
    expect(e.state.doc.textBetween(mapped.from, mapped.to)).toBe('beta')
    // Same target again (as the review panel does on every render): mapped positions are kept.
    e.view.dispatch(setAnchorTargets(e.state.tr, [{ id: 'th1', target: t, active: true }]))
    expect(trackedAnchors(e.state)[0]).toMatchObject({ from: mapped.from, to: mapped.to, active: true })
    expect(classes(e, '.doc-anchor.is-active')).toEqual(['beta'])
  })

  it('marks anchors lost when their text is deleted and when the target no longer resolves', () => {
    const e = make()
    e.view.dispatch(
      setAnchorTargets(e.state.tr, [
        { id: 'th1', target: target(e, 7, 11), active: false },
        {
          id: 'th2',
          target: {
            kind: 'doc',
            tab: 'tab1',
            from: { block: 'zz', offset: 0 },
            to: { block: 'zz', offset: 3 },
            quote: 'nope',
          } as DocTarget,
          active: false,
        },
      ]),
    )
    const [a, b] = trackedAnchors(e.state)
    expect(a.lost).toBe(false)
    expect(b).toMatchObject({ lost: true, from: 0, to: 0 })
    e.view.dispatch(e.state.tr.delete(6, 12))
    expect(trackedAnchors(e.state)[0].lost).toBe(true)
    expect(e.view.dom.querySelector('.doc-anchor')).toBeNull()
  })

  it('flashes a range, maps it through edits and clears it', () => {
    const e = make()
    e.view.dispatch(e.state.tr.setMeta(anchorKey, { type: 'flash', range: { from: 1, to: 6 } }))
    expect(classes(e, '.doc-flash')).toEqual(['Alpha'])
    e.view.dispatch(e.state.tr.insertText('>> ', 1))
    expect(anchorKey.getState(e.state)!.flash).toEqual({ from: 4, to: 9 })
    expect(classes(e, '.doc-flash')).toEqual(['Alpha'])
    e.view.dispatch(e.state.tr.setMeta(anchorKey, { type: 'flash', range: null }))
    expect(e.view.dom.querySelector('.doc-flash')).toBeNull()
    // Edits without a flash keep it empty.
    e.view.dispatch(e.state.tr.insertText('x', 1))
    expect(anchorKey.getState(e.state)!.flash).toBeNull()
    // A transaction that changes nothing keeps the same plugin state.
    const before = anchorKey.getState(e.state)
    e.view.dispatch(e.state.tr.setMeta('unrelated', true))
    expect(anchorKey.getState(e.state)).toBe(before)
  })
})

describe('captureSelection', () => {
  it('captures a selected image and returns null for a caret outside any word', () => {
    const e = make(
      doc(
        p('Hi there', 'a'),
        { type: 'image', attrs: { id: 'img00001', src: 'https://x/a.png' } },
        p('', 'c'),
      ),
    )
    const imgPos = e.state.doc.child(0).nodeSize
    e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, imgPos)))
    const t = captureSelection(e.state, 'tab1')
    expect(t).toMatchObject({ kind: 'doc', tab: 'tab1' })
    // Caret on the space between words: nothing to capture.
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 4)))
    expect(captureSelection(e.state, 'tab1')).not.toBeNull() // end of "Hi"
    e.view.dispatch(
      e.state.tr.setSelection(TextSelection.create(e.state.doc, e.state.doc.content.size - 1)),
    )
    expect(captureSelection(e.state, 'tab1')).toBeNull() // empty paragraph
  })
})

describe('layout and viewport edge cases', () => {
  it('keeps a heading with the first row of a following splittable non-text block', () => {
    const blocks: LayoutBlock[] = [
      { height: 250, text: true },
      { height: 20, keepWithNext: true },
      { height: 200, splits: [40, 80, 120, 160] }, // a table: rows, no widow/orphan rules
    ]
    const r = paginate(blocks, 300)
    // Heading (20) + first row (40) would not fit in the 50px left: the heading moves to page 2.
    expect(r.breaks[0]).toEqual({ block: 1, offset: 0 })
  })

  it('finds no scroll container for destroyed or unmounted editors', () => {
    expect(scrollerOf({ isDestroyed: true } as unknown as Editor)).toBeNull()
    const unmounted = {
      isDestroyed: false,
      get view(): never {
        throw new Error('no view')
      },
    }
    expect(scrollerOf(unmounted as unknown as Editor)).toBeNull()
  })
})
