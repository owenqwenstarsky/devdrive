// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { applyOps } from '../model/ops'
import { blankDoc, defaultPage } from '../model/defaults'
import type { DocFile, PageSetup } from '../model/v2'
import { addTabOps, duplicateTabOps, moveTabOps, removeTabOps, renameTabOps } from './DocTabs'
import { pageSetupIssues, pageSetupOps, sectionBreakBefore } from './PageSetup'
import { nextTabStop, snapPoints } from './Ruler'
import { doc, docSchema, p } from './testing'

describe('page setup operations', () => {
  it('emits one set per changed key and margin, and nothing when unchanged', () => {
    const prev = defaultPage('paged')
    expect(pageSetupOps(prev, { ...prev })).toEqual([])
    const next: PageSetup = {
      ...prev,
      size: 'a4',
      orientation: 'landscape',
      margins: { ...prev.margins, left: 54 },
      pageNumbers: 'footer',
    }
    const ops = pageSetupOps(prev, next)
    expect(ops).toEqual([
      { t: 'set', p: ['page', 'size'], v: 'a4' },
      { t: 'set', p: ['page', 'orientation'], v: 'landscape' },
      { t: 'set', p: ['page', 'pageNumbers'], v: 'footer' },
      { t: 'set', p: ['page', 'margins', 'left'], v: 54 },
    ])
    const file = blankDoc()
    file.page = prev
    const r = applyOps(file, ops)
    expect(r.root.page).toEqual(next)
    // The inverse restores exactly the previous setup.
    expect(applyOps(r.root, r.inverse).root.page).toEqual(prev)
  })

  it('removes the page colour with an unset', () => {
    const prev = { ...defaultPage(), background: '#fffdf5' }
    const ops = pageSetupOps(prev, { ...prev, background: undefined })
    expect(ops).toEqual([{ t: 'set', p: ['page', 'background'], v: undefined }])
    const file = { ...blankDoc(), page: prev }
    expect('background' in applyOps(file, ops).root.page).toBe(false)
  })

  it('rejects margins that leave no room for text', () => {
    const page = defaultPage()
    expect(pageSetupIssues(page)).toEqual([])
    expect(
      pageSetupIssues({ ...page, margins: { ...page.margins, left: 280, right: 280 } }).length,
    ).toBeGreaterThan(0)
    expect(
      pageSetupIssues({ ...page, margins: { ...page.margins, top: Number.NaN } }).length,
    ).toBeGreaterThan(0)
  })

  it('finds the section break governing a position', () => {
    const schema = docSchema()
    const node = schema.nodeFromJSON(
      doc(p('one', 'a'), { type: 'sectionBreak', attrs: { id: 's1', header: 'H' } }, p('two', 'b')),
    )
    expect(sectionBreakBefore(node, 2)).toBeNull()
    const after = node.content.size - 2
    expect(sectionBreakBefore(node, after)?.node.attrs.header).toBe('H')
  })
})

describe('ruler helpers', () => {
  it('snaps to 1/16 inch or 1 mm', () => {
    expect(snapPoints(10, false)).toBe(9)
    expect(snapPoints(10, true)).toBeCloseTo((72 / 25.4) * 4)
  })
  it('finds the next custom stop, else the default interval', () => {
    expect(nextTabStop([72, 144], 10)).toBe(72)
    expect(nextTabStop([72, 144], 72)).toBe(144)
    expect(nextTabStop([72, 144], 150)).toBe(180)
    expect(nextTabStop([], 0)).toBe(36)
  })
})

describe('document tabs', () => {
  const file = (): DocFile => {
    const f = blankDoc()
    f.tabs = [
      { id: 't1', title: 'One', doc: doc(p('a', 'b1')) },
      { id: 't2', title: 'Two', doc: doc(p('b', 'b2')) },
    ]
    return f
  }
  it('adds a uniquely titled tab after the current one', () => {
    const f = file()
    const r = addTabOps(f, 't1')!
    const next = applyOps(f, r.ops).root
    expect(next.tabs.map((t) => t.id)).toEqual(['t1', r.tab.id, 't2'])
    expect(r.tab.title).toBe('Tab 3')
    expect(r.tab.doc.content?.[0].attrs?.id).toBeTruthy()
  })
  it('duplicates with fresh block IDs', () => {
    const f = file()
    const r = duplicateTabOps(f, 't2')!
    const next = applyOps(f, r.ops).root
    expect(next.tabs.map((t) => t.title)).toEqual(['One', 'Two', 'Copy of Two'])
    expect(r.tab.doc.content?.[0].attrs?.id).not.toBe('b2')
  })
  it('never deletes the last tab', () => {
    const f = file()
    const r = removeTabOps(f, 't1')!
    expect(r.next).toBe('t2')
    const one = applyOps(f, r.ops).root
    expect(one.tabs.map((t) => t.id)).toEqual(['t2'])
    expect(removeTabOps(one, 't2')).toBeNull()
  })
  it('moves left and right and stops at the ends', () => {
    const f = file()
    f.tabs.push({ id: 't3', title: 'Three', doc: doc(p('c', 'b3')) })
    const right = applyOps(f, moveTabOps(f, 't1', 1)!).root
    expect(right.tabs.map((t) => t.id)).toEqual(['t2', 't1', 't3'])
    const left = applyOps(f, moveTabOps(f, 't3', -1)!).root
    expect(left.tabs.map((t) => t.id)).toEqual(['t1', 't3', 't2'])
    const first = applyOps(f, moveTabOps(f, 't2', -1)!).root
    expect(first.tabs.map((t) => t.id)).toEqual(['t2', 't1', 't3'])
    expect(moveTabOps(f, 't1', -1)).toBeNull()
    expect(moveTabOps(f, 't3', 1)).toBeNull()
  })
  it('renames with trimmed titles and ignores no-ops', () => {
    const f = file()
    expect(renameTabOps(f, 't1', '  Notes ')).toEqual([
      { t: 'set', p: ['tabs', 't1', 'title'], v: 'Notes' },
    ])
    expect(renameTabOps(f, 't1', 'One')).toBeNull()
    expect(renameTabOps(f, 't1', '   ')).toBeNull()
  })
})
