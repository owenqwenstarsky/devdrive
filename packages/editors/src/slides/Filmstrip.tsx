// Slide thumbnails: virtualized (fixed-height rows) so 100+ slide decks stay fast, multi-select with
// Shift/Mod, drag reorder with an insertion marker, keyboard navigation, skip markers, comment badges
// and collaborator presence. Structural commands (delete, duplicate, move) run through the registry.
import { EyeOff, MessageSquare, Plus } from 'lucide-react'
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import type { Slide, SlidesFile } from '../model/v2'
import type { Peer } from '../session/types'
import { buildScene, slideTitle, type SceneEnv } from './scene'
import { SceneView } from './SceneView'
import { rangeSelect } from './selection'

export const THUMB_W = 168
const GAP = 14

export type FilmstripProps = {
  file: SlidesFile
  env: SceneEnv
  active: string
  selected: string[]
  /** Change selection; `active` is the slide shown on the stage. */
  onSelect: (ids: string[], active: string) => void
  onMove: (ids: string[], to: number) => void
  onNewSlide: () => void
  readOnly: boolean
  badges?: Map<string, { count: number; active: boolean }>
  peers?: Peer[]
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void
  onContextMenu?: (e: React.MouseEvent) => void
  /** Increment to move keyboard focus to the active thumbnail. */
  focusKey?: number
}

const Thumb = memo(function Thumb({
  file,
  slide,
  env,
}: {
  file: SlidesFile
  slide: Slide
  env: SceneEnv
}) {
  const scene = buildScene(file, slide, 'thumbnail', env)
  return <SceneView scene={scene} scale={THUMB_W / file.size.width} />
})

type Drag = { id: string; ids: string[]; startY: number; moved: boolean; to: number; pointer: number }

export function Filmstrip(props: FilmstripProps) {
  const { file, active, selected, readOnly } = props
  const list = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState({ top: 0, height: 0 })
  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const anchor = useRef(active)
  const thumbH = (THUMB_W * file.size.height) / file.size.width
  const ITEM = thumbH + GAP + 6
  const n = file.slides.length
  const order = file.slides.map((s) => s.id)

  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const update = () => setScroll({ top: el.scrollTop, height: el.clientHeight })
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [])

  // Keep the active slide in view.
  const activeIndex = order.indexOf(active)
  useEffect(() => {
    const el = list.current
    if (!el || activeIndex < 0) return
    const top = activeIndex * ITEM,
      bottom = top + ITEM
    if (top < el.scrollTop) el.scrollTop = top
    else if (el.clientHeight && bottom > el.scrollTop + el.clientHeight)
      el.scrollTop = bottom - el.clientHeight
  }, [activeIndex, ITEM])

  useEffect(() => {
    if (props.focusKey)
      list.current
        ?.querySelector<HTMLElement>('[data-slide][tabindex="0"]')
        ?.focus({ preventScroll: true })
  }, [props.focusKey])

  const overscan = 4
  const visibleCount = scroll.height ? Math.ceil(scroll.height / ITEM) : 24
  const first = Math.max(0, Math.floor(scroll.top / ITEM) - overscan)
  const last = Math.min(n - 1, first + visibleCount + overscan * 2)
  const indices = new Set<number>()
  for (let i = first; i <= last; i++) indices.add(i)
  if (activeIndex >= 0) indices.add(activeIndex)

  const select = (id: string, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (e.shiftKey) props.onSelect(rangeSelect(order, anchor.current, id), id)
    else if (e.metaKey || e.ctrlKey) {
      const has = selected.includes(id)
      const next = has
        ? selected.filter((s) => s !== id)
        : order.filter((s) => s === id || selected.includes(s))
      if (!next.length) return
      anchor.current = id
      props.onSelect(next, has ? (id === active ? next[0] : active) : id)
    } else {
      anchor.current = id
      props.onSelect([id], id)
    }
  }

  const indexAt = (clientY: number) => {
    const el = list.current!
    const r = el.getBoundingClientRect()
    return Math.max(0, Math.min(n, Math.round((clientY - r.top + el.scrollTop - 6) / ITEM)))
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>, id: string) {
    if (e.button !== 0) {
      if (!selected.includes(id)) props.onSelect([id], id)
      return
    }
    const additive = e.shiftKey || e.metaKey || e.ctrlKey
    if (additive || !selected.includes(id)) select(id, e)
    else props.onSelect(selected, id)
    if (additive || readOnly) return
    const d: Drag = {
      id,
      ids: selected.includes(id) ? selected : [id],
      startY: e.clientY,
      moved: false,
      to: -1,
      pointer: e.pointerId,
    }
    dragRef.current = d
    try {
      list.current?.setPointerCapture?.(e.pointerId)
    } catch {
      // Pointer no longer active.
    }
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current
    if (!d) return
    if (!d.moved && Math.abs(e.clientY - d.startY) < 4) return
    const el = list.current!
    const r = el.getBoundingClientRect()
    if (e.clientY < r.top + 32) el.scrollTop -= 12
    else if (e.clientY > r.bottom - 32) el.scrollTop += 12
    const next = { ...d, moved: true, to: indexAt(e.clientY) }
    dragRef.current = next
    setDrag(next)
  }
  function finish(commit: boolean) {
    const d = dragRef.current
    dragRef.current = null
    setDrag(null)
    if (d && list.current?.hasPointerCapture?.(d.pointer)) list.current.releasePointerCapture(d.pointer)
    if (!d) return
    if (!d.moved) {
      if (commit && selected.length > 1 && selected.includes(d.id)) props.onSelect([d.id], d.id)
      return
    }
    if (commit && d.to >= 0) props.onMove(d.ids, d.to)
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (dragRef.current && e.key === 'Escape') {
      e.preventDefault()
      finish(false)
      return
    }
    const mod = e.metaKey || e.ctrlKey
    if (
      !mod &&
      !e.altKey &&
      (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End')
    ) {
      e.preventDefault()
      const i = activeIndex
      const j =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? n - 1
            : Math.max(0, Math.min(n - 1, i + (e.key === 'ArrowUp' ? -1 : 1)))
      const id = order[j]
      if (e.shiftKey) props.onSelect(rangeSelect(order, anchor.current, id), id)
      else {
        anchor.current = id
        props.onSelect([id], id)
      }
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLElement>(`[data-slide="${id}"]`)?.focus({ preventScroll: true }),
      )
      return
    }
    props.onKeyDown?.(e)
  }

  const peersBySlide = new Map<string, Peer[]>()
  for (const p of props.peers ?? []) {
    const s = p.location?.slide
    if (s) peersBySlide.set(s, [...(peersBySlide.get(s) ?? []), p])
  }

  // A div with the navigation role rather than <nav>: the app's global `nav` styles (centered row
  // flex, padding, borders) would collapse the list's width and hide every thumbnail.
  return (
    <div role="navigation" className="sl-filmstrip" aria-label="Slides" data-scope="panel">
      <div
        ref={list}
        className="sl-film-list"
        role="listbox"
        aria-multiselectable="true"
        aria-label={`Slides, ${n} total`}
        onScroll={(e) =>
          setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })
        }
        onPointerMove={onPointerMove}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
        onKeyDown={onKeyDown}
        onContextMenu={props.onContextMenu}
      >
        <div className="sl-film-inner" style={{ height: n * ITEM + 12 }}>
          {[...indices]
            .sort((a, b) => a - b)
            .map((i) => {
              const s = file.slides[i]
              if (!s) return null
              const isActive = s.id === active
              const isSelected = selected.includes(s.id)
              const badge = props.badges?.get(s.id)
              const peers = peersBySlide.get(s.id)
              const title = slideTitle(s)
              const sectionStart = s.section && file.slides[i - 1]?.section !== s.section
              return (
                <div
                  key={s.id}
                  data-slide={s.id}
                  role="option"
                  aria-selected={isSelected}
                  aria-current={isActive ? 'true' : undefined}
                  aria-label={`Slide ${i + 1}${title ? ': ' + title : ''}${s.skip ? ', skipped' : ''}${badge ? `, ${badge.count} comment${badge.count === 1 ? '' : 's'}` : ''}`}
                  tabIndex={isActive ? 0 : -1}
                  className={
                    'sl-film-item' +
                    (isActive ? ' is-active' : '') +
                    (isSelected ? ' is-selected' : '') +
                    (s.skip ? ' is-skipped' : '')
                  }
                  style={{ top: i * ITEM + 6, height: thumbH + 6 }}
                  onPointerDown={(e) => onPointerDown(e, s.id)}
                >
                  <span className="sl-film-num">{i + 1}</span>
                  <div className="sl-film-thumb" style={{ width: THUMB_W, height: thumbH }}>
                    <Thumb file={file} slide={s} env={props.env} />
                    {sectionStart && <span className="sl-film-section">{s.section}</span>}
                    {s.skip && (
                      <span className="sl-film-skip" title="Skipped in presentation">
                        <EyeOff size={14} />
                      </span>
                    )}
                    {badge && (
                      <span
                        className={'sl-film-badge' + (badge.active ? ' is-active' : '')}
                        title={`${badge.count} comment${badge.count === 1 ? '' : 's'}`}
                      >
                        <MessageSquare size={11} /> {badge.count}
                      </span>
                    )}
                    {peers && (
                      <span className="sl-film-peers">
                        {peers.slice(0, 3).map((p) => (
                          <span key={p.client} style={{ background: p.color }} title={p.name} />
                        ))}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          {drag?.moved && drag.to >= 0 && (
            <div className="sl-film-marker" style={{ top: drag.to * ITEM + 2 }} aria-hidden="true" />
          )}
        </div>
      </div>
      {!readOnly && (
        <button
          type="button"
          className="sl-film-new"
          onClick={props.onNewSlide}
          title="New slide (Mod+M)"
        >
          <Plus size={16} /> New slide
        </button>
      )}
      <div className="sr-only" aria-live="polite">
        {drag?.moved && drag.to >= 0
          ? `Move ${drag.ids.length} slide${drag.ids.length === 1 ? '' : 's'} to position ${drag.to + 1}`
          : ''}
      </div>
    </div>
  )
}
