import { describe, expect, test, vi } from 'vitest'
import { describeSave } from './status'

describe('save status wording', () => {
  test('says where the work is', () => {
    expect(describeSave({ kind: 'idle' }, { head: 4 })).toMatchObject({ label: 'v4', tone: 'idle' })
    expect(describeSave({ kind: 'editing' })).toMatchObject({ label: 'Editing', tone: 'busy' })
    expect(describeSave({ kind: 'saving-draft' }, { head: 4 })).toMatchObject({ label: 'Saving draft…' })
    expect(describeSave({ kind: 'draft-saved', at: 1 }, { head: 4 })).toMatchObject({
      label: 'Draft saved · only you',
      detail: 'Your draft is private. Others see version 4 until you save a version.',
    })
    expect(describeSave({ kind: 'offline', at: 1 })).toMatchObject({
      label: 'Offline · stored on this device',
      tone: 'warn',
    })
    expect(describeSave({ kind: 'saving-version' }).label).toBe('Saving version…')
    expect(describeSave({ kind: 'version-saved', number: 5 })).toMatchObject({
      label: 'Version saved · v5',
      announce: 'Version 5 saved.',
    })
    expect(describeSave({ kind: 'read-only', reason: 'View only' })).toMatchObject({
      label: 'View only',
    })
  })

  test('live sessions talk about sharing, not drafts', () => {
    expect(describeSave({ kind: 'idle' }, { live: true }).label).toBe('Live')
    expect(describeSave({ kind: 'saving-draft' }, { live: true }).label).toBe('Sharing changes…')
    expect(describeSave({ kind: 'shared', seq: 3 }).label).toBe('Changes shared')
  })

  test('errors offer a retry and are announced', () => {
    const retry = vi.fn()
    const v = describeSave({ kind: 'error', message: 'The server is unavailable.', retry })
    expect(v).toMatchObject({
      label: 'Couldn’t save',
      tone: 'bad',
      detail: 'The server is unavailable.',
    })
    v.retry!()
    expect(retry).toHaveBeenCalled()
    expect(v.announce).toContain('The server is unavailable.')
  })
})
