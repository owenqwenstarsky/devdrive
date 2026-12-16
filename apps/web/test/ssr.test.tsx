// @vitest-environment node
// Next server-renders the catch-all page (and loads every client module it reaches) in Node, where
// window, document and DOMParser do not exist. A module that touches them at import time, or a render
// that reads them, only fails in production. Load the shared UI in plain Node and render the app.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { renderToString } from 'react-dom/server'

const root = join(import.meta.dirname, '../../../packages')
const modules = ['contracts', 'editors', 'features', 'ui'].flatMap((pkg) =>
  readdirSync(join(root, pkg, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test(-utils)?\.tsx?$|\.d\.ts$/.test(f))
    .map((f) => join(root, pkg, 'src', f)),
)

test('shared UI modules load without browser globals', async () => {
  expect(typeof window).toBe('undefined')
  expect(modules.length).toBeGreaterThan(50)
  const failures: string[] = []
  for (const path of modules)
    await import(path).catch((e: unknown) => failures.push(path + ': ' + String(e)))
  expect(failures).toEqual([])
}, 60_000)

test('the app page renders on the server', async () => {
  const { default: Page } = await import('../app/[[...screen]]/page')
  const html = renderToString(<Page />)
  expect(html).toContain('brand')
})
