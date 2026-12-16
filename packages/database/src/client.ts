import { PrismaClient, Prisma } from '@prisma/client'
const globalDB = globalThis as typeof globalThis & { drive?: PrismaClient }
export const db = (globalDB.drive ??= new PrismaClient())
export type Tx = Prisma.TransactionClient
// Single-host metadata writes share a short transaction lock. No network transfers inside.
export const write = <T>(run: (tx: Tx) => Promise<T>) =>
  db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(712493)`
      return run(tx)
    },
    { timeout: 30000 },
  )
