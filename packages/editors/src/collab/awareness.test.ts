import { describe, expect, test } from 'vitest'
import { Awareness, collaboratorColors, colorFor, colorName, followed, followers } from './awareness'
import type { PresenceRequest } from './transport'

function fakeClock() {
  let now = 0
  const timers: { at: number; fn: () => void }[] = []
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn }
      timers.push(t)
      return t
    },
    clearTimeout: (t: unknown) => {
      const i = timers.indexOf(t as never)
      if (i >= 0) timers.splice(i, 1)
    },
    advance(ms: number) {
      now += ms
      for (const t of timers.filter((x) => x.at <= now)) {
        timers.splice(timers.indexOf(t), 1)
        t.fn()
      }
    },
  }
}

describe('presence', () => {
  test('colors are stable per person and labeled', () => {
    expect(colorFor('alice')).toEqual(colorFor('alice'))
    expect(collaboratorColors).toContainEqual(colorFor('bob'))
    expect(colorName(colorFor('bob').value)).toBe(colorFor('bob').name)
  })

  test('local updates are throttled; the latest state is always sent', () => {
    const clock = fakeClock()
    const sent: PresenceRequest[] = []
    const a = new Awareness('c1', async (p) => void sent.push(p), { throttle: 100, clock })
    a.set({ location: { tab: 't1' } })
    a.set({ selection: { n: 1 } })
    a.set({ selection: { n: 2 } })
    expect(sent).toHaveLength(1)
    clock.advance(100)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual({ client: 'c1', location: { tab: 't1' }, selection: { n: 2 } })
  })

  test('peer list excludes this client and follows joins and leaves', () => {
    const a = new Awareness('me', async () => {})
    let changes = 0
    a.onChange(() => changes++)
    a.reset([
      { client: 'me', user: 'u0', name: 'Me', color: '#000000' },
      { client: 'p1', user: 'u1', name: 'Ann', color: '#5b9cff', location: { slide: 's3' } },
    ])
    a.upsert({ client: 'p2', user: 'u2', name: 'Ben', color: '#3fc58a', following: 'p1' })
    expect(a.list().map((p) => p.client)).toEqual(['p1', 'p2'])
    expect(followed(a.list(), 'p1')).toEqual({ slide: 's3' })
    expect(followers(a.list(), 'p1').map((p) => p.name)).toEqual(['Ben'])
    a.remove('p1')
    expect(followed(a.list(), 'p1')).toBeUndefined()
    expect(changes).toBe(3)
  })
})
