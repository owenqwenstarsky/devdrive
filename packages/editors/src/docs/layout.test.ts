import { describe, expect, it } from 'vitest'
import { pageGeometry, pageOfBlock, paginate, type LayoutBlock, type LayoutResult } from './layout'

/** Every block's content appears exactly once, in order, across contiguous pages. */
function expectContiguous(r: LayoutResult, blocks: LayoutBlock[]) {
  expect(r.pages[0].start).toEqual({ block: 0, offset: 0 })
  for (let k = 1; k < r.pages.length; k++) expect(r.pages[k].start).toEqual(r.pages[k - 1].end)
  expect(r.pages[r.pages.length - 1].end).toEqual({ block: blocks.length, offset: 0 })
  for (const p of r.pages) {
    const a = p.start.block * 1e6 + p.start.offset,
      b = p.end.block * 1e6 + p.end.offset
    expect(b).toBeGreaterThanOrEqual(a)
  }
}
const lines = (n: number, h = 20): LayoutBlock => ({
  height: n * h,
  splits: Array.from({ length: n - 1 }, (_, i) => (i + 1) * h),
  text: true,
})

describe('paginate', () => {
  it('puts short content on one page', () => {
    const blocks = [lines(3), lines(2)]
    const r = paginate(blocks, 1000)
    expect(r.pages).toHaveLength(1)
    expect(r.breaks).toEqual([])
    expectContiguous(r, blocks)
  })

  it('splits a long paragraph at a line boundary', () => {
    const blocks = [lines(8), lines(20)]
    const r = paginate(blocks, 300)
    expect(r.breaks[0]).toEqual({ block: 1, offset: 140 })
    expectContiguous(r, blocks)
    for (const p of r.pages) expect(p.used).toBeLessThanOrEqual(300)
  })

  it('avoids orphans and widows', () => {
    // 14 lines fill 280px; a 4-line paragraph would leave 1 line at the bottom → move it whole.
    const blocks = [lines(14), lines(4)]
    const r = paginate(blocks, 300)
    expect(r.breaks[0]).toEqual({ block: 1, offset: 0 })
    // 13 lines + a 3-line paragraph: 2 fit but only 1 would carry over (widow) → move it whole.
    const r2 = paginate([lines(13), lines(3)], 300)
    expect(r2.breaks[0]).toEqual({ block: 1, offset: 0 })
    // 10 lines + 6: 5 fit, keep 2 for the next page → split after 4.
    const r3 = paginate([lines(10), lines(6)], 300)
    expect(r3.breaks[0]).toEqual({ block: 1, offset: 80 })
  })

  it('keeps a heading with the following text', () => {
    const blocks: LayoutBlock[] = [lines(13), { height: 30, keepWithNext: true }, lines(5)]
    const r = paginate(blocks, 300)
    expect(r.breaks[0]).toEqual({ block: 1, offset: 0 })
    expectContiguous(r, blocks)
  })

  it('honours forced breaks without adding blank pages', () => {
    const blocks: LayoutBlock[] = [
      { height: 0, breakBefore: true },
      lines(2),
      { height: 0, breakBefore: true },
      lines(2),
    ]
    const r = paginate(blocks, 300)
    expect(r.pages).toHaveLength(2)
    expect(r.breaks).toEqual([{ block: 2, offset: 0 }])
  })

  it('terminates on oversized unsplittable blocks and gives them their own page', () => {
    const blocks: LayoutBlock[] = [lines(3), { height: 900 }, lines(3), { height: 5000 }, { height: 10 }]
    const r = paginate(blocks, 300)
    expectContiguous(r, blocks)
    const big = r.pages.find((p) => p.start.block === 1)!
    expect(big.overflow).toBe(true)
    expect(big.end).toEqual({ block: 2, offset: 0 })
    expect(r.pages.filter((p) => p.overflow)).toHaveLength(2)
  })

  it('splits oversized rows and lines that cannot fit, always advancing', () => {
    const blocks: LayoutBlock[] = [
      { height: 1000, splits: [400, 800] },
      { height: 2000, splits: [1, 2, 3] },
    ]
    const r = paginate(blocks, 300)
    expectContiguous(r, blocks)
    expect(r.pages.length).toBeLessThan(20)
  })

  it('handles empty input, zero heights and degenerate page heights', () => {
    expect(paginate([], 300).pages).toHaveLength(1)
    const r = paginate([{ height: 0 }, { height: 0 }], 0)
    expect(r.pages.length).toBeGreaterThanOrEqual(1)
    const random: LayoutBlock[] = Array.from({ length: 200 }, (_, i) => ({
      height: (i * 37) % 500,
      splits: i % 3 ? [((i * 13) % 400) + 1, ((i * 7) % 300) + 5] : undefined,
      text: i % 2 === 0,
      keepWithNext: i % 11 === 0,
      breakBefore: i % 17 === 0,
    }))
    const rr = paginate(random, 250)
    expectContiguous(rr, random)
  })

  it('finds the page of a block and computes page geometry', () => {
    const blocks = [lines(14), lines(4), lines(2)]
    const r = paginate(blocks, 300)
    expect(pageOfBlock(r, 0)).toBe(0)
    expect(pageOfBlock(r, 1)).toBe(1)
    const g = pageGeometry([612, 792], 'portrait', { top: 72, right: 72, bottom: 72, left: 72 })
    expect(g).toMatchObject({ width: 816, height: 1056, content: 864 })
    expect(
      pageGeometry([612, 792], 'landscape', { top: 72, right: 72, bottom: 72, left: 72 }).width,
    ).toBe(1056)
  })
})
