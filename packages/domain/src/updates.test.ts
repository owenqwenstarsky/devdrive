import { describe, expect, it, vi } from 'vitest'
import { MIN_DESKTOP, RELEASE_REPO } from '../../contracts/src/version'
import { CHECK_INTERVAL, RETRY_INTERVAL, serverVersion, updateChecker } from './updates'

const release = (tag = 'v0.1.60', extra = {}) =>
  Response.json({
    tag_name: tag,
    html_url: 'https://github.com/' + RELEASE_REPO + '/releases/tag/' + tag,
    published_at: '2026-12-17T10:00:00Z',
    ...extra,
  })
const env = { DEVDRIVE_VERSION: '0.1.57', DEVDRIVE_COMMIT: 'abcdef1234567' }

describe('serverVersion', () => {
  it('reports the version and commit baked into the image', () => {
    expect(serverVersion(env)).toEqual({
      version: '0.1.57',
      commit: 'abcdef1234567',
      minDesktop: MIN_DESKTOP,
    })
    expect(serverVersion({ DEVDRIVE_VERSION: 'v0.2.0' }).version).toBe('0.2.0')
    expect(serverVersion({ DEVDRIVE_VERSION: ' 0.2.1\n' }).version).toBe('0.2.1')
  })
  it('reports dev for source builds and ignores malformed values', () => {
    expect(serverVersion({})).toMatchObject({ version: 'dev', commit: 'unknown' })
    expect(serverVersion({ DEVDRIVE_VERSION: 'latest', DEVDRIVE_COMMIT: '<script>' })).toMatchObject({
      version: 'dev',
      commit: 'unknown',
    })
  })
})

describe('updateChecker', () => {
  it('offers a newer release with its notes', async () => {
    const fetch = vi.fn(async () => release())
    const status = await updateChecker({ fetch, env })()
    expect(status).toEqual({
      current: { version: '0.1.57', commit: 'abcdef1234567' },
      latest: {
        version: '0.1.60',
        url: 'https://github.com/' + RELEASE_REPO + '/releases/tag/v0.1.60',
        published: '2026-12-17T10:00:00Z',
      },
      available: true,
    })
    expect(fetch).toHaveBeenCalledWith(
      'https://api.github.com/repos/' + RELEASE_REPO + '/releases/latest',
      expect.objectContaining({ redirect: 'follow' }),
    )
  })
  it('offers nothing when up to date, newer, or a development build', async () => {
    const fetch = vi.fn(async () => release('v0.1.57'))
    expect((await updateChecker({ fetch, env })()).available).toBe(false)
    const older = vi.fn(async () => release('v0.1.2'))
    expect((await updateChecker({ fetch: older, env })()).available).toBe(false)
    const dev = await updateChecker({ fetch: vi.fn(async () => release()), env: {} })()
    expect(dev).toMatchObject({ available: false, latest: { version: '0.1.60' } })
  })
  it('never contacts GitHub when turned off', async () => {
    const fetch = vi.fn()
    const status = await updateChecker({ fetch, env: { ...env, DEVDRIVE_UPDATE_CHECK: '0' } })()
    expect(status).toMatchObject({ latest: null, available: false, problem: 'disabled' })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('reuses an answer for six hours', async () => {
    let t = 0
    const fetch = vi.fn(async () => release())
    const status = updateChecker({ fetch, env, now: () => t })
    await status()
    t = CHECK_INTERVAL - 1
    await status()
    expect(fetch).toHaveBeenCalledTimes(1)
    t = CHECK_INTERVAL
    await status()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('shares one request between simultaneous callers', async () => {
    const fetch = vi.fn(async () => release())
    const status = updateChecker({ fetch, env })
    await Promise.all([status(), status(), status()])
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('reports failures without throwing and retries after a short wait', async () => {
    let t = 0
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce(new Response('nope', { status: 503 }))
      .mockResolvedValueOnce(release('v0.1.61-beta'))
      .mockResolvedValueOnce(release('v0.1.61', { prerelease: true }))
      .mockResolvedValue(release())
    const status = updateChecker({ fetch, env, now: () => t })
    for (let i = 0; i < 4; i++) {
      expect(await status()).toMatchObject({ latest: null, available: false, problem: 'unreachable' })
      expect(await status()).toMatchObject({ problem: 'unreachable' })
      t += RETRY_INTERVAL
    }
    expect(await status()).toMatchObject({ available: true })
    expect(fetch).toHaveBeenCalledTimes(5)
  })
})
