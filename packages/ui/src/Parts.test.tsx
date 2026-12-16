// @vitest-environment jsdom
// CopyField: a refused clipboard is feedback, not an error.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { CopyField } from './Parts'
import { COPY_FAILED } from './platform'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})
function render() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  act(() => root!.render(<CopyField value="https://drive.example/git/a.git" label="clone URL" />))
  return el
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })

test('says Copied when the clipboard accepts the text', async () => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  const el = render()
  act(() => el.querySelector('button')!.click())
  await settle()
  expect(writeText).toHaveBeenCalledWith('https://drive.example/git/a.git')
  expect(el.querySelector('button')!.getAttribute('aria-label')).toBe('Copied')
})

test('selects the text for a manual copy when the clipboard is refused, without throwing', async () => {
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: {
      writeText: vi.fn(async () => {
        throw new DOMException('Write permission denied.', 'NotAllowedError')
      }),
    },
  })
  Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
  const el = render()
  act(() => el.querySelector('button')!.click())
  await settle()
  const button = el.querySelector('button')!
  expect(button.getAttribute('aria-label')).toBe(COPY_FAILED)
  expect(button.title).toBe(COPY_FAILED)
  expect(document.getSelection()?.toString()).toBe('https://drive.example/git/a.git')
  process.off('unhandledRejection', unhandled)
  expect(unhandled).not.toHaveBeenCalled()
})
