// Durable records for mounted filesystem operations. A filesystem change cannot join a database
// transaction, so each operation is recorded before the change and settled afterwards. The
// worker inspects stale pending records to finish or abandon work interrupted by a crash.
import { db, write, type Tx } from '../../database/src/client'
import { check } from '../../domain/src/policy'

export type Operation = {
  mount: string
  kind:
    | 'trash'
    | 'restore'
    | 'purge'
    | 'move'
    | 'rename'
    | 'upload'
    | 'mkdir'
    | 'copy'
    | 'create'
    | 'save'
    | 'restore-version'
  item?: string
  source?: string
  target?: string
  /** Save and restore-version: where the replaced content is kept, relative to the mount. */
  version?: string
  actor: string
}
/** Records intent. Rejects a second concurrent operation on the same item. */
export async function record(op: Operation, tx?: Tx) {
  const run = async (t: Tx) => {
    if (op.item)
      check(
        !(await t.mountOperation.count({ where: { item: op.item, state: 'pending' } })),
        'Another change to this item is in progress',
        409,
      )
    return t.mountOperation.create({ data: op })
  }
  return tx ? run(tx) : write(run)
}
export async function settle(
  id: string,
  state: 'done' | 'failed' | 'abandoned',
  error?: string,
  tx?: Tx,
) {
  const data = { state, error: error?.slice(0, 500) }
  if (tx) await tx.mountOperation.update({ where: { id }, data })
  else await db.mountOperation.update({ where: { id }, data })
}
/** Pending operations older than the given age, oldest first. */
export const stale = (mount: string, age = 120000) =>
  db.mountOperation.findMany({
    where: { mount, state: 'pending', created: { lt: new Date(Date.now() - age) } },
    orderBy: { created: 'asc' },
    take: 20,
  })
