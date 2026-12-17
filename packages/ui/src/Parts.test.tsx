// @vitest-environment jsdom
// CopyField: a refused clipboard is feedback, not an error.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
  Avatar,
  CopyField,
  day,
  Notice,
  SizeInput,
  splitBytes,
  toBytes,
  useInstanceOrigin,
  when,
} from './Parts'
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

test('size amounts round-trip through bytes in the largest whole unit', () => {
  expect(splitBytes(53687091200)).toEqual({ amount: '50', unit: 'GB' })
  expect(splitBytes(1.5 * 1024 ** 4)).toEqual({ amount: '1.5', unit: 'TB' })
  expect(splitBytes(512 * 1024)).toEqual({ amount: '0.5', unit: 'MB' })
  expect(splitBytes(0)).toEqual({ amount: '0', unit: 'GB' })
  expect(splitBytes(null)).toEqual({ amount: '', unit: 'GB' })
  expect(toBytes('50', 'GB')).toBe('53687091200')
  expect(toBytes('0', 'TB')).toBe('0')
  expect(toBytes('', 'GB')).toBe('')
  expect(toBytes('-1', 'GB')).toBe('')
})

test('SizeInput submits bytes under its name as the amount or unit changes', () => {
  const el = document.createElement('form')
  document.body.appendChild(el)
  root = createRoot(el)
  act(() => root!.render(<SizeInput name="quota" defaultValue={1024 ** 3} label="Quota" />))
  const value = () => new FormData(el).get('quota')
  expect(value()).toBe(String(1024 ** 3))
  const amount = el.querySelector<HTMLInputElement>('[aria-label=Quota]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '2')
    amount.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(value()).toBe(String(2 * 1024 ** 3))
  const unit = el.querySelector<HTMLSelectElement>('[aria-label="Quota unit"]')!
  act(() => {
    unit.value = 'TB'
    unit.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(value()).toBe(String(2 * 1024 ** 4))
})

test('Notice runs its action once, then closes; it also closes on its own', () => {
  vi.useFakeTimers()
  try {
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    const close = vi.fn(),
      undo = vi.fn()
    act(() =>
      root!.render(
        <Notice close={close} action={{ label: 'Undo', run: undo }} timeout={5000}>
          Moved to trash
        </Notice>,
      ),
    )
    expect(el.querySelector('[role=status]')!.textContent).toContain('Moved to trash')
    act(() => el.querySelector<HTMLButtonElement>('button')!.click())
    expect(undo).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(5000))
    expect(close).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('Avatar shows two letters or digits of a name, or ? when there are none', () => {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  act(() =>
    root!.render(
      <>
        <Avatar name="bob@example.com" />
        <Avatar name="7-up" />
        <Avatar name="—" />
      </>,
    ),
  )
  expect([...el.querySelectorAll('.avatar-sm')].map((a) => a.textContent)).toEqual(['bo', '7u', '?'])
})

test('dates are formatted when valid and shown as given otherwise', () => {
  const at = '2026-12-16T14:30:00Z'
  expect(when(at)).toBe(
    new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
  )
  expect(day(at)).toBe(new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' }))
  expect(when('not a date')).toBe('not a date')
  expect(day('soon')).toBe('soon')
})

test('useInstanceOrigin resolves the desktop instance, and ignores it after unmounting', async () => {
  let resolve!: (url: string) => void
  window.desktop = {
    instance: () => new Promise<string>((r) => (resolve = r)),
    connect: vi.fn(),
    logout: vi.fn(),
    sync: vi.fn(),
  }
  const seen: string[] = []
  function Probe() {
    seen.push(useInstanceOrigin())
    return null
  }
  try {
    const el = document.createElement('div')
    root = createRoot(el)
    act(() => root!.render(<Probe />))
    expect(seen).toEqual([''])
    await act(async () => resolve('https://drive.example.com/'))
    expect(seen.at(-1)).toBe('https://drive.example.com')
    act(() => root!.render(<Probe key="again" />))
    act(() => root!.unmount())
    root = null
    const count = seen.length
    await act(async () => resolve('https://other.example.com'))
    expect(seen.length).toBe(count)
  } finally {
    delete window.desktop
  }
})
