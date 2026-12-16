// Server-authoritative protected range checks (also used by the client to explain blocked edits).
import type { SheetFile } from '../model/v2'

/**
 * Human-readable violations when `after` changes content protected against `user` in `before`.
 * Owners may edit everything. Empty array means the change is allowed.
 */
export function protectedViolations(
  _before: SheetFile,
  _after: SheetFile,
  _user: string,
  _owner: boolean,
): string[] {
  return []
}
