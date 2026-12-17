// Tool failures as results the model can act on. Every failure becomes an `isError` result with the
// same message, code and details the HTTP API gives, plus a hint about what to try next. Unexpected
// errors never leak their message.
import type { CallToolResult } from '@modelcontextprotocol/server'
import { toResponse } from '../../domain/src/errors'

const HINTS: Record<string, string> = {
  unavailable:
    'Check the id or path with list_folder or search. Items you can’t open look the same as items that don’t exist.',
  forbidden: 'You can open this item but not change it this way. Ask the owner for access.',
  invalid: 'Check the arguments against the tool’s input schema.',
  too_large:
    'Work with a smaller part (for reads, offset and limit), or use the DevDrive desktop app for large files.',
  stale_head: 'The item changed since you read it. Read it again and retry with the new head.',
  host_changed: 'The file changed on the server’s disk. Read it again before retrying.',
  conflict: 'Read the item again, then retry.',
  storage_full: 'The server is out of space. Try again later.',
  quota: 'The owner’s storage is full.',
  rate_limited: 'Wait a minute before calling DevDrive tools again.',
}

export type ToolFailure = {
  error: string
  code?: string
  details?: Record<string, unknown>
  hint?: string
}

/** The failure a thrown value stands for, as tools report it. `hints` replace the general ones. */
export function failure(e: unknown, hints: Record<string, string> = {}): ToolFailure {
  const { status, body } = toResponse(e)
  const code = status === 429 ? 'rate_limited' : body.code
  const hint = code && (hints[code] ?? HINTS[code])
  if (status >= 500 && !body.code) console.error('DevDrive agent tool failed', e)
  return {
    error: body.error,
    ...(code && { code }),
    ...(body.details && { details: body.details }),
    ...(hint && { hint }),
  }
}

export function toolError(e: unknown, hints?: Record<string, string>): CallToolResult {
  const f = failure(e, hints)
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(f) }] }
}
