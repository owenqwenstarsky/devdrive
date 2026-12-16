// Version comparison for spreadsheets: tabs added/removed/renamed/moved, rows and columns inserted or
// deleted, and cell-level changes matched by stable IDs, labelled in A1 terms ("Budget!B4").
import type { Cell, SheetFile, SheetTab } from '../model/v2'
import type { DiffChange, DiffResult } from '../session/diff'
import { axisIndex, formatCell, quoteSheet, splitKey } from './addresses'

const MAX_CHANGES = 1000

const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many)

function cellChange(a: Cell | undefined, b: Cell | undefined): DiffChange['kind'] | null {
  const av = a?.v ?? '',
    bv = b?.v ?? ''
  if (av !== bv) return av === '' ? 'added' : bv === '' ? 'removed' : 'changed'
  if (
    (a?.s ?? '') !== (b?.s ?? '') ||
    (a?.note ?? '') !== (b?.note ?? '') ||
    (a?.link ?? '') !== (b?.link ?? '')
  )
    return 'changed'
  return null
}

function describeCell(c: Cell | undefined) {
  if (!c) return ''
  return c.v ?? (c.note ? 'Note: ' + c.note : c.s ? '(formatting)' : '')
}

export function diffSheets(a: SheetFile, b: SheetFile): DiffResult {
  const changes: DiffChange[] = []
  const counts = { added: 0, removed: 0, changed: 0, tabs: 0, axes: 0 }
  const tabParts: string[] = []
  const aTabs = new Map(a.tabs.map((t) => [t.id, t]))
  const bTabs = new Map(b.tabs.map((t) => [t.id, t]))
  for (const t of b.tabs)
    if (!aTabs.has(t.id)) {
      changes.push({ kind: 'added', label: `Tab “${t.name}”`, after: t.name, location: { tab: t.id } })
      tabParts.push(`tab “${t.name}” added`)
    }
  for (const t of a.tabs)
    if (!bTabs.has(t.id)) {
      changes.push({ kind: 'removed', label: `Tab “${t.name}”`, before: t.name })
      tabParts.push(`tab “${t.name}” removed`)
    }
  const commonA = a.tabs.filter((t) => bTabs.has(t.id)).map((t) => t.id)
  const commonB = b.tabs.filter((t) => aTabs.has(t.id)).map((t) => t.id)
  for (const t of b.tabs) {
    const old = aTabs.get(t.id)
    if (!old) continue
    if (old.name !== t.name) {
      changes.push({
        kind: 'changed',
        label: `Tab “${old.name}”`,
        before: old.name,
        after: t.name,
        location: { tab: t.id },
      })
      tabParts.push(`tab “${old.name}” renamed to “${t.name}”`)
    }
    if (commonA.indexOf(t.id) !== commonB.indexOf(t.id) && commonA.indexOf(t.id) >= 0) {
      changes.push({ kind: 'moved', label: `Tab “${t.name}”`, location: { tab: t.id } })
    }
  }
  if (commonA.join() !== commonB.join()) tabParts.push('tabs reordered')
  const cellChanges: (DiffChange & { order: [number, number, number] })[] = []
  b.tabs.forEach((bt, ti) => {
    const at = aTabs.get(bt.id)
    if (!at) return
    diffAxes(at, bt, 'row', changes, tabParts)
    diffAxes(at, bt, 'col', changes, tabParts)
    if (at.cells === bt.cells) return
    const bi = axisIndex(bt),
      ai = axisIndex(at)
    const keys = new Set([...Object.keys(at.cells), ...Object.keys(bt.cells)])
    for (const key of keys) {
      const ca = at.cells[key],
        cb = bt.cells[key]
      if (ca === cb) continue
      const kind = cellChange(ca, cb)
      if (!kind) continue
      counts[kind as 'added' | 'removed' | 'changed']++
      const [rowId, colId] = splitKey(key)
      let r = bi.row.get(rowId),
        c = bi.col.get(colId),
        name = bt.name
      if (r === undefined || c === undefined) {
        r = ai.row.get(rowId)
        c = ai.col.get(colId)
        name = at.name
      }
      if (r === undefined || c === undefined) continue
      cellChanges.push({
        kind,
        label: quoteSheet(name) + '!' + formatCell(r, c),
        before: describeCell(ca),
        after: describeCell(cb),
        location:
          bi.row.has(rowId) && bi.col.has(colId)
            ? { tab: bt.id, selection: { r0: r, c0: c, r1: r, c1: c } }
            : { tab: bt.id },
        order: [ti, r, c],
      })
    }
  })
  cellChanges.sort(
    (x, y) => x.order[0] - y.order[0] || x.order[1] - y.order[1] || x.order[2] - y.order[2],
  )
  for (const { order: _o, ...ch } of cellChanges) changes.push(ch)
  const parts: string[] = []
  if (counts.changed) parts.push(plural(counts.changed, 'cell') + ' changed')
  if (counts.added) parts.push(plural(counts.added, 'cell') + ' filled')
  if (counts.removed) parts.push(plural(counts.removed, 'cell') + ' cleared')
  parts.push(...tabParts)
  const summary = parts.length ? parts[0][0].toUpperCase() + parts.join(', ').slice(1) : 'No changes'
  const truncated = changes.length > MAX_CHANGES
  return {
    summary: truncated ? summary + ` (first ${MAX_CHANGES} changes listed)` : summary,
    changes: changes.slice(0, MAX_CHANGES),
  }
}

function diffAxes(
  a: SheetTab,
  b: SheetTab,
  axis: 'row' | 'col',
  changes: DiffChange[],
  parts: string[],
) {
  const listA = axis === 'row' ? a.rows : a.cols
  const listB = axis === 'row' ? b.rows : b.cols
  if (listA === listB || (listA.length === listB.length && listA.every((x, i) => x === listB[i]))) return
  const inA = new Set(listA),
    inB = new Set(listB)
  const added = listB.filter((id) => !inA.has(id)).length
  const removed = listA.filter((id) => !inB.has(id)).length
  const word = axis === 'row' ? 'row' : 'column'
  if (added) {
    changes.push({
      kind: 'added',
      label: `${b.name} · ${plural(added, word)} inserted`,
      location: { tab: b.id },
    })
    parts.push(`${plural(added, word)} inserted in “${b.name}”`)
  }
  if (removed) {
    changes.push({
      kind: 'removed',
      label: `${b.name} · ${plural(removed, word)} deleted`,
      location: { tab: b.id },
    })
    parts.push(`${plural(removed, word)} deleted in “${b.name}”`)
  }
  if (!added && !removed) {
    changes.push({ kind: 'moved', label: `${b.name} · ${word}s reordered`, location: { tab: b.id } })
    parts.push(`${word}s reordered in “${b.name}”`)
  }
}
