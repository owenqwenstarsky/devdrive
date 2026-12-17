// @vitest-environment jsdom
// The floating selection toolbar: shown for focused text selections, built from registry commands,
// hidden while the pointer is down, dismissed with Escape.
import { act, useEffect, useReducer } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/react'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { Bold } from 'lucide-react'
import { CommandRegistry, type Command } from '../commands/registry'
import { FormatBar } from './FormatBar'
import { docExtensions } from './extensions'
import { click } from './editor.test-utils'
import { key, pointer, render, type Rendered } from './page.test-utils'
import { doc, p } from './testing'

let r: Rendered | null = null
let e: Editor
let host: HTMLElement
let registry: CommandRegistry
const ran: string[] = []

function cmd(id: string, extra: Partial<Command> = {}): Command {
  return { id, label: id.split('.')[1], scope: 'text', run: () => void ran.push(id), ...extra }
}

beforeEach(() => {
  ran.length = 0
  host = document.createElement('div')
  document.body.appendChild(host)
  e = new Editor({
    element: host,
    extensions: docExtensions(),
    content: doc(p('Hello world', 'a'), { type: 'horizontalRule' }),
  })
  // jsdom has no layout: the selection sits at a fixed place.
  e.view.coordsAtPos = () => ({ top: 300, bottom: 320, left: 100, right: 200 })
  registry = new CommandRegistry()
})
afterEach(async () => {
  await r?.unmount()
  r = null
  e.destroy()
  host.remove()
})

/** Re-renders on every transaction, like the editor's host component. */
function Bar({ editor, hidden }: { editor: Editor; hidden?: boolean }) {
  const [, tick] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    editor.on('transaction', tick)
    editor.on('blur', tick)
    return () => {
      editor.off('transaction', tick)
      editor.off('blur', tick)
    }
  }, [editor])
  return <FormatBar editor={editor} hidden={hidden} />
}

const bar = () => document.querySelector<HTMLElement>('.doc-format-bar')
async function selectFocused(from: number, to: number) {
  await act(async () => {
    e.view.focus()
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to)))
  })
}

describe('format bar', () => {
  it('shows enabled commands above a focused selection and runs them', async () => {
    registry.register([
      cmd('format.bold', { icon: Bold, shortcut: 'Mod+B', checked: () => true }),
      cmd('format.italic', { checked: () => 'mixed' }),
      cmd('format.underline', { checked: () => false }),
      cmd('format.strike', { hidden: true }),
      cmd('insert.link', { enabled: () => 'No link here' }),
      cmd('format.clear'),
    ])
    r = await render(<Bar editor={e} />, { registry })
    // No selection yet.
    expect(bar()).toBeNull()
    await selectFocused(1, 6)
    const b = bar()!
    expect(b.getAttribute('role')).toBe('toolbar')
    // 300 - 44, no scroll area.
    expect(b.style.top).toBe('256px')
    expect(b.style.left).toBe('20px')
    const buttons = [...b.querySelectorAll('button')]
    expect(buttons.map((x) => x.getAttribute('aria-label'))).toEqual([
      'bold',
      'italic',
      'underline',
      'clear',
    ])
    expect(buttons.map((x) => x.getAttribute('aria-pressed'))).toEqual(['true', 'mixed', 'false', null])
    expect(buttons[0].title).toMatch(/^bold \(.+B\)$/)
    // Commands without an icon show their label.
    expect(buttons[1].textContent).toBe('italic')
    expect(buttons[0].querySelector('svg')).not.toBeNull()
    await click(buttons[3])
    expect(ran).toEqual(['format.clear'])
  })

  it('hides while the pointer is down and after Escape until the selection changes', async () => {
    registry.register([cmd('format.bold')])
    r = await render(<Bar editor={e} />, { registry })
    await selectFocused(1, 6)
    expect(bar()).not.toBeNull()
    await act(async () => void pointer(e.view.dom, 'pointerdown'))
    expect(bar()).toBeNull()
    await act(async () => void pointer(window, 'pointerup'))
    expect(bar()).not.toBeNull()

    await act(async () => void key(bar()!, 'Escape'))
    expect(bar()).toBeNull()
    expect(e.isFocused).toBe(true)
    // Other keys keep it.
    await selectFocused(1, 4)
    await act(async () => void key(bar()!, 'a'))
    expect(bar()).not.toBeNull()
    // Mouse down on the bar keeps the editor selection.
    const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => void bar()!.dispatchEvent(md))
    expect(md.defaultPrevented).toBe(true)
  })

  it('stays hidden when told to, for node selections, unfocused editors and no runnable commands', async () => {
    registry.register([cmd('format.bold', { enabled: () => 'Not now' })])
    r = await render(<Bar editor={e} />, { registry })
    await selectFocused(1, 6)
    // The only command is disabled.
    expect(bar()).toBeNull()
    registry.register([cmd('format.italic')])
    await act(async () => registry.bump())
    expect(bar()).not.toBeNull()
    await r.rerender(<Bar editor={e} hidden />)
    expect(bar()).toBeNull()
    await r.rerender(<Bar editor={e} />)
    await act(async () => {
      e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, 13)))
    })
    expect(bar()).toBeNull()
    await selectFocused(1, 6)
    await act(async () => {
      ;(document.activeElement as HTMLElement).blur()
      e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 2, 6)))
    })
    expect(bar()).toBeNull()
  })

  it('goes below the selection near the top of the scroll area', async () => {
    registry.register([cmd('format.bold')])
    e.view.coordsAtPos = () => ({ top: 20, bottom: 40, left: 1000, right: 1100 })
    const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800)
    try {
      r = await render(<Bar editor={e} />, { registry })
      await selectFocused(1, 6)
      // No room above (20 - 44 < 8): below the selection; clamped to the right edge.
      expect(bar()!.style.top).toBe('48px')
      expect(bar()!.style.left).toBe('500px')
    } finally {
      width.mockRestore()
    }
  })
})
