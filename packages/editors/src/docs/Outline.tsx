// Document outline: a nested tree of the title and headings derived from the current document on
// every transaction. Highlights the section in view, collapses branches and jumps to a heading while
// remembering where you were so you can go back.
import { ChevronDown, ChevronRight, CornerUpLeft, ListTree } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { headingsOf, type Heading } from './extensions'

export type OutlineItem = Heading & { children: OutlineItem[] }

/** Nest headings by level. A deeper heading belongs to the nearest preceding shallower one. */
export function nestHeadings(list: Heading[]): OutlineItem[] {
  const root: OutlineItem[] = []
  const stack: OutlineItem[] = []
  for (const h of list) {
    const item: OutlineItem = { ...h, children: [] }
    while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop()
    ;(stack.length ? stack[stack.length - 1].children : root).push(item)
    stack.push(item)
  }
  return root
}

export function deriveOutline(doc: PMNode): OutlineItem[] {
  return nestHeadings(headingsOf(doc).filter((h) => h.text || h.level > 0))
}

/** The heading whose section contains `pos` (last heading at or before it). */
export function sectionAt(doc: PMNode, pos: number): Heading | null {
  let found: Heading | null = null
  for (const h of headingsOf(doc)) {
    if (h.pos <= pos) found = h
    else break
  }
  return found
}

type Return = { from: number; to: number; scroll: number }

export function OutlinePanel({
  editor,
  scroller,
}: {
  editor: Editor
  scroller: () => HTMLElement | null
}) {
  const [doc, setDoc] = useState(editor.state.doc)
  const [visible, setVisible] = useState<number | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [back, setBack] = useState<Return | null>(null)
  const items = useMemo(() => deriveOutline(doc), [doc])

  useEffect(() => {
    const update = () => setDoc(editor.state.doc)
    editor.on('update', update)
    editor.on('transaction', update)
    return () => {
      editor.off('update', update)
      editor.off('transaction', update)
    }
  }, [editor])

  // Highlight the section in view: the last heading whose top is above the upper third.
  const raf = useRef(0)
  useEffect(() => {
    const el = scroller()
    if (!el) return
    const measure = () => {
      raf.current = 0
      const top = el.getBoundingClientRect().top + el.clientHeight / 3
      let current: number | null = null
      for (const h of headingsOf(editor.state.doc)) {
        const dom = editor.view.nodeDOM(h.pos) as HTMLElement | null
        if (!dom?.getBoundingClientRect) continue
        if (dom.getBoundingClientRect().top <= top) current = h.pos
        else break
      }
      setVisible(current)
    }
    const onScroll = () => {
      if (!raf.current) raf.current = requestAnimationFrame(measure)
    }
    measure()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (raf.current) cancelAnimationFrame(raf.current)
    }
  }, [editor, scroller, doc])

  const jump = (h: Heading) => {
    const el = scroller()
    const sel = editor.state.selection
    setBack({ from: sel.from, to: sel.to, scroll: el?.scrollTop ?? 0 })
    const pos = Math.min(h.pos + 1, editor.state.doc.content.size)
    editor.view.dispatch(
      editor.state.tr
        .setSelection(TextSelection.create(editor.state.doc, pos))
        .setMeta('addToHistory', false),
    )
    const dom = editor.view.nodeDOM(h.pos) as HTMLElement | null
    dom?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
    editor.view.focus()
  }
  const goBack = () => {
    if (!back) return
    const size = editor.state.doc.content.size
    const from = Math.min(back.from, size),
      to = Math.min(back.to, size)
    try {
      editor.view.dispatch(
        editor.state.tr
          .setSelection(TextSelection.create(editor.state.doc, from, to))
          .setMeta('addToHistory', false),
      )
    } catch {
      /* position no longer valid */
    }
    const el = scroller()
    if (el) el.scrollTop = back.scroll
    setBack(null)
    editor.view.focus()
  }
  const toggle = (key: string) =>
    setCollapsed((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  const render = (list: OutlineItem[], depth: number) => (
    <ul role={depth ? 'group' : 'tree'} aria-label={depth ? undefined : 'Document outline'}>
      {list.map((h) => {
        const key = h.id ?? 'p' + h.pos
        const open = !collapsed.has(key)
        return (
          <li
            key={key}
            role="treeitem"
            aria-expanded={h.children.length ? open : undefined}
            aria-level={depth + 1}
          >
            <div
              className={'doc-outline-row' + (visible === h.pos ? ' is-visible' : '')}
              style={{ paddingLeft: depth * 12 }}
            >
              {h.children.length ? (
                <button
                  type="button"
                  className="doc-outline-toggle"
                  aria-label={(open ? 'Collapse ' : 'Expand ') + (h.text || 'section')}
                  onClick={() => toggle(key)}
                >
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              ) : (
                <span className="doc-outline-toggle" />
              )}
              <button
                type="button"
                className={'doc-outline-link level-' + h.level}
                aria-current={visible === h.pos ? 'location' : undefined}
                onClick={() => jump(h)}
              >
                {h.text || 'Untitled heading'}
              </button>
            </div>
            {open && h.children.length > 0 && render(h.children, depth + 1)}
          </li>
        )
      })}
    </ul>
  )

  return (
    <div className="doc-outline">
      {back && (
        <button type="button" className="doc-outline-back" onClick={goBack}>
          <CornerUpLeft size={14} /> Back to where you were
        </button>
      )}
      {items.length ? (
        render(items, 0)
      ) : (
        <p className="hint">
          <ListTree size={14} /> Headings you add appear here.
        </p>
      )}
    </div>
  )
}
