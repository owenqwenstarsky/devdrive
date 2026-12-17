// Native format negotiation. The server is authoritative: it decides which versions may be written
// to an item so an old client can never overwrite a newer format, even with a fresh head.
import {
  resolveFlags,
  type EditorFlags,
  type EditorKind,
  type KindFlags,
} from '../../editors/src/model/flags'
import { inspect, utf8, BODY_LIMIT } from '../../editors/src/model/validate'
import { openBody } from '../../editors/src/schema'
import type { V1File } from '../../editors/src/model/v1'
import type { NativeFile } from '../../editors/src/model/v2'
import type { FormatInfo } from '../../contracts/src/client'
import { invalid, tooLarge, writerOutdated } from './errors'

/** Per-kind switches from DEVDRIVE_EDITOR_FLAGS (for example "doc:write=1,sheet:collab=0"). */
export const editorFlags = (spec = process.env.DEVDRIVE_EDITOR_FLAGS): EditorFlags =>
  resolveFlags(spec ?? '')

/**
 * Format version of a stored revision: its recorded format, 1 for legacy rows with a body (native
 * revisions always carry one; callers may omit `body` when they only selected `format`), 0 when absent.
 */
export function headFormat(rev?: { format: number | null; body?: string | null } | null) {
  if (!rev) return 0
  if (rev.format != null) return rev.format
  return rev.body === null ? 0 : 1
}

/** Version an item must be written in: the kind's writer, never below the file's current format. */
export const requiredWriter = (flags: KindFlags, head: number) => Math.max(flags.write, head)

export function formatInfo(flags: KindFlags, head: number): FormatInfo {
  return { head, write: requiredWriter(flags, head), read: [...flags.read], collab: flags.collab }
}

/**
 * Whether a body in `version`, declared by a client writing `writer`, may be written over a head in
 * format `head`. Throws a typed Fault otherwise.
 */
export function checkWriter(version: number, writer: number, head: number, flags: KindFlags) {
  if (!flags.read.includes(version))
    throw invalid(['Format version ' + version + ' is not supported'], 'Unsupported document format')
  if (version !== writer)
    throw invalid(
      ['Body is format ' + version + ' but the client declared ' + writer],
      'Format mismatch',
    )
  // Never let an old writer replace a newer format, even when its base is current.
  if (head > version) throw writerOutdated(head)
  // Upgrading a file is gated per kind so a failed writer can be switched off without downgrades.
  if (version > requiredWriter(flags, head))
    throw invalid(
      ['Format version ' + version + ' writes are not enabled for this kind'],
      'Format not enabled',
    )
}

export type CheckedBody =
  { version: 1; file: V1File; bytes: number } | { version: 2; file: NativeFile; bytes: number }

/**
 * Validate an incoming native body: UTF-8 size, structure, and format negotiation against the head.
 * `writer` is the format the client says it writes; absent means an old (v1-only) client.
 */
export function checkBody(
  value: string,
  kind: EditorKind,
  opts: { writer?: number; head: number; flags: EditorFlags },
): CheckedBody {
  const bytes = utf8(value)
  if (bytes > BODY_LIMIT) throw tooLarge(bytes, BODY_LIMIT)
  const r = inspect(value, kind)
  if (r.status === 'future')
    throw invalid(['Unsupported future format ' + r.version], 'Unsupported document format')
  if (r.status === 'invalid') throw invalid(r.issues)
  checkWriter(r.version, opts.writer ?? 1, opts.head, opts.flags[kind])
  return r.version === 1 ? { version: 1, file: r.file, bytes } : { version: 2, file: r.file, bytes }
}

/**
 * Body to store when restoring a revision onto a head in format `head`. An older-format snapshot is
 * migrated in memory (deterministically, from its own file and revision) so the head never moves back
 * to a format that old writers could overwrite. Returns null when no migration is needed.
 */
export function upgradeForRestore(
  rev: { number: number; body: string | null; format: number | null },
  kind: EditorKind,
  item: string,
  head: number,
): { body: string; format: number; bytes: number } | null {
  const from = headFormat(rev)
  if (!rev.body || from >= head) return null
  const opened = openBody(rev.body, kind, { file: item, revision: rev.number })
  if (opened.status !== 'ready')
    throw invalid(['This version cannot be read by this server'], 'Cannot restore')
  const body = JSON.stringify(opened.file)
  const bytes = utf8(body)
  if (bytes > BODY_LIMIT) throw tooLarge(bytes, BODY_LIMIT)
  return { body, format: opened.file.version, bytes }
}
