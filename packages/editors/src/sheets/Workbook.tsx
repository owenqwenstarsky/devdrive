// Spreadsheet editor rendered in the shell's work surface. Owns view state (active tab, per-tab
// selection and scroll, the single edit draft, zoom, filters) and turns every edit into ID-addressed
// operations applied through the session (which records undo and broadcasts to live rooms).
import {
  ArrowDownAZ,
  ArrowUpZA,
  Bold,
  ChartColumn,
  DecimalsArrowLeft,
  DecimalsArrowRight,
  DollarSign,
  Grid2x2,
  Italic,
  ListFilter,
  Percent,
  Snowflake,
  Strikethrough,
  TableCellsMerge,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  TextWrap,
  Underline,
} from 'lucide-react'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { applyOps, type Op } from '../model/ops'
import type { CellStyle, ChartSpec, Filter, NumberFormat, SheetFile, SheetTab } from '../model/v2'
import type { CommentTarget, KindEditorProps, Location } from '../session/types'
import { useCommands, useRegistry, type Command } from '../commands/registry'
import {
  usePanel,
  useSlots,
  useStatus,
  useFind,
  type FindAdapter,
  type FindOptions,
} from '../shell/slots'
import { MenuPopup, menuEntries } from '../shell/Menu'
import { LOCATION_EVENT } from '../shell/EditorShell'
import { FRAGMENT_MIME, type Fragment } from '../interop/fragments'
import { writeSystem } from '../clipboard'
import {
  axisIndex,
  cellKey,
  formatCell,
  formatRect,
  parseRange,
  rangeLabel,
  rect,
  rectArea,
  rectContains,
  rectIntersection,
  resolveRange,
  tabByName,
  toRangeRef,
  usedRect,
  type Pos,
  type Rect,
} from './addresses'
import { createEngine, type SheetEngine } from './calc/graph'
import { shiftFormula } from './calc/references'
import { displayScalar, explainError, formatGeneral, isError, isFormula } from './calc/values'
import { ArgumentHint, CellEditor, CompletionList, type EditorHandlers } from './CellEditor'
import { chartData } from './chartData'
import {
  blockToTSV,
  clipboardPayload,
  copyBlock,
  pasteOps,
  readClipboard,
  type PasteMode,
} from './clipboard'
import { PANELS, SheetCtx, type SheetContext } from './context'
import {
  applyCompletion,
  argumentHint,
  beginEdit,
  completionsFor,
  pickReference,
  picking,
  referenceHighlights,
  typed,
  type EditState,
} from './editing'
import { fillOps, fillPreview } from './fill'
import { dataRegion, filteredRows, looksLikeHeader, removeDuplicatesOps, sortOps } from './filter'
import {
  borderOps,
  displayText,
  FORMAT_PRESETS,
  formatPattern,
  styleById,
  styleOps,
  type BorderMode,
  type StylePatch,
} from './format'
import { FormulaBar } from './FormulaBar'
import { cellDomId, Grid, groupToggles, type GridApi } from './Grid'
import {
  clearOps,
  collapseGroupOps,
  deleteAxisOps,
  deleteTabOps,
  duplicateTabOps,
  freezeOps,
  groupAxisOps,
  growOps,
  hideAxisOps,
  insertAxisOps,
  addTabOps,
  mergeOps,
  moveAxisOps,
  moveRangeOps,
  moveTabOps,
  namedRangeOps,
  renameTabOps,
  resizeAxisOps,
  setValuesOps,
  tabFieldOps,
  tabListOps,
  tabPropsOps,
  unmergeOps,
  type Edit,
} from './operations'
import { protectedViolations, protectionAt } from './protection'
import { checkValidation, validationAt } from './rules'
import { current, cycleWithin, jump, movingCorner, single, type Selection } from './selection'
import type { Mark } from './SelectionOverlay'
import { Tabs } from './Tabs'
import { colLayout, measureText, rowLayout } from './viewport'
import { AuditPanel } from './Audit'
import { ChartObject } from './Chart'
import { ChartEditorPanel, newChartSpec } from './ChartEditor'
import { ConditionalPanel } from './ConditionalFormat'
import { CsvImportPanel, downloadCsv } from './CsvImport'
import { NamedRangesPanel } from './NamedRanges'
import { PivotPanel, newPivotOps } from './Pivot'
import { PrintPanel, printSheet } from './PrintSetup'
import { ProtectedPanel } from './Protected'
import { FilterMenu, FilterChips, FilterViewsPanel, SortPanel, commitFilter } from './SortFilter'
import { ListDropdown, ValidationPanel } from './Validation'
import { newId } from '../model/ids'

const FORMAT_PANEL = 'sheet-format'
const ZOOMS = [50, 75, 90, 100, 125, 150, 200]

type Spec = Omit<Command, 'run'> & { run: (arg?: string) => unknown }
type View = { selection: Selection; scroll: { x: number; y: number } }
type Clip = { fragment: Fragment; tsv: string; cut: { tab: string; rect: Rect } | null }
/** Last copy made in this page, used when the system clipboard drops the native fragment. */
let internalClip: Clip | null = null

/**
 * The system clipboard's HTML and plain text, read with the async clipboard API. Null when it cannot be
 * read: the API is missing (insecure origins) or the person or browser refused.
 */
async function readSystemClipboard(): Promise<Record<string, string> | null> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  const data: Record<string, string> = {}
  try {
    if (clipboard?.read) {
      for (const item of await clipboard.read())
        for (const type of item.types)
          if (type === 'text/html' || type === 'text/plain')
            data[type] = await (await item.getType(type)).text()
    } else if (clipboard?.readText) data['text/plain'] = await clipboard.readText()
    else return null
  } catch {
    return null
  }
  return data
}

/** Clipboard text equality, ignoring line-ending conversion and one trailing line break. */
export function sameClipText(a: string, b: string) {
  const norm = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  return norm(a) === norm(b)
}

/**
 * Whether a menu paste uses the copy kept in this page (whose text is `copied`) rather than the system
 * clipboard (`system`, null when unreadable): only while the clipboard still holds that copy's text.
 * Anything copied since, here or in another app, is pasted from the clipboard instead.
 */
export function pastesInternalCopy(system: Record<string, string> | null, copied: string) {
  return !system || (system['text/plain'] !== undefined && sameClipText(system['text/plain'], copied))
}

/** A tiny external store so panels rendered by the shell (outside this tree) see live context. */
function createStore<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next: T) {
      value = next
      listeners.forEach((l) => l())
    },
    subscribe(l: () => void) {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
}
type Store = ReturnType<typeof createStore<SheetContext | null>>
function Bridge({ store, children }: { store: Store; children: ReactNode }) {
  const value = useSyncExternalStore(store.subscribe, store.get, store.get)
  if (!value) return null
  return <SheetCtx.Provider value={value}>{children}</SheetCtx.Provider>
}

const firstVisible = (file: SheetFile) => file.tabs.find((t) => !t.hidden) ?? file.tabs[0]
const isMac = () =>
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')

function clampSelection(s: Selection, rows: number, cols: number): Selection {
  const cr = (r: number) => Math.max(0, Math.min(rows - 1, r)),
    cc = (c: number) => Math.max(0, Math.min(cols - 1, c))
  const fix = (x: Rect) => rect(cr(x.r0), cc(x.c0), cr(x.r1), cc(x.c1))
  if (s.ranges.every((x) => x.r1 < rows && x.c1 < cols) && s.active.r < rows && s.active.c < cols)
    return s
  return {
    anchor: { r: cr(s.anchor.r), c: cc(s.anchor.c) },
    active: { r: cr(s.active.r), c: cc(s.active.c) },
    ranges: s.ranges.map(fix),
  }
}

/** Close unbalanced parentheses and quotes when committing a formula (as spreadsheets do). */
function completeFormula(raw: string) {
  if (!isFormula(raw)) return raw
  let depth = 0,
    quote = false
  for (const ch of raw) {
    if (ch === '"') quote = !quote
    else if (!quote && ch === '(') depth++
    else if (!quote && ch === ')') depth--
  }
  let out = raw
  if (quote) out += '"'
  if (depth > 0 && depth < 20) out += ')'.repeat(depth)
  return out
}

export function Workbook({ host, session, setAnchors }: KindEditorProps<SheetFile>) {
  const file = session.model
  const slots = useSlots()
  const registry = useRegistry()
  const user = host.state.me.id
  const owner = !!session.caps.owner
  const readOnly = session.readOnly
  const readOnlyReason = session.readOnlyReason ?? 'View only'
  const canComment = !!session.caps.comment

  /* ───────────── Calculation ───────────── */
  const engineRef = useRef<SheetEngine | null>(null)
  if (!engineRef.current) engineRef.current = createEngine(file)
  else if (engineRef.current.file !== file) engineRef.current.update(file)
  const engine = engineRef.current
  const generation = engine.generation

  /* ───────────── View state ───────────── */
  const [tabId, setTabId] = useState(() => firstVisible(file).id)
  const tab: SheetTab = file.tabs.find((t) => t.id === tabId && !t.hidden) ?? firstVisible(file)
  const views = useRef(new Map<string, View>())
  const [rawSelection, setSelection] = useState<Selection>(() => single(0, 0))
  const selection = clampSelection(rawSelection, tab.rows.length, tab.cols.length)
  const [edit, setEditState] = useState<EditState | null>(null)
  const [zoom, setZoom] = useState(1)
  const [showFormulas, setShowFormulas] = useState(false)
  const [readingMode, setReadingMode] = useState(false)
  const [filterViewByTab, setFilterViewByTab] = useState<Record<string, string | null>>({})
  const [localFilterByTab, setLocalFilterByTab] = useState<Record<string, Filter | undefined>>({})
  const [chart, setChart] = useState<string | null>(null)
  const [pivot, setPivot] = useState<string | null>(null)
  const [drilldown, setDrilldown] = useState<SheetContext['drilldown']>(null)
  const [copyMark, setCopyMark] = useState<{ tab: string; rect: Rect; cut: boolean } | null>(null)
  const [fillTarget, setFillTarget] = useState<Rect | null>(null)
  const [findMark, setFindMark] = useState<{ tab: string; r: number; c: number } | null>(null)
  const [comments, setComments] = useState<{ id: string; target: CommentTarget; active: boolean }[]>([])
  const [popover, setPopover] = useState<
    | { kind: 'filter'; col: number; x: number; y: number }
    | { kind: 'list'; r: number; c: number; anchor: ClientBox }
    | { kind: 'context'; x: number; y: number }
    | null
  >(null)
  const [completionIndex, setCompletionIndex] = useState(0)
  const [completionDismissed, setCompletionDismissed] = useState(false)
  const [announce, setAnnounce] = useState('')
  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const revealRef = useRef<((x: Rect) => void) | null>(null)
  const pendingPaste = useRef<{ mode: PasteMode; transpose: boolean } | null>(null)
  const viewOnlyNotified = useRef(0)

  const notify = useCallback(
    (m: string, action?: { label: string; run: () => void }) => slots.notify(m, action),
    [slots],
  )
  const setEdit = (e: EditState | null) => {
    latest.current.edit = e
    setEditState(e)
    setCompletionDismissed(false)
    setCompletionIndex(0)
  }

  /* ───────────── Filters and geometry ───────────── */
  const filterView = filterViewByTab[tab.id] ?? null
  const localFilter = localFilterByTab[tab.id]
  const personal = filterView
    ? tab.filterViews.find((v) => v.id === filterView && v.owner === user)
    : undefined
  const activeFilter: Filter | undefined = personal ?? localFilter ?? tab.filter
  const hiddenRows = useMemo(() => {
    try {
      return filteredRows(file, engine, tab.id, activeFilter)
    } catch {
      return new Set<number>()
    }
  }, [file, generation, tab.id, activeFilter])
  const rows = useMemo(
    () => rowLayout(tab.rows, tab.rowProps, zoom, hiddenRows),
    [tab.rows, tab.rowProps, zoom, hiddenRows],
  )
  const cols = useMemo(() => colLayout(tab.cols, tab.colProps, zoom), [tab.cols, tab.colProps, zoom])
  const bounds = { rows: tab.rows.length, cols: tab.cols.length }
  const filterInfo = useMemo(() => {
    if (!activeFilter) return null
    const x = resolveRange(tab, activeFilter.range)
    if (!x) return null
    const idx = axisIndex(tab).col
    const active = new Set<number>()
    for (const [colId, crit] of Object.entries(activeFilter.criteria))
      if (crit.hidden?.length || crit.condition) {
        const c = idx.get(colId)
        if (c !== undefined) active.add(c)
      }
    return { rect: x, active }
  }, [activeFilter, tab])

  const merges = useMemo(
    () => tab.merges.map((m) => resolveRange(tab, m)).filter((x): x is Rect => !!x),
    [tab],
  )
  const mergeAt = (r: number, c: number) => merges.find((m) => rectContains(m, r, c))
  const expandMerges = (x: Rect): Rect => {
    let out = x,
      changed = true
    while (changed) {
      changed = false
      for (const m of merges)
        if (m.r0 <= out.r1 && out.r0 <= m.r1 && m.c0 <= out.c1 && out.c0 <= m.c1) {
          const u = rect(
            Math.min(out.r0, m.r0),
            Math.min(out.c0, m.c0),
            Math.max(out.r1, m.r1),
            Math.max(out.c1, m.c1),
          )
          if (u.r0 !== out.r0 || u.c0 !== out.c0 || u.r1 !== out.r1 || u.c1 !== out.c1) {
            out = u
            changed = true
          }
        }
    }
    return out
  }

  /* ───────────── Latest values for event handlers ───────────── */
  const latest = useRef({ file, tab, selection, edit, rows, cols })
  latest.current = { file, tab, selection, edit, rows, cols }

  const location = (sel = selection, t = tab.id): Location => ({ tab: t, selection: sel })

  /** Apply ops as one undoable step. Blocks read-only and protected edits with an explanation. */
  function apply(
    ops: Op[],
    label: string,
    opts: { after?: Selection; tab?: string; group?: string } = {},
  ): boolean {
    if (readOnly) {
      notify(readOnlyReason)
      return false
    }
    if (!ops.length) return false
    const model = session.model
    if (!owner && model.tabs.some((t) => t.protected.length)) {
      const next = applyOps(model, ops).root
      const violations = protectedViolations(model, next, user, owner)
      if (violations.length) {
        notify(
          violations[0] + (violations.length > 1 ? ' (and ' + (violations.length - 1) + ' more)' : ''),
        )
        return false
      }
    }
    session.apply({
      ops,
      label,
      group: opts.group,
      before: location(),
      after: location(opts.after ?? selection, opts.tab ?? tab.id),
    })
    return true
  }
  const applyEdit = (e: Edit, label: string, opts?: Parameters<typeof apply>[2]) => {
    if (e.error) {
      notify(e.error)
      return false
    }
    const ok = apply(e.ops, label, opts)
    if (ok && e.warnings.length) notify(e.warnings[0])
    return ok
  }

  /* ───────────── Selection and tabs ───────────── */
  function select(s: Selection, reveal = true, revealAt?: Pos) {
    setSelection(s)
    if (reveal) {
      const p = revealAt ?? s.active
      requestAnimationFrame(() => revealRef.current?.(rect(p.r, p.c)))
    }
  }
  function focusGrid() {
    const ta = editorRef.current
    if (ta && document.activeElement !== ta) ta.focus({ preventScroll: true })
  }
  function switchTab(id: string, keepEdit = false) {
    if (id === tab.id) return
    const e = latest.current.edit
    if (e && !keepEdit) {
      if (picking(e)) {
        setEdit({ ...e, source: 'bar', pick: undefined })
      } else if (!commit()) return
    }
    views.current.set(tab.id, { selection, scroll: views.current.get(tab.id)?.scroll ?? { x: 0, y: 0 } })
    const v = views.current.get(id)
    setTabId(id)
    setSelection(v?.selection ?? single(0, 0))
    setChart(null)
    setFindMark((m) => m)
  }
  function restore(loc: Location | undefined) {
    if (!loc) return
    const t = loc.tab && session.model.tabs.find((x) => x.id === loc.tab)
    if (t && t.id !== tab.id) {
      views.current.set(tab.id, {
        selection,
        scroll: views.current.get(tab.id)?.scroll ?? { x: 0, y: 0 },
      })
      setTabId(t.id)
    }
    const s = loc.selection as Selection | undefined
    if (s && s.active && Array.isArray(s.ranges)) select(s)
  }
  function undo() {
    setEdit(null)
    restore(session.undo())
  }
  function redo() {
    setEdit(null)
    restore(session.redo())
  }
  useEffect(() => {
    const root = rootRef.current?.closest('[data-editor-root]')
    if (!root) return
    const on = (e: Event) => restore((e as CustomEvent<Location>).detail)
    root.addEventListener(LOCATION_EVENT, on)
    return () => root.removeEventListener(LOCATION_EVENT, on)
  })

  /* ───────────── Editing ───────────── */
  const rawAt = (t: SheetTab, r: number, c: number) => {
    const row = t.rows[r],
      col = t.cols[c]
    return row && col ? (t.cells[cellKey(row, col)]?.v ?? '') : ''
  }
  /** Can the current person edit this cell? Explains when not. */
  function editable(r: number, c: number, t: SheetTab = tab): boolean {
    if (readOnly) {
      const now = Date.now()
      if (now - viewOnlyNotified.current > 4000) {
        viewOnlyNotified.current = now
        notify(readOnlyReason + ' · you can select, copy, find and filter')
      }
      return false
    }
    const p = protectionAt(file, t.id, r, c, user, owner)
    if (p && !p.warningOnly) {
      notify(
        'This range is protected' +
          (p.description ? ' (' + p.description + ')' : '') +
          '. Ask the owner for edit access.',
      )
      return false
    }
    if (p?.warningOnly)
      notify(
        'Careful: this range is marked as protected' +
          (p.description ? ' (' + p.description + ')' : '') +
          '.',
      )
    return true
  }
  function startEdit(opts: {
    initial?: string
    mode: 'enter' | 'edit'
    source?: 'cell' | 'bar'
    caret?: number
    at?: Pos
  }) {
    const p = opts.at ?? selection.active
    const m = mergeAt(p.r, p.c)
    const r = m ? m.r0 : p.r,
      c = m ? m.c0 : p.c
    if (!editable(r, c)) return false
    const e = beginEdit(tab.id, r, c, rawAt(tab, r, c), opts)
    if (opts.caret !== undefined) {
      e.caret = opts.caret
      e.caretEnd = opts.caret
    }
    setEdit(e)
    revealRef.current?.(rect(r, c))
    if (e.source === 'cell')
      requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
    return true
  }
  function cancelEdit() {
    const e = latest.current.edit
    setEdit(null)
    if (e && e.tab !== tab.id) switchTab(e.tab, true)
    requestAnimationFrame(focusGrid)
  }
  /** Commit the draft. Returns false when validation rejected it (the edit stays open). */
  function commit(move?: { dr: number; dc: number }, fillSelection = false): boolean {
    const e = latest.current.edit
    if (!e) return true
    const raw = completeFormula(e.draft)
    const t = session.model.tabs.find((x) => x.id === e.tab)
    if (!t) {
      setEdit(null)
      return true
    }
    if (raw !== e.original || fillSelection) {
      const rule = validationAt(file, e.tab, e.r, e.c)
      if (rule) {
        const res = checkValidation(file, engine, e.tab, rule, raw, { r: e.r, c: e.c })
        if (!res.ok) {
          notify(res.message)
          if (res.strict) return false
        }
      }
      let values = [{ r: e.r, c: e.c, raw }]
      if (fillSelection && e.tab === tab.id) {
        values = []
        const x = current(selection)
        for (let r = x.r0; r <= Math.min(x.r1, x.r0 + 5000); r++)
          for (let c = x.c0; c <= x.c1; c++)
            values.push({
              r,
              c,
              raw: isFormula(raw) ? shiftFormula(raw, r - e.r, c - e.c, bounds) : raw,
            })
      }
      if (
        !apply(
          setValuesOps(file, e.tab, values),
          values.length > 1 ? 'Fill selection' : 'Edit ' + formatCell(e.r, e.c),
          { tab: e.tab },
        )
      ) {
        if (readOnly) setEdit(null)
        return false
      }
    }
    setEdit(null)
    if (e.tab !== tab.id) {
      switchTab(e.tab, true)
      requestAnimationFrame(focusGrid)
      return true
    }
    if (move) moveActive(move.dr, move.dc, true)
    requestAnimationFrame(focusGrid)
    return true
  }

  /* ───────────── Keyboard navigation ───────────── */
  const filled = (r: number, c: number) => {
    const row = tab.rows[r],
      col = tab.cols[c]
    if (!row || !col) return false
    const v = tab.cells[cellKey(row, col)]?.v
    return (v !== undefined && v !== '') || engine.virtualCells(tab.id).has(cellKey(row, col))
  }
  const skip = (r: number, c: number) => rows.hidden(r) || cols.hidden(c)
  function stepFrom(p: Pos, dr: number, dc: number): Pos {
    const m = mergeAt(p.r, p.c)
    let r = p.r,
      c = p.c
    if (dr) r = rows.step(dr > 0 && m ? m.r1 : dr < 0 && m ? m.r0 : p.r, dr)
    if (dc) c = cols.step(dc > 0 && m ? m.c1 : dc < 0 && m ? m.c0 : p.c, dc)
    const n = mergeAt(r, c)
    return n ? { r: n.r0, c: n.c0 } : { r, c }
  }
  /** Enter/Tab after commit: within a multi-cell selection cycle inside it, otherwise move. */
  function moveActive(dr: number, dc: number, afterCommit = false) {
    const s = latest.current.selection
    if (afterCommit && s.ranges.length === 1 && rectArea(current(s)) > 1) {
      const next = cycleWithin(s, dr, dc)
      select(next)
      return
    }
    const p = stepFrom(s.active, dr, dc)
    select({ anchor: p, active: p, ranges: [rect(p.r, p.c)] })
  }
  function onNavKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const mod = isMac() ? e.metaKey : e.ctrlKey
    const k = e.key
    const arrows: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    }
    if (arrows[k] && !e.altKey) {
      e.preventDefault()
      const [dr, dc] = arrows[k]
      if (e.shiftKey) {
        const corner = movingCorner(selection)
        const next = mod ? jump(corner, dr, dc, bounds, filled, skip) : stepFrom(corner, dr, dc)
        const x = expandMerges(rect(selection.anchor.r, selection.anchor.c, next.r, next.c))
        select(
          {
            anchor: selection.anchor,
            active: selection.active,
            ranges: [...selection.ranges.slice(0, -1), x],
          },
          true,
          next,
        )
      } else {
        const next = mod
          ? jump(selection.active, dr, dc, bounds, filled, skip)
          : stepFrom(selection.active, dr, dc)
        select({ anchor: next, active: next, ranges: [mergeAt(next.r, next.c) ?? rect(next.r, next.c)] })
      }
      setChart(null)
      return
    }
    if (k === 'ArrowDown' && e.altKey) {
      const v = validationAt(file, tab.id, selection.active.r, selection.active.c)
      if (v && (v.rule.type === 'list' || v.rule.type === 'range')) {
        e.preventDefault()
        openList(selection.active.r, selection.active.c)
      }
      return
    }
    if (mod && !e.altKey && (k === 'z' || k === 'Z' || k === 'y')) {
      e.preventDefault()
      if (k === 'y' || e.shiftKey) redo()
      else undo()
      return
    }
    if (mod && (k === 'a' || k === 'A')) {
      e.preventDefault()
      select(
        {
          anchor: { r: 0, c: 0 },
          active: selection.active,
          ranges: [rect(0, 0, bounds.rows - 1, bounds.cols - 1)],
        },
        false,
      )
      return
    }
    if (k === ' ' && e.shiftKey && !mod) {
      e.preventDefault()
      const x = current(selection)
      select(
        {
          anchor: selection.active,
          active: selection.active,
          ranges: [rect(x.r0, 0, x.r1, bounds.cols - 1)],
        },
        false,
      )
      return
    }
    if (k === ' ' && mod) {
      e.preventDefault()
      const x = current(selection)
      select(
        {
          anchor: selection.active,
          active: selection.active,
          ranges: [rect(0, x.c0, bounds.rows - 1, x.c1)],
        },
        false,
      )
      return
    }
    if (k === ' ' && !e.shiftKey) {
      const v = validationAt(file, tab.id, selection.active.r, selection.active.c)
      if (v?.rule.type === 'checkbox') {
        e.preventDefault()
        toggleCheck(selection.active.r, selection.active.c)
        return
      }
    }
    if (k === 'Enter' && !e.altKey) {
      e.preventDefault()
      if (mod) return
      startEdit({ mode: 'edit' })
      return
    }
    if (k === 'Tab') {
      e.preventDefault()
      moveActive(0, e.shiftKey ? -1 : 1, true)
      return
    }
    if (k === 'F2') {
      e.preventDefault()
      startEdit({ mode: 'edit' })
      return
    }
    if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault()
      clearSelection('contents')
      return
    }
    if (k === 'Escape') {
      setCopyMark(null)
      setChart(null)
      setPopover(null)
      return
    }
    if (k === 'Home' || k === 'End') {
      e.preventDefault()
      let p: Pos
      if (mod) {
        const used = usedRect(tab)
        p =
          k === 'Home'
            ? { r: rows.firstVisible(0), c: cols.firstVisible(0) }
            : used
              ? { r: used.r1, c: used.c1 }
              : { r: 0, c: 0 }
      } else if (k === 'Home') p = { r: selection.active.r, c: cols.firstVisible(0) }
      else p = jump({ r: selection.active.r, c: 0 }, 0, 1, bounds, filled, skip)
      if (e.shiftKey)
        select(
          {
            ...selection,
            ranges: [
              ...selection.ranges.slice(0, -1),
              rect(selection.anchor.r, selection.anchor.c, p.r, p.c),
            ],
          },
          true,
          p,
        )
      else select({ anchor: p, active: p, ranges: [rect(p.r, p.c)] })
      return
    }
    if (k === 'PageDown' || k === 'PageUp') {
      if (mod && e.shiftKey) return
      if (e.altKey) return
      e.preventDefault()
      const page = Math.max(
        1,
        Math.floor((rootRef.current?.querySelector('.sg-scroller')?.clientHeight ?? 600) / (24 * zoom)) -
          2,
      )
      const d = k === 'PageDown' ? 1 : -1
      let r = selection.active.r
      for (let i = 0; i < page; i++) r = rows.step(r, d)
      select({
        anchor: { r, c: selection.active.c },
        active: { r, c: selection.active.c },
        ranges: [rect(r, selection.active.c)],
      })
      return
    }
    if (mod && k === '`') {
      e.preventDefault()
      setShowFormulas((v) => !v)
      return
    }
    if (mod && e.shiftKey && (k === 'v' || k === 'V')) {
      // Paste values only: the native paste event follows.
      pendingPaste.current = { mode: 'values', transpose: false }
    }
  }

  /** Keys while editing (cell editor or formula bar). */
  function onEditKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const ed = latest.current.edit!
    const mod = isMac() ? e.metaKey : e.ctrlKey
    const k = e.key
    const comp = !completionDismissed ? completionsFor(file, ed) : null
    if (comp && (k === 'ArrowDown' || k === 'ArrowUp')) {
      e.preventDefault()
      setCompletionIndex(
        (i) => (i + (k === 'ArrowDown' ? 1 : -1) + comp.items.length) % comp.items.length,
      )
      return
    }
    if (comp && (k === 'Tab' || k === 'Enter') && !e.shiftKey && !mod && !e.altKey) {
      e.preventDefault()
      setEdit(applyCompletion(ed, comp.items[Math.min(completionIndex, comp.items.length - 1)], comp))
      return
    }
    if (k === 'Escape') {
      e.preventDefault()
      if (comp) setCompletionDismissed(true)
      else cancelEdit()
      return
    }
    if (k === 'Enter' && e.altKey) {
      e.preventDefault()
      const draft = ed.draft.slice(0, ed.caret) + '\n' + ed.draft.slice(ed.caretEnd)
      setEdit({ ...typed(ed, draft, ed.caret + 1), mode: 'edit' })
      return
    }
    if (k === 'Enter') {
      e.preventDefault()
      commit({ dr: e.shiftKey ? -1 : 1, dc: 0 }, mod)
      return
    }
    if (k === 'Tab') {
      e.preventDefault()
      commit({ dr: 0, dc: e.shiftKey ? -1 : 1 })
      return
    }
    if (k === 'F2') {
      e.preventDefault()
      setEdit({ ...ed, mode: ed.mode === 'enter' ? 'edit' : 'enter' })
      return
    }
    if (k === 'F4' && isFormula(ed.draft)) {
      // Cycle absolute/relative on the reference at the caret: A1 → $A$1 → A$1 → $A1 → A1.
      e.preventDefault()
      const m = /(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/.exec(ed.draft.slice(0, ed.caret))
      if (m) {
        const [whole, a, col, b, row] = m
        const state = (a ? 2 : 0) + (b ? 1 : 0)
        const nextState = { 0: 3, 3: 1, 1: 2, 2: 0 }[state] as number
        const rep = (nextState & 2 ? '$' : '') + col + (nextState & 1 ? '$' : '') + row
        const start = ed.caret - whole.length
        const draft = ed.draft.slice(0, start) + rep + ed.draft.slice(ed.caret)
        setEdit(typed(ed, draft, start + rep.length))
      }
      return
    }
    const arrows: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    }
    if (arrows[k] && ed.mode === 'enter' && !mod && !e.altKey) {
      const [dr, dc] = arrows[k]
      if (picking(ed)) {
        e.preventDefault()
        const from = ed.pick?.cursor ?? { r: ed.r, c: ed.c }
        const cursor = stepFrom(from, dr, dc)
        const anchor = e.shiftKey ? (ed.pick?.anchor ?? from) : cursor
        setEdit(pickReference(file, ed, ed.pick?.tab ?? tab.id, anchor, cursor))
        revealRef.current?.(rect(cursor.r, cursor.c))
        return
      }
      e.preventDefault()
      commit({ dr, dc })
      return
    }
    if (mod && !e.altKey && (k === 'z' || k === 'Z' || k === 'y')) {
      // Text undo inside the editor stays native.
      return
    }
  }

  const keyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (latest.current.edit) onEditKey(e)
    else onNavKey(e)
  }

  /* ───────────── Clipboard ───────────── */
  function copyRect(): Rect | null {
    if (selection.ranges.length > 1) {
      notify('Copy works on one range at a time. Select a single range.')
      return null
    }
    let x = expandMerges(current(selection))
    // Whole rows/columns copy only the used part.
    if (x.r1 - x.r0 + 1 === bounds.rows || x.c1 - x.c0 + 1 === bounds.cols) {
      const used = usedRect(tab)
      if (!used) return null
      x = rectIntersection(x, rect(0, 0, used.r1, used.c1)) ?? x
    }
    return x
  }
  function chartFragment(id: string): { fragment: Fragment; tsv: string } | null {
    const spec = tab.charts.find((c) => c.id === id)
    if (!spec) return null
    const data = chartData(file, tab.id, spec, engine)
    const fragment: Fragment = {
      v: 1,
      source: { item: host.item.id, kind: 'sheet', name: host.item.name, head: host.item.head },
      chart: { spec, data, source: { item: host.item.id, tab: tab.id } },
    }
    const tsv = [
      ['', ...data.series.map((s) => s.name)].join('\t'),
      ...data.labels.map((l, i) => [l, ...data.series.map((s) => (s.values[i] ?? '') + '')].join('\t')),
    ].join('\n')
    return { fragment, tsv }
  }
  function writeCopy(set: (mime: string, data: string) => void, cut: boolean): boolean {
    if (chart) {
      const f = chartFragment(chart)
      if (!f) return false
      set(FRAGMENT_MIME, JSON.stringify(f.fragment))
      set('text/plain', f.tsv)
      internalClip = { fragment: f.fragment, tsv: f.tsv, cut: null }
      notify('Chart copied. Paste it into a document or deck, or here to duplicate it.')
      return true
    }
    const x = copyRect()
    if (!x) return false
    const block = copyBlock(file, engine, tab.id, x)
    const fragment: Fragment = {
      v: 1,
      source: { item: host.item.id, kind: 'sheet', name: host.item.name, head: host.item.head },
      cells: block,
    }
    const payload = clipboardPayload(fragment, block)
    for (const [mime, data] of Object.entries(payload)) set(mime, data)
    const doCut = cut && !readOnly
    if (cut && readOnly) notify(readOnlyReason + ' · copied instead of cut')
    internalClip = {
      fragment,
      tsv: payload['text/plain'] ?? blockToTSV(block),
      cut: doCut ? { tab: tab.id, rect: x } : null,
    }
    setCopyMark({ tab: tab.id, rect: x, cut: doCut })
    return true
  }
  function onCopy(e: React.ClipboardEvent, cut = false) {
    if (latest.current.edit) return
    e.preventDefault()
    writeCopy((m, d) => e.clipboardData.setData(m, d), cut)
  }
  function pasteRead(get: (mime: string) => string, mode: PasteMode, transpose: boolean) {
    if (readOnly) {
      notify(readOnlyReason)
      return
    }
    let read = readClipboard(get)
    const text = (() => {
      try {
        return get('text/plain')
      } catch {
        return ''
      }
    })()
    if (
      (!read || read.source !== 'fragment') &&
      internalClip &&
      text &&
      sameClipText(text, internalClip.tsv)
    )
      read = {
        block: internalClip.fragment.cells ?? { rows: [] },
        trusted: true,
        source: 'fragment',
        fragment: internalClip.fragment,
      }
    if (!read) {
      notify('Nothing to paste')
      return
    }
    const at = selection.active
    if (read.fragment?.chart && !read.block.rows.length) {
      const spec = read.fragment.chart.spec
      const sameSheet =
        read.fragment.chart.source?.item === host.item.id && read.fragment.chart.source.tab === tab.id
      if (sameSheet && resolveRange(tab, spec.source.range)) {
        const copy: ChartSpec = {
          ...spec,
          id: newId('ch'),
          position: { ...spec.position, row: tab.rows[at.r], col: tab.cols[at.c], dx: 0, dy: 0 },
        }
        if (apply(tabListOps(file, tab.id, 'charts', copy.id, copy), 'Paste chart')) setChart(copy.id)
      } else
        notify(
          'Charts can be pasted onto the tab that holds their data. Paste here inserts its data instead.',
        )
      if (sameSheet) return
      // Fall back to pasting the chart's data.
      const d = read.fragment.chart.data
      read = {
        block: {
          rows: [
            [{ display: '', v: '' }, ...d.series.map((s) => ({ display: s.name, v: s.name }))],
            ...d.labels.map((l, i) => [
              { display: l, v: l },
              ...d.series.map((s) => ({
                display: String(s.values[i] ?? ''),
                v: s.values[i] === null ? '' : String(s.values[i]),
              })),
            ]),
          ],
        },
        trusted: false,
        source: 'text',
      }
    }
    const clip = internalClip
    const isInternalCut =
      clip?.cut &&
      read.source === 'fragment' &&
      read.fragment?.source?.item === host.item.id &&
      JSON.stringify(read.block.origin) === JSON.stringify(clip.fragment.cells?.origin) &&
      mode === 'all' &&
      !transpose
    if (isInternalCut && clip?.cut) {
      const res = moveRangeOps(file, clip.cut.tab, clip.cut.rect, tab.id, at.r, at.c)
      const target = rect(
        at.r,
        at.c,
        at.r + clip.cut.rect.r1 - clip.cut.rect.r0,
        at.c + clip.cut.rect.c1 - clip.cut.rect.c0,
      )
      if (applyEdit(res, 'Move cells', { after: { anchor: at, active: at, ranges: [target] } })) {
        internalClip = null
        setCopyMark(null)
        select({ anchor: at, active: at, ranges: [target] })
      }
      return
    }
    const x = current(selection)
    const fillRect = rectArea(x) > 1 ? x : undefined
    const res = pasteOps(
      file,
      tab.id,
      { r: x.r0 <= at.r && fillRect ? x.r0 : at.r, c: fillRect ? x.c0 : at.c },
      read.block,
      {
        mode,
        transpose,
        trusted: read.trusted,
        fillRect,
      },
    )
    if (!res.ops.length) return
    const after: Selection = {
      anchor: { r: res.rect.r0, c: res.rect.c0 },
      active: { r: res.rect.r0, c: res.rect.c0 },
      ranges: [res.rect],
    }
    if (apply(res.ops, mode === 'all' ? 'Paste' : 'Paste ' + mode, { after })) {
      select(after)
      const formulas = !read.trusted
        ? read.block.rows.flat().filter((c) => (c.v ?? c.display).startsWith('=')).length
        : 0
      const msgs = [...res.warnings]
      if (formulas)
        msgs.push(
          formulas +
            ' formula-like value' +
            (formulas === 1 ? ' was' : 's were') +
            ' pasted as text because they came from outside DevDrive.',
        )
      if (msgs.length) notify(msgs.join(' '))
    }
  }
  function onPaste(e: React.ClipboardEvent) {
    if (latest.current.edit) return
    e.preventDefault()
    const p = pendingPaste.current ?? { mode: 'all' as PasteMode, transpose: false }
    pendingPaste.current = null
    pasteRead((m) => e.clipboardData.getData(m), p.mode, p.transpose)
  }
  /**
   * Menu Paste and Paste special. The async clipboard API is read first, so whatever was copied last,
   * here or in another app, is pasted. The copy kept in this page (formulas, formats, cut) is used
   * while the clipboard still holds its text, or when the clipboard cannot be read.
   */
  async function pasteSpecial(mode: PasteMode, transpose = false) {
    const clip = internalClip
    const data = await readSystemClipboard()
    if (clip && pastesInternalCopy(data, clip.tsv)) {
      pasteRead(
        (m) =>
          m === FRAGMENT_MIME ? JSON.stringify(clip.fragment) : m === 'text/plain' ? clip.tsv : '',
        mode,
        transpose,
      )
      return
    }
    if (!data) {
      notify(
        'Use ' +
          (isMac() ? '⌘V' : 'Ctrl+V') +
          ' to paste. This browser does not allow reading the clipboard from a menu.',
      )
      return
    }
    if (!data['text/plain'] && !data['text/html']) {
      notify('The clipboard has nothing that can be pasted into cells.')
      return
    }
    pasteRead((m) => data[m] ?? '', mode, transpose)
  }
  /**
   * Menu Copy and Cut. The copy command fires onCopy, which fills the clipboard event's data
   * synchronously. Where the browser refuses the command, the copy is kept for pasting here and
   * written to the system clipboard when the browser allows it.
   */
  function menuCopy(cut: boolean) {
    focusGrid()
    let ok = false
    try {
      ok = typeof document.execCommand === 'function' && document.execCommand(cut ? 'cut' : 'copy')
    } catch {
      ok = false
    }
    if (ok) return
    const data: Record<string, string> = {}
    if (!writeCopy((m, d) => void (data[m] = d), cut)) return
    void writeSystem({ text: data['text/plain'] ?? '', html: data['text/html'] }).then((written) => {
      if (!written)
        notify(
          'Copied for pasting in this spreadsheet. To copy to other apps, use ' +
            (isMac() ? (cut ? '⌘X' : '⌘C') : cut ? 'Ctrl+X' : 'Ctrl+C') +
            '.',
        )
    })
  }

  /* ───────────── Edits from commands ───────────── */
  const rects = () => selection.ranges.map(expandMerges)
  function clearSelection(what: 'contents' | 'formats' | 'all') {
    if (chart && what === 'contents') {
      apply(tabListOps(file, tab.id, 'charts', chart, undefined), 'Delete chart')
      setChart(null)
      return
    }
    for (const x of rects()) if (!editableRange(x)) return
    apply(clearOps(file, tab.id, rects(), what), what === 'formats' ? 'Clear formatting' : 'Clear')
  }
  function editableRange(x: Rect) {
    if (readOnly) return editable(x.r0, x.c0)
    return true
  }
  function style(patch: StylePatch | ((s: StylePatch) => StylePatch), label: string) {
    apply(styleOps(file, tab.id, rects(), patch), label)
  }
  const activeStyle: CellStyle | undefined = (() => {
    const row = tab.rows[selection.active.r],
      col = tab.cols[selection.active.c]
    return row && col ? styleById(file, tab.cells[cellKey(row, col)]?.s) : undefined
  })()
  function setFormat(format: NumberFormat | undefined, label = 'Number format') {
    style({ format }, label)
  }
  function stepDecimals(d: number) {
    style(
      (s) => {
        const f = s.format ?? { type: 'auto' as const }
        const base =
          f.type === 'auto' || f.type === 'text'
            ? { type: 'number' as const, decimals: 2, thousands: true }
            : f
        return {
          ...s,
          format: { ...base, decimals: Math.max(0, Math.min(15, (base.decimals ?? 2) + d)) },
        }
      },
      d > 0 ? 'Increase decimals' : 'Decrease decimals',
    )
  }
  function axisSpan(axis: 'row' | 'col') {
    const x = current(selection)
    return axis === 'row' ? { at: x.r0, count: x.r1 - x.r0 + 1 } : { at: x.c0, count: x.c1 - x.c0 + 1 }
  }
  function insertAxis(axis: 'row' | 'col', after: boolean) {
    const { at, count } = axisSpan(axis)
    applyEdit(
      insertAxisOps(file, tab.id, axis, after ? at + count : at, count),
      'Insert ' + (axis === 'row' ? 'rows' : 'columns'),
    )
  }
  function deleteAxis(axis: 'row' | 'col') {
    const { at, count } = axisSpan(axis)
    if (count >= (axis === 'row' ? bounds.rows : bounds.cols)) {
      notify('A sheet needs at least one ' + (axis === 'row' ? 'row' : 'column') + '.')
      return
    }
    applyEdit(
      deleteAxisOps(file, tab.id, axis, at, count),
      'Delete ' + (axis === 'row' ? 'rows' : 'columns'),
    )
  }
  function moveAxis(axis: 'row' | 'col', d: number) {
    const { at, count } = axisSpan(axis)
    const total = axis === 'row' ? bounds.rows : bounds.cols
    if ((d < 0 && at === 0) || (d > 0 && at + count >= total)) return
    const to = d < 0 ? at - 1 : at + count + 1
    const x = current(selection)
    const shifted =
      axis === 'row' ? { ...x, r0: x.r0 + d, r1: x.r1 + d } : { ...x, c0: x.c0 + d, c1: x.c1 + d }
    const after: Selection = {
      anchor: { r: shifted.r0, c: shifted.c0 },
      active: { r: shifted.r0, c: shifted.c0 },
      ranges: [shifted],
    }
    if (
      applyEdit(
        moveAxisOps(file, tab.id, axis, at, count, to),
        'Move ' + (axis === 'row' ? 'rows' : 'columns'),
        { after },
      )
    )
      select(after)
  }
  function selectedIndices(axis: 'row' | 'col', index?: number): number[] {
    const out = new Set<number>()
    for (const x of selection.ranges) {
      const whole =
        axis === 'col' ? x.r0 === 0 && x.r1 === bounds.rows - 1 : x.c0 === 0 && x.c1 === bounds.cols - 1
      const [a, b] = axis === 'col' ? [x.c0, x.c1] : [x.r0, x.r1]
      if (index !== undefined && (!whole || index < a || index > b)) continue
      for (let i = a; i <= b && out.size < 20000; i++) out.add(i)
    }
    if (index !== undefined && !out.size) out.add(index)
    return [...out]
  }
  function autofitSize(axis: 'row' | 'col', index: number): number | undefined {
    if (axis === 'row') {
      const rowId = tab.rows[index]
      let lines = 1
      tab.cols.forEach((colId, c) => {
        const cell = tab.cells[cellKey(rowId, colId)]
        if (!cell?.v) return
        const s = styleById(file, cell.s)
        const text = displayText(file, engine, tab.id, rowId, colId)
        const explicit = text.split('\n').length
        const wrapped =
          s?.wrap === 'wrap' ? Math.ceil(measureText(text) / Math.max(20, cols.size(c) / zoom - 8)) : 1
        lines = Math.max(lines, explicit, wrapped)
      })
      return lines <= 1 ? undefined : Math.min(800, lines * 18 + 6)
    }
    const colId = tab.cols[index]
    let width = 0
    const suffix = ':' + colId
    for (const key in tab.cells) {
      if (!key.endsWith(suffix)) continue
      const rowId = key.slice(0, key.length - suffix.length)
      const s = styleById(file, tab.cells[key]?.s)
      const text = displayText(file, engine, tab.id, rowId, colId)
      const longest = text.split('\n').reduce((a, b) => (a.length > b.length ? a : b), '')
      width = Math.max(
        width,
        measureText(longest, (s?.bold ? '700 ' : '') + (s?.size ?? 13) + 'px system-ui, sans-serif'),
      )
    }
    if (!width) return undefined
    return Math.max(40, Math.min(800, Math.ceil(width + 16)))
  }
  function resize(axis: 'row' | 'col', index: number, size: number | null) {
    const indices = selectedIndices(axis, index)
    if (size !== null) {
      apply(
        resizeAxisOps(file, tab.id, axis, indices, size),
        axis === 'col' ? 'Resize columns' : 'Resize rows',
      )
      return
    }
    const ops: Op[] = []
    for (const i of indices.slice(0, 500))
      ops.push(...resizeAxisOps(file, tab.id, axis, [i], autofitSize(axis, i)))
    apply(ops, axis === 'col' ? 'Fit columns to data' : 'Fit rows to data')
  }
  function toggleCheck(r: number, c: number) {
    if (!editable(r, c)) return
    const raw = rawAt(tab, r, c)
    const on = raw.toUpperCase() === 'TRUE'
    apply(setValuesOps(file, tab.id, [{ r, c, raw: on ? 'FALSE' : 'TRUE' }]), on ? 'Uncheck' : 'Check')
  }
  /** Opens a cell's dropdown list under the cell (`at` is only a fallback when it is not rendered). */
  function openList(r: number, c: number, at?: { x: number; y: number }) {
    if (!editable(r, c)) return
    const b = document.getElementById(cellDomId(tab.id, r, c))?.getBoundingClientRect()
    const p = at ?? { x: 200, y: 200 }
    const anchor: ClientBox = b
      ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom }
      : { left: p.x, top: p.y, right: p.x, bottom: p.y }
    setPopover({ kind: 'list', r, c, anchor })
  }
  function sortQuick(desc: boolean) {
    const x = current(selection)
    let region =
      rectArea(x) > 1 && x.c1 > x.c0
        ? x
        : dataRegion(file, engine, tab.id, selection.active.r, selection.active.c)
    if (rectArea(x) > 1 && x.c0 === x.c1) {
      const wide = dataRegion(file, engine, tab.id, selection.active.r, selection.active.c)
      if (wide.c1 > wide.c0)
        region = rect(Math.min(wide.r0, x.r0), wide.c0, Math.max(wide.r1, x.r1), wide.c1)
    }
    const header = looksLikeHeader(file, engine, tab.id, region)
    const ops = sortOps(file, engine, tab.id, region, [{ col: selection.active.c, desc }], header)
    if (apply(ops, 'Sort range'))
      notify(
        'Sorted ' +
          formatRect(region) +
          ' by column ' +
          formatCell(0, selection.active.c).replace(/\d+$/, '') +
          (header ? ', keeping the header row' : '') +
          ' (whole records).',
      )
  }
  function toggleFilter() {
    if (activeFilter) {
      commitFilter(ctx, undefined, 'Remove filter')
      return
    }
    const x = current(selection)
    const region =
      rectArea(x) > 1 ? x : dataRegion(file, engine, tab.id, selection.active.r, selection.active.c)
    commitFilter(ctx, { range: toRangeRef(tab, region), criteria: {} }, 'Create filter')
  }
  function merge() {
    const x = current(selection)
    if (rectArea(x) < 2) return
    const res = mergeOps(file, tab.id, x)
    if (res.error) return notify(res.error)
    if (res.warnings.length)
      notify(res.warnings[0], { label: 'Merge anyway', run: () => apply(res.ops, 'Merge cells') })
    else apply(res.ops, 'Merge cells')
  }
  function insertChart() {
    const x = current(selection)
    const region =
      rectArea(x) > 1 ? x : dataRegion(file, engine, tab.id, selection.active.r, selection.active.c)
    const spec = newChartSpec(tab, region, 'column')
    if (apply(tabListOps(file, tab.id, 'charts', spec.id, spec), 'Insert chart')) {
      setChart(spec.id)
      slots.openPanel(PANELS.chart)
    }
  }
  function insertPivot() {
    const x = current(selection)
    const region =
      rectArea(x) > 1 ? x : dataRegion(file, engine, tab.id, selection.active.r, selection.active.c)
    const res = newPivotOps(file, tab.id, region)
    if (apply(res.ops, 'Insert pivot table', { tab: res.tabId, after: single(0, 0) })) {
      switchTab(res.tabId, true)
      setPivot(res.pivotId)
      slots.openPanel(PANELS.pivot)
    }
  }
  function removeDuplicates() {
    const x = current(selection)
    const region =
      rectArea(x) > 1 ? x : dataRegion(file, engine, tab.id, selection.active.r, selection.active.c)
    const header = looksLikeHeader(file, engine, tab.id, region)
    const cs = Array.from({ length: region.c1 - region.c0 + 1 }, (_, i) => region.c0 + i)
    const res = removeDuplicatesOps(file, engine, tab.id, region, cs, header)
    if (!res.removed) return notify('No duplicate rows found in ' + formatRect(region) + '.')
    if (apply(res.ops, 'Remove duplicates'))
      notify(
        'Removed ' +
          res.removed +
          ' duplicate row' +
          (res.removed === 1 ? '' : 's') +
          ' from ' +
          formatRect(region) +
          '.',
      )
  }
  function insertCheckboxes() {
    const x = current(selection)
    const ops: Op[] = tabListOps(file, tab.id, 'validations', newId('v'), {
      id: '',
      range: toRangeRef(tab, x),
      rule: { type: 'checkbox' },
      strict: true,
    })
    const values: { r: number; c: number; raw: string }[] = []
    for (let r = x.r0; r <= Math.min(x.r1, x.r0 + 10000); r++)
      for (let c = x.c0; c <= x.c1; c++) if (!rawAt(tab, r, c)) values.push({ r, c, raw: 'FALSE' })
    apply([...ops, ...setValuesOps(file, tab.id, values)], 'Insert checkboxes')
  }
  function jumpTo(text: string): string | null {
    const t = text.trim()
    if (!t) return null
    const named = file.names.find((n) => n.name.toLowerCase() === t.toLowerCase())
    if (named) {
      const target = file.tabs.find((x) => x.id === named.tab)
      const x = target && resolveRange(target, named.range)
      if (!target || !x) return 'The named range “' + named.name + '” no longer points to cells.'
      if (target.id !== tab.id) switchTab(target.id)
      select({ anchor: { r: x.r0, c: x.c0 }, active: { r: x.r0, c: x.c0 }, ranges: [x] })
      requestAnimationFrame(focusGrid)
      return null
    }
    const parsed = parseRange(t, bounds)
    if (parsed) {
      let target = tab
      if (parsed.sheet !== undefined) {
        const s = tabByName(file, parsed.sheet)
        if (!s) return 'No sheet named “' + parsed.sheet + '”.'
        target = s
      }
      const x = parsed.rect
      if (x.r1 >= target.rows.length || x.c1 >= target.cols.length)
        return formatRect(x) + ' is outside this sheet.'
      if (target.id !== tab.id) switchTab(target.id)
      select({ anchor: { r: x.r0, c: x.c0 }, active: { r: x.r0, c: x.c0 }, ranges: [x] })
      requestAnimationFrame(focusGrid)
      return null
    }
    // A new valid name defines a named range for the selection.
    if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(t) && !readOnly) {
      const res = namedRangeOps(file, newId('n'), { name: t, tab: tab.id, rect: current(selection) })
      if (res.error) return res.error
      if (applyEdit(res, 'Define named range')) {
        notify('Named range “' + t + '” now refers to ' + rangeLabel(tab.name, current(selection)) + '.')
        requestAnimationFrame(focusGrid)
        return null
      }
    }
    return 'Enter a cell (B4), a range (A1:C9), a sheet reference (Budget!A1) or a named range.'
  }

  /* ───────────── Fill ───────────── */
  function fill(source: Rect, target: Rect) {
    const after: Selection = {
      anchor: { r: target.r0, c: target.c0 },
      active: selection.active,
      ranges: [target],
    }
    if (apply(fillOps(file, tab.id, source, target), 'Fill', { after })) select(after, false)
  }
  function fillDown() {
    const s = current(selection)
    const look = (c: number) => {
      if (c < 0 || c >= bounds.cols) return -1
      let r = s.r1 + 1,
        last = -1
      while (r < bounds.rows && filled(r, c)) last = r++
      return last
    }
    const last = Math.max(look(s.c0 - 1), look(s.c1 + 1))
    if (last > s.r1) fill(s, { ...s, r1: last })
  }
  const fillTip = useMemo(() => {
    if (!fillTarget) return null
    try {
      const preview = fillPreview(file, tab.id, current(selection), fillTarget)
      const last = preview[preview.length - 1]
      return last ? formatCell(last.r, last.c) + ': ' + (last.raw || '(blank)') : null
    } catch {
      return null
    }
  }, [fillTarget])

  /* ───────────── Pointer API for the grid ───────────── */
  const gridApi: GridApi = {
    select: (s, how) => {
      setChart(null)
      setPopover(null)
      if (how === 'click' || how === 'add') {
        const m = mergeAt(s.active.r, s.active.c)
        if (m) {
          const ranges = s.ranges.slice(0, -1)
          ranges.push(m)
          s = { anchor: { r: m.r0, c: m.c0 }, active: { r: m.r0, c: m.c0 }, ranges }
        }
      } else if (how === 'extend')
        s = { ...s, ranges: [...s.ranges.slice(0, -1), expandMerges(current(s))] }
      setSelection(s)
    },
    pick: (p, phase) => {
      const e = latest.current.edit
      if (!e) return false
      if (phase === 'start') {
        if (!picking(e)) return false
        setEdit({
          ...pickReference(file, { ...e, pick: undefined }, tab.id, p, p),
          source: e.tab === tab.id ? e.source : 'bar',
        })
        return true
      }
      if (!e.pick) return false
      setEdit(pickReference(file, e, e.pick.tab, e.pick.anchor, p))
      return true
    },
    commitEdit: () => commit(),
    startEdit: (p) => {
      select({ anchor: p, active: p, ranges: [mergeAt(p.r, p.c) ?? rect(p.r, p.c)] }, false)
      startEdit({ mode: 'edit', at: p })
    },
    fill,
    fillDown,
    previewFill: setFillTarget,
    resize,
    unhide: (axis, from, to) => {
      const idx = Array.from({ length: to - from + 1 }, (_, i) => from + i)
      apply(hideAxisOps(file, tab.id, axis, idx, false), axis === 'row' ? 'Show rows' : 'Show columns')
    },
    toggleGroup: (r) => {
      const g = groupToggles(tab).get(r)
      if (g)
        apply(
          collapseGroupOps(file, tab.id, 'row', g.from, !g.collapsed),
          g.collapsed ? 'Expand group' : 'Collapse group',
        )
    },
    openFilter: (col, at) => setPopover({ kind: 'filter', col, x: at.x, y: at.y }),
    openList: (r, c, at) => openList(r, c, at),
    toggleCheck,
    contextMenu: (x, y) => setPopover({ kind: 'context', x, y }),
    drilldown: (r, c) => {
      for (const p of tab.pivots) {
        const idx = axisIndex(tab)
        const tr = idx.row.get(p.target.row),
          tc = idx.col.get(p.target.col)
        if (tr === undefined || tc === undefined) continue
        const result = engine.pivot(tab.id, p.id)
        if (
          !result ||
          r < tr ||
          c < tc ||
          r >= tr + result.cells.length ||
          c >= tc + (result.cells[0]?.length ?? 0)
        )
          continue
        const records = result.records[r - tr]?.[c - tc]
        if (!records?.length) return false
        setPivot(p.id)
        setDrilldown({ pivot: p.id, r: r - tr, c: c - tc })
        slots.openPanel(PANELS.pivot)
        return true
      }
      return false
    },
    addRows: (n) => {
      const g = growOps(tab, 'row', n)
      apply(g.ops, 'Add rows')
    },
    focus: () => {
      if (latest.current.edit?.source === 'bar') return
      requestAnimationFrame(focusGrid)
    },
  }

  /* ───────────── Editor handlers ───────────── */
  const handlers: EditorHandlers = {
    onKeyDown: keyDown,
    onText: (value, caret, caretEnd, composing) => {
      const e = latest.current.edit
      if (e) {
        setEdit({ ...typed(e, value, caret, caretEnd), source: 'cell' })
        return
      }
      if (composing) return
      const ta = editorRef.current
      if (!startEdit({ initial: value, mode: 'enter' })) {
        if (ta) {
          ta.value = ' '
          ta.select()
        }
      }
    },
    onCaret: (caret, caretEnd) => {
      const e = latest.current.edit
      if (e && (e.caret !== caret || e.caretEnd !== caretEnd))
        setEdit({ ...e, caret, caretEnd, pick: e.pick && caret === e.pick.end ? e.pick : undefined })
    },
    onCopy: (e) => onCopy(e),
    onCut: (e) => onCopy(e, true),
    onPaste,
    onCompositionStart: () => {
      if (!latest.current.edit) startEdit({ initial: '', mode: 'enter' })
    },
  }

  /* ───────────── Derived display ───────────── */
  const activeKey = cellKey(tab.rows[selection.active.r], tab.cols[selection.active.c])
  const activeRaw = tab.cells[activeKey]?.v ?? ''
  const activeValue = engine.value(tab.id, tab.rows[selection.active.r], tab.cols[selection.active.c])
  const activeInfo = engine.info(tab.id, tab.rows[selection.active.r], tab.cols[selection.active.c])
  const activeDisplay = displayText(
    file,
    engine,
    tab.id,
    tab.rows[selection.active.r],
    tab.cols[selection.active.c],
  )
  const nameBox = (() => {
    const x = current(selection)
    if (selection.ranges.length === 1 && rectArea(x) === 1) return formatCell(x.r0, x.c0)
    const named = file.names.find((n) => {
      if (n.tab !== tab.id) return false
      const y = resolveRange(tab, n.range)
      return y && y.r0 === x.r0 && y.c0 === x.c0 && y.r1 === x.r1 && y.c1 === x.c1
    })
    if (named) return named.name
    if (x.r0 === 0 && x.r1 === bounds.rows - 1 && x.c0 === x.c1)
      return formatCell(0, x.c0).replace(/\d+$/, '') + ':' + formatCell(0, x.c0).replace(/\d+$/, '')
    if (x.c0 === 0 && x.c1 === bounds.cols - 1 && x.r0 === x.r1) return x.r0 + 1 + ':' + (x.r0 + 1)
    return formatRect(x)
  })()
  const info = (() => {
    if (edit) return null
    if (activeInfo.cycle?.length)
      return {
        tone: 'error' as const,
        text:
          '#CYCLE! ' +
          (activeInfo.error
            ? explainError(activeInfo.error)
            : 'Circular reference: ' + activeInfo.cycle.join(' → ')),
      }
    if (isError(activeValue))
      return { tone: 'error' as const, text: activeValue.code + ' ' + explainError(activeValue) }
    if (activeInfo.spilledFrom) {
      const idx = axisIndex(tab)
      const r = idx.row.get(activeInfo.spilledFrom.row),
        c = idx.col.get(activeInfo.spilledFrom.col)
      if (r !== undefined && c !== undefined)
        return {
          tone: 'note' as const,
          text: 'Part of the result calculated in ' + formatCell(r, c) + '.',
        }
    }
    return null
  })()

  const completion = !completionDismissed ? completionsFor(file, edit) : null
  const hint = edit && !completion ? argumentHint(edit) : null
  const popup = completion ? (
    <CompletionList
      id="sg-completions"
      items={completion.items}
      index={Math.min(completionIndex, completion.items.length - 1)}
      onPick={(c) => {
        const e = latest.current.edit
        if (e) setEdit(applyCompletion(e, c, completion))
      }}
    />
  ) : hint ? (
    <ArgumentHint spec={hint.spec} argIndex={hint.argIndex} />
  ) : null

  const marks: Mark[] = useMemo(() => {
    const out: Mark[] = []
    const multi = selection.ranges.length > 1 || rectArea(current(selection)) > 1
    if (multi) for (const x of selection.ranges) out.push({ kind: 'range', rect: expandMerges(x) })
    for (const h of referenceHighlights(file, edit, tab.id, bounds))
      out.push({ kind: 'ref', rect: h.rect, color: h.color })
    if (copyMark && copyMark.tab === tab.id)
      out.push({ kind: 'copy', rect: copyMark.rect, cut: copyMark.cut })
    if (findMark && findMark.tab === tab.id)
      out.push({ kind: 'find', rect: rect(findMark.r, findMark.c) })
    if (fillTarget) out.push({ kind: 'fill', rect: fillTarget })
    for (const cm of comments) {
      if (cm.target.kind !== 'sheet' || cm.target.tab !== tab.id) continue
      const x = resolveRange(tab, cm.target.range)
      if (x) out.push({ kind: 'comment', rect: x, active: cm.active })
    }
    if (!edit || edit.tab !== tab.id) {
      const a =
        mergeAt(selection.active.r, selection.active.c) ?? rect(selection.active.r, selection.active.c)
      out.push({ kind: 'active', rect: a })
    }
    return out
  }, [selection, edit, file, tab, copyMark, findMark, fillTarget, comments])
  const handle =
    !readOnly && !edit && selection.ranges.length === 1 && rectArea(current(selection)) < 2_000_000
      ? expandMerges(current(selection))
      : null

  /* ───────────── Context for panels ───────────── */
  const ctx: SheetContext = {
    file,
    tab,
    engine,
    selection,
    user,
    owner,
    readOnly,
    readOnlyReason,
    canComment,
    apply: (ops, label) => apply(ops, label),
    select: (x, id) => {
      if (id && id !== tab.id) switchTab(id)
      select({ anchor: { r: x.r0, c: x.c0 }, active: { r: x.r0, c: x.c0 }, ranges: [x] })
    },
    notify,
    openPanel: slots.openPanel,
    activeFilter,
    filterView,
    setFilterView: (id) => setFilterViewByTab((m) => ({ ...m, [tab.id]: id })),
    localFilter,
    setLocalFilter: (f) => setLocalFilterByTab((m) => ({ ...m, [tab.id]: f })),
    chart,
    setChart,
    pivot,
    setPivot,
    drilldown,
    setDrilldown,
    geometry: {
      rowTop: (r) => rows.start(r),
      colLeft: (c) => cols.start(c),
      rowHeight: (r) => rows.size(r),
      colWidth: (c) => cols.size(c),
      zoom,
    },
  }
  const store = useRef<Store | null>(null)
  if (!store.current) store.current = createStore<SheetContext | null>(null)
  useLayoutEffect(() => store.current!.set(ctx))

  const panel = (id: string, title: string, node: () => ReactNode) =>
    ({ id, title, render: () => <Bridge store={store.current!}>{node()}</Bridge> }) as const
  usePanel(panel(PANELS.chart, 'Chart editor', () => <ChartEditorPanel />))
  usePanel(panel(PANELS.pivot, 'Pivot table', () => <PivotPanel />))
  usePanel(panel(PANELS.conditional, 'Conditional formatting', () => <ConditionalPanel />))
  usePanel(panel(PANELS.validation, 'Data validation', () => <ValidationPanel />))
  usePanel(panel(PANELS.names, 'Named ranges', () => <NamedRangesPanel />))
  usePanel(panel(PANELS.protected, 'Protected ranges', () => <ProtectedPanel />))
  usePanel(panel(PANELS.sort, 'Sort range', () => <SortPanel />))
  usePanel(panel(PANELS.filterViews, 'Filter views', () => <FilterViewsPanel />))
  usePanel(panel(PANELS.print, 'Print setup', () => <PrintPanel />))
  usePanel(panel(PANELS.csv, 'Import and export CSV', () => <CsvImportPanel />))
  usePanel(panel(PANELS.audit, 'Formula auditing', () => <AuditPanel />))
  usePanel(panel(FORMAT_PANEL, 'Custom number format', () => <NumberFormatPanel />))

  /* ───────────── Status: selection totals ───────────── */
  const totals = useMemo(() => {
    if (selection.ranges.length === 1 && rectArea(current(selection)) < 2) return null
    let sum = 0,
      count = 0,
      counta = 0,
      visited = 0
    const seen = new Set<string>()
    const visit = (r: number, c: number) => {
      const row = tab.rows[r],
        col = tab.cols[c]
      if (!row || !col || rows.hidden(r)) return
      const k = cellKey(row, col)
      if (seen.has(k)) return
      seen.add(k)
      const v = engine.value(tab.id, row, col)
      if (v === null || v === '') return
      counta++
      if (typeof v === 'number') {
        sum += v
        count++
      }
    }
    for (const x of selection.ranges) {
      if (rectArea(x) <= 20000) {
        for (let r = x.r0; r <= x.r1; r++) for (let c = x.c0; c <= x.c1; c++) visit(r, c)
      } else {
        const idx = axisIndex(tab)
        for (const key of Object.keys(tab.cells).concat([...engine.virtualCells(tab.id).keys()])) {
          if (++visited > 300000) break
          const i = key.indexOf(':')
          const r = idx.row.get(key.slice(0, i)),
            c = idx.col.get(key.slice(i + 1))
          if (r !== undefined && c !== undefined && rectContains(x, r, c)) visit(r, c)
        }
      }
    }
    return { sum, count, counta }
  }, [selection, file, generation, tab, rows])
  useStatus(
    'sheet-totals',
    totals ? (
      <span className="sg-totals" aria-label="Selection totals">
        {totals.count > 0 && <span>Sum {formatGeneral(totals.sum)}</span>}
        {totals.count > 0 && <span>Average {formatGeneral(totals.sum / totals.count)}</span>}
        <span>Count {totals.counta}</span>
      </span>
    ) : null,
  )

  /* ───────────── Find and replace ───────────── */
  const findState = useRef<{
    matches: { tab: string; r: number; c: number }[]
    index: number
    query: string
    options: FindOptions
  }>({
    matches: [],
    index: -1,
    query: '',
    options: { caseSensitive: false, wholeWord: false },
  })
  const actions = useRef({ switchTab, select, apply, setFindMark, file, engine })
  actions.current = { switchTab, select, apply, setFindMark, file, engine }
  const findAdapter = useMemo<FindAdapter>(() => {
    const matcher = (query: string, o: FindOptions) => {
      let source = o.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (o.wholeWord) source = '\\b' + source + '\\b'
      try {
        return new RegExp(source, o.caseSensitive ? 'g' : 'gi')
      } catch {
        return null
      }
    }
    const go = (i: number) => {
      const st = findState.current
      const m = st.matches[i]
      if (!m) return
      st.index = i
      const a = actions.current
      a.switchTab(m.tab, true)
      a.select({ anchor: { r: m.r, c: m.c }, active: { r: m.r, c: m.c }, ranges: [rect(m.r, m.c)] })
      a.setFindMark(m)
    }
    const run = (query: string, o: FindOptions) => {
      const st = findState.current
      st.query = query
      st.options = o
      st.matches = []
      const re = query ? matcher(query, o) : null
      if (!re) return 0
      const { file: f, engine: eng } = actions.current
      for (const t of f.tabs) {
        const idx = axisIndex(t)
        const found: { tab: string; r: number; c: number }[] = []
        for (const key in t.cells) {
          const cell = t.cells[key]
          if (!cell?.v) continue
          const i = key.indexOf(':')
          const rowId = key.slice(0, i),
            colId = key.slice(i + 1)
          const r = idx.row.get(rowId),
            c = idx.col.get(colId)
          if (r === undefined || c === undefined) continue
          const shown = displayText(f, eng, t.id, rowId, colId)
          re.lastIndex = 0
          const hit = re.test(shown) || (isFormula(cell.v) && ((re.lastIndex = 0), re.test(cell.v)))
          if (hit) found.push({ tab: t.id, r, c })
        }
        found.sort((a, b) => a.r - b.r || a.c - b.c)
        st.matches.push(...found)
        if (st.matches.length > 10000) break
      }
      st.index = -1
      return st.matches.length
    }
    const replaceIn = (raw: string, rep: string, all: boolean) => {
      const st = findState.current
      const re = matcher(st.query, st.options)
      if (!re) return raw
      if (!all) re.lastIndex = 0
      return all
        ? raw.replace(re, rep)
        : raw.replace(new RegExp(re.source, re.flags.replace('g', '')), rep)
    }
    return {
      search: (q, o) => {
        const n = run(q, o)
        if (n) go(0)
        else actions.current.setFindMark(null)
        return n
      },
      current: () => findState.current.index,
      next: () => {
        const st = findState.current
        if (st.matches.length) go((st.index + 1) % st.matches.length)
      },
      previous: () => {
        const st = findState.current
        if (st.matches.length) go((st.index - 1 + st.matches.length) % st.matches.length)
      },
      replace: (rep) => {
        const st = findState.current
        const m = st.matches[st.index]
        if (!m) return
        const { file: f } = actions.current
        const t = f.tabs.find((x) => x.id === m.tab)
        if (!t) return
        const raw = t.cells[cellKey(t.rows[m.r], t.cols[m.c])]?.v ?? ''
        const next = replaceIn(raw, rep, false)
        if (next !== raw)
          actions.current.apply(setValuesOps(f, m.tab, [{ r: m.r, c: m.c, raw: next }]), 'Replace', {
            tab: m.tab,
          })
        const n = run(st.query, st.options)
        if (n) go(Math.min(st.index < 0 ? 0 : st.index, n - 1))
      },
      replaceAll: (rep) => {
        const st = findState.current
        const { file: f } = actions.current
        const byTab = new Map<string, { r: number; c: number; raw: string }[]>()
        for (const m of st.matches) {
          const t = f.tabs.find((x) => x.id === m.tab)
          if (!t) continue
          const raw = t.cells[cellKey(t.rows[m.r], t.cols[m.c])]?.v ?? ''
          const next = replaceIn(raw, rep, true)
          if (next === raw) continue
          let list = byTab.get(m.tab)
          if (!list) byTab.set(m.tab, (list = []))
          list.push({ r: m.r, c: m.c, raw: next })
        }
        const ops: Op[] = []
        let count = 0
        for (const [id, values] of byTab) {
          ops.push(...setValuesOps(f, id, values))
          count += values.length
        }
        if (!count || !actions.current.apply(ops, 'Replace all')) return 0
        st.matches = []
        st.index = -1
        actions.current.setFindMark(null)
        return count
      },
      clear: () => {
        findState.current.matches = []
        findState.current.index = -1
        actions.current.setFindMark(null)
      },
    }
  }, [])
  useFind(findAdapter)

  /* ───────────── Review anchors ───────────── */
  const anchorState = useRef({ selection, tab, file })
  anchorState.current = { selection, tab, file }
  useEffect(() => {
    setAnchors({
      capture: () => {
        const { selection: s, tab: t } = anchorState.current
        const x = current(s)
        return { v: 1, kind: 'sheet', tab: t.id, range: toRangeRef(t, x) }
      },
      resolve: (target) => {
        if (target.kind !== 'sheet') return { placed: false, label: 'Not in this sheet' }
        const t = anchorState.current.file.tabs.find((x) => x.id === target.tab)
        if (!t) return { placed: false, label: 'Deleted sheet' }
        const x = resolveRange(t, target.range)
        return x
          ? { placed: true, label: rangeLabel(t.name, x) }
          : { placed: false, label: t.name + ' · deleted cells' }
      },
      reveal: (target) => {
        if (target.kind !== 'sheet') return
        const t = anchorState.current.file.tabs.find((x) => x.id === target.tab)
        const x = t && resolveRange(t, target.range)
        if (!t || !x) return
        actions.current.switchTab(t.id, true)
        actions.current.select({
          anchor: { r: x.r0, c: x.c0 },
          active: { r: x.r0, c: x.c0 },
          ranges: [x],
        })
      },
      highlight: (targets) => setComments(targets),
    })
    return () => setAnchors(null)
  }, [setAnchors])

  /* ───────────── Announcements (screen readers) ───────────── */
  useEffect(() => {
    if (edit) return
    const x = current(selection)
    const t = setTimeout(() => {
      const cellText = activeDisplay || 'blank'
      let text = formatCell(selection.active.r, selection.active.c) + ', ' + cellText
      if (isFormula(activeRaw)) text += ', formula ' + activeRaw
      if (rectArea(x) > 1) text += '. Selected ' + formatRect(x) + ', ' + rectArea(x) + ' cells'
      if (readingMode) {
        const header = displayText(file, engine, tab.id, tab.rows[0], tab.cols[selection.active.c])
        const rowLabel = displayText(file, engine, tab.id, tab.rows[selection.active.r], tab.cols[0])
        if (header && selection.active.r > 0) text = 'Column ' + header + '. ' + text
        if (rowLabel && selection.active.c > 0) text = 'Row ' + rowLabel + '. ' + text
        const note = tab.cells[activeKey]?.note
        if (note) text += '. Note: ' + note
        if (info) text += '. ' + info.text
      }
      setAnnounce(text)
    }, 120)
    return () => clearTimeout(t)
  }, [selection, tab.id, readingMode, generation])

  /* ───────────── Commands ───────────── */
  const editOnly = (): true | string => (readOnly ? readOnlyReason : true)
  const multi = () => (rectArea(current(selection)) > 1 ? true : 'Select more than one cell')
  const hasStyle = (p: (s: CellStyle | undefined) => boolean) => () => p(activeStyle)
  const presetValue = () => {
    const f = activeStyle?.format
    if (!f || f.type === 'auto') return 'auto'
    const p = FORMAT_PRESETS.find((x) => JSON.stringify(x.format) === JSON.stringify(f))
    return p ? p.id : f.type === 'custom' ? 'custom' : ''
  }
  const specs: Spec[] = [
    // Edit
    {
      id: 'edit.cut',
      label: 'Cut',
      scope: 'grid',
      menu: 'edit',
      group: 'clipboard',
      context: ['grid'],
      run: () => menuCopy(true),
    },
    {
      id: 'edit.copy',
      label: 'Copy',
      scope: 'grid',
      menu: 'edit',
      group: 'clipboard',
      requires: 'view',
      context: ['grid'],
      run: () => menuCopy(false),
    },
    {
      id: 'edit.paste',
      label: 'Paste',
      scope: 'grid',
      menu: 'edit',
      group: 'clipboard',
      context: ['grid'],
      run: () => pasteSpecial('all'),
    },
    {
      id: 'sheet.paste.values',
      label: 'Values only',
      aliases: ['paste special', 'paste values'],
      shortcut: 'Mod+Shift+V',
      scope: 'grid',
      menu: 'edit',
      submenu: 'Paste special',
      group: 'clipboard',
      context: ['grid'],
      hidden: false,
      run: () => pasteSpecial('values'),
    },
    {
      id: 'sheet.paste.formulas',
      label: 'Formulas only',
      aliases: ['paste special', 'paste formulas'],
      scope: 'grid',
      menu: 'edit',
      submenu: 'Paste special',
      group: 'clipboard',
      run: () => pasteSpecial('formulas'),
    },
    {
      id: 'sheet.paste.formats',
      label: 'Formatting only',
      aliases: ['paste special', 'paste format'],
      scope: 'grid',
      menu: 'edit',
      submenu: 'Paste special',
      group: 'clipboard',
      run: () => pasteSpecial('formats'),
    },
    {
      id: 'sheet.paste.transpose',
      label: 'Transposed',
      aliases: ['paste special', 'transpose'],
      scope: 'grid',
      menu: 'edit',
      submenu: 'Paste special',
      group: 'clipboard',
      run: () => pasteSpecial('all', true),
    },
    {
      id: 'sheet.clear',
      label: 'Clear contents',
      aliases: ['delete values', 'erase'],
      scope: 'grid',
      menu: 'edit',
      group: 'delete',
      context: ['grid'],
      run: () => clearSelection('contents'),
    },
    {
      id: 'sheet.deleteRows',
      label: 'Delete rows',
      aliases: ['remove rows'],
      scope: 'grid',
      menu: 'edit',
      group: 'delete',
      context: ['grid'],
      run: () => deleteAxis('row'),
    },
    {
      id: 'sheet.deleteCols',
      label: 'Delete columns',
      aliases: ['remove columns'],
      scope: 'grid',
      menu: 'edit',
      group: 'delete',
      context: ['grid'],
      run: () => deleteAxis('col'),
    },
    {
      id: 'sheet.moveRowsUp',
      label: 'Move rows up',
      scope: 'grid',
      menu: 'edit',
      submenu: 'Move',
      group: 'move',
      run: () => moveAxis('row', -1),
    },
    {
      id: 'sheet.moveRowsDown',
      label: 'Move rows down',
      scope: 'grid',
      menu: 'edit',
      submenu: 'Move',
      group: 'move',
      run: () => moveAxis('row', 1),
    },
    {
      id: 'sheet.moveColsLeft',
      label: 'Move columns left',
      scope: 'grid',
      menu: 'edit',
      submenu: 'Move',
      group: 'move',
      run: () => moveAxis('col', -1),
    },
    {
      id: 'sheet.moveColsRight',
      label: 'Move columns right',
      scope: 'grid',
      menu: 'edit',
      submenu: 'Move',
      group: 'move',
      run: () => moveAxis('col', 1),
    },
    // View
    {
      id: 'sheet.freezeRows',
      label: 'Freeze up to current row',
      aliases: ['freeze', 'freeze panes', 'lock header', 'sticky row'],
      icon: Snowflake,
      scope: 'global',
      menu: 'view',
      submenu: 'Freeze',
      group: 'freeze',
      run: () => apply(freezeOps(file, tab.id, selection.active.r + 1, tab.frozen.cols), 'Freeze rows'),
    },
    {
      id: 'sheet.freeze1',
      label: '1 row',
      aliases: ['freeze header', 'freeze'],
      scope: 'global',
      menu: 'view',
      submenu: 'Freeze',
      group: 'freeze',
      checked: () => tab.frozen.rows === 1,
      run: () => apply(freezeOps(file, tab.id, 1, tab.frozen.cols), 'Freeze rows'),
    },
    {
      id: 'sheet.freezeCols',
      label: 'Freeze up to current column',
      aliases: ['freeze', 'freeze panes'],
      scope: 'global',
      menu: 'view',
      submenu: 'Freeze',
      group: 'freeze',
      run: () =>
        apply(freezeOps(file, tab.id, tab.frozen.rows, selection.active.c + 1), 'Freeze columns'),
    },
    {
      id: 'sheet.freezeCol1',
      label: '1 column',
      aliases: ['freeze'],
      scope: 'global',
      menu: 'view',
      submenu: 'Freeze',
      group: 'freeze',
      checked: () => tab.frozen.cols === 1,
      run: () => apply(freezeOps(file, tab.id, tab.frozen.rows, 1), 'Freeze columns'),
    },
    {
      id: 'sheet.unfreeze',
      label: 'No frozen rows or columns',
      aliases: ['unfreeze'],
      scope: 'global',
      menu: 'view',
      submenu: 'Freeze',
      group: 'freeze',
      enabled: () => (tab.frozen.rows || tab.frozen.cols ? true : 'Nothing is frozen'),
      run: () => apply(freezeOps(file, tab.id, 0, 0), 'Unfreeze'),
    },
    {
      id: 'sheet.gridlines',
      label: 'Gridlines',
      scope: 'global',
      menu: 'view',
      group: 'show',
      checked: () => tab.gridlines !== false,
      run: () =>
        apply(
          tabFieldOps(file, tab.id, 'gridlines', tab.gridlines === false ? undefined : false),
          'Gridlines',
        ),
    },
    {
      id: 'sheet.showFormulas',
      label: 'Show formulas',
      aliases: ['formula view'],
      shortcut: 'Mod+`',
      scope: 'global',
      menu: 'view',
      group: 'show',
      requires: 'view',
      checked: () => showFormulas,
      run: () => setShowFormulas((v) => !v),
    },
    {
      id: 'sheet.readingMode',
      label: 'Detailed cell announcements',
      aliases: ['screen reader', 'reading mode', 'accessibility'],
      scope: 'global',
      menu: 'view',
      group: 'show',
      requires: 'view',
      checked: () => readingMode,
      run: () => setReadingMode((v) => !v),
    },
    {
      id: 'view.zoom',
      label: 'Zoom',
      scope: 'global',
      menu: 'view',
      group: 'zoom',
      requires: 'view',
      control: 'select',
      toolbar: 90,
      value: () => String(Math.round(zoom * 100)),
      options: () => ZOOMS.map((z) => ({ value: String(z), label: z + '%' })),
      run: (v) => v && setZoom(Number(v) / 100),
    },
    {
      id: 'view.zoomIn',
      label: 'Zoom in',
      shortcut: 'Mod+=',
      scope: 'global',
      menu: 'view',
      group: 'zoom',
      requires: 'view',
      enabled: () => (zoom < 2 ? true : 'Already at the largest zoom'),
      run: () => setZoom((ZOOMS.find((z) => z / 100 > zoom) ?? 200) / 100),
    },
    {
      id: 'view.zoomOut',
      label: 'Zoom out',
      shortcut: 'Mod+-',
      scope: 'global',
      menu: 'view',
      group: 'zoom',
      requires: 'view',
      enabled: () => (zoom > 0.5 ? true : 'Already at the smallest zoom'),
      run: () => setZoom(([...ZOOMS].reverse().find((z) => z / 100 < zoom) ?? 50) / 100),
    },
    {
      id: 'sheet.nextTab',
      label: 'Next sheet',
      shortcut: 'Mod+Shift+PageDown',
      scope: 'global',
      menu: 'view',
      group: 'tabs',
      requires: 'view',
      run: () => cycleTab(1),
    },
    {
      id: 'sheet.prevTab',
      label: 'Previous sheet',
      shortcut: 'Mod+Shift+PageUp',
      scope: 'global',
      menu: 'view',
      group: 'tabs',
      requires: 'view',
      run: () => cycleTab(-1),
    },
    // Insert
    {
      id: 'sheet.insertRowsAbove',
      label: 'Rows above',
      aliases: ['insert row', 'add row'],
      scope: 'grid',
      menu: 'insert',
      submenu: 'Rows',
      group: 'cells',
      context: ['grid'],
      run: () => insertAxis('row', false),
    },
    {
      id: 'sheet.insertRowsBelow',
      label: 'Rows below',
      aliases: ['insert row', 'add row'],
      scope: 'grid',
      menu: 'insert',
      submenu: 'Rows',
      group: 'cells',
      context: ['grid'],
      run: () => insertAxis('row', true),
    },
    {
      id: 'sheet.insertColsLeft',
      label: 'Columns left',
      aliases: ['insert column', 'add column'],
      scope: 'grid',
      menu: 'insert',
      submenu: 'Columns',
      group: 'cells',
      context: ['grid'],
      run: () => insertAxis('col', false),
    },
    {
      id: 'sheet.insertColsRight',
      label: 'Columns right',
      aliases: ['insert column', 'add column'],
      scope: 'grid',
      menu: 'insert',
      submenu: 'Columns',
      group: 'cells',
      context: ['grid'],
      run: () => insertAxis('col', true),
    },
    {
      id: 'sheet.insertTab',
      label: 'New sheet',
      aliases: ['add sheet', 'add tab', 'new tab'],
      shortcut: 'Shift+F11',
      scope: 'global',
      menu: 'insert',
      group: 'sheet',
      run: () => addTab(),
    },
    {
      id: 'sheet.insertChart',
      label: 'Chart',
      aliases: ['chart', 'graph', 'plot', 'visualize'],
      icon: ChartColumn,
      toolbar: 50,
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      run: insertChart,
    },
    {
      id: 'sheet.insertPivot',
      label: 'Pivot table',
      aliases: ['pivot', 'summarize', 'group by'],
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      run: insertPivot,
    },
    {
      id: 'sheet.insertCheckbox',
      label: 'Checkbox',
      aliases: ['tick box', 'checkbox'],
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      run: insertCheckboxes,
    },
    {
      id: 'sheet.insertDropdown',
      label: 'Dropdown',
      aliases: ['dropdown', 'list', 'select options'],
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      run: () => slots.openPanel(PANELS.validation),
    },
    // Format
    {
      id: 'format.bold',
      label: 'Bold',
      shortcut: 'Mod+B',
      icon: Bold,
      toolbar: 10,
      scope: 'global',
      menu: 'format',
      group: 'text',
      checked: hasStyle((s) => !!s?.bold),
      run: () => style({ bold: activeStyle?.bold ? undefined : true }, 'Bold'),
    },
    {
      id: 'format.italic',
      label: 'Italic',
      shortcut: 'Mod+I',
      icon: Italic,
      toolbar: 11,
      scope: 'global',
      menu: 'format',
      group: 'text',
      checked: hasStyle((s) => !!s?.italic),
      run: () => style({ italic: activeStyle?.italic ? undefined : true }, 'Italic'),
    },
    {
      id: 'format.underline',
      label: 'Underline',
      shortcut: 'Mod+U',
      icon: Underline,
      toolbar: 12,
      scope: 'global',
      menu: 'format',
      group: 'text',
      checked: hasStyle((s) => !!s?.underline),
      run: () => style({ underline: activeStyle?.underline ? undefined : true }, 'Underline'),
    },
    {
      id: 'format.strike',
      label: 'Strikethrough',
      shortcut: 'Alt+Shift+5',
      icon: Strikethrough,
      scope: 'global',
      menu: 'format',
      group: 'text',
      checked: hasStyle((s) => !!s?.strike),
      run: () => style({ strike: activeStyle?.strike ? undefined : true }, 'Strikethrough'),
    },
    {
      id: 'format.numberFormat',
      label: 'Number format',
      aliases: ['number format', 'date format', 'currency', 'percent', 'decimal places', 'format as'],
      scope: 'global',
      menu: 'format',
      group: 'number',
      control: 'select',
      toolbar: 20,
      value: presetValue,
      options: () => [
        ...FORMAT_PRESETS.map((p) => ({ value: p.id, label: p.label + ' · ' + p.example })),
        { value: 'custom', label: 'Custom…' },
      ],
      run: (v) => {
        if (v === 'custom') return slots.openPanel(FORMAT_PANEL)
        const p = FORMAT_PRESETS.find((x) => x.id === v)
        if (p)
          setFormat(
            p.format.type === 'auto' ? undefined : p.format,
            'Format as ' + p.label.toLowerCase(),
          )
      },
    },
    {
      id: 'format.currency',
      label: 'Format as currency',
      aliases: ['money', 'dollar'],
      icon: DollarSign,
      toolbar: 21,
      scope: 'global',
      menu: 'format',
      submenu: 'Number',
      group: 'number',
      run: () => setFormat({ type: 'currency', decimals: 2, currency: 'USD' }, 'Format as currency'),
    },
    {
      id: 'format.percent',
      label: 'Format as percent',
      aliases: ['percentage'],
      shortcut: 'Mod+Shift+5',
      icon: Percent,
      toolbar: 22,
      scope: 'global',
      menu: 'format',
      submenu: 'Number',
      group: 'number',
      run: () => setFormat({ type: 'percent', decimals: 0 }, 'Format as percent'),
    },
    {
      id: 'format.date',
      label: 'Format as date',
      aliases: ['date'],
      scope: 'global',
      menu: 'format',
      submenu: 'Number',
      group: 'number',
      run: () => setFormat({ type: 'date' }, 'Format as date'),
    },
    {
      id: 'format.customNumber',
      label: 'Custom number format…',
      aliases: ['number format', 'custom format', 'pattern'],
      scope: 'global',
      menu: 'format',
      submenu: 'Number',
      group: 'number',
      requires: 'view',
      run: () => slots.openPanel(FORMAT_PANEL),
    },
    {
      id: 'format.decimalsLess',
      label: 'Decrease decimal places',
      icon: DecimalsArrowLeft,
      toolbar: 23,
      scope: 'global',
      menu: 'format',
      submenu: 'Number',
      group: 'number',
      run: () => stepDecimals(-1),
    },
    {
      id: 'format.decimalsMore',
      label: 'Increase decimal places',
      icon: DecimalsArrowRight,
      toolbar: 24,
      scope: 'global',
      menu: 'format',
      submenu: 'Number',
      group: 'number',
      run: () => stepDecimals(1),
    },
    {
      id: 'format.fontSize',
      label: 'Font size',
      scope: 'global',
      menu: 'format',
      group: 'font',
      control: 'number',
      toolbar: 30,
      value: () => String(activeStyle?.size ?? 13),
      run: (v) => {
        const n = Number(v)
        if (Number.isFinite(n) && n >= 4 && n <= 400)
          style({ size: n === 13 ? undefined : n }, 'Font size')
      },
    },
    {
      id: 'format.textColor',
      label: 'Text color',
      aliases: ['font color'],
      scope: 'global',
      menu: 'format',
      group: 'font',
      control: 'color',
      toolbar: 31,
      value: () => activeStyle?.color ?? '',
      run: (v) => style({ color: v || undefined }, 'Text color'),
    },
    {
      id: 'format.fill',
      label: 'Fill color',
      aliases: ['background', 'highlight', 'cell color'],
      scope: 'global',
      menu: 'format',
      group: 'font',
      control: 'color',
      toolbar: 32,
      value: () => activeStyle?.fill ?? '',
      run: (v) => style({ fill: v || undefined }, 'Fill color'),
    },
    ...(['all', 'outer', 'inner', 'top', 'bottom', 'left', 'right', 'none'] as BorderMode[]).map(
      (mode, i): Spec => ({
        id: 'format.border.' + mode,
        label:
          mode === 'none'
            ? 'Clear borders'
            : mode === 'all'
              ? 'All borders'
              : mode[0].toUpperCase() +
                mode.slice(1) +
                ' border' +
                (mode === 'outer' || mode === 'inner' ? 's' : ''),
        aliases: ['border', 'borders', 'outline'],
        icon: i === 0 ? Grid2x2 : undefined,
        toolbar: i === 0 ? 33 : undefined,
        scope: 'global',
        menu: 'format',
        submenu: 'Borders',
        group: 'borders',
        run: () =>
          apply(
            borderOps(
              file,
              tab.id,
              expandMerges(current(selection)),
              mode,
              mode === 'none' ? undefined : { style: 'thin', color: '#8b8d98' },
            ),
            'Borders',
          ),
      }),
    ),
    {
      id: 'format.merge',
      label: 'Merge cells',
      aliases: ['merge', 'combine cells'],
      icon: TableCellsMerge,
      toolbar: 34,
      scope: 'global',
      menu: 'format',
      group: 'merge',
      enabled: () => (readOnly ? readOnlyReason : multi()),
      run: merge,
    },
    {
      id: 'format.unmerge',
      label: 'Unmerge cells',
      aliases: ['split cells', 'unmerge'],
      scope: 'global',
      menu: 'format',
      group: 'merge',
      enabled: () =>
        rects().some((x) =>
          merges.some((m) => m.r0 <= x.r1 && x.r0 <= m.r1 && m.c0 <= x.c1 && x.c0 <= m.c1),
        )
          ? true
          : 'No merged cells selected',
      run: () => apply(unmergeOps(file, tab.id, expandMerges(current(selection))), 'Unmerge cells'),
    },
    {
      id: 'format.alignLeft',
      label: 'Align left',
      aliases: ['align'],
      icon: TextAlignStart,
      toolbar: 35,
      scope: 'global',
      menu: 'format',
      submenu: 'Alignment',
      group: 'align',
      checked: hasStyle((s) => s?.align === 'left'),
      run: () => style({ align: 'left' }, 'Align left'),
    },
    {
      id: 'format.alignCenter',
      label: 'Align center',
      aliases: ['align', 'center'],
      icon: TextAlignCenter,
      toolbar: 36,
      scope: 'global',
      menu: 'format',
      submenu: 'Alignment',
      group: 'align',
      checked: hasStyle((s) => s?.align === 'center'),
      run: () => style({ align: 'center' }, 'Align center'),
    },
    {
      id: 'format.alignRight',
      label: 'Align right',
      aliases: ['align'],
      icon: TextAlignEnd,
      toolbar: 37,
      scope: 'global',
      menu: 'format',
      submenu: 'Alignment',
      group: 'align',
      checked: hasStyle((s) => s?.align === 'right'),
      run: () => style({ align: 'right' }, 'Align right'),
    },
    {
      id: 'format.valignTop',
      label: 'Align top',
      aliases: ['vertical align'],
      scope: 'global',
      menu: 'format',
      submenu: 'Alignment',
      group: 'align',
      checked: hasStyle((s) => s?.valign === 'top'),
      run: () => style({ valign: 'top' }, 'Align top'),
    },
    {
      id: 'format.valignMiddle',
      label: 'Align middle',
      aliases: ['vertical align'],
      scope: 'global',
      menu: 'format',
      submenu: 'Alignment',
      group: 'align',
      checked: hasStyle((s) => s?.valign === 'middle'),
      run: () => style({ valign: 'middle' }, 'Align middle'),
    },
    {
      id: 'format.valignBottom',
      label: 'Align bottom',
      aliases: ['vertical align'],
      scope: 'global',
      menu: 'format',
      submenu: 'Alignment',
      group: 'align',
      checked: hasStyle((s) => !s?.valign || s.valign === 'bottom'),
      run: () => style({ valign: undefined }, 'Align bottom'),
    },
    {
      id: 'format.wrap',
      label: 'Wrap text',
      aliases: ['wrap', 'text wrapping', 'multi line'],
      icon: TextWrap,
      toolbar: 38,
      scope: 'global',
      menu: 'format',
      submenu: 'Wrapping',
      group: 'align',
      checked: hasStyle((s) => s?.wrap === 'wrap'),
      run: () => style({ wrap: activeStyle?.wrap === 'wrap' ? undefined : 'wrap' }, 'Wrap text'),
    },
    {
      id: 'format.clip',
      label: 'Clip text',
      aliases: ['wrap', 'overflow'],
      scope: 'global',
      menu: 'format',
      submenu: 'Wrapping',
      group: 'align',
      checked: hasStyle((s) => s?.wrap === 'clip'),
      run: () => style({ wrap: 'clip' }, 'Clip text'),
    },
    {
      id: 'format.overflow',
      label: 'Overflow text',
      aliases: ['wrap', 'overflow'],
      scope: 'global',
      menu: 'format',
      submenu: 'Wrapping',
      group: 'align',
      checked: hasStyle((s) => !s?.wrap || s.wrap === 'overflow'),
      run: () => style({ wrap: undefined }, 'Overflow text'),
    },
    {
      id: 'format.clear',
      label: 'Clear formatting',
      aliases: ['remove formatting', 'reset style'],
      shortcut: 'Mod+\\',
      scope: 'global',
      menu: 'format',
      group: 'clear',
      context: ['grid'],
      run: () => clearSelection('formats'),
    },
    {
      id: 'format.conditional',
      label: 'Conditional formatting',
      aliases: ['conditional formatting', 'color scale', 'highlight rules', 'heatmap'],
      scope: 'global',
      menu: 'format',
      group: 'rules',
      requires: 'view',
      run: () => slots.openPanel(PANELS.conditional),
    },
    {
      id: 'sheet.resizeFit',
      label: 'Fit columns to data',
      aliases: ['autofit', 'auto width', 'resize column'],
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'axes',
      context: ['grid'],
      run: () => {
        const x = current(selection)
        const ops: Op[] = []
        for (let c = x.c0; c <= Math.min(x.c1, x.c0 + 200); c++)
          ops.push(...resizeAxisOps(file, tab.id, 'col', [c], autofitSize('col', c)))
        apply(ops, 'Fit columns to data')
      },
    },
    {
      id: 'sheet.hideRows',
      label: 'Hide rows',
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'axes',
      context: ['grid'],
      run: () => {
        const x = current(selection)
        if (x.r1 - x.r0 + 1 >= bounds.rows) return notify('At least one row must stay visible.')
        apply(
          hideAxisOps(
            file,
            tab.id,
            'row',
            Array.from({ length: x.r1 - x.r0 + 1 }, (_, i) => x.r0 + i),
            true,
          ),
          'Hide rows',
        )
      },
    },
    {
      id: 'sheet.hideCols',
      label: 'Hide columns',
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'axes',
      context: ['grid'],
      run: () => {
        const x = current(selection)
        if (x.c1 - x.c0 + 1 >= bounds.cols) return notify('At least one column must stay visible.')
        apply(
          hideAxisOps(
            file,
            tab.id,
            'col',
            Array.from({ length: x.c1 - x.c0 + 1 }, (_, i) => x.c0 + i),
            true,
          ),
          'Hide columns',
        )
      },
    },
    {
      id: 'sheet.unhide',
      label: 'Show hidden rows and columns in selection',
      aliases: ['unhide'],
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'axes',
      run: () => {
        const x = current(selection)
        apply(
          [
            ...hideAxisOps(
              file,
              tab.id,
              'row',
              Array.from({ length: Math.min(20000, x.r1 - x.r0 + 1) }, (_, i) => x.r0 + i),
              false,
            ),
            ...hideAxisOps(
              file,
              tab.id,
              'col',
              Array.from({ length: x.c1 - x.c0 + 1 }, (_, i) => x.c0 + i),
              false,
            ),
          ],
          'Show hidden',
        )
      },
    },
    {
      id: 'sheet.groupRows',
      label: 'Group rows',
      aliases: ['group', 'outline'],
      shortcut: 'Alt+Shift+ArrowRight',
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'outline',
      run: () => {
        const x = current(selection)
        apply(groupAxisOps(file, tab.id, 'row', x.r0, x.r1, 1), 'Group rows')
      },
    },
    {
      id: 'sheet.ungroupRows',
      label: 'Ungroup rows',
      aliases: ['ungroup', 'outline'],
      shortcut: 'Alt+Shift+ArrowLeft',
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'outline',
      run: () => {
        const x = current(selection)
        apply(groupAxisOps(file, tab.id, 'row', x.r0, x.r1, -1), 'Ungroup rows')
      },
    },
    {
      id: 'sheet.collapse',
      label: 'Collapse group',
      aliases: ['collapse', 'outline'],
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'outline',
      run: () =>
        apply(collapseGroupOps(file, tab.id, 'row', selection.active.r, true), 'Collapse group'),
    },
    {
      id: 'sheet.expand',
      label: 'Expand group',
      aliases: ['expand', 'outline'],
      scope: 'grid',
      menu: 'format',
      submenu: 'Rows and columns',
      group: 'outline',
      run: () => apply(collapseGroupOps(file, tab.id, 'row', selection.active.r, false), 'Expand group'),
    },
    // Data
    {
      id: 'sheet.sortAsc',
      label: 'Sort A → Z',
      aliases: ['sort', 'ascending', 'order'],
      icon: ArrowDownAZ,
      toolbar: 41,
      scope: 'global',
      menu: 'data',
      group: 'sort',
      context: ['grid'],
      run: () => sortQuick(false),
    },
    {
      id: 'sheet.sortDesc',
      label: 'Sort Z → A',
      aliases: ['sort', 'descending', 'order'],
      icon: ArrowUpZA,
      scope: 'global',
      menu: 'data',
      group: 'sort',
      context: ['grid'],
      run: () => sortQuick(true),
    },
    {
      id: 'sheet.sortRange',
      label: 'Sort range…',
      aliases: ['sort', 'multi-column sort', 'advanced sort'],
      scope: 'global',
      menu: 'data',
      group: 'sort',
      run: () => slots.openPanel(PANELS.sort),
    },
    {
      id: 'sheet.filter',
      label: activeFilter ? 'Remove filter' : 'Create a filter',
      aliases: ['filter', 'autofilter', 'slicer'],
      shortcut: 'Mod+Shift+L',
      icon: ListFilter,
      toolbar: 40,
      scope: 'global',
      menu: 'data',
      group: 'filter',
      requires: 'view',
      checked: () => !!activeFilter,
      run: toggleFilter,
    },
    {
      id: 'sheet.filterViews',
      label: 'Filter views…',
      aliases: ['filter view', 'personal filter', 'saved filter'],
      scope: 'global',
      menu: 'data',
      group: 'filter',
      requires: 'view',
      run: () => slots.openPanel(PANELS.filterViews),
    },
    {
      id: 'sheet.validation',
      label: 'Data validation',
      aliases: ['validation', 'dropdown', 'checkbox', 'allowed values'],
      scope: 'global',
      menu: 'data',
      group: 'rules',
      requires: 'view',
      run: () => slots.openPanel(PANELS.validation),
    },
    {
      id: 'sheet.dedupe',
      label: 'Remove duplicates',
      aliases: ['duplicates', 'unique rows', 'dedupe'],
      scope: 'global',
      menu: 'data',
      group: 'cleanup',
      run: removeDuplicates,
    },
    {
      id: 'sheet.names',
      label: 'Named ranges',
      aliases: ['named range', 'name box', 'define name'],
      scope: 'global',
      menu: 'data',
      group: 'names',
      requires: 'view',
      run: () => slots.openPanel(PANELS.names),
    },
    {
      id: 'sheet.protect',
      label: 'Protect sheets and ranges',
      aliases: ['protect', 'lock', 'permissions'],
      scope: 'global',
      menu: 'data',
      group: 'names',
      requires: 'view',
      run: () => slots.openPanel(PANELS.protected),
    },
    {
      id: 'sheet.audit',
      label: 'Trace precedents and dependents',
      aliases: [
        'formula auditing',
        'trace precedents',
        'trace dependents',
        'why error',
        'debug formula',
      ],
      scope: 'global',
      menu: 'data',
      group: 'audit',
      requires: 'view',
      context: ['grid'],
      run: () => slots.openPanel(PANELS.audit),
    },
    {
      id: 'sheet.importCsv',
      label: 'Import CSV…',
      aliases: ['csv', 'tsv', 'import', 'upload data'],
      scope: 'global',
      menu: 'file',
      group: 'new',
      run: () => slots.openPanel(PANELS.csv),
    },
    {
      id: 'sheet.exportCsv',
      label: 'Download this sheet as CSV',
      aliases: ['csv', 'export', 'download'],
      scope: 'global',
      menu: 'file',
      group: 'output',
      requires: 'view',
      run: () => downloadCsv(ctx),
    },
    {
      id: 'file.print',
      label: 'Print',
      aliases: ['pdf', 'print'],
      shortcut: 'Mod+P',
      scope: 'global',
      menu: 'file',
      group: 'output',
      requires: 'view',
      run: () => void printSheet(ctx),
    },
    {
      id: 'sheet.printSetup',
      label: 'Print setup…',
      aliases: ['page setup', 'print area', 'page break', 'repeat header'],
      scope: 'global',
      menu: 'file',
      group: 'output',
      requires: 'view',
      run: () => slots.openPanel(PANELS.print),
    },
  ]
  const commands: Command[] = specs.map((c) => ({
    ...c,
    enabled: c.enabled ?? ((c.requires ?? 'edit') === 'edit' ? editOnly : undefined),
    run: (arg?: string) => {
      void c.run(arg)
    },
  }))
  useCommands(commands)

  function cycleTab(d: number) {
    const visible = file.tabs.filter((t) => !t.hidden)
    const i = visible.findIndex((t) => t.id === tab.id)
    switchTab(visible[(i + d + visible.length) % visible.length].id)
  }
  function addTab() {
    const res = addTabOps(file, undefined, tab.id)
    if (apply(res.ops, 'Add sheet', { tab: res.tabId, after: single(0, 0) })) switchTab(res.tabId, true)
  }

  /* ───────────── Render ───────────── */
  const editHere = edit && edit.tab === tab.id ? { r: edit.r, c: edit.c } : null
  const cellEdit = edit && edit.tab === tab.id && edit.source === 'cell' ? edit : null
  const editorStyleExtra = (base: CSSProperties): CSSProperties => {
    if (!cellEdit) return base
    const longest = cellEdit.draft.split('\n').reduce((a, b) => (a.length > b.length ? a : b), '')
    const width = Math.min(640, Math.max(Number(base.minWidth) || 80, measureText(longest) * zoom + 24))
    const s = styleById(file, tab.cells[cellKey(tab.rows[cellEdit.r], tab.cols[cellEdit.c])]?.s)
    return {
      ...base,
      width,
      height: Math.max(
        Number(base.minHeight) || 24,
        (cellEdit.draft.split('\n').length * 18 + 6) * zoom,
      ),
      fontWeight: s?.bold ? 700 : undefined,
      fontStyle: s?.italic ? 'italic' : undefined,
      textAlign: s?.align ?? 'left',
    }
  }
  const editorLabel =
    tab.name +
    ' ' +
    formatCell(selection.active.r, selection.active.c) +
    ': ' +
    (activeDisplay || 'blank') +
    (readOnly ? ' (view only)' : '')

  const visibleTabs = file.tabs.filter((t) => !t.hidden)

  return (
    <SheetCtx.Provider value={ctx}>
      <div
        ref={rootRef}
        className="sheet-workbook"
        data-gridlines={tab.gridlines === false ? 'off' : undefined}
        onCopy={(e) => {
          // Copying while a chart (not the grid) has focus.
          if (chart && e.target !== editorRef.current) {
            e.preventDefault()
            writeCopy((m, d) => e.clipboardData.setData(m, d), false)
          }
        }}
      >
        <FormulaBar
          name={nameBox}
          raw={activeRaw}
          edit={edit}
          readOnly={readOnly}
          info={info}
          onJump={jumpTo}
          onFocusEdit={(caret) => {
            const e = latest.current.edit
            if (e) setEdit({ ...e, source: 'bar' })
            else startEdit({ mode: 'edit', source: 'bar', caret })
          }}
          onText={(value, caret, caretEnd) => {
            const e = latest.current.edit
            if (e) setEdit({ ...typed(e, value, caret, caretEnd), source: 'bar' })
          }}
          onCaret={(caret, caretEnd) => {
            const e = latest.current.edit
            if (e && (e.caret !== caret || e.caretEnd !== caretEnd))
              setEdit({
                ...e,
                caret,
                caretEnd,
                source: 'bar',
                pick: e.pick && caret === e.pick.end ? e.pick : undefined,
              })
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (latest.current.edit) {
              // Arrows move the caret in the formula bar.
              if (/^Arrow/.test(e.key) && !picking(latest.current.edit)) return
              onEditKey(e)
            }
          }}
          popup={popup}
        />
        <FilterChips />
        <div className="sheet-grid-area">
          <Grid
            key={tab.id}
            file={file}
            tab={tab}
            engine={engine}
            rows={rows}
            cols={cols}
            zoom={zoom}
            selection={selection}
            editCell={editHere}
            readOnly={readOnly}
            showFormulas={showFormulas}
            marks={marks}
            handle={handle}
            filter={filterInfo}
            initialScroll={views.current.get(tab.id)?.scroll ?? { x: 0, y: 0 }}
            onScroll={(s) => {
              const v = views.current.get(tab.id)
              views.current.set(tab.id, { selection: v?.selection ?? selection, scroll: s })
            }}
            revealRef={revealRef}
            label={tab.name + ' grid'}
            api={gridApi}
            floating={tab.charts.map((spec) => (
              <ChartObject key={spec.id} spec={spec} />
            ))}
            editor={(base) => (
              <CellEditor
                inputRef={editorRef}
                edit={cellEdit}
                active={!!edit}
                label={editorLabel}
                describedBy="sg-announce"
                style={editorStyleExtra(base)}
                handlers={handlers}
                listbox={
                  cellEdit && completion
                    ? {
                        id: 'sg-completions',
                        active: Math.min(completionIndex, completion.items.length - 1),
                      }
                    : undefined
                }
              />
            )}
          />
          {fillTip && (
            <div className="sg-fill-tip" role="status">
              {fillTip}
            </div>
          )}
        </div>
        <Tabs
          file={file}
          active={tab.id}
          readOnly={readOnly}
          actions={{
            select: (id) => switchTab(id),
            add: addTab,
            rename: (id, name) => {
              const res = renameTabOps(file, id, name)
              if (res.error) return res.error
              return applyEdit(res, 'Rename sheet') ? null : 'Could not rename this sheet.'
            },
            duplicate: (id) => {
              const res = duplicateTabOps(file, id)
              if (apply(res.ops, 'Duplicate sheet', { tab: res.tabId })) switchTab(res.tabId, true)
            },
            remove: (id) => {
              const t = file.tabs.find((x) => x.id === id)
              const res = deleteTabOps(file, id)
              if (res.error) return notify(res.error)
              const next = visibleTabs.find((x) => x.id !== id)
              if (applyEdit(res, 'Delete sheet', { tab: next?.id })) {
                if (next && id === tab.id) switchTab(next.id, true)
                notify('Deleted “' + (t?.name ?? 'sheet') + '”.', { label: 'Undo', run: undo })
              }
            },
            move: (id, to) => apply(moveTabOps(file, id, to), 'Move sheet'),
            color: (id, color) => applyEdit(tabPropsOps(file, id, { color }), 'Sheet color'),
            hide: (id, hidden) => {
              const next = visibleTabs.find((x) => x.id !== id)
              if (
                applyEdit(tabPropsOps(file, id, { hidden }), hidden ? 'Hide sheet' : 'Show sheet') &&
                hidden &&
                id === tab.id &&
                next
              )
                switchTab(next.id, true)
            },
          }}
        />
        <div id="sg-announce" className="sg-sr-only" aria-live="polite" aria-atomic="true">
          {announce}
        </div>
        {cellEdit && popup && <EditorPopup anchor={editorRef}>{popup}</EditorPopup>}
        {popover?.kind === 'filter' && (
          <div
            className="sg-popover"
            style={{ left: popover.x, top: popover.y }}
            key={popover.x + ',' + popover.y}
            ref={keepInViewport}
            role="dialog"
            aria-label="Filter column"
          >
            <FilterMenu
              col={popover.col}
              onClose={() => {
                setPopover(null)
                requestAnimationFrame(focusGrid)
              }}
            />
          </div>
        )}
        {popover?.kind === 'list' && (
          <div
            className="sg-popover"
            key={Object.values(popover.anchor).join(',')}
            ref={(el) => void (el && anchorPopup(el, popover.anchor, true))}
          >
            <ListDropdown
              r={popover.r}
              c={popover.c}
              onPick={(value) => {
                setPopover(null)
                const rule = validationAt(file, tab.id, popover.r, popover.c)
                const res = rule
                  ? checkValidation(file, engine, tab.id, rule, value, { r: popover.r, c: popover.c })
                  : { ok: true as const }
                if (!res.ok && res.strict) return notify(res.message)
                apply(
                  setValuesOps(file, tab.id, [{ r: popover.r, c: popover.c, raw: value }]),
                  'Choose ' + formatCell(popover.r, popover.c),
                )
                requestAnimationFrame(focusGrid)
              }}
              onClose={() => {
                setPopover(null)
                requestAnimationFrame(focusGrid)
              }}
            />
          </div>
        )}
        {popover?.kind === 'context' && (
          <div
            className="sg-context"
            style={{ left: popover.x, top: popover.y }}
            key={popover.x + ',' + popover.y}
            ref={keepInViewport}
          >
            <MenuPopup
              entries={menuEntries(registry.all(), (c) => !!c.context?.includes('grid'))}
              registry={registry}
              label="Cell actions"
              onRun={(c) => {
                setPopover(null)
                void registry.run(c.id)
              }}
              onClose={() => {
                setPopover(null)
                requestAnimationFrame(focusGrid)
              }}
            />
          </div>
        )}
      </div>
    </SheetCtx.Provider>
  )
}

/**
 * Ref for menus and popovers opened at a pointer or cell (fixed at client coordinates): moves them
 * back inside the window when they would open past its right or bottom edge, where the editor clips
 * them (it fills the window with overflow hidden). Measures the first child, since a menu is
 * positioned absolutely inside its zero-size anchor. Remount (key) to re-measure for a new position.
 */
export function keepInViewport(el: HTMLElement | null) {
  if (!el) return
  const r = (el.firstElementChild ?? el).getBoundingClientRect()
  const m = 8
  const shift = (start: number, end: number, limit: number) =>
    end > limit - m ? Math.max(m - start, limit - m - end) : 0
  const dx = shift(r.left, r.right, window.innerWidth),
    dy = shift(r.top, r.bottom, window.innerHeight)
  if (dx || dy) el.style.translate = `${dx}px ${dy}px`
}

/** A rectangle in client (viewport) coordinates. */
export type ClientBox = { left: number; top: number; right: number; bottom: number }

/**
 * Where a popup of `size` opens for the cell at `anchor`: directly below it and left-aligned with it,
 * or above it when it does not fit below and there is more room above. It stays inside the window
 * with an 8px margin; `maxHeight` is the room on the chosen side, so a taller popup scrolls instead of
 * covering the cell.
 */
export function placePopup(
  anchor: ClientBox,
  size: { width: number; height: number },
  view: { width: number; height: number } = { width: window.innerWidth, height: window.innerHeight },
  gap = 2,
) {
  const m = 8
  const below = view.height - m - (anchor.bottom + gap)
  const over = anchor.top - gap - m
  const above = size.height > below && over > below
  const maxHeight = Math.max(0, above ? over : below)
  const top = above
    ? anchor.top - gap - Math.min(size.height, maxHeight)
    : Math.max(m, anchor.bottom + gap)
  const left = Math.max(m, Math.min(anchor.left, view.width - m - size.width))
  return { left, top, maxHeight, above }
}

/**
 * Moves a fixed-position popup to `anchor` (see placePopup). The popup's first child is its visible
 * box: it gets the height limit, and with `matchWidth` the popup is at least as wide as the cell.
 */
export function anchorPopup(el: HTMLElement, anchor: ClientBox, matchWidth = false) {
  const box = (el.firstElementChild as HTMLElement | null) ?? el
  if (matchWidth) el.style.minWidth = Math.max(0, anchor.right - anchor.left) + 'px'
  box.style.maxHeight = ''
  const r = el.getBoundingClientRect()
  const p = placePopup(anchor, { width: r.width, height: r.height })
  el.style.left = p.left + 'px'
  el.style.top = p.top + 'px'
  if (p.maxHeight < r.height) box.style.maxHeight = p.maxHeight + 'px'
  el.dataset.placement = p.above ? 'above' : 'below'
}

/**
 * Suggestions and argument hints for the cell being edited. The grid panes clip their content
 * (overflow: hidden, contain: strict), so this renders at the workbook root with fixed positioning,
 * placed against the editor's client rectangle after every render, scroll and resize. Hidden while
 * the edited cell is scrolled out of the grid.
 */
function EditorPopup({
  anchor,
  children,
}: {
  anchor: React.RefObject<HTMLElement | null>
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    let frame = 0
    const place = () => {
      const el = ref.current,
        a = anchor.current
      if (!el || !a) return
      const r = a.getBoundingClientRect()
      const clip = a.closest('.sg-viewport')?.getBoundingClientRect()
      const away =
        !!clip &&
        clip.width > 0 &&
        (r.bottom <= clip.top || r.top >= clip.bottom || r.right <= clip.left || r.left >= clip.right)
      el.style.visibility = away ? 'hidden' : ''
      anchorPopup(el, r)
    }
    // The grid moves its panes in its own scroll handler, which runs after this capturing listener.
    const later = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(place)
    }
    place()
    window.addEventListener('scroll', later, true)
    window.addEventListener('resize', later)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', later, true)
      window.removeEventListener('resize', later)
    }
  })
  return (
    <div ref={ref} className="sg-editor-popup">
      {children}
    </div>
  )
}

/** Custom number format panel: pattern with a live preview on the active cell. */
function NumberFormatPanel() {
  const ctx = (useSheetSafe() as SheetContext | null)!
  const [pattern, setPattern] = useState('#,##0.00')
  if (!ctx) return null
  const { tab, selection, engine, file } = ctx
  const row = tab.rows[selection.active.r],
    col = tab.cols[selection.active.c]
  const value = row && col ? engine.value(tab.id, row, col) : null
  let preview = ''
  try {
    preview =
      typeof value === 'number' || typeof value === 'string'
        ? formatPattern(value, pattern).text
        : displayScalar(value)
  } catch {
    preview = 'Invalid pattern'
  }
  const examples = [
    '0',
    '0.00',
    '#,##0',
    '#,##0.00',
    '0%',
    '0.0%',
    '$#,##0.00',
    'yyyy-mm-dd',
    'mmm d, yyyy',
    'hh:mm',
    '0.00E+00',
    '#,##0;[Red](#,##0)',
  ]
  return (
    <div className="sp sg-format-panel">
      <h3 className="sp-h">Custom number format</h3>
      <label className="sg-field">
        Pattern
        <input
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          aria-describedby="sg-format-preview"
        />
      </label>
      <p id="sg-format-preview" className="sg-format-preview">
        Preview ({formatCell(selection.active.r, selection.active.c)}): <strong>{preview || '—'}</strong>
      </p>
      <div className="sg-format-examples" role="group" aria-label="Examples">
        {examples.map((p) => (
          <button key={p} type="button" className="sp-btn" onClick={() => setPattern(p)}>
            {p}
          </button>
        ))}
      </div>
      <p className="sp-muted">
        Supported: 0 # , . % E+ "text" @ ; sections, [Red] colors, yyyy mm dd hh mm ss AM/PM.
      </p>
      <button
        type="button"
        className="sp-btn sp-primary"
        disabled={ctx.readOnly}
        title={ctx.readOnly ? ctx.readOnlyReason : undefined}
        onClick={() =>
          ctx.apply(
            styleOps(file, tab.id, selection.ranges, { format: { type: 'custom', pattern } }),
            'Custom number format',
          )
        }
      >
        Apply to selection
      </button>
    </div>
  )
}

function useSheetSafe() {
  return useContext(SheetCtx)
}
