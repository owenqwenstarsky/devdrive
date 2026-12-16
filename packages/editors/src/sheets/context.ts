// What Workbook provides to its panels, popovers and floating objects (charts) via React context.
import { createContext, useContext } from 'react'
import type { Op } from '../model/ops'
import type { Filter, SheetFile, SheetTab } from '../model/v2'
import type { Rect } from './addresses'
import type { SheetEngine } from './calc/graph'
import type { Selection } from './selection'

export type SheetContext = {
  file: SheetFile
  tab: SheetTab
  engine: SheetEngine
  selection: Selection
  /** Current user ID (owner of personal filter views). */
  user: string
  owner: boolean
  readOnly: boolean
  readOnlyReason?: string
  canComment: boolean
  /**
   * Apply ops as one undoable step labelled `label`. Returns false (and explains via notify) when the
   * edit is blocked: read-only, protected range, or nothing to do.
   */
  apply: (ops: Op[], label: string) => boolean
  /** Select a rectangle (optionally on another tab) and scroll it into view. */
  select: (rect: Rect, tabId?: string) => void
  notify: (message: string, action?: { label: string; run: () => void }) => void
  openPanel: (id: string | null) => void
  /** The filter currently applied for this person: a personal view, a local (unsaved) filter, or the shared one. */
  activeFilter: Filter | undefined
  /** ID of the applied personal filter view, or null for the shared filter. */
  filterView: string | null
  setFilterView: (id: string | null) => void
  /** Viewers (and anyone exploring) can filter locally without saving to the file. */
  localFilter: Filter | undefined
  setLocalFilter: (f: Filter | undefined) => void
  /** Chart selected on the grid (chart editor panel target). */
  chart: string | null
  setChart: (id: string | null) => void
  /** Pivot being edited in the pivot panel. */
  pivot: string | null
  setPivot: (id: string | null) => void
  /** Row offsets for a pivot drilldown listing (set by double-clicking a pivot value). */
  drilldown: { pivot: string; r: number; c: number } | null
  setDrilldown: (d: { pivot: string; r: number; c: number } | null) => void
  /** Pixel geometry for floating objects positioned on the grid. */
  geometry: {
    rowTop: (r: number) => number
    colLeft: (c: number) => number
    rowHeight: (r: number) => number
    colWidth: (c: number) => number
    zoom: number
  }
}

export const SheetCtx = createContext<SheetContext | null>(null)
export function useSheet() {
  const s = useContext(SheetCtx)
  if (!s) throw new Error('Sheet context missing')
  return s
}

/** Panel IDs registered by Workbook (usePanel) and opened with openPanel. */
export const PANELS = {
  chart: 'sheet-chart',
  pivot: 'sheet-pivot',
  conditional: 'sheet-conditional',
  validation: 'sheet-validation',
  names: 'sheet-names',
  protected: 'sheet-protected',
  sort: 'sheet-sort',
  filterViews: 'sheet-filter-views',
  print: 'sheet-print',
  csv: 'sheet-csv',
  audit: 'sheet-audit',
} as const
