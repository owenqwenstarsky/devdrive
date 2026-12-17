// Recovery candidates: unsaved work found when a file opens, from this device's journal and from
// server drafts, compared against the current head. Replaces the old confirm() prompt, which let a
// local draft silently win over a different server draft.
import type { DraftInfo } from '../../../contracts/src/client'
import { extractText } from '../model/extractText'
import { inspect } from '../model/validate'
import type { JournalEntry, JournalKey } from './journal'

export type CandidateSource = 'device' | 'server' | 'both'

export type RecoveryCandidate = {
  id: string
  source: CandidateSource
  session: string
  device: string
  /** Revision the work is based on. */
  base: number
  format: number | null
  /** Clock time of the last change (ms). */
  updated: number
  body: string
  /** Short plain-text preview. */
  preview: string
  /** Based on an older version than the current head. */
  behind: boolean
  /** The body opens in this client. */
  valid: boolean
  issues: string[]
  /** Local entry to remove on discard. */
  journal?: JournalKey
  /** Server draft session to remove on discard. */
  server?: string
}

export type HeadSummary = { head: number; preview: string; updated?: number; empty: boolean }

export type Recovery = {
  head: HeadSummary
  /** Divergent work, newest first. */
  candidates: RecoveryCandidate[]
  /** Copies identical to the head (or to a newer candidate) that can be removed without loss. */
  redundant: { journal: JournalKey[]; server: string[] }
}

export type RecoveryChoice = 'resume' | 'copy' | 'keep' | 'discard'

const PREVIEW = 220

export function previewOf(body: string, kind: string) {
  const r = inspect(body, kind)
  if (r.status === 'ok') {
    const text = extractText(body).replace(/\s+/g, ' ').trim()
    return text ? text.slice(0, PREVIEW) + (text.length > PREVIEW ? '…' : '') : '(empty)'
  }
  return body.slice(0, PREVIEW)
}

function validity(
  body: string,
  kind: string,
): { valid: boolean; issues: string[]; format: number | null } {
  const r = inspect(body, kind)
  if (r.status === 'ok') return { valid: true, issues: [], format: r.version }
  if (r.status === 'future')
    return {
      valid: false,
      issues: ['Saved by a newer version of DevDrive (format ' + r.version + ')'],
      format: r.version,
    }
  return { valid: false, issues: r.issues, format: null }
}

const time = (s: string | undefined) => {
  const t = s ? Date.parse(s) : NaN
  return Number.isNaN(t) ? 0 : t
}

/** Compare bodies by content, ignoring formatting whitespace differences in JSON. */
function same(a: string | undefined, b: string | undefined) {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b))
  } catch {
    return false
  }
}

export function buildRecovery(input: {
  kind: string
  head: number
  headBody?: string
  headUpdated?: number
  journal: JournalEntry[]
  drafts?: DraftInfo[]
  /** Legacy single draft from older servers. */
  legacyDraft?: { body: string; base: number }
  /** Sessions open right now in other tabs (their work is live, not abandoned). */
  active?: string[]
  /** This tab's session (never offered back to itself). */
  session?: string
}): Recovery {
  const { kind, head, headBody } = input
  const skip = new Set([...(input.active ?? []), ...(input.session ? [input.session] : [])])
  const redundant: Recovery['redundant'] = { journal: [], server: [] }
  const servers = new Map<string, DraftInfo>()
  for (const d of input.drafts ?? []) servers.set(d.session, d)
  if (input.legacyDraft && !servers.size)
    servers.set('legacy', {
      session: 'legacy',
      base: input.legacyDraft.base,
      body: input.legacyDraft.body,
      sequence: 0,
      format: 1,
      device: '',
      created: '',
      updated: '',
    })

  const out: RecoveryCandidate[] = []
  const local = new Map<string, JournalEntry>()
  for (const e of input.journal) if (!skip.has(e.session)) local.set(e.session, e)

  const sessions = new Set([...local.keys(), ...[...servers.keys()].filter((s) => !skip.has(s))])
  for (const session of sessions) {
    const l = local.get(session)
    const s = servers.get(session)
    let pick: { body: string; base: number; updated: number; device: string; source: CandidateSource }
    if (l && s && same(l.body, s.body))
      pick = {
        body: l.body,
        base: l.base,
        updated: Math.max(l.updated, time(s.updated)),
        device: l.device,
        source: 'both',
      }
    else if (l && (!s || l.sequence >= s.sequence))
      pick = { body: l.body, base: l.base, updated: l.updated, device: l.device, source: 'device' }
    else
      pick = {
        body: s!.body,
        base: s!.base,
        updated: time(s!.updated),
        device: s!.device || 'Another device',
        source: 'server',
      }
    const key = l ? { origin: l.origin, account: l.account, item: l.item, session } : undefined
    if (same(pick.body, headBody) && pick.body !== undefined) {
      if (key) redundant.journal.push(key)
      if (s) redundant.server.push(session)
      continue
    }
    const v = validity(pick.body, kind)
    out.push({
      id: pick.source + ':' + session,
      source: pick.source,
      session,
      device: pick.device || 'This device',
      base: pick.base,
      format: v.format,
      updated: pick.updated,
      body: pick.body,
      preview: previewOf(pick.body, kind),
      behind: pick.base < head,
      valid: v.valid,
      issues: v.issues,
      journal: key,
      server: s ? session : undefined,
    })
  }
  out.sort((a, b) => b.updated - a.updated)
  // Identical content in several sessions: keep the newest copy.
  const kept: RecoveryCandidate[] = []
  for (const c of out) {
    if (kept.some((k) => same(k.body, c.body))) {
      if (c.journal) redundant.journal.push(c.journal)
      if (c.server) redundant.server.push(c.server)
    } else kept.push(c)
  }
  return {
    head: {
      head,
      preview: headBody ? previewOf(headBody, kind) : '(empty)',
      updated: input.headUpdated,
      empty: !headBody,
    },
    candidates: kept,
    redundant,
  }
}

/** One-line comparison for a candidate ("Based on v3 · current is v5"). */
export function describeCandidate(c: RecoveryCandidate, head: number) {
  const where =
    c.source === 'device'
      ? 'Stored on this device'
      : c.source === 'server'
        ? 'Server draft'
        : 'This device and server'
  const base = c.base ? 'Based on v' + c.base : 'Based on an empty file'
  return [where, c.device, base + (c.behind ? ' · current is v' + head : '')].filter(Boolean).join(' · ')
}
