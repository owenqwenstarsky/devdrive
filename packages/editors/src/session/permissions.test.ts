import { describe, expect, test } from 'vitest'
import type { FormatInfo } from '../../../contracts/src/client'
import { LATEST_FORMAT } from '../model/flags'
import { access, allows, capabilities } from './permissions'

const format = (over: Partial<FormatInfo> = {}): FormatInfo => ({
  head: LATEST_FORMAT,
  write: LATEST_FORMAT,
  read: [1, LATEST_FORMAT],
  collab: true,
  ...over,
})

describe('permissions', () => {
  test('falls back from the item level and comment flag without reinterpreting levels', () => {
    expect(capabilities({ level: 1 })).toMatchObject({
      view: true,
      comment: false,
      edit: false,
      copy: true,
      download: true,
    })
    expect(capabilities({ level: 1, comment: true })).toMatchObject({
      comment: true,
      suggest: true,
      edit: false,
      accept: false,
    })
    expect(capabilities({ level: 2 })).toMatchObject({
      comment: true,
      edit: true,
      share: false,
      owner: false,
    })
    expect(capabilities({ level: 3 })).toMatchObject({ edit: true, share: true, owner: true })
    const caps = { ...capabilities({ level: 1 }), comment: true }
    expect(capabilities({ level: 3 }, { caps })).toBe(caps)
  })

  test('explains read-only reasons in priority order', () => {
    const editor = capabilities({ level: 2 })
    expect(access({ caps: editor, format: format() })).toEqual({ readOnly: false })
    expect(access({ caps: capabilities({ level: 1 }) }).code).toBe('view')
    expect(access({ caps: capabilities({ level: 1, comment: true }) }).code).toBe('comment')
    expect(access({ caps: editor, opened: 'future' }).code).toBe('future')
    expect(access({ caps: editor, opened: 'invalid' }).code).toBe('invalid')
    expect(access({ caps: editor, revoked: true }).code).toBe('revoked')
    expect(access({ caps: editor, format: format({ write: LATEST_FORMAT + 1 }) }).code).toBe(
      'writer-outdated',
    )
    // Never write an older format: the server asking for v1 writes pauses editing.
    expect(access({ caps: editor, format: format({ write: LATEST_FORMAT - 1 }) }).code).toBe(
      'writes-paused',
    )
    expect(access({ caps: editor, format: format({ head: LATEST_FORMAT + 1 }) }).code).toBe('future')
    expect(access({ caps: editor, offline: true }).code).toBe('offline')
    expect(access({ caps: editor, recovering: true })).toMatchObject({
      readOnly: true,
      code: 'recovery',
      reason: 'Choose what to keep',
    })
  })

  test('maps command requirements to capabilities', () => {
    const commenter = capabilities({ level: 1, comment: true })
    const can = allows(commenter, access({ caps: commenter }))
    expect([can('view'), can('comment'), can('edit')]).toEqual([true, true, false])
    const editor = capabilities({ level: 2 })
    expect(allows(editor, access({ caps: editor, recovering: true }))('edit')).toBe(false)
    expect(allows(editor, access({ caps: editor }))('edit')).toBe(true)
  })
})
