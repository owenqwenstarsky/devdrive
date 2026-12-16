// Pageless and paged views over one logical text stream. In paged mode the top-level blocks are
// measured (heights and line boxes), layout.ts decides where pages start, and the gaps between pages
// are drawn as widget decorations, so the ProseMirror document is never split. Page frames, headers,
// footers and page numbers are drawn behind the text. Print preview reuses the same rendering.
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { Extension, type Editor } from '@tiptap/react'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { pageSizes, type PageSetup } from '../model/v2'
import {
  pageGeometry,
  paginate,
  pageOfBlock,
  type LayoutBlock,
  type LayoutResult,
  type PageGeometry,
} from './layout'

/** Vertical space between pages on screen (CSS px). */
export const PAGE_GAP = 20

export type BreakDeco = { pos: number; height: number; inline: boolean; page: number }
type PagesState = { deco: DecorationSet; breaks: BreakDeco[] }
export const pagesKey = new PluginKey<PagesState>('docsPages')

function gapWidget(b: BreakDeco) {
  return Decoration.widget(
    b.pos,
    () => {
      const el = document.createElement(b.inline ? 'span' : 'div')
      el.className = 'doc-page-gap' + (b.inline ? ' is-inline' : '')
      // The inter-sheet gap is a CSS variable so print can collapse it to zero.
      el.style.height = 'calc(' + (b.height - PAGE_GAP) + 'px + var(--doc-page-gap, ' + PAGE_GAP + 'px))'
      el.setAttribute('contenteditable', 'false')
      el.setAttribute('aria-hidden', 'true')
      el.dataset.page = String(b.page)
      return el
    },
    {
      side: -1,
      ignoreSelection: true,
      key: 'gap:' + b.page + ':' + b.inline + ':' + Math.round(b.height),
    },
  )
}

/** Holds page-gap decorations computed by PageView; maps them through edits until re-measured. */
export const PageLayout = Extension.create({
  name: 'docsPages',
  addStorage: () => ({ pageOf: null as null | ((id: string) => number | null) }),
  addProseMirrorPlugins() {
    return [
      new Plugin<PagesState>({
        key: pagesKey,
        state: {
          init: () => ({ deco: DecorationSet.empty, breaks: [] }),
          apply(tr, value, _old, state) {
            const meta = tr.getMeta(pagesKey) as BreakDeco[] | undefined
            if (meta) return { breaks: meta, deco: DecorationSet.create(state.doc, meta.map(gapWidget)) }
            if (!tr.docChanged) return value
            return {
              deco: value.deco.map(tr.mapping, tr.doc),
              breaks: value.breaks.map((b) => ({ ...b, pos: tr.mapping.map(b.pos, -1) })),
            }
          },
        },
        props: { decorations: (state) => pagesKey.getState(state)?.deco },
      }),
    ]
  },
})

/* ───────────────────────── Measurement ───────────────────────── */

type Measured = {
  blocks: LayoutBlock[]
  /** Document position before each top-level block. */
  positions: number[]
  /** Per block: client rects of line starts, for positions of mid-block breaks. */
  lines: { top: number; left: number; height: number }[][]
  ids: (string | null)[]
}

const KEEP_WITH_NEXT = new Set(['heading', 'title', 'subtitle'])
const SPLIT_TEXT = new Set([
  'paragraph',
  'blockquote',
  'bulletList',
  'orderedList',
  'taskList',
  'codeBlock',
])

/** Line boxes inside an element from its text nodes (client coordinates). */
function lineBoxes(el: HTMLElement) {
  const tops: { top: number; left: number; height: number }[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (
      !n.nodeValue ||
      (n.parentElement &&
        n.parentElement.closest('[contenteditable="false"]') &&
        n.parentElement.closest('[contenteditable="false"]') !== el)
    )
      continue
    range.selectNodeContents(n)
    for (const r of Array.from(range.getClientRects())) {
      if (!r.height) continue
      const same = tops.find(
        (t) =>
          Math.abs(t.top - r.top) < Math.max(2, r.height / 3) ||
          (r.top >= t.top && r.top < t.top + t.height - 2),
      )
      if (same) {
        if (r.left < same.left) same.left = r.left
        same.height = Math.max(same.height, r.bottom - same.top)
      } else tops.push({ top: r.top, left: r.left, height: r.height })
    }
  }
  return tops.sort((a, b) => a.top - b.top)
}

/** Measure top-level blocks in paper coordinates with page gaps removed. */
export function measure(view: EditorView, scale: number): Measured | null {
  const root = view.dom as HTMLElement
  const base = root.getBoundingClientRect().top
  const gaps = Array.from(root.querySelectorAll<HTMLElement>('.doc-page-gap')).map((g) => {
    const r = g.getBoundingClientRect()
    return { top: r.top, height: r.height }
  })
  const clean = (y: number) => {
    let off = 0
    for (const g of gaps) if (g.top + g.height <= y + 0.5) off += g.height
    return (y - base - off) / scale
  }
  const out: Measured = { blocks: [], positions: [], lines: [], ids: [] }
  const tops: number[] = []
  const els: HTMLElement[] = []
  let ok = true
  view.state.doc.forEach((node: PMNode, offset) => {
    const el = view.nodeDOM(offset) as HTMLElement | null
    if (!el || !el.getBoundingClientRect) {
      ok = false
      return
    }
    els.push(el)
    out.positions.push(offset)
    out.ids.push((node.attrs.id as string) ?? null)
    tops.push(clean(el.getBoundingClientRect().top))
    const type = node.type.name
    out.blocks.push({
      height: 0,
      breakBefore: type === 'pageBreak' || (type === 'sectionBreak' && node.attrs.kind !== 'continuous'),
      keepWithNext: KEEP_WITH_NEXT.has(type),
      text: SPLIT_TEXT.has(type),
    })
  })
  if (!ok || !els.length) return null
  for (let i = 0; i < els.length; i++) {
    const r = els[i].getBoundingClientRect()
    const style = getComputedStyle(els[i])
    const bottom = clean(r.bottom) + (parseFloat(style.marginBottom) || 0) / scale
    const next = i + 1 < els.length ? tops[i + 1] : bottom
    const height = Math.max(
      0,
      next - tops[i],
      bottom - tops[i] > 0 && i + 1 === els.length ? bottom - tops[i] : 0,
    )
    out.blocks[i].height = height
    const type = view.state.doc.child(i).type.name
    let lines: { top: number; left: number; height: number }[] = []
    if (SPLIT_TEXT.has(type)) lines = lineBoxes(els[i])
    else if (type === 'table' && height > 0) {
      lines = Array.from(els[i].querySelectorAll('tr')).map((tr) => {
        const rr = tr.getBoundingClientRect()
        return { top: rr.top, left: rr.left, height: rr.height }
      })
    }
    out.lines.push(lines)
    out.blocks[i].splits = lines.map((l) => clean(l.top) - tops[i]).filter((s) => s > 0.5)
  }
  return out
}

export type PageInfo = {
  geometry: PageGeometry
  layout: LayoutResult
  count: number
  /** Page (1-based) of a block ID. */
  pageOf: (id: string) => number | null
  /** Page (1-based) containing a document position. */
  pageAt: (pos: number) => number
  /** Section header/footer overrides per page. */
  sections: { header: string | null; footer: string | null }[]
}

/** Convert a layout into gap decorations (positions and heights). */
export function breakDecorations(view: EditorView, m: Measured, layout: LayoutResult, g: PageGeometry) {
  const out: BreakDeco[] = []
  layout.pages.slice(0, -1).forEach((p, k) => {
    const next = layout.pages[k + 1].start
    const height = Math.max(0, g.content - p.used) + g.margins.bottom + PAGE_GAP + g.margins.top
    if (next.block >= m.positions.length) return
    if (next.offset === 0) {
      out.push({ pos: m.positions[next.block], height, inline: false, page: k + 1 })
      return
    }
    const node = view.state.doc.child(next.block)
    const splits = m.blocks[next.block].splits ?? []
    const index = splits.findIndex((s) => Math.abs(s - next.offset) < 0.5)
    const line = m.lines[next.block][index + (m.lines[next.block].length - splits.length)]
    if (node.type.name === 'table' || !line) {
      out.push({ pos: m.positions[next.block], height: 0, inline: false, page: k + 1 })
      return
    }
    const hit = view.posAtCoords({ left: line.left + 1, top: line.top + Math.min(line.height / 2, 6) })
    const pos = hit?.pos
    const start = m.positions[next.block],
      end = start + node.nodeSize
    if (pos === undefined || pos <= start || pos >= end) {
      out.push({ pos: start, height, inline: false, page: k + 1 })
      return
    }
    out.push({ pos, height, inline: true, page: k + 1 })
  })
  return out
}

/* ───────────────────────── Component ───────────────────────── */

export type PageViewProps = {
  editor: Editor
  page: PageSetup
  /** Force paged rendering (print preview of a pageless document). */
  forcePaged?: boolean
  children: ReactNode
  /** Content after the text (footnotes), measured as part of the last page. */
  trailing?: ReactNode
  /** Above the paper (ruler). */
  before?: ReactNode
  /** Beside the paper (comment markers). */
  margin?: ReactNode
  onLayout?: (info: PageInfo | null) => void
  paperRef?: RefObject<HTMLDivElement | null>
  style?: CSSProperties
}

function sizeOf(page: PageSetup) {
  return pageSizes[page.size] ?? pageSizes.letter
}

export function PageView({
  editor,
  page,
  forcePaged,
  children,
  trailing,
  before,
  margin,
  onLayout,
  paperRef,
  style,
}: PageViewProps) {
  const paged = forcePaged || page.mode === 'paged'
  const g = useMemo(() => pageGeometry(sizeOf(page), page.orientation, page.margins), [page])
  const localPaper = useRef<HTMLDivElement | null>(null)
  const paper = paperRef ?? localPaper
  const trailingRef = useRef<HTMLDivElement | null>(null)
  const [info, setInfo] = useState<PageInfo | null>(null)
  const [trailGap, setTrailGap] = useState(0)
  const last = useRef('')

  useEffect(() => {
    const view = editor.view
    if (!paged) {
      if (pagesKey.getState(view.state)?.breaks.length)
        view.dispatch(view.state.tr.setMeta(pagesKey, []).setMeta('addToHistory', false))
      ;(editor.storage as unknown as Record<string, { pageOf: unknown }>).docsPages.pageOf = null
      last.current = ''
      setInfo(null)
      setTrailGap(0)
      onLayout?.(null)
      return
    }
    let frame = 0,
      timer: ReturnType<typeof setTimeout> | undefined
    const run = () => {
      frame = 0
      if (view.isDestroyed || !paper.current) return
      const rect = paper.current.getBoundingClientRect()
      const scale = rect.width ? rect.width / g.width : 1
      if (!rect.width) return
      const m = measure(view, scale)
      if (!m) return
      // Tables that fit on a page move as a whole; taller ones split between rows.
      m.blocks.forEach((b, i) => {
        if (view.state.doc.child(i).type.name === 'table' && b.height <= g.content) b.splits = []
      })
      const blocks = [...m.blocks]
      const trail = trailingRef.current
      if (trail && trail.offsetHeight)
        blocks.push({ height: trail.getBoundingClientRect().height / scale })
      const layout = paginate(blocks, g.content)
      const breaks = breakDecorations(
        view,
        m,
        {
          ...layout,
          pages: layout.pages.filter((p) => p.start.block < m.blocks.length || p === layout.pages[0]),
        },
        g,
      )
      // Gap before the trailing section when it starts a new page.
      const tp = layout.pages.findIndex((p) => p.start.block === m.blocks.length)
      const tGap =
        tp > 0
          ? Math.max(0, g.content - layout.pages[tp - 1].used) +
            g.margins.bottom +
            PAGE_GAP +
            g.margins.top
          : 0
      const key = JSON.stringify([
        breaks.map((b) => [b.pos, Math.round(b.height), b.inline]),
        Math.round(tGap),
        layout.pages.length,
      ])
      const ids = m.ids
      const sections = sectionsFor(view.state.doc, layout, m)
      const pageOf = (id: string) => {
        const i = ids.indexOf(id)
        if (i >= 0) return pageOfBlock(layout, i) + 1
        // Nested blocks: find the top-level block containing it.
        let found: number | null = null
        view.state.doc.forEach((node, offset, index) => {
          if (found !== null) return
          node.descendants((n) => {
            if (n.attrs?.id === id) found = index
            return found === null
          })
          void offset
        })
        return found === null ? null : pageOfBlock(layout, found) + 1
      }
      const pageAt = (pos: number) => {
        let index = 0
        for (let i = 0; i < m.positions.length; i++) if (m.positions[i] <= pos) index = i
        let n = pageOfBlock(layout, index)
        for (const b of breaks) if (b.inline && b.pos <= pos && b.page > n) n = b.page
        return n + 1
      }
      ;(editor.storage as unknown as Record<string, { pageOf: unknown }>).docsPages.pageOf = pageOf
      const next: PageInfo = {
        geometry: g,
        layout,
        count: layout.pages.length,
        pageOf,
        pageAt,
        sections,
      }
      setInfo(next)
      onLayout?.(next)
      if (key === last.current) return
      last.current = key
      setTrailGap(tGap)
      view.dispatch(view.state.tr.setMeta(pagesKey, breaks).setMeta('addToHistory', false))
    }
    const schedule = () => {
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        if (!frame) frame = requestAnimationFrame(run)
      }, 60)
    }
    schedule()
    const onUpdate = () => schedule()
    editor.on('update', onUpdate)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    if (paper.current) ro?.observe(paper.current)
    const dom = view.dom
    dom.addEventListener('doc-layout', schedule)
    void document.fonts?.ready.then(schedule)
    return () => {
      editor.off('update', onUpdate)
      ro?.disconnect()
      dom.removeEventListener('doc-layout', schedule)
      if (frame) cancelAnimationFrame(frame)
      if (timer) clearTimeout(timer)
    }
  }, [editor, paged, g, page])

  const pages = paged ? Math.max(1, info?.count ?? 1) : 0
  const paperStyle: CSSProperties = paged
    ? {
        width: g.width,
        minHeight:
          'calc(' + pages * g.height + 'px + ' + Math.max(0, pages - 1) + ' * var(--doc-page-gap))',
        paddingTop: g.margins.top,
        paddingLeft: g.margins.left,
        paddingRight: g.margins.right,
        paddingBottom: 0,
        ...style,
      }
    : {
        maxWidth: Math.max(g.width, 600),
        paddingLeft: Math.min(g.margins.left, 96),
        paddingRight: Math.min(g.margins.right, 96),
        columnCount: page.columns > 1 ? page.columns : undefined,
        ...style,
      }
  const token = (text: string, n: number) =>
    text.replace(/\{page\}/g, String(n)).replace(/\{pages\}/g, String(pages))
  return (
    <div className="doc-canvas" data-mode={paged ? 'paged' : 'pageless'}>
      {before}
      <div className="doc-paper-row">
        <div
          ref={paper}
          className="doc-paper"
          data-mode={paged ? 'paged' : 'pageless'}
          style={{
            ...paperStyle,
            ['--doc-page-h' as string]: g.height + 'px',
            ['--doc-page-gap' as string]: PAGE_GAP + 'px',
          }}
        >
          {paged && (
            <div className="doc-sheets" aria-hidden="true">
              {Array.from({ length: pages }, (_, k) => {
                const sec = info?.sections[k]
                const first = k === 0 && page.differentFirst
                const header = first ? '' : (sec?.header ?? page.header)
                const footer = first ? '' : (sec?.footer ?? page.footer)
                const top = 'calc(' + k + ' * (' + g.height + 'px + var(--doc-page-gap)))'
                return (
                  <div
                    key={k}
                    className="doc-sheet"
                    style={{ top, height: g.height, background: page.background ?? undefined }}
                  >
                    {(header || page.pageNumbers === 'header') && (
                      <div
                        className="doc-sheet-header"
                        style={{
                          left: g.margins.left,
                          right: g.margins.right,
                          top: Math.max(12, g.margins.top / 2 - 10),
                        }}
                      >
                        <span>{token(header, k + 1)}</span>
                        {page.pageNumbers === 'header' && !first && (
                          <span className="doc-page-number">{k + 1}</span>
                        )}
                      </div>
                    )}
                    {(footer || page.pageNumbers === 'footer') && (
                      <div
                        className="doc-sheet-footer"
                        style={{
                          left: g.margins.left,
                          right: g.margins.right,
                          bottom: Math.max(12, g.margins.bottom / 2 - 10),
                        }}
                      >
                        <span>{token(footer, k + 1)}</span>
                        {page.pageNumbers === 'footer' && !first && (
                          <span className="doc-page-number">{k + 1}</span>
                        )}
                      </div>
                    )}
                    {info?.layout.pages[k]?.overflow && (
                      <div className="doc-sheet-overflow">Content is taller than the page</div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          <div className="doc-flow">
            {children}
            {trailing && (
              <>
                {paged && trailGap > 0 && (
                  <div
                    className="doc-page-gap"
                    style={{ height: 'calc(' + (trailGap - PAGE_GAP) + 'px + var(--doc-page-gap))' }}
                    aria-hidden="true"
                  />
                )}
                <div ref={trailingRef}>{trailing}</div>
              </>
            )}
          </div>
        </div>
        {margin}
      </div>
    </div>
  )
}

/** Header/footer overrides from the section each page starts in. */
function sectionsFor(doc: PMNode, layout: LayoutResult, m: Measured) {
  const out: { header: string | null; footer: string | null }[] = []
  let current: { header: string | null; footer: string | null } = { header: null, footer: null }
  let b = 0
  for (const p of layout.pages) {
    while (b < Math.min(p.start.block, m.positions.length)) {
      const node = doc.child(b)
      if (node.type.name === 'sectionBreak')
        current = {
          header: (node.attrs.header as string | null) ?? null,
          footer: (node.attrs.footer as string | null) ?? null,
        }
      b++
    }
    out.push(current)
  }
  return out
}
