// Format detection, validation and size checks shared by client and server.
// Validation checks values without transforming them, so unknown fields survive a save.
import { parseV1, type V1File } from './v1'
import { v2Schemas, type NativeFile } from './v2'
import { LATEST_FORMAT, type EditorKind } from './flags'

/** Domain cap on a stored native body (UTF-8 bytes). */
export const BODY_LIMIT = 4_000_000
/** JSON request cap in the API route (UTF-8 bytes of the whole request). */
export const REQUEST_LIMIT = 5_000_000
/** Room for the request envelope (op, id, base, session and so on). */
const ENVELOPE = 4096

const encoder = new TextEncoder()
export const utf8 = (s: string) => encoder.encode(s).length

export type SizeReport = { body: number; request: number; ok: boolean; reason?: 'body' | 'request' }
/** Size of a body and of the JSON request that carries it (the body is escaped again inside JSON). */
export function measure(body: string): SizeReport {
  const b = utf8(body)
  const request = utf8(JSON.stringify(body)) + ENVELOPE
  if (b > BODY_LIMIT) return { body: b, request, ok: false, reason: 'body' }
  if (request > REQUEST_LIMIT) return { body: b, request, ok: false, reason: 'request' }
  return { body: b, request, ok: true }
}

export type Inspection =
  | { status: 'ok'; version: 1; file: V1File }
  | { status: 'ok'; version: 2; file: NativeFile }
  | { status: 'future'; version: number }
  | { status: 'invalid'; issues: string[] }

/** Detect the format version of a body and validate it for `kind`. Never throws. */
export function inspect(body: string | unknown, kind: string): Inspection {
  let value: unknown = body
  if (typeof body === 'string') {
    try {
      value = JSON.parse(body)
    } catch {
      return { status: 'invalid', issues: ['Not valid JSON'] }
    }
  }
  if (!value || typeof value !== 'object') return { status: 'invalid', issues: ['Not an object'] }
  const { version, kind: k } = value as { version?: unknown; kind?: unknown }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1)
    return { status: 'invalid', issues: ['Missing format version'] }
  if (k !== kind) return { status: 'invalid', issues: ['File kind mismatch'] }
  if (version > LATEST_FORMAT) return { status: 'future', version }
  if (version === 1) {
    try {
      return { status: 'ok', version: 1, file: parseV1(value, kind) && (value as V1File) }
    } catch (e) {
      return { status: 'invalid', issues: issuesOf(e) }
    }
  }
  const schema = v2Schemas[kind as EditorKind]
  if (!schema) return { status: 'invalid', issues: ['Unknown kind'] }
  const r = schema.safeParse(value)
  // Keep the original object (not r.data) so unknown fields are preserved.
  return r.success
    ? { status: 'ok', version: 2, file: value as NativeFile }
    : { status: 'invalid', issues: issuesOf(r.error) }
}

function issuesOf(e: unknown): string[] {
  const list = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues
  if (list)
    return list
      .slice(0, 20)
      .map((i) => (i.path.length ? i.path.map(String).join('.') + ': ' : '') + i.message)
  return [(e as Error).message || 'Invalid document']
}

/** Validate a v2 file, throwing a readable error. */
export function assertNative(file: unknown, kind: string): asserts file is NativeFile {
  const r = inspect(file, kind)
  if (r.status !== 'ok' || r.version !== 2)
    throw new Error(r.status === 'invalid' ? r.issues.join('; ') : 'Unsupported format')
}
