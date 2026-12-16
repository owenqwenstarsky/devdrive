// Live editing rooms: opt-in, checkpoints and restore generations (implemented by the live milestone).
import type { User } from '@prisma/client'
import type { Tx } from '../../database/src/client'
import { Fault } from './policy'

/** Operations handled by liveCommand instead of the generic item switch. */
export const liveOps = new Set<string>()

export async function liveCommand(
  _tx: Tx,
  _me: User,
  op: string,
  _body: Record<string, unknown>,
): Promise<unknown> {
  throw new Fault('Unknown operation ' + op)
}
