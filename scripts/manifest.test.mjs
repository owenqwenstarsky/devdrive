import { test, expect } from 'vitest'
import { manifest, verify, files } from './manifest.mjs'
const sample = (name) => [Buffer.from(name)]
test('every backup component required', async () => {
  const report = await manifest(sample)
  expect(report.trim().split('\n')).toHaveLength(files.length)
  expect(() => verify(report, report)).not.toThrow()
  expect(() => verify(report, report.split('\n').slice(1).join('\n'))).toThrow()
})
test('detect changed bytes', async () => {
  const report = await manifest(sample)
  const changed = await manifest((name) => sample(name === 'files.tar' ? 'changed' : name))
  expect(() => verify(report, changed)).toThrow()
})
test('no empty backups', async () => await expect(manifest(() => [])).rejects.toThrow())
