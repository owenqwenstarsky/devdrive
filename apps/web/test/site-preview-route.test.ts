// @vitest-environment node
// The site editor's preview frame page, served with a published site's sandbox and headers.
import { expect, test } from 'vitest'
import { siteHeaders, SITE_CSP } from '../../../packages/sites/src/headers'
import { PREVIEW_PAGE, PREVIEW_PATH } from '../../../packages/sites/src/preview'
import { GET } from '../app/site-preview/route'

test('the preview page is served where the editor loads it, sandboxed like a published site', async () => {
  expect(PREVIEW_PATH).toBe('/site-preview')
  const res = GET()
  expect(res.status).toBe(200)
  expect(await res.text()).toBe(PREVIEW_PAGE)
  expect(Object.fromEntries(res.headers)).toEqual(siteHeaders())
  expect(res.headers.get('content-security-policy')).toBe(SITE_CSP)
})
