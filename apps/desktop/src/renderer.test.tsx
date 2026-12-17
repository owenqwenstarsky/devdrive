// @vitest-environment jsdom
// The desktop renderer entry mounts the shared app into #root of index.html.
import { expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ roots: [] as Element[], rendered: [] as unknown[] }))
vi.mock('react-dom/client', () => ({
  createRoot: (el: Element) => {
    h.roots.push(el)
    return { render: (node: unknown) => h.rendered.push(node) }
  },
}))
vi.mock('../../../packages/features/src/App', () => ({ default: function App() {} }))

test('renders the app into the root element', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  await import('./renderer')
  const App = (await import('../../../packages/features/src/App')).default
  expect(h.roots).toEqual([document.getElementById('root')])
  expect(h.rendered).toHaveLength(1)
  expect((h.rendered[0] as { type: unknown }).type).toBe(App)
})
