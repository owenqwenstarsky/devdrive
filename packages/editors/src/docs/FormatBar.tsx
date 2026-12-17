// Selection-specific actions next to the selected text: emphasis, link, highlight and comment.
// Buttons come from the command registry so state, shortcuts and disabled reasons match the toolbar.
import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import { useRegistry, useRegistryVersion } from '../commands/registry'
import { formatShortcut } from '../commands/shortcuts'
import { useSelectionRect } from './LinkPopover'
import { anchorVisible, clampTop, EDGE, useScrollArea } from './viewport'

const IDS = [
  'format.bold',
  'format.italic',
  'format.underline',
  'format.strike',
  'insert.link',
  'insert.comment',
  'format.clear',
]

export function FormatBar({ editor, hidden }: { editor: Editor; hidden?: boolean }) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  const [pointerDown, setPointerDown] = useState(false)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const sel = editor.state.selection
  const show =
    !hidden && !sel.empty && !(sel instanceof NodeSelection) && !pointerDown && editor.isFocused
  const rect = useSelectionRect(editor, !sel.empty)
  const area = useScrollArea(editor, !sel.empty)
  useEffect(() => {
    const dom = editor.view.dom
    const down = () => setPointerDown(true)
    const up = () => setPointerDown(false)
    dom.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up)
    return () => {
      dom.removeEventListener('pointerdown', down)
      window.removeEventListener('pointerup', up)
    }
  }, [editor])
  const key = sel.from + ':' + sel.to
  // Hidden while the selection is scrolled out of the document's scroll area.
  if (!show || !rect || dismissed === key || !anchorVisible(rect, area)) return null
  const commands = IDS.map((id) => registry.get(id)).filter(
    (c) => c && !c.hidden && registry.state(c) === true,
  )
  if (!commands.length) return null
  // Above the selection, or below it when there is no room under the top of the scroll area.
  const min = area ? area.top + EDGE : 8
  const top = clampTop(rect.top - 44 < min ? rect.bottom + 8 : rect.top - 44, area, 40)
  return (
    <div
      className="doc-popover doc-format-bar"
      role="toolbar"
      aria-label="Selection formatting"
      style={{
        top,
        left: Math.max(8, Math.min((rect.left + rect.right) / 2 - 130, window.innerWidth - 300)),
      }}
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          setDismissed(key)
          editor.view.focus()
        }
      }}
    >
      {commands.map((c) => {
        const Icon = c!.icon
        const checked = c!.checked?.()
        return (
          <button
            key={c!.id}
            type="button"
            className="flat icon"
            aria-label={c!.label}
            title={c!.label + (c!.shortcut ? ' (' + formatShortcut(c!.shortcut) + ')' : '')}
            aria-pressed={c!.checked ? (checked === 'mixed' ? 'mixed' : !!checked) : undefined}
            onClick={() => void registry.run(c!.id)}
          >
            {Icon ? <Icon size={16} /> : c!.label}
          </button>
        )
      })}
    </div>
  )
}
