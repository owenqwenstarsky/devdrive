// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { richTextIssues } from '../model/richtext'
import { blockTypesWithId } from '../model/blocks'
import { doc, makeEditor, p, h } from './testing'

function ids(json: any): string[] {
  const out: string[] = []
  const walk = (n: any) => {
    if (blockTypesWithId.has(n.type)) out.push(n.attrs?.id)
    n.content?.forEach(walk)
  }
  walk(json)
  return out
}

describe('docs schema', () => {
  it('loads content and keeps rich text valid', () => {
    const e = makeEditor(doc(h(1, 'Hello', 'bh1'), p('World', 'bp1')))
    const json = e.getJSON()
    expect(richTextIssues(json)).toEqual([])
    expect(ids(json)).toEqual(['bh1', 'bp1'])
    e.destroy()
  })
})

describe('block IDs', () => {
  it('assigns fresh IDs on split and keeps the original on the first half', () => {
    const e = makeEditor(doc(p('Hello world', 'keep')))
    e.view.dispatch(e.state.tr.split(6))
    const list = ids(e.getJSON())
    expect(list[0]).toBe('keep')
    expect(list[1]).toMatch(/^b[0-9a-z]{10}$/)
    e.destroy()
  })

  it('keeps the source ID when a block is duplicated before or after it', () => {
    const e = makeEditor(doc(p('A', 'a'), p('B', 'b')))
    const b = e.state.doc.child(1)
    e.view.dispatch(e.state.tr.insert(e.state.doc.child(0).nodeSize, b))
    let list = ids(e.getJSON())
    expect(new Set(list).size).toBe(3)
    expect(list[2]).toBe('b')
    e.view.dispatch(e.state.tr.insert(e.state.doc.content.size, b))
    list = ids(e.getJSON())
    expect(new Set(list).size).toBe(4)
    expect(list[2]).toBe('b')
  })

  it('keeps IDs unique after pasting a copy and keeps them through cut and paste', () => {
    const e = makeEditor(doc(p('One', 'a'), p('Two', 'b'), p('Three', 'c')))
    const slice = e.state.doc.slice(0, e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize)
    e.view.dispatch(e.state.tr.replace(e.state.doc.content.size, e.state.doc.content.size, slice))
    expect(new Set(ids(e.getJSON())).size).toBe(5)
    expect(ids(e.getJSON()).slice(0, 3)).toEqual(['a', 'b', 'c'])
    // Move "Three" to the top in one transaction (cut + paste) keeps its ID.
    const c = e.state.doc.child(2)
    const at = e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize
    const tr = e.state.tr.delete(at, at + c.nodeSize).insert(0, c)
    e.view.dispatch(tr)
    expect(ids(e.getJSON())[0]).toBe('c')
  })

  it('keeps the ID when a block changes type and assigns IDs to new tables and lists', () => {
    const e = makeEditor(doc(p('Heading soon', 'x')))
    e.commands.setTextSelection(3)
    e.commands.setNode('heading', { level: 2 })
    expect(ids(e.getJSON())).toEqual(['x'])
    e.commands.insertTable({ rows: 2, cols: 2 })
    e.commands.toggleBulletList()
    const list = ids(e.getJSON())
    expect(list.every((x) => typeof x === 'string')).toBe(true)
    expect(new Set(list).size).toBe(list.length)
    expect(richTextIssues(e.getJSON())).toEqual([])
  })
})

describe('image resize', () => {
  function resize(zoom: number) {
    const e = makeEditor(
      doc({ type: 'image', attrs: { id: 'bimg', src: 'https://example.com/a.png', width: 200 } }),
    )
    const dom = e.view.dom.querySelector<HTMLElement>('.doc-image')!
    const handle = dom.querySelector<HTMLElement>('.doc-image-handle')!
    // CSS zoom on the page: rects and pointer positions are zoomed, layout sizes are not.
    dom.getBoundingClientRect = () => ({ width: 200 * zoom }) as DOMRect
    Object.defineProperty(dom, 'offsetWidth', { value: 200 })
    dom.parentElement!.getBoundingClientRect = () => ({ width: 600 * zoom }) as DOMRect
    handle.setPointerCapture = () => {}
    const fire = (type: string, clientX: number) =>
      handle.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX }))
    fire('pointerdown', 100)
    fire('pointermove', 100 + 50 * zoom) // drag 50 CSS pixels on screen
    fire('pointerup', 100 + 50 * zoom)
    return e.getJSON().content?.[0]?.attrs?.width as number
  }

  it('drags by the on-screen distance at any page zoom', () => {
    expect(resize(1)).toBe(250)
    expect(resize(1.5)).toBe(250)
    expect(resize(0.75)).toBe(250)
  })
})
