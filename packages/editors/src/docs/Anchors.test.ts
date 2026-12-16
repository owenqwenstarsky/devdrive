// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import {
  AnchorTracker,
  captureDocTarget,
  resolveDocTarget,
  setAnchorTargets,
  trackedAnchors,
  captureSelection,
} from './Anchors'
import { doc, makeEditor, p } from './testing'

const phrase = 'the quick fox'
function twoPhrases() {
  return makeEditor(
    doc(p('Intro text.', 'a'), p(`First ${phrase} runs.`, 'b'), p(`Then ${phrase} again.`, 'c')),
    [AnchorTracker],
  )
}
/** Position range of the n-th occurrence (0-based) of text. */
function nth(e: Editor, text: string, n: number) {
  const found: number[] = []
  e.state.doc.descendants((node, pos) => {
    if (!node.isText) return
    let i = node.text!.indexOf(text)
    while (i >= 0) {
      found.push(pos + i)
      i = node.text!.indexOf(text, i + 1)
    }
  })
  return { from: found[n], to: found[n] + text.length }
}

describe('doc anchors', () => {
  it('captures block-relative positions with quote and context', () => {
    const e = twoPhrases()
    const r = nth(e, phrase, 1)
    const t = captureDocTarget(e.state.doc, r.from, r.to, 'tab1')!
    expect(t).toMatchObject({
      kind: 'doc',
      tab: 'tab1',
      quote: phrase,
      from: { block: 'c', offset: 5 },
      to: { block: 'c', offset: 18 },
    })
    expect(t.prefix.endsWith('Then ')).toBe(true)
    expect(t.prefix.length).toBeLessThanOrEqual(32)
    expect(t.suffix).toBe(' again.')
    expect(resolveDocTarget(e.state.doc, t)).toEqual(r)
  })

  it('a duplicate phrase never steals the anchor after edits above', () => {
    const e = twoPhrases()
    const r = nth(e, phrase, 1)
    const t = captureDocTarget(e.state.doc, r.from, r.to, 'tab1')!
    e.view.dispatch(setAnchorTargets(e.state.tr, [{ id: 'th1', target: t, active: true }]))
    // Edit above: insert text in the intro and inside the first phrase's paragraph, split a block.
    e.view.dispatch(e.state.tr.insertText('More words here. ', 1))
    e.view.dispatch(e.state.tr.insertText(`Also ${phrase}. `, nth(e, 'First', 0).from))
    e.view.dispatch(e.state.tr.split(nth(e, 'words', 0).from))
    const tracked = trackedAnchors(e.state)[0]
    expect(e.state.doc.textBetween(tracked.from, tracked.to)).toBe(phrase)
    expect(tracked.from).toBe(nth(e, phrase, 2).from)
    // Resolving the stored target from scratch finds the same occurrence by block ID.
    expect(resolveDocTarget(e.state.doc, t)).toEqual(nth(e, phrase, 2))
  })

  it('re-finds a quote moved within its block by context, preferring the original block', () => {
    const e = twoPhrases()
    const r = nth(e, phrase, 1)
    const t = captureDocTarget(e.state.doc, r.from, r.to, 'tab1')!
    // Text inserted before the phrase in the same block shifts its offset.
    e.view.dispatch(e.state.tr.insertText('And ', nth(e, 'Then', 0).from))
    expect(resolveDocTarget(e.state.doc, t)).toEqual(nth(e, phrase, 1))
  })

  it('leaves the anchor unplaced instead of jumping to a different identical phrase', () => {
    const e = twoPhrases()
    const r = nth(e, phrase, 1)
    const t = captureDocTarget(e.state.doc, r.from, r.to, 'tab1')!
    // Delete the whole third paragraph (and the anchored phrase with it).
    const c = e.state.doc.child(2)
    const start = e.state.doc.content.size - c.nodeSize
    e.view.dispatch(e.state.tr.delete(start, e.state.doc.content.size))
    expect(resolveDocTarget(e.state.doc, t)).toBeNull()
  })

  it('maps through split, join, paste, delete and undo', () => {
    const e = twoPhrases()
    const r = nth(e, phrase, 1)
    const t = captureDocTarget(e.state.doc, r.from, r.to, 'tab1')!
    e.view.dispatch(setAnchorTargets(e.state.tr, [{ id: 'th1', target: t, active: false }]))
    const check = () => {
      const a = trackedAnchors(e.state)[0]
      expect(e.state.doc.textBetween(a.from, a.to)).toBe(phrase)
    }
    e.view.dispatch(e.state.tr.split(3)) // split
    check()
    e.view.dispatch(e.state.tr.join(e.state.doc.child(0).nodeSize)) // join
    check()
    e.chain()
      .setTextSelection(2)
      .insertContent([{ type: 'paragraph', content: [{ type: 'text', text: 'Pasted' }] }])
      .run() // paste
    check()
    e.view.dispatch(e.state.tr.delete(2, 6)) // delete
    check()
    e.commands.undo()
    check()
    e.commands.undo()
    check()
  })

  it('captures the word around a caret', () => {
    const e = twoPhrases()
    const r = nth(e, 'quick', 0)
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, r.from + 2)))
    expect(captureSelection(e.state, 't')!.quote).toBe('quick')
  })
})
