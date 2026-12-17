// Horizontal ruler above the page: page margins (people with edit rights), the current paragraph's
// left, first-line and right indents, and custom tab stops (click the ruler to add one, drag it to
// move, drag it off the ruler to remove it). Handles are keyboard sliders. Each drag commits one
// change so undo restores the previous value in one step.
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { Editor } from '@tiptap/react'
import { Extension } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Op } from '../model/ops'
import { set } from '../model/ops'
import type { PageSetup } from '../model/v2'
import { pageSizes } from '../model/v2'
import { MIXED, blockAttr, setBlockAttrs } from './commands'
import { INDENT_STEP } from './extensions'
import { pageGeometry, ptToPx } from './layout'
import { useSelectionRect } from './LinkPopover'

/** Default tab interval when a paragraph has no custom stop past the caret (0.5 in). */
export const DEFAULT_TAB = 36

/* ───────────────────────── Tab stops ───────────────────────── */

type TabState = { widths: Map<number, number>; deco: DecorationSet; passes: number }
export const tabsKey = new PluginKey<TabState>('docTabs')

function tabDecorations(doc: PMNode, widths: Map<number, number>) {
  const decos: Decoration[] = []
  for (const [pos, w] of widths)
    if (pos >= 0 && pos < doc.content.size && doc.textBetween(pos, pos + 1) === '\t')
      decos.push(
        Decoration.inline(pos, pos + 1, { class: 'doc-tab', style: 'width: ' + w.toFixed(1) + 'px' }),
      )
  return DecorationSet.create(doc, decos)
}

/** Next stop (points from the left margin) after `x` points; falls back to the default interval. */
export function nextTabStop(stops: readonly number[], x: number) {
  const custom = [...stops].sort((a, b) => a - b).find((s) => s > x + 0.5)
  return custom ?? (Math.floor(x / DEFAULT_TAB + 1e-6) + 1) * DEFAULT_TAB
}

/** Measure tab characters in paragraphs with custom stops and size them to reach the next stop. */
function measureTabs(view: EditorView): Map<number, number> | null {
  const widths = new Map<number, number>()
  let any = false
  view.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    const stops = node.attrs.tabStops as number[] | null
    if (!Array.isArray(stops) || !stops.length || !node.textContent.includes('\t')) return false
    const dom = view.nodeDOM(pos)
    if (!(dom instanceof HTMLElement)) return false
    any = true
    const rect = dom.getBoundingClientRect()
    const scale = dom.offsetWidth ? rect.width / dom.offsetWidth : 1
    const indent = ptToPx((node.attrs.indent as number | null) ?? 0) * scale
    const origin = rect.left - indent
    node.forEach((child, offset) => {
      if (!child.isText) return
      const text = child.text ?? ''
      for (let i = text.indexOf('\t'); i >= 0; i = text.indexOf('\t', i + 1)) {
        const at = pos + 1 + offset + i
        let left: number
        try {
          left = view.coordsAtPos(at, 1).left
        } catch {
          continue
        }
        const x = (left - origin) / scale / ptToPx(1)
        const stop = nextTabStop(stops, x)
        widths.set(at, Math.max(2, ptToPx(stop - x)))
      }
    })
    return false
  })
  return any ? widths : null
}

const same = (a: Map<number, number>, b: Map<number, number>) =>
  a.size === b.size && [...a].every(([k, v]) => Math.abs((b.get(k) ?? -99) - v) < 0.75)

/** Sizes tab characters to custom tab stops (paragraph attr `tabStops`, points from the left margin). */
export const TabStops = Extension.create({
  name: 'tabStops',
  addProseMirrorPlugins() {
    return [
      new Plugin<TabState>({
        key: tabsKey,
        state: {
          init: () => ({ widths: new Map(), deco: DecorationSet.empty, passes: 0 }),
          apply(tr, prev) {
            const meta = tr.getMeta(tabsKey) as Map<number, number> | undefined
            if (meta)
              return { widths: meta, deco: tabDecorations(tr.doc, meta), passes: prev.passes + 1 }
            if (!tr.docChanged) return prev
            const widths = new Map<number, number>()
            for (const [pos, w] of prev.widths) {
              const r = tr.mapping.mapResult(pos, 1)
              if (!r.deleted) widths.set(r.pos, w)
            }
            return { widths, deco: tabDecorations(tr.doc, widths), passes: 0 }
          },
        },
        props: { decorations: (state) => tabsKey.getState(state)?.deco },
        view(view) {
          let frame = 0
          const run = () => {
            frame = 0
            if (view.isDestroyed) return
            const state = tabsKey.getState(view.state)
            // Each pass settles at least one more tab on a line; stop after a few passes.
            if (!state || state.passes > 6) return
            const next = measureTabs(view) ?? new Map<number, number>()
            if (same(next, state.widths)) return
            view.dispatch(view.state.tr.setMeta(tabsKey, next).setMeta('addToHistory', false))
          }
          const schedule = () => {
            if (!frame && typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(run)
          }
          schedule()
          return {
            update(v, prevState) {
              if (
                v.state.doc !== prevState.doc ||
                tabsKey.getState(v.state) !== tabsKey.getState(prevState)
              )
                schedule()
            },
            destroy() {
              if (frame) cancelAnimationFrame(frame)
            },
          }
        },
      }),
    ]
  },
})

/* ───────────────────────── Ruler ───────────────────────── */

const metric = () => {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region
    return !['US', 'LR', 'MM'].includes(region ?? 'US')
  } catch {
    return false
  }
}

/** Snap a point value to the ruler grid (1/16 in or 1 mm). */
export function snapPoints(pt: number, useMetric: boolean) {
  const step = useMetric ? 72 / 25.4 : 4.5
  return Math.round(pt / step) * step
}

const fmt = (pt: number, useMetric: boolean) =>
  useMetric
    ? (pt / (72 / 2.54)).toFixed(2).replace(/\.?0+$/, '') + ' cm'
    : (pt / 72).toFixed(2).replace(/\.?0+$/, '') + ' in'

type Drag =
  | { kind: 'margin'; side: 'left' | 'right'; value: number }
  | { kind: 'indent' | 'first' | 'right'; value: number }
  | { kind: 'tab'; index: number; value: number; remove: boolean }

export type RulerProps = {
  editor: Editor
  page: PageSetup
  /** Paragraph indents and tab stops can change. */
  editable: boolean
  /** Page margins can change. */
  canEditPage: boolean
  apply: (ops: Op[], label: string) => void
}

export function Ruler({ editor, page, editable, canEditPage, apply }: RulerProps) {
  useSelectionRect(editor) // re-render on selection and edits
  const ref = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const latest = useRef<{ drag: Drag | null; commit: (d: Drag) => void }>({
    drag: null,
    commit: () => {},
  })
  const [useMetric] = useState(metric)
  const size = pageSizes[page.size] ?? pageSizes.letter
  const g = pageGeometry(size, page.orientation, page.margins)
  const widthPt = page.orientation === 'landscape' ? size[1] : size[0]
  const contentPt = widthPt - page.margins.left - page.margins.right
  const num = (attr: string) => {
    const v = blockAttr(editor.state, attr)
    return v === MIXED ? null : ((v as number | null) ?? 0)
  }
  const indent = num('indent')
  const first = num('firstLineIndent')
  const right = num('indentRight')
  const stopsValue = blockAttr(editor.state, 'tabStops')
  const stops = stopsValue === MIXED ? null : ((stopsValue as number[] | null) ?? [])

  useEffect(() => {
    if (!drag) return
    const toPt = (clientX: number) => {
      const r = ref.current!.getBoundingClientRect()
      return ((clientX - r.left) / r.width) * widthPt
    }
    const move = (e: PointerEvent) => {
      const x = toPt(e.clientX)
      const snap = (v: number) => (e.altKey ? Math.round(v) : snapPoints(v, useMetric))
      setDrag((d) => {
        if (!d) return d
        if (d.kind === 'margin')
          return {
            ...d,
            value: Math.max(0, Math.min(300, snap(d.side === 'left' ? x : widthPt - x))),
          }
        const rel = x - page.margins.left
        if (d.kind === 'indent') return { ...d, value: Math.max(0, Math.min(contentPt - 36, snap(rel))) }
        if (d.kind === 'first')
          return {
            ...d,
            value: Math.max(-(indent ?? 0), Math.min(contentPt - 36, snap(rel - (indent ?? 0)))),
          }
        if (d.kind === 'right')
          return { ...d, value: Math.max(0, Math.min(contentPt - 36, snap(contentPt - rel))) }
        const r = ref.current!.getBoundingClientRect()
        return {
          ...d,
          value: Math.max(0, Math.min(contentPt, snap(rel))),
          remove: Math.abs(e.clientY - (r.top + r.height / 2)) > 28,
        }
      })
    }
    const up = () => {
      const d = latest.current.drag
      setDrag(null)
      if (d) latest.current.commit(d)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [drag?.kind])

  const setPara = (attrs: Record<string, unknown>) => {
    const tr = setBlockAttrs(editor.state, attrs)
    if (tr) editor.view.dispatch(tr)
  }
  const commit = (d: Drag) => {
    const v = Math.round(d.value * 10) / 10
    if (d.kind === 'margin') {
      if (v !== page.margins[d.side]) apply([set(['page', 'margins', d.side], v)], 'Change margin')
    } else if (d.kind === 'indent') setPara({ indent: v || null })
    else if (d.kind === 'first') setPara({ firstLineIndent: v || null })
    else if (d.kind === 'right') setPara({ indentRight: v || null })
    else if (d.kind === 'tab' && stops) {
      const next = stops.filter((_, i) => i !== d.index)
      if (!d.remove) next.push(v)
      const clean = [...new Set(next)].sort((a, b) => a - b)
      setPara({ tabStops: clean.length ? clean : null })
    }
  }
  latest.current = { drag, commit }
  const start = (d: Drag) => (e: ReactPointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDrag(d)
  }
  const keys =
    (kind: Drag['kind'], value: number, onChange: (v: number) => void) => (e: ReactKeyboardEvent) => {
      const step = e.shiftKey ? 1 : 9
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const dir = e.key === 'ArrowRight' ? 1 : -1
        // Margins and right indents grow toward the centre of the page.
        const sign =
          kind === 'right' ||
          (kind === 'margin' && (e.currentTarget as HTMLElement).dataset.side === 'right')
            ? -1
            : 1
        onChange(Math.max(kind === 'first' ? -(indent ?? 0) : 0, value + dir * sign * step))
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (kind === 'tab') {
          e.preventDefault()
          onChange(-1)
        }
      }
    }

  const leftMargin = drag?.kind === 'margin' && drag.side === 'left' ? drag.value : page.margins.left
  const rightMargin = drag?.kind === 'margin' && drag.side === 'right' ? drag.value : page.margins.right
  const ind = drag?.kind === 'indent' ? drag.value : (indent ?? 0)
  const fl = drag?.kind === 'first' ? drag.value : (first ?? 0)
  const ri = drag?.kind === 'right' ? drag.value : (right ?? 0)
  const pct = (pt: number) => (pt / widthPt) * 100 + '%'
  const unitPt = useMetric ? 72 / 2.54 : 72
  const ticks: { at: number; major: boolean; label?: string }[] = []
  const minor = useMetric ? unitPt / 2 : unitPt / 8
  for (let t = 0, k = 0; t <= widthPt - page.margins.left + 0.01; t += minor, k++) {
    const major = useMetric ? k % 2 === 0 : k % 8 === 0
    ticks.push({
      at: page.margins.left + t,
      major,
      label: major && t > 0 ? String(Math.round(t / unitPt)) : undefined,
    })
  }
  for (let t = minor, k = 1; t <= page.margins.left + 0.01; t += minor, k++) {
    const major = useMetric ? k % 2 === 0 : k % 8 === 0
    ticks.push({
      at: page.margins.left - t,
      major,
      label: major ? String(Math.round(t / unitPt)) : undefined,
    })
  }
  const shownStops = (stops ?? []).map((s, i) =>
    drag?.kind === 'tab' && drag.index === i ? drag.value : s,
  )
  const draggingNew = drag?.kind === 'tab' && drag.index === -1

  return (
    <div
      ref={ref}
      className="doc-ruler"
      style={{ width: g.width }}
      role="group"
      aria-label="Ruler"
      onPointerDown={(e) => {
        if (!editable || !stops || e.button !== 0 || e.target !== e.currentTarget) return
        const r = ref.current!.getBoundingClientRect()
        const rel = ((e.clientX - r.left) / r.width) * widthPt - leftMargin
        if (rel <= 0 || rel >= contentPt) return
        e.preventDefault()
        setDrag({ kind: 'tab', index: -1, value: snapPoints(rel, useMetric), remove: false })
      }}
      title={editable && stops ? 'Click to add a tab stop' : undefined}
    >
      <div className="doc-ruler-margin" style={{ left: 0, width: pct(leftMargin) }} />
      <div className="doc-ruler-margin" style={{ right: 0, width: pct(rightMargin) }} />
      {ticks.map((t, i) => (
        <span
          key={i}
          className={'doc-ruler-tick' + (t.major ? ' is-major' : '')}
          style={{ left: pct(t.at) }}
          aria-hidden
        >
          {t.label}
        </span>
      ))}
      {canEditPage &&
        (['left', 'right'] as const).map((side) => {
          const value = side === 'left' ? leftMargin : rightMargin
          return (
            <span
              key={side}
              className="doc-ruler-margin-handle"
              data-side={side}
              role="slider"
              tabIndex={0}
              aria-label={side === 'left' ? 'Left margin' : 'Right margin'}
              aria-valuemin={0}
              aria-valuemax={300}
              aria-valuenow={Math.round(value)}
              aria-valuetext={fmt(value, useMetric)}
              style={side === 'left' ? { left: pct(value) } : { right: pct(value) }}
              onPointerDown={start({ kind: 'margin', side, value })}
              onKeyDown={keys('margin', value, (v) =>
                apply([set(['page', 'margins', side], Math.min(300, v))], 'Change margin'),
              )}
            />
          )
        })}
      {editable && indent !== null && first !== null && (
        <>
          <span
            className="doc-ruler-indent is-first"
            role="slider"
            tabIndex={0}
            aria-label="First line indent"
            aria-valuenow={Math.round(fl)}
            aria-valuetext={fmt(fl, useMetric)}
            title={'First line indent ' + fmt(fl, useMetric)}
            style={{ left: pct(leftMargin + ind + fl) }}
            onPointerDown={start({ kind: 'first', value: fl })}
            onKeyDown={keys('first', fl, (v) => setPara({ firstLineIndent: v || null }))}
          />
          <span
            className="doc-ruler-indent is-left"
            role="slider"
            tabIndex={0}
            aria-label="Left indent"
            aria-valuenow={Math.round(ind)}
            aria-valuetext={fmt(ind, useMetric)}
            title={'Left indent ' + fmt(ind, useMetric)}
            style={{ left: pct(leftMargin + ind) }}
            onPointerDown={start({ kind: 'indent', value: ind })}
            onKeyDown={keys('indent', ind, (v) =>
              setPara({ indent: Math.min(v, INDENT_STEP * 20) || null }),
            )}
          />
        </>
      )}
      {editable && right !== null && (
        <span
          className="doc-ruler-indent is-right"
          role="slider"
          tabIndex={0}
          aria-label="Right indent"
          aria-valuenow={Math.round(ri)}
          aria-valuetext={fmt(ri, useMetric)}
          title={'Right indent ' + fmt(ri, useMetric)}
          style={{ right: pct(rightMargin + ri) }}
          onPointerDown={start({ kind: 'right', value: ri })}
          onKeyDown={keys('right', ri, (v) => setPara({ indentRight: v || null }))}
        />
      )}
      {editable &&
        stops &&
        shownStops.map((s, i) => (
          <span
            key={i}
            className={
              'doc-ruler-tab' +
              (drag?.kind === 'tab' && drag.index === i && drag.remove ? ' is-removing' : '')
            }
            role="slider"
            tabIndex={0}
            aria-label={'Tab stop ' + (i + 1)}
            aria-valuenow={Math.round(s)}
            aria-valuetext={fmt(s, useMetric) + '. Delete to remove.'}
            style={{ left: pct(leftMargin + s) }}
            onPointerDown={start({ kind: 'tab', index: i, value: s, remove: false })}
            onKeyDown={keys('tab', s, (v) => {
              const next = stops.filter((_, k) => k !== i)
              if (v >= 0) next.push(Math.min(contentPt, v))
              setPara({ tabStops: next.length ? [...new Set(next)].sort((a, b) => a - b) : null })
            })}
          />
        ))}
      {draggingNew && (
        <span
          className="doc-ruler-tab is-new"
          style={{ left: pct(leftMargin + drag.value) }}
          aria-hidden
        />
      )}
      {drag && (
        <span
          className="doc-ruler-readout"
          style={{
            left: pct(
              drag.kind === 'margin'
                ? drag.side === 'left'
                  ? drag.value
                  : widthPt - drag.value
                : leftMargin +
                    (drag.kind === 'first'
                      ? ind + drag.value
                      : drag.kind === 'right'
                        ? contentPt - drag.value
                        : drag.value),
            ),
          }}
          aria-live="polite"
        >
          {drag.kind === 'tab' && drag.remove ? 'Remove' : fmt(drag.value, useMetric)}
        </span>
      )}
    </div>
  )
}
