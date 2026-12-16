// Version dispatcher for native editor bodies. Reads v1 and v2, migrates v1 in memory and reports
// future versions as read-only. See model/ for the formats themselves.
import { inspect } from './model/validate'
import { migrateV1, type MigrationContext } from './model/migrate'
import { blankFile } from './model/defaults'
import type { NativeFile } from './model/v2'
import type { V1File } from './model/v1'

export { inspect, measure, BODY_LIMIT, REQUEST_LIMIT } from './model/validate'
export type { NativeFile } from './model/v2'

/**
 * Parse and validate a stored body for `kind`. Throws on invalid or unsupported content.
 * Kept for server callers that previously accepted only v1.
 */
export function documentContent(value: string, kind: string): V1File | NativeFile {
  const r = inspect(value, kind)
  if (r.status === 'ok') return r.file
  throw new Error(r.status === 'future' ? 'Unsupported future format ' + r.version : r.issues.join('; '))
}

export type Opened =
  | { status: 'ready'; file: NativeFile; source: 'blank' | 1 | 2; migrated: boolean }
  | { status: 'future'; version: number }
  | { status: 'invalid'; issues: string[] }

/** Open a stored body for editing: blank when empty, v1 migrated in memory, v2 as-is. */
export function openBody(body: string | undefined | null, kind: string, ctx: MigrationContext): Opened {
  if (!body) return { status: 'ready', file: blankFile(kind), source: 'blank', migrated: false }
  const r = inspect(body, kind)
  if (r.status !== 'ok') return r
  if (r.version === 1)
    return { status: 'ready', file: migrateV1(r.file, kind, ctx), source: 1, migrated: true }
  return { status: 'ready', file: r.file, source: 2, migrated: false }
}

export function reorder<T>(list: T[], from: number, to: number) {
  const out = list.slice()
  if (from < 0 || to < 0 || from >= list.length || to >= list.length) return out
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}
