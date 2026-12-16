// The single cell draft shared by the in-cell editor and the formula bar, and formula reference picking.
import type { SheetFile } from '../model/v2'
import { formatCell, formatRect, quoteSheet, rect, type Pos, type Rect } from './addresses'
import { callAtCaret, canPickReference, formulaRefs, refAtCaret, wordAtCaret } from './calc/references'
import { completeFunctions, getFunction, type FunctionSpec } from './calc/functions'
import { isFormula } from './calc/values'

export type EditState = {
  /** Cell being edited (the grid may show another tab while picking references). */
  tab: string
  r: number
  c: number
  draft: string
  /** Caret (selection start/end) in the draft. */
  caret: number
  caretEnd: number
  /** 'enter': started by typing, arrows commit and move. 'edit': F2/double-click, arrows move the caret. */
  mode: 'enter' | 'edit'
  /** Which control has focus. Both show the same draft and caret. */
  source: 'cell' | 'bar'
  /** Raw input before editing (Escape restores it). */
  original: string
  /** Reference inserted by the current pick gesture; dragging or arrowing replaces it. */
  pick?: { start: number; end: number; anchor: Pos; cursor: Pos; tab: string }
}

export function beginEdit(
  tab: string,
  r: number,
  c: number,
  original: string,
  opts: { initial?: string; mode: 'enter' | 'edit'; source?: 'cell' | 'bar' },
): EditState {
  const draft = opts.initial ?? original
  return {
    tab,
    r,
    c,
    draft,
    caret: draft.length,
    caretEnd: draft.length,
    mode: opts.mode,
    source: opts.source ?? 'cell',
    original,
  }
}

/** Text typed into either control. Typing ends the current pick gesture. */
export function typed(e: EditState, draft: string, caret: number, caretEnd = caret): EditState {
  return { ...e, draft, caret, caretEnd, pick: undefined }
}

/** True when clicking or arrowing in the grid should insert a reference instead of committing. */
export function picking(e: EditState | null): boolean {
  if (!e || (!isFormula(e.draft) && e.draft !== '=')) return false
  if (e.pick && e.caret === e.pick.end) return true
  return e.caret === e.caretEnd && canPickReference(e.draft, e.caret)
}

/** Reference text for a picked rectangle, sheet-qualified when picked on another tab. */
export function referenceText(file: SheetFile, editTab: string, pickTab: string, x: Rect) {
  const label = x.r0 === x.r1 && x.c0 === x.c1 ? formatCell(x.r0, x.c0) : formatRect(x)
  if (pickTab === editTab) return label
  const name = file.tabs.find((t) => t.id === pickTab)?.name ?? ''
  return quoteSheet(name) + '!' + label
}

/** Insert or replace (while dragging) the picked reference at the caret. */
export function pickReference(
  file: SheetFile,
  e: EditState,
  pickTab: string,
  anchor: Pos,
  cursor: Pos,
): EditState {
  const text = referenceText(file, e.tab, pickTab, rect(anchor.r, anchor.c, cursor.r, cursor.c))
  let start = e.caret,
    end = e.caretEnd
  if (e.pick && e.caret === e.pick.end) {
    start = e.pick.start
    end = e.pick.end
  } else {
    // Clicking right after an existing reference replaces it (Sheets behavior when re-picking).
    const at = refAtCaret(e.draft, e.caret)
    if (at && at.end === e.caret && !e.pick && e.caret === e.caretEnd) {
      start = at.start
      end = at.end
    }
  }
  const draft = e.draft.slice(0, start) + text + e.draft.slice(end)
  const caret = start + text.length
  return {
    ...e,
    draft,
    caret,
    caretEnd: caret,
    pick: { start, end: caret, anchor, cursor, tab: pickTab },
  }
}

export const REF_COLORS = [
  '#4f8cff',
  '#e5484d',
  '#a855f7',
  '#30a46c',
  '#f5a524',
  '#0ea5e9',
  '#ec4899',
  '#84cc16',
]

/** Colored reference highlights for the draft, limited to references on `tabId`. */
export function referenceHighlights(
  file: SheetFile,
  e: EditState | null,
  tabId: string,
  bounds: { rows: number; cols: number },
): { rect: Rect; color: string }[] {
  if (!e || !isFormula(e.draft)) return []
  let refs
  try {
    refs = formulaRefs(e.draft, bounds)
  } catch {
    return []
  }
  const out: { rect: Rect; color: string }[] = []
  refs.forEach((ref, i) => {
    let target = e.tab
    if (ref.sheet !== undefined) {
      const t = file.tabs.find((x) => x.name.toLowerCase() === ref.sheet!.toLowerCase())
      if (!t) return
      target = t.id
    }
    let x = ref.rect
    if (ref.name) {
      const n = file.names.find((m) => m.name.toLowerCase() === ref.name!.toLowerCase())
      if (!n) return
      target = n.tab
      const tab = file.tabs.find((t) => t.id === n.tab)
      if (!tab) return
      const r0 = tab.rows.indexOf(n.range.r0),
        r1 = tab.rows.indexOf(n.range.r1),
        c0 = tab.cols.indexOf(n.range.c0),
        c1 = tab.cols.indexOf(n.range.c1)
      if (r0 < 0 || r1 < 0 || c0 < 0 || c1 < 0) return
      x = rect(r0, c0, r1, c1)
    }
    if (target === tabId) out.push({ rect: x, color: REF_COLORS[i % REF_COLORS.length] })
  })
  return out
}

export type Completion = { label: string; insert: string; detail: string; kind: 'function' | 'name' }

/** Function and named-range suggestions for the identifier being typed in a formula. */
export function completionsFor(
  file: SheetFile,
  e: EditState | null,
): { items: Completion[]; start: number; end: number } | null {
  if (!e || !isFormula(e.draft) || e.caret !== e.caretEnd) return null
  let word
  try {
    word = wordAtCaret(e.draft, e.caret)
  } catch {
    return null
  }
  if (!word || !word.text || word.end !== e.caret || /^\d/.test(word.text)) return null
  // Don't suggest right after an exact cell reference such as "A1".
  if (/^\$?[A-Za-z]{1,3}\$?\d+$/.test(word.text)) return null
  const lower = word.text.toLowerCase()
  const items: Completion[] = completeFunctions(word.text, 8).map((f) => ({
    label: f.name,
    insert: f.name + '(',
    detail: f.syntax,
    kind: 'function',
  }))
  for (const n of file.names)
    if (n.name.toLowerCase().startsWith(lower) && items.length < 10)
      items.push({ label: n.name, insert: n.name, detail: 'Named range', kind: 'name' })
  if (
    !items.length ||
    (items.length === 1 && items[0].label.toLowerCase() === lower && items[0].kind === 'name')
  )
    return null
  return { items, start: word.start, end: word.end }
}

/** Accept a completion: replace the typed identifier. */
export function applyCompletion(
  e: EditState,
  c: Completion,
  span: { start: number; end: number },
): EditState {
  const after = e.draft.slice(span.end)
  const insert = c.kind === 'function' && after.startsWith('(') ? c.insert.slice(0, -1) : c.insert
  const draft = e.draft.slice(0, span.start) + insert + after
  const caret = span.start + insert.length + (insert !== c.insert ? 1 : 0)
  return { ...e, draft, caret, caretEnd: caret, pick: undefined }
}

/** Argument hint for the innermost function call around the caret. */
export function argumentHint(e: EditState | null): { spec: FunctionSpec; argIndex: number } | null {
  if (!e || !isFormula(e.draft)) return null
  let call
  try {
    call = callAtCaret(e.draft, e.caret)
  } catch {
    return null
  }
  if (!call) return null
  const spec = getFunction(call.name)
  return spec ? { spec, argIndex: call.argIndex } : null
}
