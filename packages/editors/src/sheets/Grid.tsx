// Virtualized grid. Only visible rows and columns (plus overscan) are mounted; the active cell is always
// mounted. Four panes (corner, frozen rows, frozen columns, scrolling body) and two header strips are
// positioned inside a sticky viewport; scrolling moves them with transforms without re-rendering React
// until the visible window changes. Cells are plain elements; the only input is the CellEditor.
import { ChevronDown, Filter as FunnelIcon, Minus, Plus } from 'lucide-react'
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import type { SheetFile, SheetTab, Validation } from '../model/v2'
import {
  cellKey,
  columnName,
  formatCell,
  rect,
  rectContains,
  rectIntersects,
  resolveRange,
  type Pos,
  type Rect,
} from './addresses'
import type { SheetEngine } from './calc/graph'
import { explainError, isError, isFormula } from './calc/values'
import { defaultAlign, displayText, styleById } from './format'
import { conditionalStyles, type RuleStyle } from './rules'
import { SelectionOverlay, type Mark } from './SelectionOverlay'
import { type Selection } from './selection'
import {
  contentPoint,
  sameWindow,
  scrollToReveal,
  visibleWindow,
  type AxisLayout,
  type Frame,
  type Window,
} from './viewport'

export type GridApi = {
  /** Pointer selection (click, drag, Shift-click, Mod-click, headers). */
  select: (s: Selection, how: 'click' | 'extend' | 'add' | 'rows' | 'cols' | 'all') => void
  /** While editing a formula: insert or extend a reference at `p`. Returns false when not picking. */
  pick: (p: Pos, phase: 'start' | 'move') => boolean
  /** Commit the current edit before the pointer selects elsewhere. Returns false when the edit was rejected. */
  commitEdit: () => boolean
  startEdit: (p: Pos) => void
  fill: (source: Rect, target: Rect) => void
  fillDown: () => void
  previewFill: (target: Rect | null) => void
  /** Resize to `size` px (unzoomed), or autofit when null. Applies to all selected whole rows/columns containing index. */
  resize: (axis: 'row' | 'col', index: number, size: number | null) => void
  unhide: (axis: 'row' | 'col', from: number, to: number) => void
  toggleGroup: (r: number) => void
  openFilter: (col: number, at: { x: number; y: number }) => void
  openList: (r: number, c: number, at: { x: number; y: number }) => void
  toggleCheck: (r: number, c: number) => void
  contextMenu: (x: number, y: number, target: 'cell' | 'row' | 'col') => void
  /** Double-click on a pivot value: show its source rows. Returns true when handled. */
  drilldown: (r: number, c: number) => boolean
  addRows: (count: number) => void
  focus: () => void
}

export type GridProps = {
  file: SheetFile
  tab: SheetTab
  engine: SheetEngine
  rows: AxisLayout
  cols: AxisLayout
  zoom: number
  selection: Selection
  /** Cell being edited on this tab (editor shown there), or null. */
  editCell: Pos | null
  readOnly: boolean
  showFormulas: boolean
  marks: Mark[]
  handle: Rect | null
  /** Filter range (header row gets filter buttons) and columns with active criteria. */
  filter: { rect: Rect; active: Set<number> } | null
  initialScroll: { x: number; y: number }
  onScroll: (s: { x: number; y: number }) => void
  /** Workbook calls this to bring a rectangle into view. */
  revealRef: React.MutableRefObject<((x: Rect) => void) | null>
  /** The CellEditor, rendered in the pane that contains the active cell. */
  editor: (style: CSSProperties) => ReactNode
  /** Floating objects (charts) rendered in the scrolling pane in content coordinates. */
  floating?: ReactNode
  api: GridApi
  label: string
}

const HEADER_H = 24
type Drag =
  | { kind: 'select'; how: 'click' | 'add'; start: Pos }
  | { kind: 'rows'; start: number; add: boolean }
  | { kind: 'cols'; start: number; add: boolean }
  | { kind: 'pick' }
  | { kind: 'fill'; source: Rect; target: Rect }
  | { kind: 'resize'; axis: 'row' | 'col'; index: number; start: number; origin: number; size: number }

export const cellDomId = (tab: string, r: number, c: number) => 'sg-' + tab + '-' + r + '-' + c

export function Grid(props: GridProps) {
  const { tab, rows, cols, zoom, selection } = props
  const scroller = useRef<HTMLDivElement>(null)
  const panes = useRef<{ [k: string]: HTMLDivElement | null }>({})
  const scroll = useRef({ ...props.initialScroll })
  const [size, setSize] = useState({ w: 1000, h: 600 })
  const [, setTick] = useState(0)
  const lastWindow = useRef<Window | null>(null)
  const drag = useRef<Drag | null>(null)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const auto = useRef<number | null>(null)
  const [resizeGuide, setResizeGuide] = useState<{ axis: 'row' | 'col'; at: number } | null>(null)
  const [hoverEdge, setHoverEdge] = useState<'row' | 'col' | null>(null)

  const digits = String(rows.count).length
  const headerW = Math.round(Math.max(46, digits * 8 + 18) * zoom)
  const headerH = Math.round(HEADER_H * zoom)
  const frame = (): Frame => ({
    width: Math.max(0, size.w - headerW),
    height: Math.max(0, size.h - headerH),
    scrollX: scroll.current.x,
    scrollY: scroll.current.y,
    frozenRows: tab.frozen.rows,
    frozenCols: tab.frozen.cols,
  })
  const win = visibleWindow(rows, cols, frame())
  lastWindow.current = win
  const fw = win.frozenWidth,
    fh = win.frozenHeight

  // Measure the scroll container.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth || 1000,
        h = el.clientHeight || 600
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Restore the tab's scroll position.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    el.scrollLeft = scroll.current.x
    el.scrollTop = scroll.current.y
  }, [])

  const applyTransforms = useCallback(() => {
    const { x, y } = scroll.current
    const w = lastWindow.current
    const fwNow = w?.frozenWidth ?? 0,
      fhNow = w?.frozenHeight ?? 0
    const set = (k: string, tx: number, ty: number) => {
      const el = panes.current[k]
      if (el) el.style.transform = `translate(${tx}px, ${ty}px)`
    }
    set('body', -(fwNow + x), -(fhNow + y))
    set('top', -(fwNow + x), 0)
    set('left', 0, -(fhNow + y))
    set('colhead', -(fwNow + x), 0)
    set('rowhead', 0, -(fhNow + y))
  }, [])
  useLayoutEffect(applyTransforms)

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    scroll.current = { x: el.scrollLeft, y: el.scrollTop }
    applyTransforms()
    props.onScroll(scroll.current)
    const next = visibleWindow(rows, cols, frame())
    if (!sameWindow(lastWindow.current, next)) setTick((t) => t + 1)
  }

  // Reveal a rectangle with minimal scrolling.
  props.revealRef.current = (x: Rect) => {
    const el = scroller.current
    if (!el) return
    const f = frame()
    const nx = scrollToReveal(
      cols.start(x.c0),
      cols.end(Math.min(x.c1, x.c0 + 50)),
      f.scrollX,
      f.width,
      fw,
    )
    const ny = scrollToReveal(
      rows.start(x.r0),
      rows.end(Math.min(x.r1, x.r0 + 200)),
      f.scrollY,
      f.height,
      fh,
    )
    if (nx !== f.scrollX || ny !== f.scrollY) {
      el.scrollLeft = nx
      el.scrollTop = ny
      onScroll()
    }
  }

  /* ───────────── Pointer → cell ───────────── */

  const local = (e: { clientX: number; clientY: number }) => {
    const r = scroller.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const cellAt = (lx: number, ly: number): Pos => {
    const p = contentPoint(Math.max(0, lx - headerW), Math.max(0, ly - headerH), frame(), win)
    return { r: rows.indexAt(p.y), c: cols.indexAt(p.x) }
  }
  const edgeAt = (axis: 'row' | 'col', lx: number, ly: number): number | null => {
    const f = frame()
    if (axis === 'col') {
      const x = contentPoint(lx - headerW, 0, f, win).x
      const c = cols.indexAt(x)
      if (Math.abs(cols.end(c) - x) <= 4) return c
      const prev = cols.step(c, -1)
      if (prev !== c && Math.abs(cols.end(prev) - x) <= 4) return prev
      return null
    }
    const y = contentPoint(0, ly - headerH, f, win).y
    const r = rows.indexAt(y)
    if (Math.abs(rows.end(r) - y) <= 3) return r
    const prev = rows.step(r, -1)
    if (prev !== r && Math.abs(rows.end(prev) - y) <= 3) return prev
    return null
  }

  const bounds = { rows: rows.count, cols: cols.count }

  function dragTo(lx: number, ly: number) {
    const d = drag.current
    if (!d) return
    const p = cellAt(lx, ly)
    if (d.kind === 'select') {
      props.api.select(
        {
          anchor: d.start,
          active: d.start,
          ranges: [
            ...(d.how === 'add' ? selection.ranges.slice(0, -1) : []),
            rect(d.start.r, d.start.c, p.r, p.c),
          ],
        },
        'extend',
      )
    } else if (d.kind === 'rows') {
      props.api.select(
        {
          anchor: { r: d.start, c: 0 },
          active: { r: d.start, c: 0 },
          ranges: [
            ...(d.add ? selection.ranges.slice(0, -1) : []),
            rect(d.start, 0, p.r, bounds.cols - 1),
          ],
        },
        'rows',
      )
    } else if (d.kind === 'cols') {
      props.api.select(
        {
          anchor: { r: 0, c: d.start },
          active: { r: 0, c: d.start },
          ranges: [
            ...(d.add ? selection.ranges.slice(0, -1) : []),
            rect(0, d.start, bounds.rows - 1, p.c),
          ],
        },
        'cols',
      )
    } else if (d.kind === 'pick') props.api.pick(p, 'move')
    else if (d.kind === 'fill') {
      const s = d.source
      let target: Rect
      const below = p.r > s.r1 ? p.r - s.r1 : 0,
        above = p.r < s.r0 ? s.r0 - p.r : 0,
        right = p.c > s.c1 ? p.c - s.c1 : 0,
        left = p.c < s.c0 ? s.c0 - p.c : 0
      if (Math.max(below, above) >= Math.max(right, left))
        target = below ? { ...s, r1: p.r } : above ? { ...s, r0: p.r } : s
      else target = right ? { ...s, c1: p.c } : left ? { ...s, c0: p.c } : s
      d.target = target
      props.api.previewFill(target === s ? null : target)
    } else if (d.kind === 'resize') {
      const pos =
        d.axis === 'col'
          ? contentPoint(lx - headerW, 0, frame(), win).x
          : contentPoint(0, ly - headerH, frame(), win).y
      d.size = Math.max(d.axis === 'col' ? 16 : 12, (pos - d.origin) / zoom)
      setResizeGuide({ axis: d.axis, at: d.origin + d.size * zoom })
    }
  }

  // Autoscroll while dragging near or past the edges.
  function autoscroll() {
    if (auto.current !== null) return
    const tickFn = () => {
      const el = scroller.current,
        pt = pointer.current
      if (!el || !pt || !drag.current || drag.current.kind === 'resize') {
        auto.current = null
        return
      }
      const f = frame()
      const speed = (d: number) => Math.min(40, Math.ceil(d / 3) + 2)
      let dx = 0,
        dy = 0
      if (pt.x > size.w - 16) dx = speed(pt.x - (size.w - 16))
      else if (pt.x < headerW + fw && pt.x < headerW + 8 && f.scrollX > 0)
        dx = -speed(headerW + 8 - pt.x)
      if (pt.y > size.h - 16) dy = speed(pt.y - (size.h - 16))
      else if (pt.y < headerH + 8 && f.scrollY > 0) dy = -speed(headerH + 8 - pt.y)
      if (dx || dy) {
        el.scrollLeft += dx
        el.scrollTop += dy
        onScroll()
        dragTo(pt.x, pt.y)
        auto.current = requestAnimationFrame(tickFn)
      } else auto.current = null
    }
    auto.current = requestAnimationFrame(tickFn)
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 2) return
    const target = e.target as HTMLElement
    if (
      target.closest('[data-floating], .sg-editor.editing, .sg-addrows, button, input, select, textarea')
    ) {
      if (target.closest('.sg-editor.editing')) return
      if (!target.closest('[data-cell-button]')) return
    }
    const { x, y } = local(e)
    const right = e.button === 2
    const mod = e.metaKey || e.ctrlKey
    if (target.closest('[data-cell-button]')) {
      e.preventDefault()
      const b = target.closest<HTMLElement>('[data-cell-button]')!
      const r = Number(b.dataset.r),
        c = Number(b.dataset.c)
      const box = b.getBoundingClientRect()
      const kind = b.dataset.cellButton
      if (!props.api.commitEdit()) return
      if (kind === 'filter') props.api.openFilter(c, { x: box.left, y: box.bottom })
      else if (kind === 'list') {
        props.api.select({ anchor: { r, c }, active: { r, c }, ranges: [rect(r, c)] }, 'click')
        props.api.openList(r, c, { x: box.right, y: box.bottom })
      } else if (kind === 'check') {
        props.api.select({ anchor: { r, c }, active: { r, c }, ranges: [rect(r, c)] }, 'click')
        props.api.toggleCheck(r, c)
      } else if (kind === 'group') props.api.toggleGroup(r)
      else if (kind === 'unhide-row')
        props.api.unhide('row', Number(b.dataset.from), Number(b.dataset.to))
      else if (kind === 'unhide-col')
        props.api.unhide('col', Number(b.dataset.from), Number(b.dataset.to))
      props.api.focus()
      return
    }
    e.preventDefault()
    const el = scroller.current!
    let started: Drag | null = null
    if (y < headerH && x < headerW) {
      if (!props.api.commitEdit()) return
      props.api.select(
        {
          anchor: { r: 0, c: 0 },
          active: { r: 0, c: 0 },
          ranges: [rect(0, 0, bounds.rows - 1, bounds.cols - 1)],
        },
        'all',
      )
    } else if (y < headerH) {
      const edge = edgeAt('col', x, y)
      if (edge !== null && !right && !props.readOnly) {
        started = {
          kind: 'resize',
          axis: 'col',
          index: edge,
          start: x,
          origin: cols.start(edge),
          size: cols.size(edge) / zoom,
        }
      } else {
        if (!props.api.commitEdit()) return
        const c = cellAt(x, y).c
        const inSel = selection.ranges.some(
          (s) => s.r0 === 0 && s.r1 === bounds.rows - 1 && c >= s.c0 && c <= s.c1,
        )
        if (!(right && inSel)) {
          if (e.shiftKey) {
            const a = selection.anchor.c
            props.api.select(
              {
                anchor: { r: 0, c: a },
                active: { r: 0, c: a },
                ranges: [...selection.ranges.slice(0, -1), rect(0, a, bounds.rows - 1, c)],
              },
              'cols',
            )
          } else
            props.api.select(
              {
                anchor: { r: 0, c },
                active: { r: 0, c },
                ranges: [...(mod ? selection.ranges : []), rect(0, c, bounds.rows - 1, c)],
              },
              'cols',
            )
          if (!right) started = { kind: 'cols', start: e.shiftKey ? selection.anchor.c : c, add: mod }
        }
        if (right) props.api.contextMenu(e.clientX, e.clientY, 'col')
      }
    } else if (x < headerW) {
      const edge = edgeAt('row', x, y)
      if (edge !== null && !right && !props.readOnly) {
        started = {
          kind: 'resize',
          axis: 'row',
          index: edge,
          start: y,
          origin: rows.start(edge),
          size: rows.size(edge) / zoom,
        }
      } else {
        if (!props.api.commitEdit()) return
        const r = cellAt(x, y).r
        const inSel = selection.ranges.some(
          (s) => s.c0 === 0 && s.c1 === bounds.cols - 1 && r >= s.r0 && r <= s.r1,
        )
        if (!(right && inSel)) {
          if (e.shiftKey) {
            const a = selection.anchor.r
            props.api.select(
              {
                anchor: { r: a, c: 0 },
                active: { r: a, c: 0 },
                ranges: [...selection.ranges.slice(0, -1), rect(a, 0, r, bounds.cols - 1)],
              },
              'rows',
            )
          } else
            props.api.select(
              {
                anchor: { r, c: 0 },
                active: { r, c: 0 },
                ranges: [...(mod ? selection.ranges : []), rect(r, 0, r, bounds.cols - 1)],
              },
              'rows',
            )
          if (!right) started = { kind: 'rows', start: e.shiftKey ? selection.anchor.r : r, add: mod }
        }
        if (right) props.api.contextMenu(e.clientX, e.clientY, 'row')
      }
    } else if (target.closest('[data-fill-handle]') && props.handle && !props.readOnly) {
      if (!props.api.commitEdit()) return
      started = { kind: 'fill', source: props.handle, target: props.handle }
    } else {
      const p = cellAt(x, y)
      if (!right && props.api.pick(p, 'start')) started = { kind: 'pick' }
      else {
        if (!props.api.commitEdit()) return
        const inSel = selection.ranges.some((s) => rectContains(s, p.r, p.c))
        if (right && inSel) {
          props.api.contextMenu(e.clientX, e.clientY, 'cell')
          return
        }
        if (e.shiftKey) {
          props.api.select(
            {
              anchor: selection.anchor,
              active: selection.active,
              ranges: [
                ...selection.ranges.slice(0, -1),
                rect(selection.anchor.r, selection.anchor.c, p.r, p.c),
              ],
            },
            'extend',
          )
          started = { kind: 'select', how: 'click', start: selection.anchor }
        } else {
          props.api.select(
            { anchor: p, active: p, ranges: [...(mod ? selection.ranges : []), rect(p.r, p.c)] },
            mod ? 'add' : 'click',
          )
          started = { kind: 'select', how: mod ? 'add' : 'click', start: p }
        }
        if (right) {
          props.api.contextMenu(e.clientX, e.clientY, 'cell')
          started = null
        }
      }
    }
    props.api.focus()
    if (!started) return
    drag.current = started
    pointer.current = { x, y }
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // jsdom and some synthetic events lack pointer capture.
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const { x, y } = local(e)
    if (!drag.current) {
      // Resize cursor on header edges.
      let edge: 'row' | 'col' | null = null
      if (!props.readOnly) {
        if (y < headerH && x > headerW && edgeAt('col', x, y) !== null) edge = 'col'
        else if (x < headerW && y > headerH && edgeAt('row', x, y) !== null) edge = 'row'
      }
      if (edge !== hoverEdge) setHoverEdge(edge)
      return
    }
    pointer.current = { x, y }
    dragTo(x, y)
    autoscroll()
  }

  function onPointerUp() {
    const d = drag.current
    drag.current = null
    pointer.current = null
    if (auto.current !== null) cancelAnimationFrame(auto.current)
    auto.current = null
    if (!d) return
    if (d.kind === 'fill') {
      props.api.previewFill(null)
      if (d.target !== d.source) props.api.fill(d.source, d.target)
    } else if (d.kind === 'resize') {
      setResizeGuide(null)
      if (Math.abs(d.size * zoom - (d.axis === 'col' ? cols.size(d.index) : rows.size(d.index))) >= 1)
        props.api.resize(d.axis, d.index, Math.round(d.size))
    }
  }

  function onDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    if (target.closest('[data-floating], .sg-editor.editing, [data-cell-button], .sg-addrows')) return
    const { x, y } = local(e)
    if (target.closest('[data-fill-handle]')) {
      props.api.fillDown()
      return
    }
    if (y < headerH && x > headerW) {
      const edge = edgeAt('col', x, y)
      if (edge !== null) props.api.resize('col', edge, null)
      return
    }
    if (x < headerW && y > headerH) {
      const edge = edgeAt('row', x, y)
      if (edge !== null) props.api.resize('row', edge, null)
      return
    }
    if (x < headerW || y < headerH) return
    const p = cellAt(x, y)
    if (props.api.drilldown(p.r, p.c)) return
    props.api.startEdit(p)
  }

  /* ───────────── Rendering ───────────── */

  const merges = useMemo(() => {
    const list: Rect[] = []
    for (const m of tab.merges) {
      const x = resolveRange(tab, m)
      if (x && (x.r1 > x.r0 || x.c1 > x.c0)) list.push(x)
    }
    return list
  }, [tab])
  const validations = useMemo(() => {
    const list: { rect: Rect; rule: Validation }[] = []
    for (const v of tab.validations) {
      const x = resolveRange(tab, v.range)
      if (
        x &&
        (v.rule.type === 'checkbox' ||
          ((v.rule.type === 'list' || v.rule.type === 'range') && v.dropdown !== false))
      )
        list.push({ rect: x, rule: v })
    }
    return list
  }, [tab])

  const groups = useMemo(() => groupToggles(tab), [tab])

  const visibleRect = rect(0, 0, Math.max(0, win.rows[1]), Math.max(0, win.cols[1]))
  const ruleStyles = useMemo(
    () => {
      try {
        return conditionalStyles(props.file, props.engine, tab.id, visibleRect)
      } catch {
        return new Map<string, RuleStyle>()
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.file, props.engine, props.engine.generation, tab.id, visibleRect.r1, visibleRect.c1],
  )

  const active = selection.active
  const activeMerge = merges.find((m) => rectContains(m, active.r, active.c))
  const extraActive = (r: number, c: number, r0: number, r1: number, c0: number, c1: number) =>
    !(r >= r0 && r <= r1 && c >= c0 && c <= c1)

  const cellProps: CellsProps = {
    file: props.file,
    tab,
    engine: props.engine,
    generation: props.engine.generation,
    rows,
    cols,
    merges,
    validations,
    ruleStyles,
    selection,
    showFormulas: props.showFormulas,
    readOnly: props.readOnly,
    filter: props.filter,
  }

  function pane(
    name: string,
    r0: number,
    r1: number,
    c0: number,
    c1: number,
    style: CSSProperties,
    transform: string,
  ) {
    const extra: Pos[] = []
    if (extraActive(active.r, active.c, r0, r1, c0, c1)) {
      const inRows =
        active.r < tab.frozen.rows
          ? name === 'top' || name === 'corner'
          : name === 'body' || name === 'left'
      const inCols =
        active.c < tab.frozen.cols
          ? name === 'left' || name === 'corner'
          : name === 'body' || name === 'top'
      if (inRows && inCols) extra.push(active)
    }
    const editAt = props.editCell ?? active
    const editHere =
      (editAt.r < tab.frozen.rows
        ? name === 'top' || name === 'corner'
        : name === 'body' || name === 'left') &&
      (editAt.c < tab.frozen.cols
        ? name === 'left' || name === 'corner'
        : name === 'body' || name === 'top')
    const em = merges.find((m) => rectContains(m, editAt.r, editAt.c))
    const er = em ?? rect(editAt.r, editAt.c)
    const editorStyle: CSSProperties = {
      left: cols.start(er.c0),
      top: rows.start(er.r0),
      minWidth: Math.max(cols.end(er.c1) - cols.start(er.c0), 8),
      minHeight: Math.max(rows.end(er.r1) - rows.start(er.r0), 8),
      fontSize: 13 * zoom,
    }
    return (
      <div className={'sg-pane sg-pane-' + name} style={style}>
        <div
          className="sg-pane-inner"
          ref={(el) => {
            panes.current[name] = el
          }}
          style={{ transform }}
        >
          <Cells {...cellProps} r0={r0} r1={r1} c0={c0} c1={c1} extra={extra} />
          <SelectionOverlay marks={props.marks} rows={rows} cols={cols} handle={props.handle} />
          {name === 'body' && props.floating}
          {name === 'body' && !props.readOnly && (
            <div className="sg-addrows" style={{ top: rows.total + 8 * zoom, left: 8 }}>
              <button type="button" onClick={() => props.api.addRows(1000)}>
                Add 1,000 rows
              </button>
            </div>
          )}
          {editHere && props.editor(editorStyle)}
        </div>
      </div>
    )
  }

  const x = scroll.current.x,
    y = scroll.current.y
  const bodyW = Math.max(0, size.w - headerW - fw),
    bodyH = Math.max(0, size.h - headerH - fh)
  const [fr0, fr1] = win.frozenRows,
    [fc0, fc1] = win.frozenCols
  const [r0, r1] = win.rows,
    [c0, c1] = win.cols

  const selectedCols = new Set<number>(),
    selectedRows = new Set<number>()
  let fullCols = false,
    fullRows = false
  for (const s of selection.ranges) {
    for (let c = Math.max(s.c0, 0); c <= Math.min(s.c1, c1); c++) selectedCols.add(c)
    for (let r = Math.max(s.r0, 0); r <= Math.min(s.r1, r1); r++) selectedRows.add(r)
    if (s.r0 === 0 && s.r1 === bounds.rows - 1) fullCols = true
    if (s.c0 === 0 && s.c1 === bounds.cols - 1) fullRows = true
  }

  return (
    <div
      ref={scroller}
      className="sg-scroller"
      role="grid"
      aria-label={props.label}
      aria-rowcount={rows.count + 1}
      aria-colcount={cols.count + 1}
      aria-multiselectable
      aria-readonly={props.readOnly || undefined}
      data-scope="grid"
      data-edge={hoverEdge ?? undefined}
      onScroll={onScroll}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className="sg-canvas"
        style={{ width: headerW + cols.total + 120, height: headerH + rows.total + 64 * zoom }}
      >
        <div
          className="sg-viewport"
          style={{ width: size.w, height: size.h, ['--sg-zoom' as string]: zoom }}
        >
          {pane(
            'body',
            r0,
            r1,
            c0,
            c1,
            { left: headerW + fw, top: headerH + fh, width: bodyW, height: bodyH },
            `translate(${-(fw + x)}px, ${-(fh + y)}px)`,
          )}
          {fh > 0 &&
            pane(
              'top',
              fr0,
              fr1,
              c0,
              c1,
              { left: headerW + fw, top: headerH, width: bodyW, height: fh },
              `translate(${-(fw + x)}px, 0px)`,
            )}
          {fw > 0 &&
            pane(
              'left',
              r0,
              r1,
              fc0,
              fc1,
              { left: headerW, top: headerH + fh, width: fw, height: bodyH },
              `translate(0px, ${-(fh + y)}px)`,
            )}
          {fh > 0 &&
            fw > 0 &&
            pane(
              'corner',
              fr0,
              fr1,
              fc0,
              fc1,
              { left: headerW, top: headerH, width: fw, height: fh },
              'translate(0px, 0px)',
            )}
          {fh > 0 && (
            <div
              className="sg-freeze-line h"
              style={{ top: headerH + fh - 1, left: 0, width: size.w }}
              aria-hidden
            />
          )}
          {fw > 0 && (
            <div
              className="sg-freeze-line v"
              style={{ left: headerW + fw - 1, top: 0, height: size.h }}
              aria-hidden
            />
          )}

          {/* Column headers */}
          <div
            className="sg-colheads"
            role="row"
            aria-rowindex={1}
            style={{ left: headerW, height: headerH, width: size.w - headerW }}
          >
            <div className="sg-head-pane" style={{ left: fw, width: bodyW }}>
              <div
                className="sg-pane-inner"
                ref={(el) => void (panes.current.colhead = el)}
                style={{ transform: `translate(${-(fw + x)}px, 0px)` }}
              >
                <ColHeads
                  tab={tab}
                  cols={cols}
                  c0={c0}
                  c1={c1}
                  selected={selectedCols}
                  full={fullCols}
                  height={headerH}
                />
              </div>
            </div>
            {fw > 0 && (
              <div className="sg-head-pane" style={{ left: 0, width: fw }}>
                <div className="sg-pane-inner">
                  <ColHeads
                    tab={tab}
                    cols={cols}
                    c0={fc0}
                    c1={fc1}
                    selected={selectedCols}
                    full={fullCols}
                    height={headerH}
                  />
                </div>
              </div>
            )}
          </div>
          {/* Row headers */}
          <div
            className="sg-rowheads"
            style={{ top: headerH, width: headerW, height: size.h - headerH }}
          >
            <div className="sg-head-pane" style={{ top: fh, height: bodyH, width: headerW }}>
              <div
                className="sg-pane-inner"
                ref={(el) => void (panes.current.rowhead = el)}
                style={{ transform: `translate(0px, ${-(fh + y)}px)` }}
              >
                <RowHeads
                  tab={tab}
                  rows={rows}
                  r0={r0}
                  r1={r1}
                  selected={selectedRows}
                  full={fullRows}
                  width={headerW}
                  groups={groups}
                />
              </div>
            </div>
            {fh > 0 && (
              <div className="sg-head-pane" style={{ top: 0, height: fh, width: headerW }}>
                <div className="sg-pane-inner">
                  <RowHeads
                    tab={tab}
                    rows={rows}
                    r0={fr0}
                    r1={fr1}
                    selected={selectedRows}
                    full={fullRows}
                    width={headerW}
                    groups={groups}
                  />
                </div>
              </div>
            )}
          </div>
          <div
            className="sg-corner"
            role="columnheader"
            aria-label="Select all"
            title="Select all (⌘A)"
            style={{ width: headerW, height: headerH }}
          />
          {resizeGuide && (
            <div
              className={'sg-resize-guide ' + resizeGuide.axis}
              style={
                resizeGuide.axis === 'col'
                  ? {
                      left: headerW + (resizeGuide.at < fw ? resizeGuide.at : resizeGuide.at - x),
                      top: 0,
                      height: size.h,
                    }
                  : {
                      top: headerH + (resizeGuide.at < fh ? resizeGuide.at : resizeGuide.at - y),
                      left: 0,
                      width: size.w,
                    }
              }
              aria-hidden
            />
          )}
        </div>
      </div>
    </div>
  )
}

/* ───────────── Headers ───────────── */

const ColHeads = memo(function ColHeads({
  tab,
  cols,
  c0,
  c1,
  selected,
  full,
  height,
}: {
  tab: SheetTab
  cols: AxisLayout
  c0: number
  c1: number
  selected: Set<number>
  full: boolean
  height: number
}) {
  const out: ReactNode[] = []
  for (let c = c0; c <= c1; c++) {
    const w = cols.size(c)
    if (!w) continue
    // A run of manually hidden columns just before this one.
    let h = c - 1
    while (h >= 0 && tab.colProps[tab.cols[h]]?.hidden) h--
    out.push(
      <div
        key={c}
        role="columnheader"
        aria-colindex={c + 2}
        className={'sg-colhead' + (selected.has(c) ? (full ? ' full' : ' sel') : '')}
        style={{ left: cols.start(c), width: w, height }}
      >
        {columnName(c)}
        {h < c - 1 && (
          <button
            type="button"
            className="sg-unhide col"
            data-cell-button="unhide-col"
            data-from={h + 1}
            data-to={c - 1}
            aria-label={'Show hidden columns ' + columnName(h + 1) + '–' + columnName(c - 1)}
            title="Show hidden columns"
          />
        )}
      </div>,
    )
  }
  return <>{out}</>
})

const RowHeads = memo(function RowHeads({
  tab,
  rows,
  r0,
  r1,
  selected,
  full,
  width,
  groups,
}: {
  tab: SheetTab
  rows: AxisLayout
  r0: number
  r1: number
  selected: Set<number>
  full: boolean
  width: number
  groups: Map<number, { collapsed: boolean; from: number; to: number }>
}) {
  const out: ReactNode[] = []
  for (let r = r0; r <= r1; r++) {
    const g = groups.get(r)
    const hgt = rows.size(r)
    if (!hgt) continue
    const level = tab.rowProps[tab.rows[r]]?.level ?? 0
    let h = r - 1
    while (h >= 0 && tab.rowProps[tab.rows[h]]?.hidden && !(tab.rowProps[tab.rows[h]]?.level ?? 0)) h--
    out.push(
      <div
        key={r}
        role="rowheader"
        aria-rowindex={r + 2}
        className={
          'sg-rowhead' + (selected.has(r) ? (full ? ' full' : ' sel') : '') + (level ? ' grouped' : '')
        }
        style={{ top: rows.start(r), height: hgt, width, ['--sg-level' as string]: level }}
      >
        {r + 1}
        {g && (
          <button
            type="button"
            className="sg-group-toggle"
            data-cell-button="group"
            data-r={r}
            data-c={0}
            aria-expanded={!g.collapsed}
            aria-label={
              (g.collapsed ? 'Expand' : 'Collapse') + ' rows ' + (g.from + 1) + '–' + (g.to + 1)
            }
            title={(g.collapsed ? 'Expand' : 'Collapse') + ' group'}
          >
            {g.collapsed ? <Plus /> : <Minus />}
          </button>
        )}
        {h < r - 1 && (
          <button
            type="button"
            className="sg-unhide row"
            data-cell-button="unhide-row"
            data-from={h + 1}
            data-to={r - 1}
            aria-label={'Show hidden rows ' + (h + 2) + '–' + r}
            title="Show hidden rows"
          />
        )}
      </div>,
    )
  }
  return <>{out}</>
})

/** Toggle buttons for row groups: on the row just after each grouped run (or just before at the end). */
export function groupToggles(tab: SheetTab) {
  const out = new Map<number, { collapsed: boolean; from: number; to: number }>()
  let start = -1
  const n = tab.rows.length
  for (let r = 0; r <= n; r++) {
    const level = r < n ? (tab.rowProps[tab.rows[r]]?.level ?? 0) : 0
    if (level > 0 && start < 0) start = r
    if (level === 0 && start >= 0) {
      let collapsed = true
      for (let i = start; i < r; i++) if (!tab.rowProps[tab.rows[i]]?.hidden) collapsed = false
      const at = r < n ? r : start - 1
      if (at >= 0) out.set(at, { collapsed, from: start, to: r - 1 })
      start = -1
    }
  }
  return out
}

/* ───────────── Cells ───────────── */

type CellsProps = {
  file: SheetFile
  tab: SheetTab
  engine: SheetEngine
  generation: number
  rows: AxisLayout
  cols: AxisLayout
  merges: Rect[]
  validations: { rect: Rect; rule: Validation }[]
  ruleStyles: Map<string, RuleStyle>
  selection: Selection
  showFormulas: boolean
  readOnly: boolean
  filter: { rect: Rect; active: Set<number> } | null
}

const Cells = memo(function Cells(
  p: CellsProps & { r0: number; r1: number; c0: number; c1: number; extra: Pos[] },
) {
  const { tab, rows, cols, r0, r1, c0, c1 } = p
  const out: ReactNode[] = []
  const win = rect(Math.max(0, r0), Math.max(0, c0), Math.max(0, r1), Math.max(0, c1))
  const mergesHere = r1 >= r0 && c1 >= c0 ? p.merges.filter((m) => rectIntersects(m, win)) : []
  const covered = (r: number, c: number) => mergesHere.find((m) => rectContains(m, r, c))
  const sel = p.selection
  const isSel = (r: number, c: number) => sel.ranges.some((x) => rectContains(x, r, c))
  const rowsOut = new Map<number, ReactNode[]>()
  const push = (r: number, node: ReactNode) => {
    let list = rowsOut.get(r)
    if (!list) rowsOut.set(r, (list = []))
    list.push(node)
  }
  const render = (r: number, c: number, span?: Rect) => {
    const node = cell(p, r, c, span, isSel(r, c), sel.active.r === r && sel.active.c === c)
    if (node) push(r, node)
  }
  for (let r = r0; r <= r1; r++) {
    if (!rows.size(r)) continue
    for (let c = c0; c <= c1; c++) {
      if (!cols.size(c)) continue
      const m = covered(r, c)
      if (m) continue
      render(r, c)
    }
  }
  for (const m of mergesHere) render(m.r0, m.c0, m)
  for (const e of p.extra) {
    const m = p.merges.find((x) => rectContains(x, e.r, e.c))
    if (m) {
      if (!mergesHere.includes(m)) render(m.r0, m.c0, m)
    } else render(e.r, e.c)
  }
  for (const [r, nodes] of rowsOut)
    out.push(
      <div
        key={r}
        role="row"
        aria-rowindex={r + 2}
        className="sg-row"
        style={{ top: rows.start(r), height: rows.size(r) }}
      >
        {nodes}
      </div>,
    )
  return <>{out}</>
})

function cell(
  p: CellsProps,
  r: number,
  c: number,
  span: Rect | undefined,
  selected: boolean,
  isActive: boolean,
): ReactNode {
  const { tab, rows, cols, file, engine } = p
  const rowId = tab.rows[r],
    colId = tab.cols[c]
  if (rowId === undefined || colId === undefined) return null
  const key = cellKey(rowId, colId)
  const data = tab.cells[key]
  const raw = data?.v ?? ''
  const style = styleById(file, data?.s)
  const value = engine.value(tab.id, rowId, colId)
  const showRaw = p.showFormulas && isFormula(raw)
  let text = showRaw ? raw : displayText(file, engine, tab.id, rowId, colId)
  const rule = p.ruleStyles.get(key)
  const x = span ?? rect(r, c)
  const left = cols.start(x.c0),
    width = cols.end(x.c1) - left
  const height = rows.end(x.r1) - rows.start(x.r0)
  const css: CSSProperties = { left, width, height }
  const textCss: CSSProperties = {}
  if (style?.fill) css.background = style.fill
  if (rule?.fill) css.background = rule.fill
  const bold = rule?.bold ?? style?.bold,
    italic = rule?.italic ?? style?.italic,
    strike = rule?.strike ?? style?.strike
  if (bold) textCss.fontWeight = 700
  if (italic) textCss.fontStyle = 'italic'
  const deco = [style?.underline ? 'underline' : '', strike ? 'line-through' : '']
    .filter(Boolean)
    .join(' ')
  if (deco) textCss.textDecoration = deco
  if (rule?.color ?? style?.color) textCss.color = rule?.color ?? style?.color
  if (style?.font) textCss.fontFamily = style.font
  if (style?.size) textCss.fontSize = 'calc(' + style.size + 'px * var(--sg-zoom, 1))'
  const align = style?.align ?? (showRaw ? 'left' : defaultAlign(value))
  const valign = style?.valign ?? 'bottom'
  const wrap = style?.wrap ?? 'overflow'
  if (style?.indent) textCss.paddingLeft = 'calc(' + (4 + style.indent * 10) + 'px * var(--sg-zoom, 1))'
  const borders = style?.borders
  const err = isError(value) && !showRaw ? value : null
  // Validation widgets.
  const v = p.validations.find((x) => rectContains(x.rect, r, c))
  let widget: ReactNode = null
  if (v?.rule.rule.type === 'checkbox') {
    const on = value === true || (typeof value === 'string' && value.toUpperCase() === 'TRUE')
    text = ''
    widget = (
      <span
        className={'sg-check' + (on ? ' on' : '')}
        role="checkbox"
        aria-checked={on}
        aria-label={formatCell(r, c) + (on ? ' checked' : ' unchecked')}
        data-cell-button="check"
        data-r={r}
        data-c={c}
      />
    )
  } else if (v && (isActive || selected) && !p.readOnly)
    widget = (
      <button
        type="button"
        className="sg-list-button"
        data-cell-button="list"
        data-r={r}
        data-c={c}
        aria-label={'Choose a value for ' + formatCell(r, c)}
        tabIndex={-1}
      >
        <ChevronDown />
      </button>
    )
  // Filter buttons on the header row of the filter range.
  const f = p.filter
  const filterButton =
    f && r === f.rect.r0 && c >= f.rect.c0 && c <= f.rect.c1 ? (
      <button
        type="button"
        className={'sg-filter-button' + (f.active.has(c) ? ' active' : '')}
        data-cell-button="filter"
        data-r={r}
        data-c={c}
        aria-label={'Filter column ' + columnName(c) + (f.active.has(c) ? ' (filtered)' : '')}
        tabIndex={-1}
      >
        <FunnelIcon />
      </button>
    ) : null
  // Text may overflow into empty neighbors unless it wraps, clips or is a number.
  let clip = wrap === 'clip' || align !== 'left' || !!span
  if (!clip && text) {
    const next = tab.cols[c + 1]
    const nv = next ? tab.cells[cellKey(rowId, next)]?.v : undefined
    if (nv) clip = true
  }
  return (
    <div
      key={c}
      id={cellDomId(tab.id, r, c)}
      role="gridcell"
      aria-colindex={c + 2}
      aria-selected={selected}
      aria-rowspan={span ? span.r1 - span.r0 + 1 : undefined}
      aria-colspan={span ? span.c1 - span.c0 + 1 : undefined}
      className={
        'sg-cell' +
        (err ? ' error' : '') +
        (wrap === 'wrap' ? ' wrap' : '') +
        (clip ? ' clip' : '') +
        (span ? ' merged' : '') +
        (data?.note ? ' has-note' : '') +
        (isActive ? ' active' : '')
      }
      data-align={align}
      data-valign={valign}
      style={css}
      title={err ? err.code + ' — ' + explainError(err) : (data?.note ?? undefined)}
    >
      {borders && (
        <span
          className="sg-borders"
          aria-hidden
          style={{
            borderTop: borders.top ? borderCss(borders.top) : undefined,
            borderRight: borders.right ? borderCss(borders.right) : undefined,
            borderBottom: borders.bottom ? borderCss(borders.bottom) : undefined,
            borderLeft: borders.left ? borderCss(borders.left) : undefined,
          }}
        />
      )}
      <span className="sg-text" style={textCss}>
        {text}
      </span>
      {widget}
      {filterButton}
    </div>
  )
}

function borderCss(b: { style: string; color: string }) {
  const width = b.style === 'medium' ? 2 : b.style === 'thick' ? 3 : b.style === 'double' ? 3 : 1
  const style = b.style === 'dashed' || b.style === 'dotted' || b.style === 'double' ? b.style : 'solid'
  return width + 'px ' + style + ' ' + b.color
}
