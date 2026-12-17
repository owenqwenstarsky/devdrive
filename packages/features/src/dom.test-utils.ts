// Shared helpers for the features and ui DOM tests: mounting with act, querying, user events, a
// <dialog> polyfill for jsdom and a fake JSON API behind fetch.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import type { Item, State } from '../../contracts/src/client'

export function item(over: Partial<Item> = {}): Item {
  return {
    id: 'x',
    name: 'x',
    owner: 'me',
    parent: null,
    head: 1,
    kind: 'file',
    size: 0,
    level: 3,
    updated: '2026-01-01T00:00:00Z',
    trashed: null,
    tags: [],
    star: false,
    ...over,
  }
}

export function state(items: Item[] = [], admin = false): State {
  return {
    instance: { name: 'DevDrive', banner: '', quota: 0, retention: 30 },
    me: { id: 'me', handle: 'me', email: 'me@example.com', admin },
    items,
    cursor: 0,
    next: null,
    usage: { max: 0, used: 0 },
  }
}

/** jsdom lacks modal dialogs; showModal/close just toggle `open`. Returns a restore function. */
export function polyfillDialog() {
  const proto = HTMLDialogElement.prototype
  const saved = {
    showModal: Object.getOwnPropertyDescriptor(proto, 'showModal'),
    close: Object.getOwnPropertyDescriptor(proto, 'close'),
  }
  proto.showModal = function () {
    this.open = true
  }
  proto.close = function () {
    this.open = false
  }
  return () => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(proto, k, d)
      else Reflect.deleteProperty(proto, k)
    }
  }
}

export type Call = { url: string; method: string; body: any; init?: RequestInit }

/**
 * Replaces fetch with a JSON API. `answer` gets each call and returns a body (sent as JSON with 200),
 * a Response, or throws. Calls are recorded in order.
 */
export function fakeApi(answer: (call: Call) => unknown) {
  const calls: Call[] = []
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    let body: any = init?.body
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body)
      } catch {
        // Keep the raw string.
      }
    }
    const call = { url: String(url), method: init?.method ?? 'GET', body, init }
    calls.push(call)
    const out = await answer(call)
    return out instanceof Response ? out : Response.json(out ?? {})
  })
  vi.stubGlobal('fetch', fetch)
  return { calls, fetch, posts: () => calls.filter((c) => c.method === 'POST').map((c) => c.body) }
}

export function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root: Root = createRoot(host)
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)
  const $$ = <T extends HTMLElement = HTMLElement>(selector: string) => [
    ...host.querySelectorAll<T>(selector),
  ]
  /** The first button (or `selector` match) whose text includes `text`. */
  const byText = <T extends HTMLElement = HTMLButtonElement>(text: string, selector = 'button') =>
    $$<T>(selector).find((b) => b.textContent?.includes(text))
  return {
    host,
    root,
    $,
    $$,
    byText,
    render: (node: ReactNode) => act(async () => root.render(node)),
    click: (el: HTMLElement | null | undefined) =>
      act(async () => {
        if (!el) throw Error('Nothing to click')
        el.click()
      }),
    submit: (form: HTMLFormElement | null | undefined) =>
      act(async () => {
        form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      }),
    change: (el: HTMLSelectElement | HTMLInputElement | null | undefined, value: string) =>
      act(async () => {
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement
        Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value)
        el!.dispatchEvent(
          new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
        )
      }),
    type: (el: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string) =>
      act(async () => {
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
        Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value)
        el!.dispatchEvent(new Event('input', { bubbles: true }))
      }),
    flush: () => act(async () => {}),
    unmount: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}
