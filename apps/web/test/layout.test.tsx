// @vitest-environment node
// The root layout: document language, font variables and metadata.
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

vi.mock('geist/font/sans', () => ({ GeistSans: { variable: 'font-sans-var' } }))
vi.mock('geist/font/mono', () => ({ GeistMono: { variable: 'font-mono-var' } }))
const { default: Layout, metadata } = await import('../app/layout')

test('renders the page inside an English document with both font variables', () => {
  const html = renderToStaticMarkup(
    <Layout>
      <main>content</main>
    </Layout>,
  )
  expect(html).toMatch(/^<html lang="en" class="font-sans-var font-mono-var">/)
  expect(html).toContain('<body><main>content</main></body>')
  expect(metadata).toEqual({ title: 'DevDrive' })
})
