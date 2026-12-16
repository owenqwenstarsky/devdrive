import { test, expect, vi } from 'vitest'
import { enroll, hash, secret } from './server'
const data = vi.hoisted(() => ({
  admins: 0,
  users: 0,
  clients: 0,
  invite: '',
  pending: Promise.resolve() as Promise<unknown>,
}))
vi.mock('../../database/src/client', () => {
  const tx = {
    instance: {
      count: async () => data.admins,
      create: async () => {
        data.admins++
      },
    },
    user: {
      create: async () => {
        data.users++
      },
    },
    account: { create: async () => {} },
    oauthClient: {
      create: async () => {
        data.clients++
      },
    },
    invitation: {
      deleteMany: async ({ where }: { where: { id: string } }) => {
        if (where.id !== data.invite) return { count: 0 }
        data.invite = ''
        return { count: 1 }
      },
    },
  }
  return {
    db: {},
    write: (run: (tx: unknown) => Promise<unknown>) => {
      const op = data.pending.then(() => run(tx))
      data.pending = op.catch(() => {})
      return op
    },
  }
})
test('bootstrap creates one administrator and subsequent users require single-use invites', async () => {
  const code = secret(),
    password = secret()
  vi.stubEnv('BOOTSTRAP_SECRET', code)
  try {
    const user = { handle: 'tester', email: 'test@example.test', password, code }
    await expect(enroll({ ...user, code: 'wrong' })).rejects.toThrow()
    const attempts = await Promise.allSettled([
      enroll(user),
      enroll({ ...user, handle: 'other', email: 'other@example.test' }),
    ])
    expect(attempts.filter((v) => v.status === 'fulfilled')).toHaveLength(1)
    expect(data.admins).toBe(1)
    expect(data.clients).toBe(1)
    const invite = { ...user, handle: 'newuser', email: 'new@example.test', code: secret() }
    data.invite = hash(invite.code)
    await enroll(invite)
    await expect(enroll(invite)).rejects.toThrow()
    expect(data.users).toBe(2)
  } finally {
    vi.unstubAllEnvs()
  }
})
