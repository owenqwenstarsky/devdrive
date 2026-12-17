// Typed failures and their HTTP mapping. Clients branch on `code` and `details`, never on message text.
import { ZodError } from 'zod'
import type { ErrorCode } from '../../contracts/src/client'
import { Fault } from './policy'

export type ErrorBody = { error: string; code?: ErrorCode; details?: Record<string, unknown> }

export const staleHead = (head: number, base: number) =>
  new Fault('Revision changed. Save a copy or reload.', 409, 'stale_head', { head, base })
export const staleDraft = (sequence: number) =>
  new Fault('A newer draft from this session is already saved', 409, 'stale_draft', { sequence })
/**
 * A mounted file changed on the host since DevDrive last saw it. `missing` means it was replaced by a
 * different file or removed, so only saving a copy can keep the work.
 */
export const hostChanged = (head: number, missing = false) =>
  new Fault(
    missing
      ? 'This file was replaced or removed on the host. Save your changes as a copy.'
      : 'This file changed on the host. Save your changes as a copy, reload the latest version, or replace it.',
    409,
    'host_changed',
    { head, missing },
  )
export const writerOutdated = (required: number) =>
  new Fault('This file was saved by a newer editor. Reload to keep editing.', 409, 'writer_outdated', {
    required,
  })
export const tooLarge = (bytes: number, limit: number) =>
  new Fault('Document too large', 413, 'too_large', { bytes, limit })
export const quotaExceeded = () => new Fault('Quota exceeded', 409, 'quota')
export const unavailable = (message = 'Item unavailable') => new Fault(message, 404, 'unavailable')
export const forbidden = (message = 'You do not have permission to do that') =>
  new Fault(message, 403, 'forbidden')
export const invalid = (issues: string[], message = 'Invalid document') =>
  new Fault(message, 400, 'invalid', { issues: issues.slice(0, 20) })
export const protectedRange = (violations: string[]) =>
  new Fault('Part of this sheet is protected', 403, 'protected', { violations: violations.slice(0, 50) })
export const conflict = (message: string, details?: Record<string, unknown>) =>
  new Fault(message, 409, 'conflict', details)

/** Code implied by a status when a Fault was raised without one (older call sites, other packages). */
export function codeFor(status: number, message = ''): ErrorCode | undefined {
  // Storage raises quota failures as plain 409s; recognize them so clients can say why.
  if (status === 409 && /quota exceeded/i.test(message)) return 'quota'
  return (
    {
      400: 'invalid',
      403: 'forbidden',
      404: 'unavailable',
      409: 'conflict',
      413: 'too_large',
      507: 'storage_full',
    } as const
  )[status as 400]
}

/** True for "no space left" from the filesystem (ENOSPC) or PostgreSQL (SQLSTATE 53100). */
export function diskFull(e: unknown) {
  const x = e as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null
  if (!x || typeof x !== 'object') return false
  return (
    x.code === 'ENOSPC' ||
    x.code === '53100' ||
    x.meta?.code === '53100' ||
    (typeof x.message === 'string' && /no space left on device|could not extend file/i.test(x.message))
  )
}

/** Map any thrown value to an HTTP status and JSON body. Unknown errors never leak their message. */
export function toResponse(e: unknown): { status: number; body: ErrorBody } {
  if (e instanceof Fault) {
    const code = e.code ?? codeFor(e.status, e.message)
    return {
      status: e.status,
      body: { error: e.message, ...(code && { code }), ...(e.details && { details: e.details }) },
    }
  }
  if (e instanceof ZodError)
    return {
      status: 400,
      body: {
        error: 'Check the supplied fields',
        code: 'invalid',
        details: {
          issues: e.issues
            .slice(0, 20)
            .map((i) => (i.path.length ? i.path.map(String).join('.') + ': ' : '') + i.message),
        },
      },
    }
  if (e instanceof SyntaxError)
    return { status: 400, body: { error: 'Check the supplied fields', code: 'invalid' } }
  if (diskFull(e))
    return {
      status: 507,
      body: { error: 'Server storage is full. Try again later.', code: 'storage_full' },
    }
  const prisma = (e as { code?: unknown } | null)?.code
  if (prisma === 'P2002')
    return { status: 409, body: { error: 'Already exists or operation in progress', code: 'conflict' } }
  if (prisma === 'P2025')
    return { status: 404, body: { error: 'Item unavailable', code: 'unavailable' } }
  return { status: 500, body: { error: 'Operation unavailable' } }
}
