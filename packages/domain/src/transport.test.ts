import { test, expect, vi } from 'vitest'
import { transport } from './git'
const state = vi.hoisted(() => ({ edit: false, write: false, protected: false, trash: false }))
vi.mock('../../database/src/client', () => ({
  db: {
    credential: { findFirst: async () => ({ write: state.write, user: 'contributor' }) },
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
test('Git requires both credential scope and current item rights on every push', async () => {
  const push = () => transport('owner/project.git', 'synthetic', 'token', true)
  expect(await transport('owner/project.git', 'synthetic', 'token', false)).toEqual({ id: 'repo' })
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
