// Content-level authorization for people who may change a file only partly: commenters who propose
// Docs suggestions, and non-owners editing sheets with protected ranges. Pure, so it is tested in memory.
import { openBody } from '../../editors/src/schema'
import type { RichNode } from '../../editors/src/model/richtext'
import type { DocFile, SheetFile } from '../../editors/src/model/v2'
import type { Capabilities } from '../../contracts/src/client'
import { listSuggestions, rejectAllSuggestions } from '../../editors/src/docs/suggestionsCore'
import { protectedViolations } from '../../editors/src/sheets/protection'
import { forbidden, invalid, protectedRange } from './errors'

/** Structural equality ignoring key order and undefined properties (JSON semantics). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const y = b as unknown[]
    return a.length === y.length && a.every((v, i) => same(v, y[i]))
  }
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>
  const keys = new Set([...Object.keys(x), ...Object.keys(y)])
  for (const k of keys) if (!same(x[k], y[k])) return false
  return true
}

/**
 * Canonical form for comparison: adjacent text nodes with equal marks merged (ProseMirror treats them
 * as the same text), empty mark lists dropped, and block IDs dropped when `ids` is false because a
 * legacy (v1) or blank base has no stored IDs, so clients derive their own.
 */
export function canonical(node: RichNode, ids = true): RichNode {
  const { attrs, content, marks, ...rest } = node
  const out: RichNode = { ...rest }
  if (attrs) {
    const { id: _id, ...other } = attrs
    const kept = ids ? attrs : other
    if (Object.keys(kept).length) out.attrs = kept
  }
  if (marks?.length) out.marks = marks
  if (content) {
    const list: RichNode[] = []
    for (const c of content.map((c) => canonical(c, ids))) {
      const prev = list[list.length - 1]
      if (prev?.type === 'text' && c.type === 'text' && same(prev.marks, c.marks))
        list[list.length - 1] = { ...prev, text: (prev.text ?? '') + (c.text ?? '') }
      else if (!(c.type === 'text' && !c.text)) list.push(c)
    }
    out.content = list
  }
  return out
}

const pairs = (doc: DocFile) =>
  new Set(doc.tabs.flatMap((t) => listSuggestions(t.doc).map((s) => s.id + '\u0000' + s.author)))

/**
 * Why `next` is more than `user`'s own suggestions on top of `base`, or null when it is only that.
 * `stableIds` is false when the base had no stored IDs (v1 or blank), so IDs are not compared.
 */
export function suggestionViolation(
  base: DocFile,
  next: DocFile,
  user: string,
  stableIds: boolean,
): string | null {
  const { tabs: bt, ...baseRest } = base
  const { tabs: nt, ...nextRest } = next
  if (!same(baseRest, nextRest)) return 'Page setup and styles can only be changed by editors'
  if (bt.length !== nt.length) return 'Tabs can only be added or removed by editors'
  for (let i = 0; i < bt.length; i++) {
    const { doc: bd, ...bMeta } = bt[i]
    const { doc: nd, ...nMeta } = nt[i]
    if (!same(stableIds ? bMeta : { ...bMeta, id: 0 }, stableIds ? nMeta : { ...nMeta, id: 0 }))
      return 'Tabs can only be renamed or reordered by editors'
    if (
      !same(
        canonical(rejectAllSuggestions(bd), stableIds),
        canonical(rejectAllSuggestions(nd), stableIds),
      )
    )
      return 'Commenters can only suggest changes'
  }
  const before = pairs(base),
    after = pairs(next)
  for (const key of after)
    if (!before.has(key) && key.split('\u0000')[1] !== user) return 'Suggestions must be your own'
  // A commenter may withdraw their own suggestions but not dismiss anyone else's.
  for (const key of before)
    if (!after.has(key) && key.split('\u0000')[1] !== user)
      return "Only editors can accept or reject other people's suggestions"
  return null
}

export type ChangeContext = {
  kind: string
  item: string
  user: string
  caps: Capabilities
  /** Body of the revision the change was made from (undefined or null for an empty file). */
  baseBody: string | null | undefined
  /** Revision number of baseBody, for deterministic in-memory migration of legacy bodies. */
  baseNumber: number
  nextBody: string
}

/**
 * Authorize a whole-body write that has already passed format checks. Editors may change anything
 * except protected sheet ranges; commenters may only add their own Docs suggestions. Throws a Fault.
 */
export function authorizeChange(c: ChangeContext) {
  const needsSuggest = !c.caps.edit
  const needsProtection = c.kind === 'sheet' && !c.caps.owner && c.caps.edit
  if (needsSuggest && !(c.caps.suggest && c.kind === 'doc'))
    throw forbidden('You can view this file but not edit it')
  if (!needsSuggest && !needsProtection) return
  const ctx = { file: c.item, revision: c.baseNumber }
  const base = openBody(c.baseBody, c.kind, ctx)
  if (base.status !== 'ready')
    throw invalid(['The current version cannot be read'], 'Cannot compare changes')
  // v1 and blank sheets have no protected ranges, so only a v2 base can restrict anything.
  if (!needsSuggest && base.source !== 2) return
  const next = openBody(c.nextBody, c.kind, ctx)
  if (next.status !== 'ready')
    throw invalid(next.status === 'invalid' ? next.issues : ['Unsupported format'])
  if (needsSuggest) {
    const why = suggestionViolation(
      base.file as DocFile,
      next.file as DocFile,
      c.user,
      base.source === 2,
    )
    if (why) throw forbidden(why)
    return
  }
  const violations = protectedViolations(base.file as SheetFile, next.file as SheetFile, c.user, false)
  if (violations.length) throw protectedRange(violations)
}
