// @vitest-environment jsdom
// Code view: line numbers, syntax highlighting by extension, and plain text for unknown or huge files.
import { afterEach, expect, it } from 'vitest'
import { mount } from '../../features/src/dom.test-utils'
import { Code } from './Code'

let ui: ReturnType<typeof mount>
afterEach(async () => {
  await ui.unmount()
})
async function show(filename: string, text: string) {
  ui = mount()
  await ui.render(<Code filename={filename} text={text} />)
  const [numbers, code] = ui.$$('pre')
  return { numbers, code }
}

it('highlights a known language and numbers every line', async () => {
  const { numbers, code } = await show('src/Main.TS', 'const a = 1\n// done\n')
  expect(numbers.getAttribute('aria-hidden')).toBe('true')
  expect(numbers.textContent).toBe('1\n2\n3')
  expect(code.textContent).toBe('const a = 1\n// done\n')
  expect(code.querySelector('.hljs-keyword')!.textContent).toBe('const')
  expect(code.querySelector('.hljs-number')!.textContent).toBe('1')
  expect(code.querySelector('.hljs-comment')!.textContent).toBe('// done')
})

it('shows unknown languages and very large files as plain text', async () => {
  let view = await show('notes.unknownext', 'const a = 1')
  expect(view.code.querySelector('span')).toBeNull()
  expect(view.code.textContent).toBe('const a = 1')
  await ui.unmount()
  view = await show('LICENSE', 'MIT {x}')
  expect(view.code.querySelector('span')).toBeNull()
  await ui.unmount()
  const big = 'let x = 1\n'.repeat(26215)
  view = await show('big.js', big)
  expect(big.length).toBeGreaterThan(262144)
  expect(view.code.querySelector('span')).toBeNull()
  expect(view.code.textContent).toBe(big)
})
