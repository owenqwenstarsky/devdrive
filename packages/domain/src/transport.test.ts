import { test, expect, vi } from 'vitest'
import { transport } from './git'
const state = vi.hoisted(() => ({ edit: false, write: false, protected: false, trash: false }))
// Hashing a key is tested in packages/auth.
vi.mock('../../auth/src/server', () => ({
  hash: (s: string) => s,
  secret: () => '',
  isAgentScope: () => false,
}))
vi.mock('../../database/src/client', () => ({
  db: {
    apiKey: {
      findUnique: async () => ({
        id: 'key',
        creator: 'contributor',
        instance: false,
        revoked: null,
        expires: null,
        scopes: state.write ? ['git.read', 'git.write'] : ['git.read'],
      }),
    },
    apiKeyUse: { upsert: async () => ({}) },
    credential: {
      findFirst: async (q: { where: { kind: string } }) =>
        q.where.kind === 'ssh' ? { write: state.write, user: 'contributor' } : null,
    },
    user: { findUnique: async () => ({ id: 'contributor' }) },
    repository: { findUnique: async () => ({ item: 'repo', protected: state.protected }) },
    item: {
      findUnique: async () => ({
        id: 'repo',
        parent: null,
        owner: 'owner',
        trashed: state.trash,
        grants: [{ user: 'contributor', edit: state.edit }],
      }),
    },
  },
  write: vi.fn(),
}))
test('Git requires both the key’s scope and current item rights on every push', async () => {
  const push = () => transport('owner/project.git', 'synthetic', 'key', true)
  expect(await transport('owner/project.git', 'synthetic', 'key', false)).toEqual({ id: 'repo' })
  await expect(push()).rejects.toThrow()
  state.write = true
  await expect(push()).rejects.toThrow()
  state.edit = true
  expect(await push()).toEqual({ id: 'repo' })
  state.protected = true
  await expect(push()).rejects.toThrow()
  state.trash = true
  await expect(transport('owner/project.git', 'synthetic', 'ssh', false)).rejects.toThrow()
})
