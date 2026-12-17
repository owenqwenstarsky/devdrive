// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Detail } from '../../../contracts/src/client'
import type { DiffResult } from '../session/diff'
import type { SessionController, SessionSnapshot } from '../session/useEditorSession'
import { HistoryPanel, PreviewBar } from './History'
import { cleanup, click, render, settle, submit } from './dom.test-utils'

afterEach(cleanup)

function fakeController() {
  return {
    saveVersion: vi.fn(async () => null),
    preview: vi.fn(async () => {}),
    closePreview: vi.fn(),
    compare: vi.fn<(a: number | 'current', b: number | 'current') => Promise<DiffResult | null>>(),
    setLabel: vi.fn(async () => {}),
    restore: vi.fn(async () => true),
  }
}
const asController = (c: ReturnType<typeof fakeController>) => c as unknown as SessionController

const detail = (over: Partial<Detail> = {}) =>
  ({
    head: 3,
    revisions: [
      { number: 1, created: '2026-12-01T00:00:00Z', size: 0 },
      { number: 3, created: '2026-12-03T00:00:00Z', size: 2048, author: 'ann', label: 'Final' },
      { number: 2, created: '2026-12-02T00:00:00Z', size: 10 },
    ],
    ...over,
  }) as Detail

const snap = (over: Partial<SessionSnapshot> = {}) =>
  ({
    item: { mount: null },
    detail: detail(),
    dirty: false,
    base: 3,
    access: { readOnly: false },
    preview: null,
    ...over,
  }) as SessionSnapshot

describe('HistoryPanel', () => {
  test('loading state until the detail arrives', async () => {
    const v = await render(
      <HistoryPanel controller={asController(fakeController())} snap={snap({ detail: undefined })} />,
    )
    expect(v.$('[role=status]')!.textContent).toBe('Loading versions…')
  })

  test('lists versions newest first with labels, authors and sizes', async () => {
    const c = fakeController()
    const v = await render(<HistoryPanel controller={asController(c)} snap={snap()} />)
    const rows = v.$$('.ed-history-list > li')
    expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual([
      'Version 3Latest',
      'Version 2',
      'Version 1',
    ])
    expect(rows[0].querySelector('.ed-history-label')!.textContent).toBe('“Final”')
    expect(rows[0].querySelector('small')!.textContent).toMatch(/^ann · .+ · 2/)
    expect(rows[2].querySelector('small')!.textContent).not.toContain('·')
    expect(v.$('.ed-history-current small')!.textContent).toBe('Same as version 3')
    expect(v.$('.ed-history-current button')).toBeNull()
  })

  test('unsaved changes offer Save version; a blank file says it is not saved yet', async () => {
    const c = fakeController()
    const v = await render(<HistoryPanel controller={asController(c)} snap={snap({ dirty: true })} />)
    expect(v.$('.ed-history-current small')!.textContent).toBe('Unsaved changes · only you')
    await click(v.button('Save version'))
    expect(c.saveVersion).toHaveBeenCalled()
    const blank = await render(
      <HistoryPanel
        controller={asController(c)}
        snap={snap({ base: 0, detail: detail({ head: 0, revisions: [] }) })}
      />,
    )
    expect(blank.$('.ed-history-current small')!.textContent).toBe('Not saved yet')
    expect(blank.container.textContent).toContain('No versions yet')
  })

  test('preview toggles; compare shows loading, results, errors and unavailable comparisons', async () => {
    const c = fakeController()
    let finish!: (r: DiffResult | null) => void
    c.compare
      .mockReturnValueOnce(new Promise((r) => (finish = r)))
      .mockRejectedValueOnce(new Error('gone'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        summary: '60 changes',
        changes: Array.from({ length: 60 }, (_, i) => ({
          kind: 'changed' as const,
          label: 'Cell ' + i,
          before: i === 0 ? undefined : 'a',
          after: i === 1 ? undefined : 'b',
        })),
      })
      .mockResolvedValueOnce({ summary: 'No differences', changes: [] })
    const v = await render(<HistoryPanel controller={asController(c)} snap={snap()} />)
    await click(v.$('[aria-label="Preview version 2"]')!)
    expect(c.preview).toHaveBeenCalledWith(2)
    const previewing = await render(
      <HistoryPanel
        controller={asController(c)}
        snap={snap({ preview: { revision: 2, status: 'ready' } })}
      />,
    )
    expect(previewing.$('[aria-label="Preview version 2"]')!.getAttribute('aria-pressed')).toBe('true')
    expect(previewing.$('li.active')).not.toBeNull()
    await click(previewing.$('[aria-label="Preview version 2"]')!)
    expect(c.closePreview).toHaveBeenCalled()
    await previewing.unmount()

    const compare = v.$('[aria-label="Compare version 2 with current"]')!
    await click(compare)
    expect(c.compare).toHaveBeenCalledWith(2, 'current')
    expect(v.$('.ed-panel-state')!.textContent).toBe('Comparing…')
    finish({ summary: 'One change', changes: [{ kind: 'added', label: 'Paragraph 1', after: 'Hi' }] })
    await settle()
    expect(v.$('.ed-diff p')!.textContent).toBe('One change')
    expect(v.$('.ed-diff li ins')!.textContent).toBe('Hi')
    expect(v.$('.ed-diff li del')).toBeNull()
    await click(compare) // same version again closes the comparison
    expect(v.$('.ed-diff')).toBeNull()
    await click(compare)
    expect(v.$('[role=alert]')!.textContent).toBe('Couldn’t load this version.')
    await click(v.$('[aria-label="Compare version 1 with current"]')!)
    expect(v.$('.ed-panel-state')!.textContent).toBe('Comparison isn’t available for this version.')
    await click(v.$('[aria-label="Compare version 3 with current"]')!)
    expect(v.$$('.ed-diff li')).toHaveLength(51)
    expect(v.$$('.ed-diff li').at(-1)!.textContent).toBe('…and 10 more')
    await click(v.$('[aria-label="Compare version 2 with current"]')!)
    expect(v.$('.ed-diff p')!.textContent).toBe('No differences')
    expect(v.$('.ed-diff ul')).toBeNull()
  })

  test('naming a version saves the trimmed label; view-only people cannot name', async () => {
    const c = fakeController()
    const v = await render(<HistoryPanel controller={asController(c)} snap={snap()} />)
    await click(v.$('[aria-label="Name version 3"]')!)
    const input = v.$<HTMLInputElement>('input[aria-label="Version name"]')!
    expect(input.value).toBe('Final')
    await click(v.$('[aria-label="Name version 3"]')!) // toggles closed
    expect(v.$('input[aria-label="Version name"]')).toBeNull()
    await click(v.$('[aria-label="Name version 2"]')!)
    const field = v.$<HTMLInputElement>('input[aria-label="Version name"]')!
    expect(field.value).toBe('')
    field.value = '  Sent to finance '
    await submit(v.$<HTMLFormElement>('form')!)
    expect(c.setLabel).toHaveBeenCalledWith(2, 'Sent to finance')
    expect(v.$('form')).toBeNull()
    const ro = await render(
      <HistoryPanel
        controller={asController(c)}
        snap={snap({ dirty: true, access: { readOnly: true } as never })}
      />,
    )
    expect(ro.$('[aria-label^="Name version"]')).toBeNull()
    expect(ro.$('.ed-history-current button')).toBeNull()
  })
})

describe('PreviewBar', () => {
  test('nothing without a preview', async () => {
    const v = await render(<PreviewBar controller={asController(fakeController())} snap={snap()} />)
    expect(v.container.innerHTML).toBe('')
  })

  test('restores an older version after confirmation and returns to current', async () => {
    const c = fakeController()
    let finish!: (ok: boolean) => void
    c.restore.mockReturnValueOnce(new Promise((r) => (finish = r)))
    const v = await render(
      <PreviewBar
        controller={asController(c)}
        snap={snap({ dirty: true, preview: { revision: 2, status: 'ready' } })}
      />,
    )
    expect(v.$('[role=region]')!.textContent).toMatch(/Viewing version 2 · .+ · read-only/)
    await click(v.button('Restore this version'))
    expect(v.container.textContent).toContain(
      'Restore as version 4? Your unsaved work is kept as a draft.',
    )
    await click(v.button('Cancel'))
    expect(v.$$('button').some((b) => b.textContent === 'Restore')).toBe(false)
    await click(v.button('Restore this version'))
    await click(v.button('Restore'))
    expect(c.restore).toHaveBeenCalledWith(2)
    expect(v.button('Restoring…').disabled).toBe(true)
    finish(true)
    await settle()
    expect(v.button('Restore this version')).toBeTruthy()
    await click(v.button('Back to current'))
    expect(c.closePreview).toHaveBeenCalled()
  })

  test('loading, messages, the latest version and view-only people cannot restore', async () => {
    const c = fakeController()
    const loading = await render(
      <PreviewBar
        controller={asController(c)}
        snap={snap({ preview: { revision: 9, status: 'loading' }, detail: undefined })}
      />,
    )
    expect(loading.$('[role=region]')!.textContent).toBe(
      'Viewing version 9 · read-only · Loading…Back to current',
    )
    const failed = await render(
      <PreviewBar
        controller={asController(c)}
        snap={snap({ preview: { revision: 1, status: 'error', message: 'Couldn’t load' } })}
      />,
    )
    expect(failed.container.textContent).toContain(' · Couldn’t load')
    expect(failed.$$('button').map((b) => b.textContent)).toEqual(['Back to current'])
    const latest = await render(
      <PreviewBar
        controller={asController(c)}
        snap={snap({ preview: { revision: 3, status: 'ready' } })}
      />,
    )
    expect(latest.$$('button').map((b) => b.textContent)).toEqual(['Back to current'])
    const ro = await render(
      <PreviewBar
        controller={asController(c)}
        snap={snap({ preview: { revision: 1, status: 'ready' }, access: { readOnly: true } as never })}
      />,
    )
    expect(ro.$$('button').map((b) => b.textContent)).toEqual(['Back to current'])
    // A restore confirmation without unsaved work and without a known head.
    const clean = await render(
      <PreviewBar
        controller={asController(c)}
        snap={snap({
          preview: { revision: 1, status: 'ready' },
          detail: detail({ head: undefined as never }),
        })}
      />,
    )
    await click(clean.button('Restore this version'))
    expect(clean.container.textContent).toContain('Restore as version 1?')
    expect(clean.container.textContent).not.toContain('unsaved work')
  })
})
