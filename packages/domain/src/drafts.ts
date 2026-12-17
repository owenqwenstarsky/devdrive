// Pure draft and save decisions. Drafts are private, per editor session and sequenced so a late or
// retried request can never replace newer work. A saved or discarded draft leaves a tombstone (empty
// body) that keeps the session's high-water sequence, so a delayed write from before the save is still
// recognized as stale instead of resurrecting old content.
import type { Tx } from '../../database/src/client'
import { conflict, staleDraft, staleHead } from './errors'

/** Session used by clients that predate per-session drafts. */
export const LEGACY_SESSION = 'legacy'
/** Empty body marks an acknowledged or discarded draft; never a valid document. */
export const TOMBSTONE = ''

export type StoredDraft = { sequence: number; body: string; base: number }
export type IncomingDraft = { sequence?: number; body: string; base: number }
export type DraftDecision =
  | { action: 'write'; sequence: number }
  | { action: 'duplicate'; sequence: number }
  | { action: 'stale'; sequence: number }

export const isTombstone = (d: { body: string }) => d.body === TOMBSTONE

/**
 * Decide a draft write. Unsequenced writes (old clients) always win, as before. A sequenced write must
 * advance the stored sequence; an exact retry of the stored write is acknowledged again.
 */
export function decideDraftWrite(stored: StoredDraft | null, incoming: IncomingDraft): DraftDecision {
  if (incoming.sequence === undefined) return { action: 'write', sequence: stored?.sequence ?? 0 }
  if (!stored || incoming.sequence > stored.sequence)
    return { action: 'write', sequence: incoming.sequence }
  if (
    incoming.sequence === stored.sequence &&
    !isTombstone(stored) &&
    incoming.body === stored.body &&
    incoming.base === stored.base
  )
    return { action: 'duplicate', sequence: stored.sequence }
  return { action: 'stale', sequence: stored.sequence }
}

/** Throw stale_draft for a stale decision; otherwise return it. */
export function acceptDraft(stored: StoredDraft | null, incoming: IncomingDraft) {
  const d = decideDraftWrite(stored, incoming)
  if (d.action === 'stale') throw staleDraft(d.sequence)
  return d
}

export type SaveDecision =
  { action: 'replay'; revision: number } | { action: 'create'; revision: number }

/**
 * Decide a save. A retried request (same idempotency key) returns the revision it already created,
 * even though the head has since moved past its base. Otherwise the base must be the current head.
 */
export function decideSave(input: {
  head: number
  base: number
  body: string
  /** Revision already stored under this request key, if any. */
  existing?: { number: number; body: string | null } | null
}): SaveDecision {
  if (input.existing) {
    if (input.existing.body !== input.body)
      throw conflict('This save request was already used for different content', {
        revision: input.existing.number,
      })
    return { action: 'replay', revision: input.existing.number }
  }
  if (input.base !== input.head) throw staleHead(input.head, input.base)
  return { action: 'create', revision: input.head + 1 }
}

export type DraftClear =
  { action: 'keep' } | { action: 'tombstone'; sequence: number } | { action: 'legacy' }

/**
 * What to do with the saving session's draft once a save is acknowledged at `acked`.
 * Newer edits typed during the save are kept. Unsequenced (old) clients clear a matching body.
 */
export function clearAfterSave(
  stored: { sequence: number } | null,
  acked: number | undefined,
): DraftClear {
  if (acked === undefined) return { action: 'legacy' }
  if (stored && stored.sequence > acked) return { action: 'keep' }
  return { action: 'tombstone', sequence: Math.max(acked, stored?.sequence ?? 0) }
}

/** Newest first; tombstones are bookkeeping, not recoverable work. */
export function liveDrafts<T extends { body: string; updated: Date }>(rows: T[]) {
  return rows.filter((d) => !isTombstone(d)).sort((a, b) => b.updated.getTime() - a.updated.getTime())
}

/**
 * Fields carried over when a revision is copied (restore, copy). The idempotency key is unique per
 * item and the label names the original version, so neither is copied.
 */
export function copiedRevision(rev: {
  size: bigint
  key: string | null
  digest: string | null
  body: string | null
  format: number | null
}) {
  const { size, key, digest, body, format } = rev
  return { size, key, digest, body, format }
}

/** Clear only what the save acknowledged; edits typed while it was in flight stay. */
export async function clearSavedDraft(
  tx: Tx,
  item: string,
  user: string,
  b: { session: string; sequence?: number; value: string; device?: string },
  revision: number,
  format = 1,
) {
  const key = { item_user_session: { item, user, session: b.session } }
  const stored = await tx.draft.findUnique({ where: key, select: { sequence: true } })
  const c = clearAfterSave(stored, b.sequence)
  if (c.action === 'legacy')
    await tx.draft.deleteMany({ where: { item, user, session: b.session, body: b.value } })
  if (c.action === 'tombstone') {
    const data = { base: revision, body: TOMBSTONE, sequence: c.sequence, format }
    await tx.draft.upsert({
      where: key,
      create: { item, user, session: b.session, ...data, device: b.device ?? '' },
      update: data,
    })
  }
}
