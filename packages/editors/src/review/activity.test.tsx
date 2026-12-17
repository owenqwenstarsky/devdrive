// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Activity, openThread, preferenceLabels, type NotificationInfo } from './Activity'
import { cleanup, click, render, settle, type } from '../shell/dom.test-utils'

const action = vi.hoisted(() => vi.fn())
vi.mock('../../../contracts/src/client', async (orig) => ({ ...(await orig<object>()), action }))

const note = (over: Partial<NotificationInfo> = {}): NotificationInfo => ({
  id: 'n1',
  kind: 'mention',
  item: 'f1',
  itemName: 'Budget',
  comment: 'c1',
  reply: null,
  author: 'ann',
  text: 'Can you check @ben?',
  created: '2026-12-01T10:00:00Z',
  ...over,
})

/** Server stub: notifications and preference, with optional failures per op. */
function server(list: NotificationInfo[], pref = 'mentions') {
  const fail: Record<string, Error | undefined> = {}
  action.mockImplementation(async (op: string, data?: { value: unknown }) => {
    if (fail[op]) throw fail[op]
    if (op === 'notifications') return list
    if (op === 'preference') {
      if (data?.value) pref = data.value as string
      return { value: pref }
    }
    return undefined
  })
  return fail
}

beforeEach(() => {
  action.mockReset()
  history.replaceState(null, '', '/')
})
afterEach(cleanup)

describe('Activity', () => {
  test('lists notifications and opens a thread, marking it read', async () => {
    server([
      note(),
      note({ id: 'n2', kind: 'reply', reply: 'r9', author: 'bea', itemName: 'Plan' }),
      note({ id: 'n3', kind: 'assign', author: 'cy' }),
    ])
    const real = action.getMockImplementation()!
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    action.mockImplementationOnce(async (op: string) => (await gate, real(op)))
    const go = vi.fn()
    const v = await render(<Activity host={{ go }} />)
    expect(v.$('.review-empty')!.textContent).toBe('Loading…')
    release()
    await settle()
    const rows = v.$$('.review-notification')
    expect(rows.map((r) => r.querySelector('span')!.textContent)).toEqual([
      'ann mentioned you in BudgetCan you check @ben?',
      'bea replied in PlanCan you check @ben?',
      'cy assigned you a discussion in BudgetCan you check @ben?',
    ])
    expect(rows[0].querySelector('time')!.getAttribute('datetime')).toBe('2026-12-01T10:00:00Z')
    expect(v.$<HTMLSelectElement>('select')!.value).toBe('mentions')
    await click(rows[1])
    expect(action).toHaveBeenCalledWith('notificationsRead', { value: ['n2'] })
    expect(go).toHaveBeenCalledWith('/files/f1')
    expect(location.search).toBe('?comment=r9')
    expect(v.$$('.review-notification')).toHaveLength(2)
  })

  test('a custom opener replaces navigation; mark all as read empties the list', async () => {
    server([note(), note({ id: 'n2' })])
    const open = vi.fn()
    const go = vi.fn()
    const v = await render(<Activity host={{ go }} open={open} />)
    await settle()
    await click(v.$$('.review-notification')[0])
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }))
    expect(go).not.toHaveBeenCalled()
    await click(v.button('Mark all as read'))
    expect(action).toHaveBeenCalledWith('notificationsRead', { value: 'all' })
    expect(v.$('.review-empty')!.textContent).toBe('You’re all caught up.')
    expect(v.$$('button').some((b) => b.textContent === 'Mark all as read')).toBe(false)
  })

  test('failed loads show a retry; failed writes reload the truth', async () => {
    const fail = server([note()], 'all')
    fail.notifications = new Error('')
    const v = await render(<Activity host={{ go: vi.fn() }} />)
    await settle()
    expect(v.$('[role=alert]')!.textContent).toContain('Couldn’t load activity')
    expect(v.$('.review-empty')).toBeNull()
    expect(v.$<HTMLSelectElement>('select')!.disabled).toBe(true)
    fail.notifications = new Error('Server down')
    await click(v.button('Retry'))
    expect(v.$('[role=alert]')!.textContent).toContain('Server down')
    fail.notifications = undefined
    await click(v.button('Retry'))
    expect(v.$('[role=alert]')).toBeNull()
    expect(v.$<HTMLSelectElement>('select')!.value).toBe('all')
    // Marking read fails: the list reloads (and comes back).
    fail.notificationsRead = new Error('nope')
    await click(v.$('.review-notification')!)
    await settle()
    expect(v.$$('.review-notification')).toHaveLength(1)
    // Changing the preference saves it; a failure reloads the stored value.
    const select = v.$<HTMLSelectElement>('select')!
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(Object.values(preferenceLabels))
    await type(select, 'none')
    await settle()
    expect(action).toHaveBeenCalledWith('preference', { value: 'none' })
    fail.preference = new Error('nope')
    await type(select, 'mentions')
    await settle()
    expect(action).toHaveBeenCalledWith('preference', { value: 'mentions' })
  })

  test('openThread without the History API only navigates', () => {
    const go = vi.fn()
    const saved = globalThis.history
    vi.stubGlobal('history', undefined)
    try {
      openThread(go, { item: 'f2', comment: 'c 1', reply: null })
    } finally {
      vi.stubGlobal('history', saved)
    }
    expect(go).toHaveBeenCalledWith('/files/f2')
    vi.unstubAllGlobals()
    openThread(go, { item: 'f2', comment: 'c 1', reply: null })
    expect(location.search).toBe('?comment=c%201')
  })
})
