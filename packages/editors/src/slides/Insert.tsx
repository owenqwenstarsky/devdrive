// Insertable objects (text boxes, shapes, lines, connectors, tables, charts, images from Drive) and
// the small dialogs that collect their options. New objects carry no explicit colors or fonts so they
// follow the theme until the author overrides them.
import { Image as ImageIcon, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { media, type Item } from '../../../contracts/src/client'
import { newId } from '../model/ids'
import type { SlideObject } from '../model/v2'
import { boundsOf, boxOf, center, edgePoint, boxFromEndpoints, type Box, type Size } from './geometry'
import type { SceneObject } from './scene'
import type { ShapeKind } from './shapes'

type SlideSize = { width: number; height: number }
const centered = (s: SlideSize, w: number, h: number) => ({
  x: Math.round((s.width - w) / 2),
  y: Math.round((s.height - h) / 2),
  w,
  h,
})

export function makeTextBox(s: SlideSize): SlideObject {
  return {
    id: newId('o'),
    type: 'text',
    ...centered(s, 720, 80),
    rotation: 0,
    text: { paragraphs: [{ runs: [] }], autoHeight: true, valign: 'top' },
  }
}

const square = new Set<ShapeKind>(['ellipse', 'star', 'pentagon', 'hexagon', 'diamond', 'triangle'])
export function makeShape(kind: ShapeKind, s: SlideSize): SlideObject {
  const [w, h] = square.has(kind) ? [360, 360] : kind.startsWith('arrow') ? [480, 240] : [480, 320]
  return { id: newId('o'), type: 'shape', shape: kind, ...centered(s, w, h), rotation: 0 }
}

export function makeLine(s: SlideSize, arrow = false): SlideObject {
  return {
    id: newId('o'),
    type: 'line',
    x: Math.round(s.width / 2 - 300),
    y: Math.round(s.height / 2),
    w: 600,
    h: 0,
    rotation: 0,
    line: { start: 'none', end: arrow ? 'arrow' : 'none' },
  }
}

/** A connector joining two objects (edge to edge), following them when they move. */
export function makeConnector(a: SceneObject, b: SceneObject): SlideObject {
  const ra = boundsOf(boxOf(a)),
    rb = boundsOf(boxOf(b))
  const p = edgePoint(ra, center(rb)),
    q = edgePoint(rb, center(ra))
  const box = boxFromEndpoints(p, q)
  return {
    id: newId('o'),
    type: 'line',
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rotation: 0,
    line: {
      start: 'none',
      end: 'arrow',
      from: a.id,
      to: b.id,
      ...(box.flipX ? { flipX: true } : {}),
      ...(box.flipY ? { flipY: true } : {}),
    },
  }
}

export function makeTable(rows: number, cols: number, s: SlideSize): SlideObject {
  const r = Math.max(1, Math.min(200, rows)),
    c = Math.max(1, Math.min(50, cols))
  const w = Math.min(s.width - 240, c * 280),
    h = Math.min(s.height - 240, r * 72)
  return {
    id: newId('o'),
    type: 'table',
    ...centered(s, w, h),
    rotation: 0,
    table: { rows: Array.from({ length: r }, () => Array.from({ length: c }, () => '')), header: true },
  }
}

export function makeChart(s: SlideSize): SlideObject {
  return {
    id: newId('o'),
    type: 'chart',
    ...centered(s, 1080, 640),
    rotation: 0,
    chart: {
      type: 'column',
      title: 'Chart title',
      labels: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [{ name: 'Series 1', values: [12, 19, 15, 24] }],
    },
    alt: 'Column chart',
  }
}

/**
 * An image object. With a known natural size it gets that aspect (fitting the slide, or covering a
 * placeholder box with a centered crop); otherwise height follows the image once it loads.
 */
export function makeImage(
  item: string,
  s: SlideSize,
  natural?: Size | null,
  into?: Box,
  alt = '',
): SlideObject {
  const base = { id: newId('o'), type: 'image' as const, rotation: 0, alt }
  if (into) {
    let crop = { l: 0, t: 0, r: 0, b: 0 }
    if (natural?.width && natural.height) {
      const boxAspect = into.w / Math.max(1, into.h),
        imgAspect = natural.width / natural.height
      if (imgAspect > boxAspect) {
        const keep = boxAspect / imgAspect
        crop = { l: (1 - keep) / 2, t: 0, r: (1 - keep) / 2, b: 0 }
      } else {
        const keep = imgAspect / boxAspect
        crop = { l: 0, t: (1 - keep) / 2, r: 0, b: (1 - keep) / 2 }
      }
    }
    return {
      ...base,
      x: into.x,
      y: into.y,
      w: into.w,
      h: into.h,
      rotation: into.rotation,
      image: { item, crop, mask: 'none' },
    }
  }
  const maxW = s.width * 0.6,
    maxH = s.height * 0.7
  let w = maxW,
    h = maxW * 0.5625
  if (natural?.width && natural.height) {
    const scale = Math.min(maxW / natural.width, maxH / natural.height, 2)
    w = Math.round(natural.width * scale)
    h = Math.round(natural.height * scale)
  }
  return {
    ...base,
    ...centered(s, Math.round(w), Math.round(h)),
    image: {
      item,
      crop: { l: 0, t: 0, r: 0, b: 0 },
      mask: 'none',
      ...(natural ? {} : { natural: true }),
    },
  }
}

export const isImageItem = (x: Item) =>
  !x.trashed && x.kind === 'file' && /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(x.name)

/** URL for a Drive image by ID, falling back to the ID alone when it is not in the loaded inventory. */
export function imageSrc(items: Item[], id: string): string {
  const item = items.find((x) => x.id === id)
  return item ? media(item) : media({ id, head: 0 } as Item)
}

/** Load an image's natural size (null on failure or after a timeout). */
export function loadNatural(src: string, timeout = 4000): Promise<Size | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    const img = new Image()
    const t = setTimeout(() => resolve(null), timeout)
    img.onload = () => {
      clearTimeout(t)
      resolve(img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : null)
    }
    img.onerror = () => {
      clearTimeout(t)
      resolve(null)
    }
    img.src = src
  })
}

/* ───────────────────────── Dialogs ───────────────────────── */

export function Dialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const el = ref.current
    el?.querySelector<HTMLElement>('input,select,button:not(.sl-dialog-close),textarea')?.focus()
    return () => prev?.focus?.({ preventScroll: true })
  }, [])
  return (
    <div className="sl-dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className={'sl-dialog' + (wide ? ' is-wide' : '')}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }
          if (e.key === 'Tab') {
            const list = Array.from(
              ref.current!.querySelectorAll<HTMLElement>(
                'button:not([disabled]),input,select,textarea,[tabindex="0"]',
              ),
            )
            if (!list.length) return
            const i = list.indexOf(document.activeElement as HTMLElement)
            if (e.shiftKey && i <= 0) {
              e.preventDefault()
              list[list.length - 1].focus()
            } else if (!e.shiftKey && i === list.length - 1) {
              e.preventDefault()
              list[0].focus()
            }
          }
        }}
      >
        <header>
          <h2>{title}</h2>
          <button
            type="button"
            className="flat icon sl-dialog-close"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        {children}
      </div>
    </div>
  )
}

export function ImagePicker({
  items,
  onPick,
  onClose,
  title = 'Insert image from Drive',
}: {
  items: Item[]
  onPick: (item: Item) => void
  onClose: () => void
  title?: string
}) {
  const [q, setQ] = useState('')
  const images = useMemo(
    () =>
      items
        .filter(isImageItem)
        .filter((x) => x.name.toLowerCase().includes(q.trim().toLowerCase()))
        .slice(0, 200),
    [items, q],
  )
  return (
    <Dialog title={title} onClose={onClose} wide>
      <label className="sl-search">
        <Search size={14} />
        <input
          type="search"
          placeholder="Search images in Drive"
          aria-label="Search images"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      {images.length ? (
        <ul className="sl-image-grid" role="list">
          {images.map((x) => (
            <li key={x.id}>
              <button type="button" onClick={() => onPick(x)} title={x.name}>
                <img src={media(x)} alt="" loading="lazy" />
                <span>{x.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sl-empty-note">
          <ImageIcon size={16} />{' '}
          {q
            ? 'No images match.'
            : 'No images in Drive yet. Upload PNG, JPEG, GIF, WebP or SVG files to Drive, then insert them here.'}
        </p>
      )}
    </Dialog>
  )
}

export function TablePicker({
  onInsert,
  onClose,
}: {
  onInsert: (rows: number, cols: number) => void
  onClose: () => void
}) {
  const [rows, setRows] = useState(3),
    [cols, setCols] = useState(3)
  return (
    <Dialog title="Insert table" onClose={onClose}>
      <form
        className="sl-form"
        onSubmit={(e) => {
          e.preventDefault()
          onInsert(rows, cols)
        }}
      >
        <label>
          Rows
          <input
            type="number"
            min={1}
            max={200}
            value={rows}
            onChange={(e) => setRows(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
          />
        </label>
        <label>
          Columns
          <input
            type="number"
            min={1}
            max={50}
            value={cols}
            onChange={(e) => setCols(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
          />
        </label>
        <div className="sl-dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Insert
          </button>
        </div>
      </form>
    </Dialog>
  )
}
