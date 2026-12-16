import { describe, expect, test } from 'vitest'
import { EditorState } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { docSchema, parseDoc } from '../collab/text'
import { del, ins } from '../model/ops'
import type { SheetFile, SlidesFile } from '../model/v2'
import {
  captureDocTarget,
  captureSheetTarget,
  fromRelPos,
  mapTargetThroughOps,
  resolveDocTarget,
  resolveSheetTarget,
  resolveSlideTarget,
  toRelPos,
  type DocTarget,
  type SheetTarget,
} from './anchors'

const schema = docSchema()
const p = (id: string, text: string) => ({
  type: 'paragraph',
  attrs: { id },
  content: text ? [{ type: 'text', text }] : [],
})
const doc = (...blocks: object[]) => parseDoc(schema, { type: 'doc', content: blocks })
const quoteAt = (d: PMNode, r: { from: number; to: number } | null) =>
  r ? d.textBetween(r.from, r.to, '\n') : null

/** Position of the nth (0-based) occurrence of `text` in the document. */
function find(d: PMNode, text: string, nth = 0) {
  let seen = 0,
    found = -1
  d.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return found < 0
    let i = node.text!.indexOf(text)
    while (i >= 0) {
      if (seen++ === nth) {
        found = pos + i
        return false
      }
      i = node.text!.indexOf(text, i + 1)
    }
    return true
  })
  return found
}

function edit(d: PMNode, fn: (s: EditorState) => import('@tiptap/pm/state').Transaction) {
  return fn(EditorState.create({ doc: d })).doc
}

describe('Docs targets', () => {
  const base = doc(
    p('b1', 'Intro line.'),
    p('b2', 'The cat sat. The cat sat on the mat.'),
    p('b3', 'End.'),
  )

  test('capture records block IDs, offsets, quote and bounded context', () => {
    const at = find(base, 'The cat', 1)
    const t = captureDocTarget(base, at, at + 7, 'tab1')!
    expect(t).toMatchObject({
      kind: 'doc',
      tab: 'tab1',
      quote: 'The cat',
      from: { block: 'b2', offset: 13 },
      to: { block: 'b2', offset: 20 },
    })
    expect(t.prefix.length).toBeLessThanOrEqual(32)
    expect(t.prefix.endsWith('The cat sat. ')).toBe(true)
    expect(t.suffix.startsWith(' sat on the mat.')).toBe(true)
    expect(quoteAt(base, resolveDocTarget(base, t))).toBe('The cat')
  })

  test('empty and whitespace selections are not anchorable', () => {
    expect(captureDocTarget(base, 3, 3, 't')).toBeNull()
    const space = find(base, ' sat')
    expect(captureDocTarget(base, space, space + 1, 't')).toBeNull()
  })

  test('the second of two identical phrases stays put after edits above it', () => {
    const at = find(base, 'The cat', 1)
    const t = captureDocTarget(base, at, at + 7, 't')!
    // Edit in an earlier block and at the start of the same block.
    let next = edit(base, (s) => s.tr.insertText('Much longer introduction. ', 1))
    next = edit(next, (s) => s.tr.insertText('Note: ', find(next, 'The cat')))
    const r = resolveDocTarget(next, t)!
    expect(quoteAt(next, r)).toBe('The cat')
    expect(r.from).toBe(find(next, 'The cat', 1))
  })

  test('a duplicate phrase never steals the anchor when the original is deleted', () => {
    const d = doc(p('b1', 'Alpha: the quick brown fox.'), p('b2', 'Beta: the quick brown fox.'))
    const at = find(d, 'the quick brown fox', 1)
    const t = captureDocTarget(d, at, at + 19, 't')!
    // Remove the second paragraph: the remaining identical phrase must not be adopted.
    const without = edit(d, (s) => s.tr.delete(d.child(0).nodeSize, d.content.size))
    expect(resolveDocTarget(without, t)).toBeNull()
    // Deleting just the quoted words also leaves the thread unplaced.
    const words = edit(d, (s) => s.tr.delete(at, at + 19))
    expect(resolveDocTarget(words, t)).toBeNull()
  })

  test('ambiguous duplicates with identical context are left unplaced', () => {
    const filler = 'lorem ipsum dolor sit amet consectetur '
    const line = filler + 'same' + ' ' + filler
    const d = doc(p('b1', line), p('b2', line))
    const at = find(d, 'same', 1)
    const t = captureDocTarget(d, at, at + 4, 't')!
    // The original block is gone and both remaining copies have the same surroundings.
    const moved = doc(p('n1', line), p('n2', line))
    expect(resolveDocTarget(moved, t)).toBeNull()
    // With its block intact, the stored position still identifies it.
    expect(resolveDocTarget(d, t)).toEqual({ from: at, to: at + 4 })
  })

  test('text moved to another block is found by its context', () => {
    const d = doc(p('b1', 'First part.'), p('b2', 'Second part with the important clause here.'))
    const at = find(d, 'important clause')
    const t = captureDocTarget(d, at, at + 16, 't')!
    // Joining the paragraphs removes block b2.
    const joined = edit(d, (s) => s.tr.join(d.child(0).nodeSize))
    const r = resolveDocTarget(joined, t)!
    expect(quoteAt(joined, r)).toBe('important clause')
  })

  test('targets spanning blocks round-trip', () => {
    const from = find(base, 'line')
    const to = find(base, 'cat') + 3
    const t = captureDocTarget(base, from, to, 't')!
    expect(t.from.block).toBe('b1')
    expect(t.to.block).toBe('b2')
    expect(t.quote).toBe('line.\nThe cat')
    expect(resolveDocTarget(base, t)).toEqual({ from, to })
  })

  test('relative positions survive edits elsewhere', () => {
    const pos = find(base, 'mat')
    const rel = toRelPos(base, pos)!
    expect(rel.block).toBe('b2')
    const next = edit(base, (s) => s.tr.insertText('Hello ', 1))
    expect(next.textBetween(fromRelPos(next, rel)!, fromRelPos(next, rel)! + 3)).toBe('mat')
    expect(fromRelPos(next, { block: 'gone', offset: 0 })).toBeNull()
  })
})

const sheet = (): SheetFile => ({
  version: 2,
  kind: 'sheet',
  tabs: [
    {
      id: 's1',
      name: 'Budget',
      rows: ['r1', 'r2', 'r3', 'r4'],
      cols: ['c1', 'c2', 'c3'],
      rowProps: {},
      colProps: {},
      cells: {},
      frozen: { rows: 0, cols: 0 },
      merges: [],
      filterViews: [],
      validations: [],
      conditional: [],
      protected: [],
      charts: [],
      pivots: [],
    },
  ],
  names: [],
  styles: [],
  settings: { locale: 'en-US', iterative: false },
})

describe('Sheets and Slides targets', () => {
  test('sheet ranges follow axis IDs through inserts and moves', () => {
    const t = captureSheetTarget(sheet(), 's1', [2, 1], [0, 1])!
    expect(t.range).toEqual({ r0: 'r2', c0: 'c1', r1: 'r3', c1: 'c2' })
    expect(resolveSheetTarget(sheet(), t)!.label).toBe('Budget!A2:B3')
    const moved = sheet()
    moved.tabs[0].rows = ['r0', 'r1', 'r2', 'r3', 'r4']
    expect(resolveSheetTarget(moved, t)!.label).toBe('Budget!A3:B4')
  })

  test('deleted range corners shrink the range; fully deleted ranges become unplaced', () => {
    const t = captureSheetTarget(sheet(), 's1', [1, 3], [0, 0]) as SheetTarget
    const shrunk = mapTargetThroughOps(t, [del(['tabs', 's1', 'rows'], 'r2')], sheet()) as SheetTarget
    expect(shrunk.range).toMatchObject({ r0: 'r3', r1: 'r4' })
    const ops = ['r2', 'r3', 'r4'].map((r) => del(['tabs', 's1', 'rows'], r))
    expect(mapTargetThroughOps(t, ops, sheet())).toBeNull()
    expect(mapTargetThroughOps(t, [del(['tabs'], 's1')], sheet())).toBeNull()
    expect(mapTargetThroughOps(t, [ins(['tabs', 's1', 'rows'], 'rx', 'r1')], sheet())).toEqual(t)
    const gone = sheet()
    gone.tabs[0].rows = ['r1', 'r3', 'r4']
    expect(resolveSheetTarget(gone, t)).toBeNull()
  })

  test('slide and object targets', () => {
    const deck = {
      version: 2,
      kind: 'slides',
      slides: [
        { id: 'p1', objects: [{ id: 'o1', type: 'text', placeholder: 'title' }] },
        { id: 'p2', objects: [] },
      ],
    } as unknown as SlidesFile
    expect(resolveSlideTarget(deck, { v: 1, kind: 'slides', slide: 'p1', object: 'o1' })!.label).toBe(
      'Slide 1 · Title',
    )
    expect(resolveSlideTarget(deck, { v: 1, kind: 'slides', slide: 'p2' })!.label).toBe('Slide 2')
    expect(resolveSlideTarget(deck, { v: 1, kind: 'slides', slide: 'p2', object: 'o1' })).toBeNull()
    const t = { v: 1, kind: 'slides', slide: 'p1', object: 'o1' } as const
    expect(mapTargetThroughOps(t, [del(['slides', 'p1', 'objects'], 'o1')], deck)).toBeNull()
    expect(mapTargetThroughOps(t, [del(['slides'], 'p2')], deck)).toBe(t)
  })

  test('doc targets lose their tab only when the tab is deleted', () => {
    const t = { v: 1, kind: 'doc', tab: 't1' } as unknown as DocTarget
    expect(mapTargetThroughOps(t, [del(['tabs'], 't1')], sheet())).toBeNull()
    expect(mapTargetThroughOps(t, [del(['tabs'], 't2')], sheet())).toBe(t)
  })
})
