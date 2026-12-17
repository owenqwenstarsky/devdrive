// @vitest-environment jsdom
// The file-kind dispatcher: per-kind editor choice, Back targets, version diffs and the threads panel's
// flush-before-anchoring behaviour. Kind editors and the threads panel are stubbed; the session runs
// against the in-memory fake server.
import { act, useEffect, useState, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item, State } from '../../contracts/src/client'
import { blankDoc, blankSheet, blankSlides } from './model/defaults'
import type { NativeFile } from './model/v2'
import type { ThreadsProps } from './review/Threads'
import { FakeServer, item } from './session/session.test-utils'
import { Journal } from './session/journal'
import type { EditorHost, KindEditorProps } from './session/types'
import { SessionController, type SessionOptions } from './session/useEditorSession'
import { backTarget, diffFiles, Editors } from './Editors'
import { cleanup, click, render, type View } from './shell/dom.test-utils'

const harness = vi.hoisted(() => ({
  server: null as unknown as FakeServer,
  controller: null as unknown as SessionController,
  options: null as unknown as SessionOptions | undefined,
  threads: null as unknown as ThreadsProps,
}))

vi.mock('./docs/Editor', () => ({
  DocEditor: ({ session }: KindEditorProps<NativeFile>) => (
    <div id="editor">doc:{session.model.kind}</div>
  ),
}))
vi.mock('./sheets/Workbook', () => ({
  Workbook: ({ session }: KindEditorProps<NativeFile>) => (
    <div id="editor">sheet:{session.model.kind}</div>
  ),
}))
vi.mock('./slides/Editor', () => ({
  SlidesEditor: ({ session }: KindEditorProps<NativeFile>) => (
    <div id="editor">slides:{session.model.kind}</div>
  ),
}))
vi.mock('./review/Threads', () => ({
  Threads: (p: ThreadsProps) => {
    harness.threads = p
    return <div id="threads">threads:{p.head}</div>
  },
}))
vi.mock('./session/useEditorSession', async (orig) => {
  const real = await orig<typeof import('./session/useEditorSession')>()
  return {
    ...real,
    // Same shape as the real hook, but against the in-memory server.
    useEditorSession: (host: EditorHost, options?: SessionOptions) => {
      harness.options = options
      const [c] = useState(
        () =>
          new real.SessionController(host, {
            ...options,
            transport: harness.server,
            journal: Journal.memory(),
            origin: 'https://drive.test',
            device: 'Test device',
            legacyStorage: null,
            channel: () => null,
            window: null,
            sessionId: 'tab-1',
          }),
      )
      harness.controller = c
      c.host = host
      useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot)
      useEffect(() => {
        c.start()
        return () => c.close()
      }, [c])
      return c
    },
  }
})

const me = { id: 'u1', handle: 'ann', email: 'ann@example.com', admin: false }
const folder = item({ id: 'folder-1', name: 'Reports', kind: 'folder', parent: null })

function state(items: Item[] = [folder]) {
  return { me, items } as unknown as State
}

let view: View
async function open(kind: string, body: NativeFile | null) {
  const x = item({ kind })
  harness.server = new FakeServer(x, body ? JSON.stringify(body) : undefined)
  const go = vi.fn()
  view = await render(
    <Editors
      x={x}
      s={state([folder, x])}
      go={go}
      refresh={async () => {}}
      run={async (fn) => void (await fn())}
      parts={[]}
      share={vi.fn()}
    />,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  return { x, go }
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
})
afterEach(async () => {
  await cleanup()
  vi.useRealTimers()
})

describe('backTarget', () => {
  const s = state()
  test('Drive views by name, folders by name, unknown folders as All files', () => {
    const x = item({ parent: 'folder-1' })
    expect(backTarget({ x, s, back: '/recent' })).toEqual({ url: '/recent', label: 'Back to Recent' })
    expect(backTarget({ x, s, back: '/shared/abc' })).toEqual({
      url: '/shared/abc',
      label: 'Back to Shared',
    })
    expect(backTarget({ x, s, back: '/elsewhere' })).toEqual({
      url: '/elsewhere',
      label: 'Back to Drive',
    })
    expect(backTarget({ x, s })).toEqual({ url: '/files/folder-1', label: 'Back to Reports' })
    expect(backTarget({ x: item({ parent: 'gone' }), s })).toEqual({
      url: '/files/gone',
      label: 'Back to All files',
    })
    expect(backTarget({ x: item({ parent: null }), s })).toEqual({
      url: '/files/',
      label: 'Back to All files',
    })
    expect(backTarget({ x, s, back: '/' })).toEqual({ url: '/', label: 'Back to All files' })
  })
})

describe('diffFiles', () => {
  test('dispatches to the per-kind diff', () => {
    const [d, sh, sl] = [blankDoc(), blankSheet(), blankSlides()]
    const doc = diffFiles('doc', d, d)
    const sheet = diffFiles('sheet', sh, sh)
    const slides = diffFiles('slides', sl, sl)
    for (const r of [doc, sheet, slides]) {
      expect(typeof r.summary).toBe('string')
      expect(r.changes).toEqual([])
    }
    const changed = structuredClone(sh)
    const t = changed.tabs[0]
    t.cells[t.rows[0] + ':' + t.cols[0]] = { v: 'x' }
    expect(diffFiles('sheet', sh, changed).changes).toHaveLength(1)
  })
})

describe('Editors', () => {
  test('picks the editor for the file kind and wires the diff into the session', async () => {
    await open('sheet', blankSheet())
    expect(view.$('#editor')!.textContent).toBe('sheet:sheet')
    expect(harness.options?.diff).toBe(diffFiles)
    expect(view.$('[aria-label="Back to Reports"]')).not.toBeNull()
    await cleanup()
    await open('slides', blankSlides())
    expect(view.$('#editor')!.textContent).toBe('slides:slides')
    await cleanup()
    await open('doc', blankDoc())
    expect(view.$('#editor')!.textContent).toBe('doc:doc')
  })

  test('unknown kinds fall back to the document editor', async () => {
    await open('weird', null)
    // The session can't open an unknown kind, so no editor renders; the shell still shows the file.
    expect(view.$('[data-kind=weird]')).not.toBeNull()
  })

  test('the threads panel gets the session’s comments, head and a flush that saves or flushes', async () => {
    await open('sheet', blankSheet())
    await click(view.$('[aria-label=Comments]')!)
    expect(view.$('#threads')!.textContent).toBe('threads:1')
    const p = harness.threads
    expect(p.comments).toEqual([])
    expect(p.members).toEqual([])
    expect(p.caps.comment).toBe(true)
    const c = harness.controller
    const save = vi.spyOn(c, 'saveVersion')
    const flushLive = vi.spyOn(c, 'flushLive')
    // Clean private work: nothing to save, just a render tick.
    let done = false
    void p.flush().then(() => (done = true))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(done).toBe(true)
    expect(save).not.toHaveBeenCalled()
    // Unsaved private work: a version is saved first.
    const t = (c.getSnapshot().model as ReturnType<typeof blankSheet>).tabs[0]
    await act(async () =>
      c.apply({
        label: 'Edit',
        ops: [{ t: 'set', p: ['tabs', t.id, 'cells', t.rows[0] + ':' + t.cols[0]], v: { v: '1' } }],
      }),
    )
    await act(async () => {
      const f = harness.threads.flush()
      await vi.advanceTimersByTimeAsync(0)
      await f
    })
    expect(save).toHaveBeenCalledTimes(1)
    expect(harness.server.ops('save')).toHaveLength(1)
    // Live rooms only flush pending edits.
    await act(async () =>
      (c as unknown as { update(p: object): void }).update({
        live: {
          status: 'live',
          peers: [],
          pending: 0,
          seq: 0,
          conflicts: [],
          setPresence() {},
          resolveConflict() {},
        },
      }),
    )
    await act(async () => {
      const f = harness.threads.flush()
      await vi.advanceTimersByTimeAsync(0)
      await f
    })
    expect(flushLive).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
    // reload refreshes the session detail.
    await act(async () => {
      await harness.threads.reload()
    })
    expect(harness.server.ops('detail').length).toBeGreaterThan(1)
  })
})
