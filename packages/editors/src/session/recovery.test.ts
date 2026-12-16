import { describe, expect, test } from 'vitest'
import { fixtures } from '../fixtures'
import { blankDoc } from '../model/defaults'
import type { JournalEntry } from './journal'
import { buildRecovery, describeCandidate } from './recovery'

const docBody = (text: string) => {
  const f = blankDoc()
  f.tabs[0].id = 'tab1'
  f.tabs[0].doc = {
    type: 'doc',
    content: [{ type: 'paragraph', attrs: { id: 'b1' }, content: [{ type: 'text', text }] }],
  }
  return JSON.stringify(f)
}
const local = (session: string, body: string, over: Partial<JournalEntry> = {}): JournalEntry => ({
  origin: 'o',
  account: 'u',
  item: 'i',
  session,
  kind: 'doc',
  base: 3,
  body,
  sequence: 5,
  acked: 2,
  format: 2,
  device: 'Firefox on Linux',
  updated: 2000,
  ...over,
})
const server = (session: string, body: string, over = {}) => ({
  session,
  base: 3,
  body,
  sequence: 4,
  format: 2,
  device: 'Safari on macOS',
  created: '2026-12-01T00:00:00Z',
  updated: '1970-01-01T00:00:01.000Z',
  ...over,
})

describe('recovery', () => {
  const head = docBody('Head text')

  test('offers divergent local and server work with previews, newest first', () => {
    const r = buildRecovery({
      kind: 'doc',
      head: 3,
      headBody: head,
      journal: [local('a', docBody('Local work'))],
      drafts: [server('b', docBody('Server work'))],
    })
    expect(r.candidates.map((c) => [c.source, c.session, c.preview])).toEqual([
      ['device', 'a', 'Tab 1 Local work'],
      ['server', 'b', 'Tab 1 Server work'],
    ])
    expect(r.candidates[0]).toMatchObject({ base: 3, behind: false, valid: true, format: 2 })
    expect(r.head.preview).toBe('Tab 1 Head text')
  })

  test('a local draft never silently wins over a different server draft', () => {
    const r = buildRecovery({
      kind: 'doc',
      head: 3,
      headBody: head,
      journal: [local('a', docBody('Mine'))],
      drafts: [server('z', docBody('Other device'))],
    })
    expect(r.candidates).toHaveLength(2)
  })

  test('same session: the copy with the newer sequence is offered; identical copies merge', () => {
    const newer = buildRecovery({
      kind: 'doc',
      head: 3,
      headBody: head,
      journal: [local('a', docBody('older'), { sequence: 2 })],
      drafts: [server('a', docBody('newer'), { sequence: 6 })],
    })
    expect(newer.candidates.map((c) => [c.source, c.preview])).toEqual([['server', 'Tab 1 newer']])
    const merged = buildRecovery({
      kind: 'doc',
      head: 3,
      headBody: head,
      journal: [local('a', docBody('same'))],
      drafts: [server('a', docBody('same'))],
    })
    expect(merged.candidates.map((c) => c.source)).toEqual(['both'])
  })

  test('copies identical to the head are redundant, other tabs and this session are skipped', () => {
    const r = buildRecovery({
      kind: 'doc',
      head: 3,
      headBody: head,
      journal: [local('a', head), local('open-tab', docBody('live')), local('me', docBody('mine'))],
      drafts: [server('a', head)],
      active: ['open-tab'],
      session: 'me',
    })
    expect(r.candidates).toEqual([])
    expect(r.redundant.journal.map((k) => k.session)).toEqual(['a'])
    expect(r.redundant.server).toEqual(['a'])
  })

  test('corrupt and outdated work is offered (never dropped) and labeled', () => {
    const r = buildRecovery({
      kind: 'doc',
      head: 5,
      headBody: head,
      journal: [
        local('bad', '{"version":2,"kind":"doc","tabs":"nope"}'),
        local('old', JSON.stringify(fixtures.doc.existing), { base: 2, updated: 1 }),
      ],
    })
    const bad = r.candidates.find((c) => c.session === 'bad')!
    expect(bad.valid).toBe(false)
    expect(bad.issues.length).toBeGreaterThan(0)
    const old = r.candidates.find((c) => c.session === 'old')!
    expect(old).toMatchObject({ valid: true, format: 1, behind: true })
    expect(describeCandidate(old, 5)).toBe(
      'Stored on this device · Firefox on Linux · Based on v2 · current is v5',
    )
  })

  test('legacy single server draft is supported', () => {
    const r = buildRecovery({
      kind: 'doc',
      head: 1,
      journal: [],
      legacyDraft: { body: docBody('x'), base: 1 },
    })
    expect(r.candidates[0]).toMatchObject({ session: 'legacy', source: 'server' })
    expect(r.head.empty).toBe(true)
  })
})
