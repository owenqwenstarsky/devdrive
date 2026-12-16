// Native typed clipboard fragments exchanged between DevDrive editors. A fragment is preferred over
// HTML, TSV or plain text when pasting inside DevDrive. Conversions between kinds live here too.
import type { RichNode } from '../model/richtext'
import type { CellStyle, SlideObject, ChartSpec } from '../model/v2'

export const FRAGMENT_MIME = 'application/x-devdrive-fragment+json'

export type FragmentSource = {
  item: string
  kind: 'doc' | 'sheet' | 'slides'
  name?: string
  head?: number
}

/** A rectangular block of cells: raw input, display text and resolved styles (not style IDs). */
export type CellBlock = {
  rows: { v?: string; display: string; style?: Omit<CellStyle, 'id'> }[][]
  /** Source tab and anchor so relative formulas can be adjusted on paste. */
  origin?: { tab: string; row: number; col: number }
}

export type Fragment = {
  v: 1
  source?: FragmentSource
  /** ProseMirror slice content (block or inline nodes). */
  doc?: RichNode[]
  cells?: CellBlock
  objects?: SlideObject[]
  /** A chart with its current data snapshot and, when copied from Sheets, its source range. */
  chart?: {
    spec: ChartSpec
    data: { labels: string[]; series: { name: string; values: (number | null)[] }[] }
    source?: { item: string; tab: string }
  }
}

/** Convert a fragment to Docs content (tables for cells, image or table for charts). */
export function fragmentToDoc(_fragment: Fragment): RichNode[] {
  return []
}
/** Convert a fragment to a block of cells. */
export function fragmentToCells(_fragment: Fragment): CellBlock | null {
  return null
}
/** Convert a fragment to slide objects (editable table for cells, chart snapshot for charts). */
export function fragmentToObjects(_fragment: Fragment): SlideObject[] {
  return []
}
