import { describe, expect, it } from 'vitest'
import {
  MIN_DESKTOP,
  MIN_SERVER,
  compareVersions,
  compatibility,
  isNewer,
  parseVersion,
} from './version'

describe('parseVersion', () => {
  it('reads release versions with or without a leading v', () => {
    expect(parseVersion('0.1.57')).toEqual([0, 1, 57])
    expect(parseVersion('v10.0.3')).toEqual([10, 0, 3])
    expect(parseVersion(' 1.2.3 ')).toEqual([1, 2, 3])
  })
  it('rejects development builds, pre-releases and malformed values', () => {
    for (const v of [
      'dev',
      '',
      '1.2',
      '1.2.3.4',
      '1.2.3-beta',
      '01.2.3',
      'v',
      '1.2.x',
      '1234567890.0.0',
    ])
      expect(parseVersion(v)).toBeNull()
    expect(parseVersion(undefined)).toBeNull()
    expect(parseVersion(1.2)).toBeNull()
  })
})

describe('compareVersions', () => {
  it('compares numerically, not as text', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1)
    expect(compareVersions('0.2.0', '0.10.0')).toBe(-1)
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1)
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
  })
  it('refuses to order anything that is not a release', () => {
    expect(compareVersions('dev', '0.1.0')).toBeNull()
    expect(compareVersions('0.1.0', null)).toBeNull()
  })
  it('only calls real releases newer', () => {
    expect(isNewer('0.1.2', '0.1.1')).toBe(true)
    expect(isNewer('0.1.1', '0.1.1')).toBe(false)
    expect(isNewer('0.1.2', 'dev')).toBe(false)
    expect(isNewer('dev', '0.1.1')).toBe(false)
  })
})

describe('compatibility', () => {
  const server = { version: '0.3.4', commit: 'abc', minDesktop: '0.3.0' }
  it('accepts matching releases', () => {
    expect(compatibility({ app: '0.3.0', server, minServer: '0.3.0' })).toBe('ok')
    expect(compatibility({ app: '0.4.9', server, minServer: '0.2.0' })).toBe('ok')
  })
  it('asks for a newer app when the server needs one', () => {
    expect(compatibility({ app: '0.2.99', server, minServer: '0.1.0' })).toBe('update-app')
  })
  it('asks for a newer server when the app needs one', () => {
    expect(compatibility({ app: '0.4.0', server, minServer: '0.4.0' })).toBe('update-server')
  })
  it('claims nothing about development builds or missing answers', () => {
    expect(compatibility({ app: 'dev', server })).toBe('unknown')
    expect(compatibility({ app: '0.3.0', server: { ...server, version: 'dev' } })).toBe('unknown')
    expect(compatibility({ app: '0.3.0', server: null })).toBe('unknown')
  })
  it('treats a missing minimum from the server as no requirement', () => {
    expect(compatibility({ app: '0.0.1', server: { version: '0.3.4' }, minServer: '0.1.0' })).toBe('ok')
  })
  it('ships minimums that are valid release versions', () => {
    expect(parseVersion(MIN_DESKTOP)).not.toBeNull()
    expect(parseVersion(MIN_SERVER)).not.toBeNull()
  })
})
