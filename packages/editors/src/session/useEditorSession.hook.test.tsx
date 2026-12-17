// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fixtures } from '../fixtures'
import { set } from '../model/ops'
import type { SheetFile } from '../model/v2'
import { Journal } from './journal'
import { useEditorSession, type SessionController, type SessionOptions } from './useEditorSession'
import type { EditorHost } from './types'
import { FakeServer, host, item } from './session.test-utils'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let el: HTMLDivElement | null = null
let controller: SessionController | null = null

function Harness({ h, options }: { h: EditorHost; options: SessionOptions }) {
  const c = useEditorSession(h, options)
  controller = c
  const s = c.getSnapshot()
  return (
    <div>
      <span data-id="phase">{s.phase.kind}</span>
      <span data-id="save">{s.save.kind}</span>
      <span data-id="name">{c.host.item.name}</span>
      <button data-id="undo" disabled={!s.canUndo} onClick={() => c.undo()}>
        {s.undoLabel ?? 'Undo'}
      </button>
    </div>
  )
}

const text = (id: string) => el!.querySelector(`[data-id="${id}"]`)!.textContent

beforeEach(() => {
  vi.useFakeTimers()
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})
afterEach(() => {
  act(() => root?.unmount())
  el?.remove()
  root = null
  controller = null
  vi.useRealTimers()
})

describe('useEditorSession', () => {
  test('loads on mount, re-renders on changes, follows the latest host and closes on unmount', async () => {
    const server = new FakeServer(item(), JSON.stringify(fixtures.sheet.existing))
    const options: SessionOptions = {
      transport: server,
      journal: Journal.memory(),
      origin: 'https://drive.test',
      device: 'Test',
      legacyStorage: null,
      channel: () => null,
      window: null,
      sessionId: 'tab-1',
    }
    const h = host(server.x)
    act(() => root!.render(<Harness h={h} options={options} />))
    expect(text('phase')).toBe('loading')
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    expect(text('phase')).toBe('ready')
    const first = controller!

    const m = first.getSnapshot().model as SheetFile
    const t = m.tabs[0]
    act(() =>
      first.apply({
        ops: [set(['tabs', t.id, 'cells', t.rows[0] + ':' + t.cols[0]], { v: 'x' })],
        label: 'Type',
      }),
    )
    expect(text('save')).toBe('editing')
    expect(text('undo')).toBe('Type')
    const undo = el!.querySelector<HTMLButtonElement>('[data-id="undo"]')!
    expect(undo.disabled).toBe(false)
    act(() => undo.click())
    expect(undo.disabled).toBe(true)

    // A new host object (for example after a refresh) is picked up without a new controller.
    const renamed = { ...h, item: { ...h.item, name: 'Renamed' } }
    act(() => root!.render(<Harness h={renamed} options={options} />))
    expect(controller).toBe(first)
    expect(text('name')).toBe('Renamed')

    // Unmount closes the controller: pending drafts are never sent.
    act(() => root!.unmount())
    root = null
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.ops('draft')).toHaveLength(0)
  })
})
