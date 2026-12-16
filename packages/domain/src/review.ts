// Review threads, mentions, assignment and notifications (implemented by the review milestone).
import type { User } from '@prisma/client'
import type { Tx } from '../../database/src/client'
import { Fault } from './policy'

/** Operations handled by reviewCommand instead of the generic item switch. */
export const reviewOps = new Set<string>()

export async function reviewCommand(
  _tx: Tx,
  _me: User,
  op: string,
  _body: Record<string, unknown>,
): Promise<unknown> {
  throw new Fault('Unknown operation ' + op)
}
