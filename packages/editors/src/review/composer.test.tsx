// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Member } from '../../../contracts/src/client'
import { Composer } from './Composer'
import { cleanup, key, mouse, render, settle, submit, type } from '../shell/dom.test-utils'

const members: Member[] = [
  { id: 'u1', handle: 'ann', level: 3, comment: true },
  { id: 'u2', handle: 'ben', email: 'ben@example.test', level: 2, comment: true },
]

afterEach(cleanup)

describe('Composer', () => {
  test('a pointer press on a suggestion inserts it and keeps focus in the field', async () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
    const v = await render(
      <Composer members={members} label="Reply" submitLabel="Reply" onSubmit={() => {}} />,
    )
    const field = v.$<HTMLTextAreaElement>('textarea')!
    await type(field, 'Hi @b')
    field.setSelectionRange(5, 5)
    const option = v.$('[role=option]')!
    expect(option.textContent).toContain('ben@example.test')
    await mouse(option, 'mousedown')
    expect(field.value).toBe('Hi @ben ')
    for (const f of frames.splice(0)) f(0)
    expect(document.activeElement).toBe(field)
    expect(field.selectionStart).toBe(8)
    vi.unstubAllGlobals()
  })

  test('Tab and ArrowUp choose suggestions; composing input is ignored', async () => {
    const v = await render(
      <Composer members={members} label="Reply" submitLabel="Reply" onSubmit={() => {}} />,
    )
    const field = v.$<HTMLTextAreaElement>('textarea')!
    await type(field, '@')
    await key(field, 'ArrowUp')
    expect(v.$('[role=option][aria-selected=true]')!.textContent).toContain('@ben')
    await key(field, 'Enter', { isComposing: true })
    expect(field.value).toBe('@')
    await key(field, 'Tab')
    expect(field.value).toBe('@ben ')
  })

  test('Escape without a cancel handler does nothing', async () => {
    const v = await render(
      <Composer members={members} label="Reply" submitLabel="Reply" onSubmit={() => {}} />,
    )
    const field = v.$<HTMLTextAreaElement>('textarea')!
    await type(field, 'Hi @b and more')
    // The caret is at the end: no mention query.
    expect(field.getAttribute('aria-expanded')).toBe('false')
    const ev = await key(field, 'Escape')
    expect(ev.defaultPrevented).toBe(false)
  })

  test('empty text never submits; a failed submit keeps the text and shows the error', async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error('')).mockResolvedValueOnce(undefined)
    const v = await render(
      <Composer members={members} label="Reply" submitLabel="Post" onSubmit={onSubmit} />,
    )
    const form = v.$<HTMLFormElement>('form')!
    await submit(form)
    expect(onSubmit).not.toHaveBeenCalled()
    const field = v.$<HTMLTextAreaElement>('textarea')!
    await type(field, 'Hello')
    await submit(form)
    expect(v.$('[role=alert]')!.textContent).toBe('Couldn’t post. Try again.')
    expect(field.value).toBe('Hello')
    await submit(form)
    await settle()
    expect(field.value).toBe('')
    expect(v.$('[role=alert]')).toBeNull()
  })
})
