// Fill handle series and relative copy.
import type { Op } from '../model/ops'
import type { Cell, SheetFile } from '../model/v2'
import { cellKey, findTab, type Rect } from './addresses'
import { shiftFormula } from './calc/references'
import {
  dateSerial,
  formatGeneral,
  isFormula,
  MONTHS,
  parseLiteral,
  roundSig,
  serialParts,
  WEEKDAYS,
} from './calc/values'
import { cellPath } from './operations'

type Casing = 'upper' | 'lower' | 'title'
const casing = (s: string): Casing =>
  s === s.toUpperCase() ? 'upper' : s === s.toLowerCase() ? 'lower' : 'title'
const applyCase = (s: string, c: Casing) =>
  c === 'upper' ? s.toUpperCase() : c === 'lower' ? s.toLowerCase() : s

/** Linear least-squares continuation of y at x = 0..n-1 for the next `count` points. */
function trend(ys: number[], count: number): number[] {
  const n = ys.length
  if (n === 1) return Array.from({ length: count }, () => ys[0])
  const mx = (n - 1) / 2
  const my = ys.reduce((a, b) => a + b, 0) / n
  let sxy = 0,
    sxx = 0
  ys.forEach((y, x) => {
    sxy += (x - mx) * (y - my)
    sxx += (x - mx) * (x - mx)
  })
  const b = sxx ? sxy / sxx : 0
  const a = my - b * mx
  return Array.from({ length: count }, (_, k) => roundSig(a + b * (n + k), 12))
}

function nameSeries(raws: string[], names: string[], count: number): string[] | null {
  const full = names.map((n) => n.toLowerCase())
  const short = names.map((n) => n.slice(0, 3).toLowerCase())
  const idx: number[] = []
  let form: 'full' | 'short' | null = null
  for (const raw of raws) {
    const t = raw.trim().toLowerCase()
    let i = full.indexOf(t),
      f: 'full' | 'short' = 'full'
    if (i < 0) {
      i = short.indexOf(t)
      f = 'short'
    }
    if (i < 0 || (form && form !== f)) return null
    form = f
    idx.push(i)
  }
  const m = names.length
  const step = idx.length >= 2 ? (((idx[idx.length - 1] - idx[idx.length - 2]) % m) + m) % m || m : 1
  const c = casing(raws[raws.length - 1].trim())
  const out: string[] = []
  let cur = idx[idx.length - 1]
  for (let k = 0; k < count; k++) {
    cur = (cur + step) % m
    const name = form === 'short' ? names[cur].slice(0, 3) : names[cur]
    out.push(applyCase(name, c))
  }
  return out
}

function dateStyle(raw: string) {
  const s = raw.trim()
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) return 'iso'
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) return 'us'
  if (/^\d{1,2}\/\d{1,2}\/\d{2}$/.test(s)) return 'us2'
  return null
}
function formatDate(serial: number, style: string) {
  const p = serialParts(serial)
  if (style === 'iso') return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
  if (style === 'us2') return `${p.m}/${p.d}/${String(p.y % 100).padStart(2, '0')}`
  return `${p.m}/${p.d}/${p.y}`
}

function dateSeries(raws: string[], count: number): string[] | null {
  const style = dateStyle(raws[raws.length - 1])
  if (!style) return null
  const serials: number[] = []
  for (const raw of raws) {
    const lit = parseLiteral(raw)
    if (lit.kind !== 'date' || typeof lit.value !== 'number' || !dateStyle(raw)) return null
    serials.push(lit.value)
  }
  const parts = serials.map(serialParts)
  if (serials.length >= 2) {
    const sameDay = parts.every((p) => p.d === parts[0].d)
    const months = parts.map((p) => p.y * 12 + p.m - 1)
    const diffs = months.slice(1).map((m, i) => m - months[i])
    if (sameDay && diffs.every((d) => d === diffs[0]) && diffs[0] !== 0) {
      const last = parts[parts.length - 1]
      return Array.from({ length: count }, (_, k) => {
        const total = last.y * 12 + last.m - 1 + diffs[0] * (k + 1)
        return formatDate(dateSerial(Math.floor(total / 12), (total % 12) + 1, last.d), style)
      })
    }
  }
  const values =
    serials.length === 1
      ? Array.from({ length: count }, (_, k) => serials[0] + k + 1)
      : trend(serials, count)
  return values.map((v) => formatDate(Math.round(v), style))
}

function numberSeries(raws: string[], count: number): string[] | null {
  const kinds = raws.map((r) => parseLiteral(r))
  if (!kinds.every((k) => typeof k.value === 'number' && (k.kind === 'number' || k.kind === 'percent')))
    return null
  const percent = kinds.every((k) => k.kind === 'percent')
  if (!percent && kinds.some((k) => k.kind === 'percent')) return null
  const ys = kinds.map((k) => k.value as number)
  if (ys.length === 1) return Array.from({ length: count }, () => raws[0])
  const decimals = Math.max(...raws.map((r) => /\.(\d+)/.exec(r.replace(/%$/, ''))?.[1].length ?? 0))
  return trend(ys, count).map((v) => {
    const shown = percent ? v * 100 : v
    const s = decimals === 0 ? formatGeneral(roundSig(shown, 12)) : shown.toFixed(decimals)
    return percent ? s + '%' : s
  })
}

function textNumberSeries(raws: string[], count: number): string[] | null {
  const re = /^(.*?)(\d+)(\D*)$/
  const parts = raws.map((r) => re.exec(r))
  if (parts.some((p) => !p)) return null
  const [, prefix, , suffix] = parts[0]!
  if (!parts.every((p) => p![1] === prefix && p![3] === suffix)) return null
  if (!prefix && !suffix) return null
  const nums = parts.map((p) => Number(p![2]))
  const width = parts[parts.length - 1]![2].length
  const pad = parts[parts.length - 1]![2].startsWith('0')
  const values =
    nums.length === 1 ? Array.from({ length: count }, (_, k) => nums[0] + k + 1) : trend(nums, count)
  return values.map((v) => {
    const n = Math.round(v)
    const digits = String(Math.abs(n))
    return prefix + (n < 0 ? '-' : '') + (pad ? digits.padStart(width, '0') : digits) + suffix
  })
}

/** Continue a sequence of raw inputs: numbers (linear trend), dates (day/month step), weekday and month
 *  names, text+number ("Item 1"), else repeat. Formulas are not handled here. */
export function seriesValues(raws: string[], count: number): string[] {
  if (count <= 0) return []
  if (!raws.length) return Array.from({ length: count }, () => '')
  const repeat = () =>
    Array.from({ length: count }, (_, k) => raws[(k + raws.length) % raws.length] ?? '')
  if (raws.some((r) => r.trim() === '' || r.startsWith("'"))) return repeat()
  return (
    numberSeries(raws, count) ??
    dateSeries(raws, count) ??
    nameSeries(raws, WEEKDAYS, count) ??
    nameSeries(raws, MONTHS, count) ??
    textNumberSeries(raws, count) ??
    repeat()
  )
}

type Planned = { r: number; c: number; raw: string; s?: string }

function plan(file: SheetFile, tabId: string, source: Rect, target: Rect): Planned[] {
  const tab = findTab(file, tabId)
  if (!tab) return []
  const out: Planned[] = []
  const cellAt = (r: number, c: number): Cell | undefined => {
    const row = tab.rows[r],
      col = tab.cols[c]
    return row === undefined || col === undefined ? undefined : tab.cells[cellKey(row, col)]
  }
  const limits = { rows: tab.rows.length, cols: tab.cols.length }
  const vertical =
    target.c0 === source.c0 &&
    target.c1 === source.c1 &&
    (target.r0 < source.r0 || target.r1 > source.r1)
  const horizontal =
    target.r0 === source.r0 &&
    target.r1 === source.r1 &&
    (target.c0 < source.c0 || target.c1 > source.c1)
  if (!vertical && !horizontal) return out
  const lines = vertical ? [source.c0, source.c1] : [source.r0, source.r1]
  for (let line = lines[0]; line <= lines[1]; line++) {
    // Source cells along the line, ordered in the fill direction (outward).
    const backward = vertical ? target.r0 < source.r0 : target.c0 < source.c0
    const srcPos: { r: number; c: number }[] = []
    const n = vertical ? source.r1 - source.r0 + 1 : source.c1 - source.c0 + 1
    for (let k = 0; k < n; k++) {
      const i = backward ? n - 1 - k : k
      srcPos.push(vertical ? { r: source.r0 + i, c: line } : { r: line, c: source.c0 + i })
    }
    const dstPos: { r: number; c: number }[] = []
    if (vertical) {
      if (backward) for (let r = source.r0 - 1; r >= target.r0; r--) dstPos.push({ r, c: line })
      else for (let r = source.r1 + 1; r <= target.r1; r++) dstPos.push({ r, c: line })
    } else if (backward) for (let c = source.c0 - 1; c >= target.c0; c--) dstPos.push({ r: line, c })
    else for (let c = source.c1 + 1; c <= target.c1; c++) dstPos.push({ r: line, c })
    const cells = srcPos.map((p) => cellAt(p.r, p.c))
    const raws = cells.map((c) => c?.v ?? '')
    const anyFormula = raws.some((r) => isFormula(r))
    const series = anyFormula ? null : seriesValues(raws, dstPos.length)
    dstPos.forEach((p, k) => {
      const from = srcPos[k % srcPos.length]
      const cell = cells[k % cells.length]
      let raw = series ? series[k] : raws[k % raws.length]
      if (!series && isFormula(raw)) raw = shiftFormula(raw, p.r - from.r, p.c - from.c, limits)
      out.push({ r: p.r, c: p.c, raw, s: cell?.s })
    })
  }
  return out
}

/** Fill from `source` into `target` (which contains source and extends it in one direction).
 *  Formulas shift relative references; styles copy with the pattern. */
export function fillOps(file: SheetFile, tabId: string, source: Rect, target: Rect): Op[] {
  const tab = findTab(file, tabId)
  if (!tab) return []
  const ops: Op[] = []
  for (const p of plan(file, tabId, source, target)) {
    const key = cellKey(tab.rows[p.r], tab.cols[p.c])
    const cur = tab.cells[key]
    const next: Cell = { ...cur }
    if (p.raw === '') delete next.v
    else next.v = p.raw
    if (p.s === undefined) delete next.s
    else next.s = p.s
    const value = Object.values(next).some((v) => v !== undefined) ? next : undefined
    if (cur?.v === value?.v && cur?.s === value?.s && !!cur === !!value) continue
    ops.push({ t: 'set', p: cellPath(tabId, key), v: value })
  }
  return ops
}

/** Raw values the fill would write, by position, for the live preview (first and last shown in UI). */
export function fillPreview(
  file: SheetFile,
  tabId: string,
  source: Rect,
  target: Rect,
): { r: number; c: number; raw: string }[] {
  return plan(file, tabId, source, target).map(({ r, c, raw }) => ({ r, c, raw }))
}
