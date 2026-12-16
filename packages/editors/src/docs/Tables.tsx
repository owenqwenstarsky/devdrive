// Table controls shown while the caret is in a table: row and column handles (select the row or
// column and open its actions) and a compact bar for merging, fill, borders and deletion. Column
// resizing comes from the table extension's resize handles.
import { GripHorizontal, GripVertical, MoreHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { CellSelection } from '@tiptap/pm/tables'
import { useRegistry, useRegistryVersion } from '../commands/registry'
import { inTable } from './commands'
import { useSelectionRect } from './LinkPopover'
import { anchorVisible, EDGE, useScrollArea } from './viewport'

type Rects = { table: DOMRect; cell: DOMRect } | null

function currentRects(editor: Editor): Rects {
  try {
    const { node } = editor.view.domAtPos(editor.state.selection.from)
    const el = (node.nodeType === 1 ? (node as HTMLElement) : node.parentElement)?.closest('td, th')
    const table = el?.closest('table')
    if (!el || !table) return null
    return { table: table.getBoundingClientRect(), cell: el.getBoundingClientRect() }
  } catch {
    return null
  }
}

const ROW = ['table.addRowBefore', 'table.addRowAfter', 'table.deleteRow', 'table.toggleHeaderRow']
const COL = [
  'table.addColumnBefore',
  'table.addColumnAfter',
  'table.deleteColumn',
  'table.toggleHeaderColumn',
]
const MORE = ['table.mergeCells', 'table.splitCell', 'table.deleteTable']
const FILLS = ['none', '#f3f4f6', '#fde68a', '#bbf7d0', '#bfdbfe', '#fecaca', '#e9d5ff']

export function TableControls({ editor, editable }: { editor: Editor; editable: boolean }) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  useSelectionRect(editor) // re-render on selection, edits and scroll
  const area = useScrollArea(editor, editable && inTable(editor.state))
  const [menu, setMenu] = useState<'row' | 'col' | 'more' | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(null)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [menu])
  if (!editable || !inTable(editor.state)) return null
  const rects = currentRects(editor)
  if (!rects) return null
  const { table, cell } = rects
  // Hidden while the caret's cell is scrolled out of the document's scroll area. When the top of the
  // table is scrolled away, the column handle, bar and their menus move down with the visible top so
  // they never cover the editor toolbar above the scroll area.
  if (!anchorVisible(cell, area)) return null
  const shift = area ? Math.max(0, area.top + EDGE - (table.top - 34)) : 0
  const rowTop = area
    ? Math.max(area.top + EDGE, Math.min(cell.top + cell.height / 2 - 12, area.bottom - 24 - EDGE))
    : cell.top + cell.height / 2 - 12
  const selectAxis = (axis: 'row' | 'col') => {
    const $cell =
      editor.state.selection instanceof CellSelection ? editor.state.selection.$anchorCell : null
    const pos =
      $cell?.pos ??
      (() => {
        const $p = editor.state.selection.$from
        for (let d = $p.depth; d > 0; d--)
          if (/^table(Cell|Header)$/.test($p.node(d).type.name)) return $p.before(d)
        return null
      })()
    if (pos === null) return
    const $c = editor.state.doc.resolve(pos)
    const sel = axis === 'row' ? CellSelection.rowSelection($c) : CellSelection.colSelection($c)
    editor.view.dispatch(editor.state.tr.setSelection(sel))
  }
  const list = (ids: string[]) =>
    ids
      .map((id) => registry.get(id))
      .filter((c) => c && !c.hidden)
      .map((c) => {
        const state = registry.state(c!)
        return (
          <button
            key={c!.id}
            type="button"
            role="menuitem"
            disabled={state !== true}
            title={state === true ? undefined : state}
            onClick={() => {
              void registry.run(c!.id)
              setMenu(null)
            }}
          >
            {c!.label}
            {c!.checked && c!.checked() === true ? ' ✓' : ''}
          </button>
        )
      })
  const fill = registry.get('table.fill')
  const borders = registry.get('table.borders')
  return (
    <div
      ref={ref}
      className="doc-table-controls"
      onMouseDown={(e) => e.target instanceof HTMLButtonElement && e.preventDefault()}
    >
      <button
        type="button"
        className="doc-table-handle is-row"
        style={{ top: rowTop, left: table.left - 26 }}
        aria-label="Row actions"
        aria-haspopup="menu"
        aria-expanded={menu === 'row'}
        onClick={() => {
          selectAxis('row')
          setMenu(menu === 'row' ? null : 'row')
        }}
      >
        <GripVertical size={14} />
      </button>
      <button
        type="button"
        className="doc-table-handle is-col"
        style={{ top: table.top - 26 + shift, left: cell.left + cell.width / 2 - 12 }}
        aria-label="Column actions"
        aria-haspopup="menu"
        aria-expanded={menu === 'col'}
        onClick={() => {
          selectAxis('col')
          setMenu(menu === 'col' ? null : 'col')
        }}
      >
        <GripHorizontal size={14} />
      </button>
      <div
        className="doc-table-bar"
        style={{ top: table.top - 34 + shift, left: Math.max(8, table.right - 230) }}
      >
        {fill && (
          <span className="doc-swatches" role="group" aria-label="Cell background">
            {FILLS.map((c) => (
              <button
                key={c}
                type="button"
                className="doc-swatch"
                style={{ background: c === 'none' ? 'transparent' : c }}
                aria-label={c === 'none' ? 'No fill' : 'Fill ' + c}
                aria-pressed={fill.value?.() === c}
                onClick={() => void registry.run('table.fill', c)}
              />
            ))}
          </span>
        )}
        {borders && (
          <select
            aria-label="Table borders"
            value={borders.value?.() ?? 'all'}
            onChange={(e) => void registry.run('table.borders', e.target.value)}
          >
            {borders.options?.().map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="flat icon"
          aria-label="More table actions"
          aria-haspopup="menu"
          aria-expanded={menu === 'more'}
          onClick={() => setMenu(menu === 'more' ? null : 'more')}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
      {menu && (
        <div
          className="doc-popover doc-menu"
          role="menu"
          style={
            menu === 'row'
              ? {
                  top: area ? Math.max(area.top + EDGE, cell.top) : cell.top,
                  left: table.left - 26 - 190 > 8 ? table.left - 216 : table.left + 8,
                }
              : menu === 'col'
                ? { top: table.top - 26 + 28 + shift, left: cell.left }
                : { top: table.top - 4 + shift, left: Math.max(8, table.right - 200) }
          }
          onKeyDown={(e) => e.key === 'Escape' && setMenu(null)}
        >
          {list(menu === 'row' ? ROW : menu === 'col' ? COL : MORE)}
        </div>
      )}
    </div>
  )
}
