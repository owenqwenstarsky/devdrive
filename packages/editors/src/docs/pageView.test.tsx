// @vitest-environment jsdom
// Paged view over a stubbed layout: blocks get fixed heights and line boxes, PageView measures them,
// paginates, draws page-gap decorations (block and mid-paragraph), sheets with headers, footers and
// page numbers, and reports page info. Switching to pageless removes the gaps.
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { defaultPage } from '../model/defaults'
import type { RichNode } from '../model/richtext'
import type { PageSetup } from '../model/v2'
import { PAGE_GAP, PageLayout, PageView, pagesKey, type PageInfo } from './PageView'
import { render, type Rendered } from './page.test-utils'
import { doc, h, makeEditor, p } from './testing'

// Letter paper at 96 dpi: 816 × 1056 px, 1 in margins, 864 px of content per page.
const CONTENT = 864
const MARGINS = 96

let r: Rendered | null = null
let e: Editor | null = null
const restore: (() => void)[] = []
afterEach(async () => {
  await r?.unmount()
  r = null
  e?.destroy()
  e = null
  while (restore.length) restore.pop()!()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.useFakeTimers()
})

/** Per top-level block: height and line tops (relative); table rows use `rows` instead. */
type Spec = { height: number; lines?: number[]; rows?: number[] }

/**
 * Stub layout for the editor's blocks. Block `i` starts where the previous one ended; text lines and
 * table rows are 20 px high. The paper is `paperWidth` px wide; the trailing element is `trail` high.
 */
function stubLayout(ed: Editor, specs: Spec[], opts: { paperWidth?: number; trail?: number } = {}) {
  const state = { paperWidth: opts.paperWidth ?? 816, trail: opts.trail ?? 0, specs }
  const blockIndex = (el: Element) => {
    let found = -1
    ed.state.doc.forEach((_n, offset, index) => {
      if (ed.view.nodeDOM(offset) === el) found = index
    })
    return found
  }
  const top = (i: number) => state.specs.slice(0, i).reduce((s, b) => s + b.height, 0)
  const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this.classList.contains('doc-paper')) return new DOMRect(0, 0, state.paperWidth, 1000)
    if (this.firstElementChild?.classList.contains('trail-box'))
      return new DOMRect(0, 0, 100, state.trail)
    if (this === ed.view.dom) return new DOMRect(0, 0, 624, 2000)
    if (this.tagName === 'TR') {
      const table =
        this.closest('table')!.parentElement!.closest('.tableWrapper') ?? this.closest('table')!
      const i = blockIndex(table) >= 0 ? blockIndex(table) : blockIndex(table.parentElement!)
      const k = [...this.parentElement!.children].indexOf(this)
      const rows = state.specs[i]?.rows ?? []
      return new DOMRect(0, top(i) + (rows[k] ?? 0), 600, 20)
    }
    const i = blockIndex(this)
    if (i >= 0) return new DOMRect(0, top(i), 600, state.specs[i].height)
    return new DOMRect()
  })
  restore.push(() => rectSpy.mockRestore())
  const offsetSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.firstElementChild?.classList.contains('trail-box') ? state.trail : 0
  })
  restore.push(() => offsetSpy.mockRestore())
  const rangeRects = Range.prototype.getClientRects
  Range.prototype.getClientRects = function (this: Range) {
    const el = this.startContainer.parentElement
    let block: Element | null = el
    while (block && blockIndex(block) < 0) block = block.parentElement
    if (!block) return [] as unknown as DOMRectList
    const i = blockIndex(block)
    const lines = state.specs[i].lines ?? []
    // Each line reported twice (two fragments of a line), plus a zero-height rect, to exercise merging.
    const out: DOMRect[] = []
    for (const l of lines) {
      out.push(new DOMRect(10, top(i) + l, 200, 20))
      out.push(new DOMRect(5, top(i) + l + 1, 100, 20))
    }
    out.push(new DOMRect(0, 0, 0, 0))
    return out as unknown as DOMRectList
  }
  restore.push(() => (Range.prototype.getClientRects = rangeRects))
  return state
}
const lines = (n: number) => Array.from({ length: n }, (_, k) => k * 20)

async function show(
  content: RichNode,
  specs: Spec[],
  opts: {
    page?: Partial<PageSetup>
    trailing?: ReactNode
    paperWidth?: number
    trail?: number
    posAtCoords?: (c: { left: number; top: number }) => { pos: number; inside: number } | null
  } = {},
) {
  e = makeEditor(content, [PageLayout])
  const layout = stubLayout(e, specs, { paperWidth: opts.paperWidth, trail: opts.trail })
  // jsdom has no elementFromPoint: positions from coordinates come from the test (none by default).
  e.view.posAtCoords = (opts.posAtCoords ?? (() => null)) as typeof e.view.posAtCoords
  const infos: (PageInfo | null)[] = []
  const page = { ...defaultPage('paged'), ...opts.page }
  const el = (pg: PageSetup) => (
    <PageView
      editor={e!}
      page={pg}
      onLayout={(i) => void infos.push(i)}
      trailing={opts.trailing}
      before={<div className="before" />}
      margin={<div className="margin" />}
      style={{ color: 'red' }}
    >
      <div className="content" />
    </PageView>
  )
  r = await render(el(page))
  return { infos, layout, rerender: (pg: Partial<PageSetup>) => r!.rerender(el({ ...page, ...pg })) }
}
const settle = () => act(async () => void vi.advanceTimersByTime(100))
const sheets = () => [...document.querySelectorAll<HTMLElement>('.doc-sheet')]
const gaps = () => [...e!.view.dom.querySelectorAll<HTMLElement>('.doc-page-gap')]

describe('paged view', () => {
  it('paginates blocks, splits a long paragraph between lines and draws page gaps', async () => {
    const content = doc(
      h(1, 'Title', 'h1'),
      p('First paragraph', 'p1'),
      p('Second paragraph runs across the page end', 'p2'),
      { type: 'pageBreak', attrs: { id: 'pb' } },
      p('After the break', 'p3'),
    )
    const specs: Spec[] = [
      { height: 40, lines: [0] },
      { height: 500, lines: lines(25) },
      { height: 500, lines: lines(25) },
      { height: 10 },
      { height: 40, lines: [0, 20] },
    ]
    // The line at offset 320 of the second paragraph maps to a position inside it.
    const { infos } = await show(content, specs, {
      posAtCoords: ({ top }) => (top >= 860 && top < 900 ? { pos: 30, inside: -1 } : null),
      page: { header: 'Page {page} of {pages}', footer: 'Footer', pageNumbers: 'footer' },
    })
    // Laid out after the debounce and an animation frame.
    expect(infos).toEqual([])
    await settle()
    const info = infos.at(-1)!
    expect(info.count).toBe(3)
    expect(info.layout.pages.map((pg) => pg.start)).toEqual([
      { block: 0, offset: 0 },
      { block: 2, offset: 320 },
      { block: 3, offset: 0 },
    ])
    // Gap decorations: inline inside the paragraph, then a block gap before the page break.
    const breaks = pagesKey.getState(e!.state)!.breaks
    expect(breaks.map((b) => [b.pos, b.inline, b.page])).toEqual([
      [30, true, 1],
      [
        e!.state.doc.child(0).nodeSize + e!.state.doc.child(1).nodeSize + e!.state.doc.child(2).nodeSize,
        false,
        2,
      ],
    ])
    // Page 1 holds 860 px (40 + 500 + 320); page 2 holds 180 px. Gaps fill the rest, margins and gap.
    expect(breaks[0].height).toBe(CONTENT - 860 + MARGINS * 2 + PAGE_GAP)
    expect(breaks[1].height).toBe(CONTENT - 180 + MARGINS * 2 + PAGE_GAP)
    expect(gaps().map((g) => [g.tagName, g.dataset.page])).toEqual([
      ['SPAN', '1'],
      ['DIV', '2'],
    ])
    expect(gaps()[0].classList.contains('is-inline')).toBe(true)
    expect(gaps()[1].style.height).toContain('calc(' + (breaks[1].height - PAGE_GAP) + 'px')
    // Page lookups by block ID and by position.
    expect(info.pageOf('h1')).toBe(1)
    expect(info.pageOf('p3')).toBe(3)
    expect(info.pageOf('missing')).toBeNull()
    expect(info.pageAt(1)).toBe(1)
    expect(info.pageAt(31)).toBe(2)
    expect(info.pageAt(e!.state.doc.content.size - 1)).toBe(3)
    // The editor storage exposes the lookup to other extensions.
    expect(
      (e!.storage as unknown as { docsPages: { pageOf: (id: string) => number } }).docsPages.pageOf(
        'p3',
      ),
    ).toBe(3)

    // Sheets: one per page, header tokens replaced, page numbers in the footer.
    expect(sheets()).toHaveLength(3)
    expect(sheets().map((s) => s.querySelector('.doc-sheet-header')!.textContent)).toEqual([
      'Page 1 of 3',
      'Page 2 of 3',
      'Page 3 of 3',
    ])
    expect(sheets()[1].querySelector('.doc-sheet-footer')!.textContent).toBe('Footer2')
    const paper = document.querySelector<HTMLElement>('.doc-paper')!
    expect(paper.dataset.mode).toBe('paged')
    expect(paper.style.width).toBe('816px')
    expect(paper.style.color).toBe('red')
    expect(document.querySelector('.before')).not.toBeNull()
    expect(document.querySelector('.margin')).not.toBeNull()

    // Re-measuring with the same result does not dispatch again; a layout event re-runs it.
    const before = e!.state
    await act(async () => void e!.view.dom.dispatchEvent(new Event('doc-layout')))
    await settle()
    expect(e!.state).toBe(before)
    expect(infos.length).toBeGreaterThan(1)

    // Typing maps the gaps until re-measured.
    await act(async () => void e!.commands.insertContentAt(1, 'X'))
    expect(pagesKey.getState(e!.state)!.breaks[0].pos).toBe(31)
    await settle()
  })

  it('uses section header and footer overrides and a different first page', async () => {
    const content = doc(
      p('One', 'p1'),
      { type: 'sectionBreak', attrs: { id: 's1', kind: 'continuous', header: 'Sec H', footer: null } },
      p('Two', 'p2'),
    )
    const specs: Spec[] = [
      { height: 800, lines: lines(40) },
      { height: 4 },
      { height: 400, lines: lines(20) },
    ]
    const { infos } = await show(content, specs, {
      page: {
        header: 'Doc H',
        footer: 'Doc F',
        differentFirst: true,
        pageNumbers: 'header',
        background: '#ffeedd',
      },
    })
    await settle()
    expect(infos.at(-1)!.count).toBe(2)
    expect(infos.at(-1)!.sections).toEqual([
      { header: null, footer: null },
      { header: 'Sec H', footer: null },
    ])
    // First page: no header, footer or number. Second page: the section header with a number.
    expect(sheets()[0].querySelector('.doc-sheet-header')!.textContent).toBe('')
    expect(sheets()[0].querySelector('.doc-page-number')).toBeNull()
    expect(sheets()[1].querySelector('.doc-sheet-header')!.textContent).toBe('Sec H2')
    expect(sheets()[1].querySelector('.doc-sheet-footer')!.textContent).toBe('Doc F')
    expect(sheets()[1].style.background).toBe('rgb(255, 238, 221)')
  })

  it('moves a table that fits as a whole and splits a taller one between rows', async () => {
    const row = (t: string) => ({
      type: 'tableRow',
      content: [{ type: 'tableCell', content: [p(t)] }],
    })
    const table = (id: string, n: number) => ({
      type: 'table',
      attrs: { id },
      content: Array.from({ length: n }, (_, k) => row('r' + k)),
    })
    const content = doc(p('Intro', 'p1'), table('t1', 5), table('t2', 3))
    const specs: Spec[] = [
      { height: 800, lines: lines(40) },
      { height: 100, rows: lines(5) },
      { height: 1000, rows: [0, 300, 600] },
    ]
    const { infos } = await show(content, specs)
    await settle()
    const info = infos.at(-1)!
    // The short table moves to page 2 whole; the tall one starts on page 2 and splits at a row.
    expect(info.layout.pages.map((pg) => pg.start)).toEqual([
      { block: 0, offset: 0 },
      { block: 1, offset: 0 },
      { block: 2, offset: 600 },
    ])
    const breaks = pagesKey.getState(e!.state)!.breaks
    expect(breaks.map((b) => [b.inline, b.height])).toEqual([
      [false, CONTENT - 800 + MARGINS * 2 + PAGE_GAP],
      // A break inside a table becomes a zero-height block gap (rows cannot be split by widgets).
      [false, 0],
    ])
  })

  it('falls back to a block gap when the split line cannot be located', async () => {
    const content = doc(p('Long', 'p1'), p('Longer', 'p2'))
    const specs: Spec[] = [
      { height: 500, lines: lines(25) },
      { height: 500, lines: lines(25) },
    ]
    await show(content, specs, { posAtCoords: () => null })
    await settle()
    const breaks = pagesKey.getState(e!.state)!.breaks
    expect(breaks).toHaveLength(1)
    expect(breaks[0]).toMatchObject({ pos: e!.state.doc.child(0).nodeSize, inline: false, page: 1 })
    expect(breaks[0].height).toBe(CONTENT - 860 + MARGINS * 2 + PAGE_GAP)
  })

  it('places footnotes after the text, on a new page when they do not fit', async () => {
    const content = doc(p('Body', 'p1'))
    const { infos } = await show(content, [{ height: 850, lines: lines(42) }], {
      trailing: <div className="trail-box">Notes</div>,
      trail: 100,
    })
    await settle()
    expect(infos.at(-1)!.count).toBe(2)
    const trailGap = document.querySelector<HTMLElement>('.doc-flow > .doc-page-gap')!
    const expected = CONTENT - 850 + MARGINS * 2 + PAGE_GAP
    expect(trailGap.style.height).toBe('calc(' + (expected - PAGE_GAP) + 'px + var(--doc-page-gap))')
    expect(document.querySelector('.trail-box')!.textContent).toBe('Notes')
  })

  it('marks pages whose content overflows', async () => {
    const content = doc({ type: 'image', attrs: { id: 'i1', src: 'https://example.com/a.png' } })
    await show(content, [{ height: 1200 }])
    await settle()
    expect(sheets()[0].querySelector('.doc-sheet-overflow')!.textContent).toBe(
      'Content is taller than the page',
    )
  })

  it('waits for a laid-out paper, re-runs on resize and stops when unmounted', async () => {
    let resize: (() => void) | null = null
    const observed: Element[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          resize = fn
        }
        observe(el: Element) {
          observed.push(el)
        }
        disconnect() {
          resize = null
        }
      },
    )
    const { infos, layout } = await show(doc(p('A', 'p1')), [{ height: 20, lines: [0] }], {
      paperWidth: 0,
    })
    await settle()
    // No width yet: nothing measured.
    expect(infos).toEqual([])
    expect(observed[0]?.classList.contains('doc-paper')).toBe(true)
    layout.paperWidth = 408 // half size: measurements scale by 2
    await act(async () => resize!())
    await settle()
    expect(infos.at(-1)!.count).toBe(1)
    // Edits schedule a new layout.
    const n = infos.length
    await act(async () => void e!.commands.insertContentAt(1, 'B'))
    await settle()
    expect(infos.length).toBe(n + 1)
    // A pending layout is cancelled on unmount.
    await act(async () => void e!.commands.insertContentAt(1, 'C'))
    await r!.unmount()
    r = null
    expect(resize).toBeNull()
    await settle()
    expect(infos.length).toBe(n + 1)
  })

  it('switching to pageless removes the gaps and reports no layout', async () => {
    const content = doc(p('Long', 'p1'), p('Longer', 'p2'))
    const specs: Spec[] = [
      { height: 500, lines: lines(25) },
      { height: 500, lines: lines(25) },
    ]
    const { infos, rerender } = await show(content, specs, { posAtCoords: () => null })
    await settle()
    expect(pagesKey.getState(e!.state)!.breaks).toHaveLength(1)
    await rerender({ mode: 'pageless', columns: 2 })
    expect(infos.at(-1)).toBeNull()
    expect(pagesKey.getState(e!.state)!.breaks).toEqual([])
    expect(gaps()).toHaveLength(0)
    expect(sheets()).toHaveLength(0)
    const paper = document.querySelector<HTMLElement>('.doc-paper')!
    expect(paper.dataset.mode).toBe('pageless')
    expect(paper.style.columnCount).toBe('2')
    expect(paper.style.maxWidth).toBe('816px')
    expect((e!.storage as unknown as { docsPages: { pageOf: unknown } }).docsPages.pageOf).toBeNull()
    // Pageless again with nothing to clear does not dispatch.
    const st = e!.state
    await rerender({ mode: 'pageless', columns: 1 })
    expect(e!.state).toBe(st)
    expect(document.querySelector<HTMLElement>('.doc-paper')!.style.columnCount).toBe('')
  })

  it('force-paged rendering lays out a pageless page setup (print preview)', async () => {
    e = makeEditor(doc(p('A', 'p1')), [PageLayout])
    stubLayout(e, [{ height: 20, lines: [0] }])
    const infos: (PageInfo | null)[] = []
    r = await render(
      <PageView
        editor={e}
        page={{ ...defaultPage('pageless'), size: 'a4' }}
        forcePaged
        onLayout={(i) => void infos.push(i)}
      >
        <div />
      </PageView>,
    )
    await settle()
    expect(infos.at(-1)!.count).toBe(1)
    expect(infos.at(-1)!.geometry.width).toBeCloseTo((595 * 4) / 3, 3)
  })

  it('finds the page of blocks nested inside lists', async () => {
    const content = doc(p('Long', 'p1'), {
      type: 'bulletList',
      attrs: { id: 'ul' },
      content: [{ type: 'listItem', content: [p('Inside', 'li1')] }],
    })
    const { infos } = await show(
      content,
      [
        { height: 850, lines: lines(42) },
        { height: 100, lines: [0, 20, 40, 60, 80] },
      ],
      {
        posAtCoords: () => null,
      },
    )
    await settle()
    const info = infos.at(-1)!
    expect(info.pageOf('li1')).toBe(info.pageOf('ul'))
    expect(info.pageOf('li1')).toBeGreaterThan(1)
  })
})
