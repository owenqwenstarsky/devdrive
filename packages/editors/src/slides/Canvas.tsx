// The editing stage: renders the current slide (or layout in master editing) through the shared scene
// renderer and handles direct manipulation. Pointers map through zoom (the stage is a CSS-scaled
// logical surface) and rotation; the stage captures the pointer until release; Escape cancels and
// restores; each completed move, resize, rotate, crop or endpoint drag commits exactly one undo step.
import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from 'react'
import type { Op } from '../model/ops'
import { set } from '../model/ops'
import type { Paragraph, Slide, SlideObject, SlidesFile } from '../model/v2'
import {
  boundsOf,
  boxFromEndpoints,
  boxOf,
  center,
  rectFromPoints,
  toLocal,
  type Box,
  type Point,
  type Rect,
} from './geometry'
import { setGeometry, withDerived, type Geometry, type Target } from './edits'
import { Guides } from './Guides'
import { Handles } from './Handles'
import { InlineText, TableEditor, type InlineTextHandle } from './InlineText'
import { buildScene, layoutAsSlide, type Scene, type SceneEnv, type SceneObject } from './scene'
import { SceneView } from './SceneView'
import {
  clickSelect,
  expandSelection,
  groupOf,
  hitTest,
  marqueeSelect,
  selectionFrame,
} from './selection'
import {
  cropEdge,
  mustKeepAspect,
  resizeBox,
  rotateBoxes,
  scaleBoxes,
  screenToSlide,
  snapMove,
  snapResize,
  viewport,
  type CropEdge,
  type Guide,
  type Handle,
} from './transforms'

type Overrides = Record<string, Partial<SlideObject>>
type Preview = { overrides: Overrides | null; guides: Guide[]; marquee?: Rect; over?: string }

type Gesture =
  | { kind: 'move'; start: Point; ids: string[]; origin: Map<string, Box>; moved: boolean }
  | { kind: 'resize'; handle: Handle; start: Point; ids: string[]; origin: Map<string, Box>; frame: Box }
  | { kind: 'rotate'; start: Point; ids: string[]; origin: Map<string, Box>; frame: Box }
  | { kind: 'marquee'; start: Point; base: string[]; rect?: Rect }
  | { kind: 'end'; id: string; end: 'a' | 'b'; a: Point; b: Point; over?: string }
  | {
      kind: 'crop'
      id: string
      edge: CropEdge
      start: Point
      box: Box
      crop: NonNullable<SlideObject['image']>['crop']
    }

const SNAP_PX = 6
const DRAG_PX = 3

/** Slide with preview geometry applied (pure). */
export function withOverrides(slide: Slide, overrides: Overrides | null): Slide {
  if (!overrides) return slide
  return {
    ...slide,
    objects: slide.objects.map((o) => (overrides[o.id] ? { ...o, ...overrides[o.id] } : o)),
  }
}

const angle = (c: Point, p: Point) => (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI

export type CanvasProps = {
  file: SlidesFile
  target: Target
  env: SceneEnv
  zoom: number
  selection: string[]
  onSelect: (ids: string[]) => void
  editing: string | null
  caret?: { x: number; y: number } | null
  onEdit: (id: string | null, caret?: { x: number; y: number } | null) => void
  cropping: string | null
  onCrop: (id: string | null) => void
  readOnly: boolean
  snapping: boolean
  /** Commit ops as one undo step with the selection to restore. */
  commit: (ops: Op[], label: string, selection?: string[]) => void
  onTextChange: (id: string, paragraphs: Paragraph[]) => void
  onTableChange: (id: string, rows: string[][]) => void
  inlineRef?: Ref<InlineTextHandle>
  /** Activated an empty image or chart placeholder. */
  onPlaceholder?: (o: SceneObject) => void
  onImage?: (item: string, size: { width: number; height: number }) => void
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void
  onContextMenu?: (e: React.MouseEvent) => void
  /** Overlays in logical coordinates (comment badges, peers, find highlights). */
  overlays?: (scene: Scene) => ReactNode
  label: string
  /** Notify a blocked action (e.g. moving a locked object). */
  notify?: (message: string) => void
}

export function Canvas(props: CanvasProps) {
  const { file, target, env, zoom, selection, readOnly, editing, cropping } = props
  const stage = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [preview, setPreviewState] = useState<Preview | null>(null)
  // The latest preview, readable synchronously when the pointer is released.
  const previewRef = useRef<Preview | null>(null)
  const setPreview = (p: Preview | null) => {
    previewRef.current = p
    setPreviewState(p)
  }
  const base: Slide = target.slide ?? layoutAsSlide(target.layout!)
  const sceneBase = useMemo(() => buildScene(file, base, 'edit', env), [file, base, env])
  const shown = useMemo(
    () =>
      preview?.overrides
        ? buildScene(file, withOverrides(base, preview.overrides), 'edit', env)
        : sceneBase,
    [file, base, env, preview, sceneBase],
  )

  const toSlide = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect()
    return screenToSlide(viewport(zoom, r.left, r.top), { x: e.clientX, y: e.clientY })
  }
  const objectOf = (id: string) => target.objects.find((o) => o.id === id)
  const sceneObject = (id: string) => sceneBase.objects.find((o) => o.id === id)
  const boxes = (ids: string[]) =>
    new Map(ids.flatMap((id) => (sceneObject(id) ? [[id, boxOf(sceneObject(id)!)] as const] : [])))
  const others = (ids: string[]) =>
    sceneBase.objects.filter((o) => !ids.includes(o.id) && !o.empty).map((o) => boundsOf(boxOf(o)))

  function end(commitIt: boolean, e?: { pointerId: number }) {
    const g = gesture.current
    gesture.current = null
    if (e && stage.current?.hasPointerCapture?.(e.pointerId))
      stage.current.releasePointerCapture(e.pointerId)
    const p = previewRef.current
    setPreview(null)
    if (!g) return
    if (g.kind === 'marquee') {
      if (!commitIt) props.onSelect(g.base)
      return
    }
    if (!commitIt || !p?.overrides) return
    const t = target
    let ops: Op[] = []
    let label = 'Move'
    if (g.kind === 'move' || g.kind === 'resize' || g.kind === 'rotate') {
      const patches: Record<string, Geometry> = {}
      for (const [id, o] of Object.entries(p.overrides))
        patches[id] = { x: o.x, y: o.y, w: o.w, h: o.h, rotation: o.rotation }
      if (g.kind === 'resize') {
        // Automatic-height text keeps following its content unless its height was dragged.
        for (const id of Object.keys(patches)) {
          const src = objectOf(id)
          if (src?.text?.autoHeight && !/^[ns]$/.test(g.handle)) delete patches[id].h
        }
      }
      ops = setGeometry(t, patches, { resized: g.kind === 'resize' })
      label = g.kind === 'move' ? 'Move' : g.kind === 'resize' ? 'Resize' : 'Rotate'
      if (g.kind === 'move')
        for (const id of g.ids) {
          // A dragged connector detaches from objects that did not move with it.
          const o = objectOf(id)
          if (!o?.line) continue
          const from = o.line.from && !g.ids.includes(o.line.from)
          const to = o.line.to && !g.ids.includes(o.line.to)
          if (from || to)
            ops.push(
              set([...t.path, id, 'line'], {
                ...o.line,
                ...(from ? { from: undefined } : {}),
                ...(to ? { to: undefined } : {}),
              }),
            )
        }
    } else if (g.kind === 'end') {
      const o = objectOf(g.id)
      const ov = p.overrides[g.id]
      if (!o || !ov) return
      ops = setGeometry(t, { [g.id]: { x: ov.x, y: ov.y, w: ov.w, h: ov.h } })
      ops.push(set([...t.path, g.id, 'line'], ov.line))
      label = p.over ? 'Connect' : 'Move line end'
    } else if (g.kind === 'crop') {
      const ov = p.overrides[g.id]
      const o = objectOf(g.id)
      if (!o?.image || !ov?.image) return
      ops = setGeometry(t, { [g.id]: { x: ov.x, y: ov.y, w: ov.w, h: ov.h } })
      ops.push(set([...t.path, g.id, 'image', 'crop'], ov.image.crop))
      if (o.image.natural) ops.push(set([...t.path, g.id, 'image', 'natural'], false))
      label = 'Crop image'
    }
    if (ops.length) props.commit(withDerived(file, t, ops, env), label, selection)
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (gesture.current) return
    const el = e.target as Element
    if (el.closest('.sl-inline')) return
    if (e.button !== 0) {
      // Secondary click selects what is under the pointer for the context menu.
      const id = hitTest(sceneBase, toSlide(e))
      if (id && !selection.includes(id)) props.onSelect(groupOf(target.objects, id))
      return
    }
    stage.current?.focus({ preventScroll: true })
    const p = toSlide(e)
    const handle = el.closest('[data-handle]')?.getAttribute('data-handle')
    if (editing) props.onEdit(null)
    const capture = () => {
      try {
        stage.current?.setPointerCapture?.(e.pointerId)
      } catch {
        // The pointer is no longer active (released already); the gesture still ends on pointerup.
      }
    }
    if (handle && !readOnly) {
      e.preventDefault()
      const ids = selection.filter((id) => !objectOf(id)?.locked)
      if (handle.startsWith('crop-') && cropping) {
        const o = sceneObject(cropping)
        if (!o?.image) return
        gesture.current = {
          kind: 'crop',
          id: cropping,
          edge: handle.slice(5) as CropEdge,
          start: p,
          box: boxOf(o),
          crop: o.image.crop,
        }
      } else if (handle.startsWith('end-')) {
        const o = sceneObject(selection[0])
        if (!o?.line) return
        gesture.current = {
          kind: 'end',
          id: o.id,
          end: handle.slice(4) as 'a' | 'b',
          a: o.line.a,
          b: o.line.b,
        }
      } else {
        const frame = selectionFrame(sceneBase, ids)
        if (!frame) return
        gesture.current =
          handle === 'rotate'
            ? { kind: 'rotate', start: p, ids, origin: boxes(ids), frame }
            : { kind: 'resize', handle: handle as Handle, start: p, ids, origin: boxes(ids), frame }
      }
      capture()
      return
    }
    if (cropping) props.onCrop(null)
    const hit = hitTest(sceneBase, p, 4 / zoom)
    const additive = e.shiftKey || e.metaKey || e.ctrlKey
    if (hit) {
      const next = clickSelect(target.objects, selection, hit, additive)
      props.onSelect(next)
      if (additive || readOnly) return
      const movable = next.filter((id) => !objectOf(id)?.locked)
      if (!movable.length) return
      gesture.current = { kind: 'move', start: p, ids: movable, origin: boxes(movable), moved: false }
    } else {
      if (!additive) props.onSelect([])
      gesture.current = { kind: 'marquee', start: p, base: additive ? selection : [] }
    }
    capture()
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g) return
    const p = toSlide(e)
    const free = e.metaKey || e.ctrlKey || !props.snapping
    const threshold = SNAP_PX / zoom
    const size = { width: file.size.width, height: file.size.height }
    if (g.kind === 'marquee') {
      const rect = rectFromPoints(g.start, p)
      if (!g.rect && Math.hypot(rect.w, rect.h) * zoom < DRAG_PX) return
      g.rect = rect
      const ids = expandSelection(target.objects, [...g.base, ...marqueeSelect(sceneBase, rect)])
      props.onSelect(ids)
      setPreview({ overrides: null, guides: [], marquee: rect })
      return
    }
    if (g.kind === 'move') {
      let dx = p.x - g.start.x,
        dy = p.y - g.start.y
      if (!g.moved && Math.hypot(dx, dy) * zoom < DRAG_PX) return
      g.moved = true
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0
        else dx = 0
      }
      let guides: Guide[] = []
      const moved = [...g.origin.values()].map((b) => ({ ...b, x: b.x + dx, y: b.y + dy }))
      if (!free) {
        const bounds = moved.map(boundsOf).reduce((a, b) => ({
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x),
          h: Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y),
        }))
        const s = snapMove(bounds, others(g.ids), size, threshold)
        dx += e.shiftKey && dx === 0 ? 0 : s.dx
        dy += e.shiftKey && dy === 0 ? 0 : s.dy
        guides = s.guides
      }
      const overrides: Overrides = {}
      for (const [id, b] of g.origin) overrides[id] = { x: b.x + dx, y: b.y + dy }
      setPreview({ overrides, guides })
      return
    }
    if (g.kind === 'resize') {
      const keep = e.shiftKey || (g.ids.length > 1 && mustKeepAspect([...g.origin.values()]))
      let frame = resizeBox(g.frame, g.handle, p, { keepAspect: keep, fromCenter: e.altKey })
      let guides: Guide[] = []
      if (!free && !keep && !e.altKey) {
        const s = snapResize(frame, g.handle, others(g.ids), size, threshold)
        frame = s.box
        guides = s.guides
      }
      const overrides: Overrides = {}
      if (g.ids.length === 1) {
        const id = g.ids[0]
        overrides[id] = { x: frame.x, y: frame.y, w: frame.w, h: frame.h }
        const src = objectOf(id)
        if (src?.image?.natural) overrides[id].image = { ...src.image, natural: false }
        if (src?.text?.autoHeight && /^[ns]$/.test(g.handle))
          overrides[id].text = { ...src.text, autoHeight: false }
      } else {
        const ids = [...g.origin.keys()]
        scaleBoxes([...g.origin.values()], g.frame, frame).forEach((b, i) => {
          overrides[ids[i]] = { x: b.x, y: b.y, w: b.w, h: b.h }
        })
      }
      setPreview({ overrides, guides })
      return
    }
    if (g.kind === 'rotate') {
      const c = center(g.frame)
      let delta = angle(c, p) - angle(c, g.start)
      const overrides: Overrides = {}
      if (g.ids.length === 1) {
        const b = g.origin.get(g.ids[0])!
        let r = b.rotation + delta
        if (e.shiftKey) r = Math.round(r / 15) * 15
        overrides[g.ids[0]] = { rotation: ((r % 360) + 360) % 360 }
      } else {
        if (e.shiftKey) delta = Math.round(delta / 15) * 15
        const ids = [...g.origin.keys()]
        rotateBoxes([...g.origin.values()], c, delta).forEach((b, i) => {
          overrides[ids[i]] = { x: b.x, y: b.y, rotation: b.rotation }
        })
      }
      setPreview({ overrides, guides: [] })
      return
    }
    if (g.kind === 'end') {
      const o = objectOf(g.id)
      if (!o?.line) return
      const over = hitTest(
        { ...sceneBase, objects: sceneBase.objects.filter((x) => x.id !== g.id && !x.line && !x.empty) },
        p,
      )
      const ref = over ? sceneBase.objects.find((x) => x.id === over) : undefined
      let q = p
      if (ref && !free) q = center(boundsOf(boxOf(ref)))
      const a = g.end === 'a' ? q : g.a,
        b = g.end === 'b' ? q : g.b
      const box = boxFromEndpoints(a, b)
      const line = { ...o.line, flipX: box.flipX || undefined, flipY: box.flipY || undefined }
      if (g.end === 'a') line.from = over && !free ? over : undefined
      else line.to = over && !free ? over : undefined
      if (!line.from) delete line.from
      if (!line.to) delete line.to
      setPreview({
        overrides: { [g.id]: { x: box.x, y: box.y, w: box.w, h: box.h, line } },
        guides: [],
        over: free ? undefined : (over ?? undefined),
      })
      return
    }
    if (g.kind === 'crop') {
      const o = objectOf(g.id)
      if (!o?.image) return
      const a = toLocal(g.box, g.start),
        b = toLocal(g.box, p)
      const delta =
        g.edge === 'l' ? b.x - a.x : g.edge === 'r' ? a.x - b.x : g.edge === 't' ? b.y - a.y : a.y - b.y
      const r = cropEdge(g.box, g.crop, g.edge, delta)
      setPreview({
        overrides: {
          [g.id]: {
            x: r.box.x,
            y: r.box.y,
            w: r.box.w,
            h: r.box.h,
            image: { ...o.image, crop: r.crop, natural: false },
          },
        },
        guides: [],
      })
    }
  }

  function onDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    if ((e.target as Element).closest('.sl-inline')) return
    const p = toSlide(e)
    const hit = hitTest(sceneBase, p, 4 / zoom)
    if (!hit) return
    const o = sceneObject(hit)!
    const unit = groupOf(target.objects, hit)
    if (unit.length > 1 && !(selection.length === 1 && selection[0] === hit)) {
      // Step into the group: select just this member.
      props.onSelect([hit])
      return
    }
    if (o.empty && (o.placeholder === 'image' || o.placeholder === 'chart')) {
      props.onPlaceholder?.(o)
      return
    }
    if (readOnly) return
    if (o.image) {
      props.onSelect([hit])
      props.onCrop(hit)
      return
    }
    if (o.text || o.type === 'shape' || o.table) {
      props.onSelect([hit])
      props.onEdit(hit, o.table ? null : { x: e.clientX, y: e.clientY })
    }
  }

  // Frame and handles for the current selection (with preview geometry).
  const selected = selection.filter((id) => shown.objects.some((o) => o.id === id))
  const single = selected.length === 1 ? shown.objects.find((o) => o.id === selected[0]) : undefined
  const frame = selectionFrame(shown, selected)
  const allLocked = selected.length > 0 && selected.every((id) => objectOf(id)?.locked)
  const editingObj = editing ? shown.objects.find((o) => o.id === editing) : undefined
  const editingSrc = editing ? objectOf(editing) : undefined
  const cropObj = cropping ? shown.objects.find((o) => o.id === cropping) : undefined

  return (
    <div
      ref={stage}
      className={'sl-stage' + (gesture.current?.kind === 'move' ? ' sl-dragging' : '')}
      tabIndex={0}
      role="application"
      aria-roledescription="slide canvas"
      aria-label={props.label}
      data-scope="canvas"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => gesture.current && end(true, e)}
      onPointerCancel={(e) => gesture.current && end(false, e)}
      onLostPointerCapture={() => gesture.current && end(false)}
      onDoubleClick={onDoubleClick}
      onContextMenu={props.onContextMenu}
      onKeyDown={(e) => {
        if (gesture.current && e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          end(false)
          return
        }
        if (cropping && (e.key === 'Escape' || e.key === 'Enter')) {
          e.preventDefault()
          e.stopPropagation()
          props.onCrop(null)
          return
        }
        props.onKeyDown?.(e)
      }}
      style={{ width: file.size.width * zoom, height: file.size.height * zoom, ['--z' as string]: zoom }}
    >
      <SceneView
        scene={shown}
        scale={zoom}
        hideText={editingObj?.table ? null : editing}
        hints={!readOnly}
        onImage={props.onImage}
      >
        {props.overlays?.(shown)}
        {preview?.over &&
          (() => {
            const o = shown.objects.find((x) => x.id === preview.over)
            return o ? (
              <div
                className="sl-drop-target"
                style={{
                  left: o.x,
                  top: o.y,
                  width: o.w,
                  height: o.h,
                  transform: o.rotation ? `rotate(${o.rotation}deg)` : undefined,
                }}
              />
            ) : null
          })()}
        {frame && !editing && (
          <Handles
            frame={frame}
            zoom={zoom}
            kind={
              readOnly
                ? 'locked'
                : cropObj
                  ? 'crop'
                  : allLocked
                    ? 'locked'
                    : single?.line
                      ? 'line'
                      : selected.length > 1
                        ? 'multi'
                        : 'box'
            }
            line={single?.line}
            crop={cropObj?.image?.crop}
            rotate={!single?.line}
            hideEdges={!!single?.text?.autoHeight && single.type === 'text'}
          />
        )}
        {preview && <Guides guides={preview.guides} zoom={zoom} />}
        {preview?.marquee && (
          <div
            className="sl-marquee"
            style={{
              left: preview.marquee.x,
              top: preview.marquee.y,
              width: preview.marquee.w,
              height: preview.marquee.h,
              borderWidth: 1 / zoom,
            }}
          />
        )}
        {editingObj &&
          editingSrc &&
          (editingSrc.table ? (
            <TableEditor
              object={editingObj}
              rows={editingSrc.table.rows}
              onChange={(rows) => props.onTableChange(editingSrc.id, rows)}
              onExit={() => {
                props.onEdit(null)
                stage.current?.focus({ preventScroll: true })
              }}
            />
          ) : (
            <InlineText
              key={editingSrc.id}
              object={editingObj.text ? editingObj : { ...editingObj, text: textFallback(editingObj) }}
              paragraphs={editingSrc.text?.paragraphs ?? [{ runs: [] }]}
              caret={props.caret}
              handle={props.inlineRef}
              onChange={(paragraphs) => props.onTextChange(editingSrc.id, paragraphs)}
              onExit={() => {
                props.onEdit(null)
                stage.current?.focus({ preventScroll: true })
              }}
            />
          ))}
      </SceneView>
    </div>
  )
}

/** Text defaults for a shape that has no text body yet. */
function textFallback(o: SceneObject): SceneObject['text'] {
  return {
    paragraphs: [
      {
        runs: [],
        align: 'center',
        bullet: 'none',
        level: 0,
        indent: 0,
        markerX: 0,
        lineHeight: 1.2,
        spaceAfter: 0,
        size: 32,
        font: 'inherit',
        color: o.fill && o.fill !== 'none' ? '#ffffff' : 'inherit',
        bold: false,
      },
    ],
    valign: 'middle',
    padding: 12,
    scale: 1,
    contentHeight: 0,
    overflow: false,
    autoHeight: false,
    empty: true,
  }
}
