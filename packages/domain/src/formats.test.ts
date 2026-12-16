import { describe, expect, test } from 'vitest'
import { fixtures, future, malformed, oversized, FIXTURE_FILE } from '../../editors/src/fixtures'
import { openBody } from '../../editors/src/schema'
import { BODY_LIMIT, inspect } from '../../editors/src/model/validate'
import { resolveFlags } from '../../editors/src/model/flags'
import { toResponse } from './errors'
import {
  checkBody,
  checkWriter,
  editorFlags,
  formatInfo,
  headFormat,
  requiredWriter,
  upgradeForRestore,
} from './formats'

const kinds = ['doc', 'sheet', 'slides'] as const
const v1 = (kind: (typeof kinds)[number]) => JSON.stringify(fixtures[kind].existing)
const v2 = (kind: (typeof kinds)[number]) => {
  const o = openBody(v1(kind), kind, { file: FIXTURE_FILE, revision: 1 })
  if (o.status !== 'ready') throw new Error('fixture')
  return JSON.stringify(o.file)
}
const flags = resolveFlags('')
const failure = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return toResponse(e)
  }
  throw new Error('did not throw')
}

describe('head format', () => {
  test('recorded format wins; legacy rows with a body are v1; nothing is 0', () => {
    expect(headFormat({ format: 2, body: '{}' })).toBe(2)
    expect(headFormat({ format: null, body: '{}' })).toBe(1)
    expect(headFormat({ format: null })).toBe(1)
    expect(headFormat({ format: null, body: null })).toBe(0)
    expect(headFormat(null)).toBe(0)
    expect(headFormat(undefined)).toBe(0)
  })
})

describe('flags', () => {
  test('resolved from DEVDRIVE_EDITOR_FLAGS', () => {
    expect(editorFlags('doc:write=1,sheet:collab=0').doc.write).toBe(1)
    expect(editorFlags('doc:write=1,sheet:collab=0').sheet.collab).toBe(false)
    expect(editorFlags(undefined).slides.write).toBe(2)
  })
  test('format info never asks for a downgrade', () => {
    const rollback = resolveFlags('doc:write=1').doc
    expect(formatInfo(rollback, 2)).toEqual({ head: 2, write: 2, read: [1, 2], collab: true })
    expect(formatInfo(rollback, 1).write).toBe(1)
    expect(formatInfo(flags.doc, 0).write).toBe(2)
    expect(requiredWriter(flags.doc, 1)).toBe(2)
  })
})

describe('writer negotiation', () => {
  test('old clients keep writing v1 files', () =>
    expect(() => checkWriter(1, 1, 1, flags.doc)).not.toThrow())
  test('upgrade to v2 is allowed when enabled', () =>
    expect(() => checkWriter(2, 2, 1, flags.doc)).not.toThrow())
  test('old writer after a v2 save is rejected even with a fresh head', () =>
    expect(failure(() => checkWriter(1, 1, 2, flags.doc))).toMatchObject({
      status: 409,
      body: { code: 'writer_outdated', details: { required: 2 } },
    }))
  test('body must match the declared writer', () =>
    expect(failure(() => checkWriter(1, 2, 1, flags.doc)).body.code).toBe('invalid'))
  test('unreadable versions are rejected', () =>
    expect(failure(() => checkWriter(3, 3, 0, flags.doc)).body.code).toBe('invalid'))
  test('upgrades are refused when the writer is switched off', () => {
    const rollback = resolveFlags('doc:write=1').doc
    expect(failure(() => checkWriter(2, 2, 1, rollback)).body.code).toBe('invalid')
    // Files already upgraded stay editable in their own format.
    expect(() => checkWriter(2, 2, 2, rollback)).not.toThrow()
  })
})

describe('body checks', () => {
  test.each(kinds)('%s v1 and v2 bodies are accepted', (kind) => {
    expect(checkBody(v1(kind), kind, { head: 1, flags }).version).toBe(1)
    const r = checkBody(v2(kind), kind, { writer: 2, head: 1, flags })
    expect(r.version).toBe(2)
    expect(r.bytes).toBe(new TextEncoder().encode(v2(kind)).length)
  })
  test('corrupt bodies are 400 invalid with issues', () => {
    for (const bad of [malformed.notJson, malformed.wrongKind, '', '[]']) {
      const r = failure(() => checkBody(bad, 'doc', { head: 0, flags }))
      expect(r.status).toBe(400)
      expect(r.body.code).toBe('invalid')
      expect((r.body.details?.issues as string[]).length).toBeGreaterThan(0)
    }
    expect(failure(() => checkBody(malformed.badCell, 'sheet', { head: 0, flags })).body.code).toBe(
      'invalid',
    )
  })
  test('future formats are invalid, never stored', () =>
    expect(
      failure(() => checkBody(future('doc'), 'doc', { writer: 99, head: 0, flags })).body.code,
    ).toBe('invalid'))
  test('size is measured in UTF-8 bytes, not characters', () => {
    const body = oversized('doc')
    expect(body.length).toBeLessThan(BODY_LIMIT)
    const r = failure(() => checkBody(body, 'doc', { head: 0, flags }))
    expect(r.status).toBe(413)
    expect(r.body.code).toBe('too_large')
    expect(r.body.details).toEqual({ bytes: new TextEncoder().encode(body).length, limit: BODY_LIMIT })
  })
})

describe('restore never downgrades the head format', () => {
  const rev = { number: 1, body: v1('doc'), format: null }
  test('v1 snapshot onto a v2 head is migrated deterministically', () => {
    const a = upgradeForRestore(rev, 'doc', FIXTURE_FILE, 2)
    const b = upgradeForRestore(rev, 'doc', FIXTURE_FILE, 2)
    expect(a?.format).toBe(2)
    expect(a?.body).toBe(b?.body)
    const parsed = inspect(a!.body, 'doc')
    expect(parsed.status === 'ok' && parsed.version).toBe(2)
    expect(a!.body).toContain('Quarterly brief')
  })
  test('same or newer snapshots are restored as-is', () => {
    expect(upgradeForRestore(rev, 'doc', FIXTURE_FILE, 1)).toBeNull()
    expect(
      upgradeForRestore({ number: 2, body: v2('doc'), format: 2 }, 'doc', FIXTURE_FILE, 2),
    ).toBeNull()
  })
  test('unreadable snapshots are refused', () =>
    expect(
      failure(() =>
        upgradeForRestore({ number: 1, body: malformed.notJson, format: null }, 'doc', 'f', 2),
      ).body.code,
    ).toBe('invalid'))
})
