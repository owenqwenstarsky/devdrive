// Docs commands: one registry entry per action, driving menus, toolbar, command search, context
// menus and shortcuts. Each command reads the live selection for its checked/mixed state and value.
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  BookMarked,
  Bookmark as BookmarkIcon,
  Code,
  Code2,
  Eraser,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Indent as IndentIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  Minus,
  Outdent,
  PaintRoller,
  Printer,
  Quote,
  Redo2,
  Ruler,
  Strikethrough,
  Subscript as SubIcon,
  Superscript as SupIcon,
  Table2,
  Underline,
  Undo2,
  Type,
  FileDiff,
  Footprints,
  MessageSquarePlus,
  PenLine,
  Check,
  X,
  ScrollText,
  Columns2,
} from 'lucide-react'
import type { Editor } from '@tiptap/react'
import type { Mark, Node as PMNode } from '@tiptap/pm/model'
import { TextSelection, NodeSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import type { Command } from '../commands/registry'
import { newId } from '../model/ids'
import { set, type Op } from '../model/ops'
import type { DocFile, PageSetup, ParagraphStyle } from '../model/v2'
import {
  changeIndent,
  FONTS,
  FONT_SIZES,
  TEXTBLOCKS,
  toHex,
  toPoints,
  type ImageAttrs,
} from './extensions'
import {
  currentStyle,
  resolvedStyle,
  setTextblockStyle,
  STYLE_LABELS,
  styleFromSelection,
  styleKeyOf,
  type StyleKey,
} from './styles'
import { SUGGESTION_MARKS } from './suggestionsCore'
import { findSuggestions } from './Suggestions'

/* ───────────────────────── Selection state ───────────────────────── */

/** true when every selected character has the mark, 'mixed' when some do. */
export function markActive(state: EditorState, name: string): boolean | 'mixed' {
  const type = state.schema.marks[name]
  if (!type) return false
  const sel = state.selection
  if (sel.empty) return !!type.isInSet(state.storedMarks ?? sel.$from.marks())
  let all = true,
    any = false
  for (const r of sel.ranges)
    state.doc.nodesBetween(r.$from.pos, r.$to.pos, (node) => {
      if (!node.isText) return true
      const has = !!type.isInSet(node.marks)
      any ||= has
      all &&= has
      return false
    })
  return any && all ? true : any ? 'mixed' : false
}

/** Attribute values of the selected textblocks: the common value, or MIXED. */
export const MIXED = Symbol('mixed')
export function blockAttr(
  state: EditorState,
  attr: string,
  fallback: (node: PMNode) => unknown = () => null,
) {
  const values = new Set<unknown>()
  const { from, to } = state.selection
  state.doc.nodesBetween(from, to, (node) => {
    if (!node.isTextblock) return true
    values.add(node.attrs[attr] ?? fallback(node))
    return false
  })
  if (values.size > 1) return MIXED
  return values.size ? [...values][0] : null
}

/** A textStyle/highlight attribute across the selection ('' when mixed). */
/** Font sizes are stored as '11pt' (as DOCX import writes them); controls show plain points. */
const sizeValue = (v: string) => (v ? String(toPoints(v) ?? v) : v)

export function inlineValue(
  state: EditorState,
  mark: string,
  attr: string,
  fallback: (block: PMNode) => string,
): string {
  const type = state.schema.marks[mark]
  const values = new Set<string>()
  const sel = state.selection
  const read = (marks: readonly Mark[], block: PMNode) => {
    const v = type?.isInSet(marks)?.attrs[attr]
    values.add(v === null || v === undefined || v === '' ? fallback(block) : String(v))
  }
  if (sel.empty) read(state.storedMarks ?? sel.$from.marks(), sel.$from.parent)
  else
    for (const r of sel.ranges)
      state.doc.nodesBetween(r.$from.pos, r.$to.pos, (node, _pos, parent) => {
        if (node.isText) read(node.marks, parent ?? node)
        return !node.isText
      })
  return values.size === 1 ? [...values][0] : ''
}

/** Merge attributes into the textStyle mark of every selected text node (or the stored marks). */
export function applyTextStyle(state: EditorState, patch: Record<string, unknown>): Transaction {
  const type = state.schema.marks.textStyle
  const tr = state.tr
  const merged = (attrs: Record<string, unknown> | undefined) => {
    const next = { ...attrs, ...patch }
    return Object.values(next).some((v) => v !== null && v !== undefined && v !== '') ? next : null
  }
  const sel = state.selection
  if (sel.empty) {
    const marks = state.storedMarks ?? sel.$from.marks()
    const next = merged(type.isInSet(marks)?.attrs)
    const rest = type.removeFromSet(marks)
    tr.setStoredMarks(next ? type.create(next).addToSet(rest) : rest)
    return tr
  }
  for (const r of sel.ranges)
    state.doc.nodesBetween(r.$from.pos, r.$to.pos, (node, pos) => {
      if (!node.isText) return true
      const s = Math.max(pos, r.$from.pos),
        e = Math.min(pos + node.nodeSize, r.$to.pos)
      const next = merged(type.isInSet(node.marks)?.attrs)
      if (next) tr.addMark(s, e, type.create(next))
      else tr.removeMark(s, e, type)
      return false
    })
  return tr
}

/** Set attributes on the textblocks between from and to (paragraph-level blocks only). */
export function setBlockAttrsOn(
  tr: Transaction,
  from: number,
  to: number,
  attrs: Record<string, unknown>,
) {
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true
    if ((TEXTBLOCKS as readonly string[]).includes(node.type.name))
      for (const [k, v] of Object.entries(attrs)) if (node.attrs[k] !== v) tr.setNodeAttribute(pos, k, v)
    return false
  })
  return tr
}
/** Set attributes on the selected textblocks. */
export function setBlockAttrs(state: EditorState, attrs: Record<string, unknown>): Transaction | null {
  const tr = setBlockAttrsOn(state.tr, state.selection.from, state.selection.to, attrs)
  return tr.docChanged ? tr : null
}

const PARAGRAPH_RESET = {
  textAlign: null,
  lineHeight: null,
  spaceBefore: null,
  spaceAfter: null,
  indent: null,
  indentRight: null,
  firstLineIndent: null,
}

/** Remove text formatting (keeping links and suggestions) and paragraph formatting. */
export function clearFormatting(state: EditorState): Transaction {
  const tr = state.tr
  const sel = state.selection
  if (sel.empty) {
    tr.setStoredMarks(
      sel.$from.marks().filter((m) => m.type.name === 'link' || SUGGESTION_MARKS.includes(m.type.name)),
    )
  } else
    for (const r of sel.ranges)
      state.doc.nodesBetween(r.$from.pos, r.$to.pos, (node, pos) => {
        if (!node.isText) return true
        const s = Math.max(pos, r.$from.pos),
          e = Math.min(pos + node.nodeSize, r.$to.pos)
        for (const m of node.marks)
          if (m.type.name !== 'link' && !SUGGESTION_MARKS.includes(m.type.name))
            tr.removeMark(s, e, m.type)
        return false
      })
  return setBlockAttrsOn(tr, sel.from, sel.to, PARAGRAPH_RESET)
}

export type PaintFormat = { marks: Mark[]; block: Record<string, unknown> }
/** Capture the formatting at the selection start for paint format. */
export function capturePaint(state: EditorState): PaintFormat {
  const $from = state.selection.$from
  let marks = state.selection.empty ? (state.storedMarks ?? $from.marks()) : null
  if (!marks) {
    marks = []
    state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
      if (node.isText && !marks!.length) marks = [...node.marks]
      return !marks!.length
    })
  }
  const block: Record<string, unknown> = {}
  for (const k of Object.keys(PARAGRAPH_RESET)) block[k] = $from.parent.attrs[k] ?? null
  return {
    marks: marks.filter((m) => m.type.name !== 'link' && !SUGGESTION_MARKS.includes(m.type.name)),
    block,
  }
}
export function applyPaint(state: EditorState, paint: PaintFormat): Transaction {
  const tr = clearFormatting(state)
  const { from, to } = state.selection
  for (const m of paint.marks) tr.addMark(from, to, m)
  return setBlockAttrsOn(tr, from, to, paint.block)
}

/** The single selected image (node selection or caret next to it), with its position. */
export function selectedImage(state: EditorState): { pos: number; node: PMNode } | null {
  const sel = state.selection
  if (sel instanceof NodeSelection) {
    if (sel.node.type.name === 'image') return { pos: sel.from, node: sel.node }
    if (sel.node.type.name === 'figure' && sel.node.firstChild?.type.name === 'image')
      return { pos: sel.from + 1, node: sel.node.firstChild }
  }
  const $p = sel.$from
  for (let d = $p.depth; d > 0; d--)
    if ($p.node(d).type.name === 'figure') {
      const fig = $p.node(d)
      if (fig.firstChild?.type.name === 'image') return { pos: $p.before(d) + 1, node: fig.firstChild }
    }
  return null
}

export function inTable(state: EditorState) {
  if (state.selection instanceof CellSelection) return true
  const $p = state.selection.$from
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === 'table') return true
  return false
}
export function tableNode(state: EditorState): { pos: number; node: PMNode } | null {
  const $p = state.selection.$from
  for (let d = $p.depth; d > 0; d--)
    if ($p.node(d).type.name === 'table') return { pos: $p.before(d), node: $p.node(d) }
  return null
}

/** Set an attribute on every selected table cell (or the cell around the caret). */
export function setCellAttr(state: EditorState, attr: string, value: unknown): Transaction | null {
  const tr = state.tr
  const sel = state.selection
  if (sel instanceof CellSelection) sel.forEachCell((cell, pos) => tr.setNodeAttribute(pos, attr, value))
  else {
    const $p = sel.$from
    for (let d = $p.depth; d > 0; d--)
      if (/^table(Cell|Header)$/.test($p.node(d).type.name)) {
        tr.setNodeAttribute($p.before(d), attr, value)
        break
      }
  }
  return tr.docChanged ? tr : null
}

/** Wrap an image in a figure with an empty caption, or unwrap it. */
export function toggleCaption(state: EditorState): Transaction | null {
  const img = selectedImage(state)
  if (!img) return null
  const $p = state.doc.resolve(img.pos)
  const { figure, figcaption } = state.schema.nodes
  if ($p.parent.type === figure) {
    const figPos = $p.before()
    const fig = $p.parent
    return state.tr.replaceWith(figPos, figPos + fig.nodeSize, img.node)
  }
  const node = figure.create({ id: null }, [img.node, figcaption.create(null)])
  const tr = state.tr.replaceWith(img.pos, img.pos + img.node.nodeSize, node)
  return tr.setSelection(TextSelection.create(tr.doc, img.pos + 1 + img.node.nodeSize + 1))
}

/* ───────────────────────── Context ───────────────────────── */

export type DocDialog =
  | { kind: 'link' }
  | { kind: 'pageSetup' }
  | { kind: 'printPreview' }
  | { kind: 'wordCount' }
  | { kind: 'image'; source: 'upload' | 'drive' | 'url'; replace?: number }
  | { kind: 'imageAlt' }
  | { kind: 'crossReference' }
  | { kind: 'citation' }
  | { kind: 'bookmark' }
  | { kind: 'footnote'; pos: number }
  | { kind: 'markdownImport' }
  | { kind: 'markdownExport' }
  | { kind: 'compare' }
  | { kind: 'tabRename'; tab: string }
  | { kind: 'table' }

export type DocCommandContext = {
  editor: Editor
  model: DocFile
  tab: string
  /** The document text can change (editing, or suggesting as a commenter). */
  editable: boolean
  /** Full edit rights (page setup, styles, tabs, accepting suggestions). */
  canEdit: boolean
  canAccept: boolean
  /** Commenter: suggestion mode is forced and only suggestable commands are shown. */
  forced: boolean
  suggesting: boolean
  setSuggesting: (on: boolean) => void
  decideAll: (decision: 'accept' | 'reject') => void
  apply: (ops: Op[], label: string) => void
  open: (dialog: DocDialog) => void
  openPanel: (id: string) => void
  ruler: boolean
  setRuler: (on: boolean) => void
  painting: boolean
  startPaint: () => void
  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean
  tabs: {
    add: () => void
    duplicate: (id: string) => void
    remove: (id: string) => void
    move: (id: string, dir: -1 | 1) => void
  }
  print: () => void
  insertComment: () => void
}

const SPACING = [1, 1.15, 1.5, 2, 2.5, 3]

/* ───────────────────────── Commands ───────────────────────── */

export function docCommands(ctx: DocCommandContext): Command[] {
  const { editor } = ctx
  const st = () => editor.state
  const dispatch = (tr: Transaction | null) => {
    if (tr) editor.view.dispatch(tr.scrollIntoView())
    editor.view.focus()
  }
  const chain = () => editor.chain().focus()
  const textOk = () => (ctx.editable ? true : 'View only')
  /** Requirement for commands that change text (suggestable by commenters). */
  const textReq = ctx.forced ? ('comment' as const) : ('edit' as const)
  const editOnly = ctx.forced
  const styleOf = (node: PMNode) => resolvedStyle(ctx.model.styles, styleKeyOf(node) ?? 'normal')
  const inList = () => editor.isActive('listItem') || editor.isActive('taskItem')
  const needTable = () =>
    !ctx.editable ? 'View only' : inTable(st()) ? true : 'Place the cursor in a table'
  const needImage = () => (!ctx.editable ? 'View only' : selectedImage(st()) ? true : 'Select an image')
  const pageOp = (patch: Partial<PageSetup>, label: string) =>
    ctx.apply(
      Object.entries(patch).map(([k, v]) => set(['page', k], v)),
      label,
    )

  const mark = (
    id: string,
    name: string,
    label: string,
    shortcut: string | undefined,
    icon: Command['icon'],
    toolbar: number | undefined,
    run: () => void,
    aliases: string[] = [],
  ): Command => ({
    id,
    label,
    aliases,
    shortcut,
    scope: 'text',
    menu: 'format',
    submenu: 'Text',
    group: 'marks',
    icon,
    toolbar,
    requires: textReq,
    enabled: textOk,
    checked: () => markActive(st(), name),
    context: ['text'],
    run,
  })

  const align = (
    value: 'left' | 'center' | 'right' | 'justify',
    label: string,
    shortcut: string,
    icon: Command['icon'],
    toolbar?: number,
  ): Command => ({
    id: 'format.align.' + value,
    label,
    aliases: ['align ' + value, 'alignment', 'text align'],
    shortcut,
    scope: 'text',
    menu: 'format',
    submenu: 'Align & indent',
    group: 'align',
    icon,
    toolbar,
    requires: textReq,
    enabled: textOk,
    checked: () => {
      const v = blockAttr(st(), 'textAlign', (n) => styleOf(n).align ?? 'left')
      return v === MIXED ? 'mixed' : v === value
    },
    run: () => dispatch(setBlockAttrs(st(), { textAlign: value === 'left' ? null : value })),
  })

  const list = (
    id: string,
    label: string,
    shortcut: string,
    icon: Command['icon'],
    active: string,
    toggle: () => void,
    aliases: string[],
  ): Command => ({
    id,
    label,
    aliases,
    shortcut,
    scope: 'text',
    menu: 'format',
    submenu: 'Bullets & numbering',
    group: 'lists',
    icon,
    toolbar: 46,
    requires: 'edit',
    hidden: editOnly,
    enabled: textOk,
    checked: () => editor.isActive(active),
    run: toggle,
  })

  const styles: StyleKey[] = ['normal', 'title', 'subtitle', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']
  const styleCommands: Command[] = styles.map((key, i) => ({
    id: 'format.style.' + key,
    label: STYLE_LABELS[key],
    aliases: ['paragraph style', key === 'normal' ? 'body text' : 'heading'],
    shortcut:
      key === 'normal'
        ? 'Alt+Mod+0'
        : key.startsWith('h') && Number(key.slice(1)) <= 6
          ? 'Alt+Mod+' + key.slice(1)
          : undefined,
    scope: 'text',
    menu: 'format',
    submenu: 'Paragraph styles',
    group: 'styles-' + (i < 3 ? 'a' : 'b'),
    requires: textReq,
    enabled: textOk,
    checked: () => currentStyle(st()) === key,
    run: () => dispatch(setTextblockStyle(st(), key)),
  }))

  type TableAction =
    | 'addRowBefore'
    | 'addRowAfter'
    | 'addColumnBefore'
    | 'addColumnAfter'
    | 'deleteRow'
    | 'deleteColumn'
    | 'deleteTable'
    | 'mergeCells'
    | 'splitCell'
    | 'toggleHeaderRow'
    | 'toggleHeaderColumn'
  const tableCmd = (
    id: TableAction,
    label: string,
    aliases: string[] = [],
    group = 'table-rows',
  ): Command => ({
    id: 'table.' + id,
    label,
    aliases: ['table', ...aliases],
    scope: 'text',
    menu: 'format',
    submenu: 'Table',
    group,
    icon: Table2,
    requires: 'edit',
    hidden: editOnly,
    enabled: () => {
      const r = needTable()
      if (r !== true) return r
      return editor.can()[id]() ? true : 'Not available for this selection'
    },
    checked:
      id === 'toggleHeaderRow' || id === 'toggleHeaderColumn'
        ? () => {
            const t = tableNode(st())
            if (!t) return false
            const first = id === 'toggleHeaderRow' ? t.node.firstChild : null
            if (first)
              return (
                first.firstChild?.type.name === 'tableHeader' &&
                first.lastChild?.type.name === 'tableHeader'
              )
            let all = true
            t.node.forEach((row) => (all &&= row.firstChild?.type.name === 'tableHeader'))
            return all
          }
        : undefined,
    context: ['text'],
    run: () => void chain()[id]().run(),
  })

  const commands: Command[] = [
    /* Undo routing: text history inside the document, the shared history for everything else. */
    {
      id: 'edit.undo',
      label: 'Undo',
      shortcut: 'Mod+Z',
      scope: 'global',
      menu: 'edit',
      group: 'history',
      icon: Undo2,
      toolbar: 1,
      requires: textReq,
      enabled: () => (ctx.canUndo() ? true : 'Nothing to undo'),
      run: () => ctx.undo(),
    },
    {
      id: 'edit.redo',
      label: 'Redo',
      shortcut: 'Mod+Shift+Z',
      shortcuts: ['Mod+Y'],
      scope: 'global',
      menu: 'edit',
      group: 'history',
      icon: Redo2,
      toolbar: 2,
      requires: textReq,
      enabled: () => (ctx.canRedo() ? true : 'Nothing to redo'),
      run: () => ctx.redo(),
    },
    {
      id: 'format.paint',
      label: 'Paint format',
      aliases: ['copy formatting', 'format painter'],
      scope: 'text',
      menu: 'format',
      group: 'clear',
      icon: PaintRoller,
      toolbar: 6,
      requires: textReq,
      enabled: textOk,
      checked: () => ctx.painting,
      run: () => ctx.startPaint(),
    },
    {
      id: 'format.style',
      label: 'Paragraph style',
      aliases: ['styles', 'heading', 'normal text', 'title'],
      scope: 'text',
      menu: 'format',
      submenu: 'Paragraph styles',
      group: 'styles-x',
      control: 'select',
      icon: Type,
      toolbar: 10,
      requires: textReq,
      hidden: false,
      enabled: textOk,
      value: () => currentStyle(st()) ?? 'normal',
      options: () => styles.map((k) => ({ value: k, label: STYLE_LABELS[k] })),
      run: (arg) => {
        if (arg && arg in STYLE_LABELS) dispatch(setTextblockStyle(st(), arg as StyleKey))
      },
    },
    ...styleCommands,
    {
      id: 'format.style.update',
      label: (() => {
        const k = currentStyle(st())
        return 'Update “' + (k ? STYLE_LABELS[k] : 'style') + '” to match'
      })(),
      aliases: ['update style', 'redefine style', 'update all'],
      scope: 'text',
      menu: 'format',
      submenu: 'Paragraph styles',
      group: 'styles-update',
      requires: 'edit',
      hidden: editOnly,
      enabled: () =>
        !ctx.canEdit
          ? 'Only editors can change styles'
          : currentStyle(st())
            ? true
            : 'Place the cursor in one paragraph style',
      run: () => {
        const k = currentStyle(st())
        if (!k) return
        const r = styleFromSelection(st(), resolvedStyle(ctx.model.styles, k))
        if (r)
          ctx.apply(
            [set(['styles', r.key], r.style satisfies ParagraphStyle)],
            'Update ' + STYLE_LABELS[r.key],
          )
      },
    },
    {
      id: 'format.style.reset',
      label: 'Reset styles to default',
      aliases: ['default styles'],
      scope: 'global',
      menu: 'format',
      submenu: 'Paragraph styles',
      group: 'styles-update',
      requires: 'edit',
      hidden: editOnly,
      enabled: () =>
        ctx.canEdit
          ? Object.keys(ctx.model.styles).length
            ? true
            : 'Already default'
          : 'Only editors can change styles',
      run: () =>
        ctx.apply(
          styles.map((k) => set(['styles', k], undefined)),
          'Reset styles',
        ),
    },
    {
      id: 'format.font',
      label: 'Font',
      aliases: ['font family', 'typeface'],
      scope: 'text',
      menu: 'format',
      submenu: 'Text',
      group: 'font',
      control: 'select',
      toolbar: 20,
      requires: textReq,
      enabled: textOk,
      value: () => inlineValue(st(), 'textStyle', 'fontFamily', (b) => styleOf(b).font ?? 'default'),
      options: () => FONTS.map((f) => ({ value: f.value || 'default', label: f.label })),
      run: (arg) => {
        if (arg === undefined) return
        dispatch(applyTextStyle(st(), { fontFamily: arg === 'default' ? null : arg }))
      },
    },
    {
      id: 'format.fontSize',
      label: 'Font size',
      aliases: ['text size', 'size'],
      scope: 'text',
      menu: 'format',
      submenu: 'Text',
      group: 'font',
      control: 'number',
      toolbar: 21,
      requires: textReq,
      enabled: textOk,
      value: () =>
        sizeValue(inlineValue(st(), 'textStyle', 'fontSize', (b) => String(styleOf(b).size ?? 11))),
      options: () => FONT_SIZES.map((s) => ({ value: String(s), label: String(s) })),
      run: (arg) => {
        const n = Number(arg)
        if (!Number.isFinite(n) || n < 1 || n > 400) return
        dispatch(applyTextStyle(st(), { fontSize: Math.round(n * 2) / 2 + 'pt' }))
      },
    },
    ...(['increase', 'decrease'] as const).map((dir): Command => ({
      id: 'format.fontSize.' + dir,
      label: dir === 'increase' ? 'Increase font size' : 'Decrease font size',
      aliases: ['bigger', 'smaller', 'font size'],
      shortcut: dir === 'increase' ? 'Mod+Shift+.' : 'Mod+Shift+,',
      scope: 'text',
      menu: 'format',
      submenu: 'Text',
      group: 'font',
      requires: textReq,
      enabled: textOk,
      run: () => {
        const cur =
          Number(
            sizeValue(inlineValue(st(), 'textStyle', 'fontSize', (b) => String(styleOf(b).size ?? 11))),
          ) || 11
        const next =
          dir === 'increase'
            ? (FONT_SIZES.find((s) => s > cur) ?? Math.min(400, cur + 12))
            : ([...FONT_SIZES].reverse().find((s) => s < cur) ?? Math.max(1, cur - 1))
        dispatch(applyTextStyle(st(), { fontSize: next + 'pt' }))
      },
    })),
    mark('format.bold', 'bold', 'Bold', 'Mod+B', Bold, 30, () => chain().toggleBold().run()),
    mark('format.italic', 'italic', 'Italic', 'Mod+I', Italic, 31, () => chain().toggleItalic().run()),
    mark('format.underline', 'underline', 'Underline', 'Mod+U', Underline, 32, () =>
      chain().toggleUnderline().run(),
    ),
    mark(
      'format.strike',
      'strike',
      'Strikethrough',
      'Mod+Shift+X',
      Strikethrough,
      60,
      () => chain().toggleStrike().run(),
      ['strike'],
    ),
    mark('format.subscript', 'subscript', 'Subscript', 'Mod+,', SubIcon, undefined, () =>
      chain().toggleMark('subscript').run(),
    ),
    mark('format.superscript', 'superscript', 'Superscript', 'Mod+.', SupIcon, undefined, () =>
      chain().toggleMark('superscript').run(),
    ),
    mark(
      'format.code',
      'code',
      'Inline code',
      'Mod+E',
      Code,
      undefined,
      () => chain().toggleCode().run(),
      ['monospace'],
    ),
    {
      id: 'format.color',
      label: 'Text color',
      aliases: ['font color', 'colour'],
      scope: 'text',
      menu: 'format',
      submenu: 'Text',
      group: 'color',
      control: 'color',
      icon: Baseline,
      toolbar: 34,
      requires: textReq,
      enabled: textOk,
      value: () => inlineValue(st(), 'textStyle', 'color', () => 'none'),
      run: (arg) => dispatch(applyTextStyle(st(), { color: arg && arg !== 'none' ? toHex(arg) : null })),
    },
    {
      id: 'format.highlight',
      label: 'Highlight color',
      aliases: ['highlight', 'background color', 'marker'],
      scope: 'text',
      menu: 'format',
      submenu: 'Text',
      group: 'color',
      control: 'color',
      icon: Highlighter,
      toolbar: 35,
      requires: textReq,
      enabled: textOk,
      value: () => inlineValue(st(), 'highlight', 'color', () => 'none'),
      run: (arg) => {
        const c = arg && arg !== 'none' ? toHex(arg) : null
        if (c) chain().setMark('highlight', { color: c }).run()
        else chain().unsetMark('highlight').run()
      },
    },
    {
      id: 'format.clear',
      label: 'Clear formatting',
      aliases: ['remove formatting', 'plain'],
      shortcut: 'Mod+\\',
      scope: 'text',
      menu: 'format',
      group: 'clear',
      icon: Eraser,
      toolbar: 62,
      requires: textReq,
      enabled: textOk,
      context: ['text'],
      run: () => dispatch(clearFormatting(st())),
    },
    align('left', 'Left align', 'Mod+Shift+L', AlignLeft, 40),
    align('center', 'Center align', 'Mod+Shift+E', AlignCenter, 41),
    align('right', 'Right align', 'Mod+Shift+R', AlignRight, 42),
    align('justify', 'Justify', 'Mod+Shift+J', AlignJustify, 43),
    {
      id: 'format.lineHeight',
      label: 'Line spacing',
      aliases: ['line spacing', 'line height', 'double space', 'spacing'],
      scope: 'text',
      menu: 'format',
      submenu: 'Line & paragraph spacing',
      group: 'spacing',
      control: 'select',
      toolbar: 44,
      requires: textReq,
      enabled: textOk,
      value: () => {
        const v = blockAttr(st(), 'lineHeight', (n) => styleOf(n).lineHeight ?? 1.5)
        return v === MIXED ? '' : String(v)
      },
      options: () =>
        SPACING.map((s) => ({
          value: String(s),
          label: s === 1 ? 'Single' : s === 2 ? 'Double' : String(s),
        })),
      run: (arg) => {
        const n = Number(arg)
        if (Number.isFinite(n) && n >= 0.5 && n <= 5) dispatch(setBlockAttrs(st(), { lineHeight: n }))
      },
    },
    ...(['spaceBefore', 'spaceAfter'] as const).map((attr): Command => ({
      id: 'format.' + attr,
      label: attr === 'spaceBefore' ? 'Add space before paragraph' : 'Add space after paragraph',
      aliases: ['paragraph spacing', 'space before', 'space after'],
      scope: 'text',
      menu: 'format',
      submenu: 'Line & paragraph spacing',
      group: 'spacing',
      requires: textReq,
      enabled: textOk,
      checked: () => {
        const v = blockAttr(st(), attr, (n) => styleOf(n)[attr] ?? 0)
        return v === MIXED ? 'mixed' : Number(v) > 0
      },
      run: () => {
        const v = blockAttr(st(), attr, (n) => styleOf(n)[attr] ?? 0)
        dispatch(setBlockAttrs(st(), { [attr]: v !== MIXED && Number(v) > 0 ? 0 : 12 }))
      },
    })),
    {
      id: 'format.indent',
      label: 'Increase indent',
      aliases: ['indent', 'tab'],
      shortcut: 'Mod+]',
      scope: 'text',
      menu: 'format',
      submenu: 'Align & indent',
      group: 'indent',
      icon: IndentIcon,
      toolbar: 48,
      requires: textReq,
      enabled: textOk,
      run: () => {
        if (inList())
          chain()
            .sinkListItem(editor.isActive('taskItem') ? 'taskItem' : 'listItem')
            .run()
        else changeIndent(st(), editor.view.dispatch, 1)
      },
    },
    {
      id: 'format.outdent',
      label: 'Decrease indent',
      aliases: ['outdent', 'unindent'],
      shortcut: 'Mod+[',
      scope: 'text',
      menu: 'format',
      submenu: 'Align & indent',
      group: 'indent',
      icon: Outdent,
      toolbar: 49,
      requires: textReq,
      enabled: textOk,
      run: () => {
        if (inList())
          chain()
            .liftListItem(editor.isActive('taskItem') ? 'taskItem' : 'listItem')
            .run()
        else changeIndent(st(), editor.view.dispatch, -1)
      },
    },
    list(
      'format.bulletList',
      'Bulleted list',
      'Mod+Shift+8',
      List,
      'bulletList',
      () => chain().toggleBulletList().run(),
      ['bullets', 'unordered list'],
    ),
    list(
      'format.orderedList',
      'Numbered list',
      'Mod+Shift+7',
      ListOrdered,
      'orderedList',
      () => chain().toggleOrderedList().run(),
      ['numbering', 'ordered list'],
    ),
    list(
      'format.taskList',
      'Checklist',
      'Mod+Shift+9',
      ListChecks,
      'taskList',
      () => chain().toggleTaskList().run(),
      ['todo', 'checkbox', 'task list'],
    ),
    {
      id: 'format.blockquote',
      label: 'Quote',
      aliases: ['blockquote', 'citation block'],
      shortcut: 'Mod+Shift+B',
      scope: 'text',
      menu: 'format',
      group: 'blocks',
      icon: Quote,
      toolbar: 64,
      requires: 'edit',
      hidden: editOnly,
      enabled: textOk,
      checked: () => editor.isActive('blockquote'),
      run: () => void chain().toggleBlockquote().run(),
    },
    {
      id: 'format.codeBlock',
      label: 'Code block',
      aliases: ['code', 'preformatted'],
      shortcut: 'Mod+Alt+C',
      scope: 'text',
      menu: 'format',
      group: 'blocks',
      icon: Code2,
      toolbar: 66,
      requires: 'edit',
      hidden: editOnly,
      enabled: textOk,
      checked: () => editor.isActive('codeBlock'),
      run: () => void chain().toggleCodeBlock().run(),
    },

    /* Insert */
    {
      id: 'insert.link',
      label: 'Link',
      aliases: ['hyperlink', 'url', 'internal link'],
      shortcut: 'Mod+K',
      scope: 'text',
      menu: 'insert',
      group: 'link',
      icon: LinkIcon,
      toolbar: 36,
      requires: textReq,
      enabled: textOk,
      checked: () => editor.isActive('link'),
      context: ['text'],
      run: () => void ctx.open({ kind: 'link' }),
    },
    {
      id: 'insert.comment',
      label: 'Comment',
      aliases: ['add comment', 'discuss'],
      shortcut: 'Mod+Alt+M',
      scope: 'text',
      menu: 'insert',
      group: 'link',
      icon: MessageSquarePlus,
      toolbar: 37,
      requires: 'comment',
      enabled: () =>
        st().selection.empty && !/\w/.test(st().selection.$from.parent.textContent)
          ? 'Select text to comment on'
          : true,
      context: ['text'],
      run: () => ctx.insertComment(),
    },
    {
      id: 'insert.table',
      label: 'Table',
      aliases: ['grid', 'insert table'],
      scope: 'text',
      menu: 'insert',
      group: 'objects',
      icon: Table2,
      toolbar: 50,
      requires: textReq,
      enabled: () => (!ctx.editable ? 'View only' : inTable(st()) ? 'Tables can’t be nested' : true),
      run: (arg) => {
        const m = /^(\d+)x(\d+)$/.exec(arg ?? '')
        if (!m) return ctx.open({ kind: 'table' })
        const rows = Math.min(50, Math.max(1, +m[1])),
          cols = Math.min(20, Math.max(1, +m[2]))
        chain()
          .insertTable({ rows, cols, withHeaderRow: rows > 1 })
          .run()
      },
    },
    {
      id: 'insert.image',
      label: 'Image from this device…',
      aliases: ['picture', 'photo', 'upload image'],
      scope: 'text',
      menu: 'insert',
      submenu: 'Image',
      group: 'objects',
      icon: ImageIcon,
      toolbar: 51,
      requires: textReq,
      enabled: textOk,
      run: () => void ctx.open({ kind: 'image', source: 'upload' }),
    },
    {
      id: 'insert.imageDrive',
      label: 'Image from Drive…',
      aliases: ['picture', 'drive image'],
      scope: 'text',
      menu: 'insert',
      submenu: 'Image',
      group: 'objects',
      icon: ImageIcon,
      requires: textReq,
      enabled: textOk,
      run: () => void ctx.open({ kind: 'image', source: 'drive' }),
    },
    {
      id: 'insert.imageUrl',
      label: 'Image by URL…',
      aliases: ['picture', 'web image'],
      scope: 'text',
      menu: 'insert',
      submenu: 'Image',
      group: 'objects',
      icon: ImageIcon,
      requires: textReq,
      enabled: textOk,
      run: () => void ctx.open({ kind: 'image', source: 'url' }),
    },
    {
      id: 'insert.hr',
      label: 'Horizontal line',
      aliases: ['divider', 'rule', 'separator'],
      scope: 'text',
      menu: 'insert',
      group: 'objects',
      icon: Minus,
      requires: textReq,
      enabled: textOk,
      run: () => void chain().setHorizontalRule().run(),
    },
    {
      id: 'insert.pageBreak',
      label: 'Page break',
      aliases: ['break', 'new page'],
      shortcut: 'Mod+Enter',
      scope: 'text',
      menu: 'insert',
      submenu: 'Break',
      group: 'breaks',
      icon: ScrollText,
      requires: textReq,
      enabled: textOk,
      run: () =>
        void chain()
          .insertContent([{ type: 'pageBreak' }, { type: 'paragraph' }])
          .run(),
    },
    ...(['nextPage', 'continuous'] as const).map((kind): Command => ({
      id: 'insert.sectionBreak.' + kind,
      label: kind === 'nextPage' ? 'Section break (next page)' : 'Section break (continuous)',
      aliases: ['section', 'break', 'columns', 'header'],
      scope: 'text',
      menu: 'insert',
      submenu: 'Break',
      group: 'breaks',
      icon: Columns2,
      requires: textReq,
      enabled: textOk,
      run: () =>
        void chain()
          .insertContent([{ type: 'sectionBreak', attrs: { kind } }, { type: 'paragraph' }])
          .run(),
    })),
    {
      id: 'insert.toc',
      label: 'Table of contents',
      aliases: ['contents', 'toc', 'index'],
      scope: 'text',
      menu: 'insert',
      group: 'refs',
      icon: ListTree,
      requires: textReq,
      enabled: textOk,
      run: () =>
        void chain()
          .insertContent({ type: 'tableOfContents', attrs: { depth: 3 } })
          .run(),
    },
    {
      id: 'insert.footnote',
      label: 'Footnote',
      aliases: ['note', 'endnote'],
      shortcut: 'Mod+Alt+F',
      scope: 'text',
      menu: 'insert',
      group: 'refs',
      icon: Footprints,
      requires: textReq,
      enabled: textOk,
      run: () => {
        const pos = st().selection.to
        editor
          .chain()
          .focus()
          .insertContentAt(pos, { type: 'footnoteReference', attrs: { id: newId('f'), note: '' } })
          .run()
        ctx.open({ kind: 'footnote', pos })
      },
    },
    {
      id: 'insert.bookmark',
      label: 'Bookmark',
      aliases: ['anchor', 'internal link target'],
      scope: 'text',
      menu: 'insert',
      group: 'refs',
      icon: BookmarkIcon,
      requires: textReq,
      enabled: textOk,
      run: () => void ctx.open({ kind: 'bookmark' }),
    },
    {
      id: 'insert.crossReference',
      label: 'Cross-reference',
      aliases: ['reference', 'see section', 'figure reference'],
      scope: 'text',
      menu: 'insert',
      group: 'refs',
      icon: LinkIcon,
      requires: textReq,
      enabled: textOk,
      run: () => void ctx.open({ kind: 'crossReference' }),
    },
    {
      id: 'insert.citation',
      label: 'Citation',
      aliases: ['cite', 'source', 'reference'],
      scope: 'text',
      menu: 'insert',
      submenu: 'Citations',
      group: 'cite',
      icon: BookMarked,
      requires: textReq,
      enabled: textOk,
      run: () => void ctx.open({ kind: 'citation' }),
    },
    {
      id: 'insert.bibliography',
      label: 'Bibliography',
      aliases: ['works cited', 'references list'],
      scope: 'text',
      menu: 'insert',
      submenu: 'Citations',
      group: 'cite',
      icon: BookMarked,
      requires: textReq,
      enabled: textOk,
      run: () => void chain().insertContent({ type: 'bibliography' }).run(),
    },
    {
      id: 'insert.date',
      label: 'Today’s date',
      aliases: ['date', 'today'],
      scope: 'text',
      menu: 'insert',
      group: 'misc',
      requires: textReq,
      enabled: textOk,
      run: () =>
        void chain()
          .insertContent(new Date().toLocaleDateString(undefined, { dateStyle: 'long' }))
          .run(),
    },
    {
      id: 'insert.tab',
      label: 'Document tab',
      aliases: ['new tab', 'add tab', 'section tab'],
      scope: 'global',
      menu: 'insert',
      group: 'tabs',
      icon: FileText,
      requires: 'edit',
      hidden: editOnly,
      enabled: () =>
        !ctx.canEdit
          ? 'Only editors can add tabs'
          : ctx.model.tabs.length >= 100
            ? 'Up to 100 tabs'
            : true,
      run: () => ctx.tabs.add(),
    },

    /* Tables */
    tableCmd('addRowBefore', 'Insert row above', ['row']),
    tableCmd('addRowAfter', 'Insert row below', ['row']),
    tableCmd('addColumnBefore', 'Insert column left', ['column'], 'table-cols'),
    tableCmd('addColumnAfter', 'Insert column right', ['column'], 'table-cols'),
    tableCmd('deleteRow', 'Delete row', ['remove row'], 'table-delete'),
    tableCmd('deleteColumn', 'Delete column', ['remove column'], 'table-delete'),
    tableCmd('deleteTable', 'Delete table', ['remove table'], 'table-delete'),
    tableCmd('mergeCells', 'Merge cells', ['merge'], 'table-cells'),
    tableCmd('splitCell', 'Unmerge cells', ['split cell', 'unmerge'], 'table-cells'),
    tableCmd('toggleHeaderRow', 'Header row', ['header', 'pin row'], 'table-cells'),
    tableCmd('toggleHeaderColumn', 'Header column', ['header'], 'table-cells'),
    {
      id: 'table.fill',
      label: 'Cell background',
      aliases: ['table', 'fill', 'shading', 'cell color'],
      scope: 'text',
      menu: 'format',
      submenu: 'Table',
      group: 'table-style',
      control: 'color',
      requires: 'edit',
      hidden: editOnly,
      enabled: needTable,
      value: () => {
        const $p = st().selection.$from
        for (let d = $p.depth; d > 0; d--)
          if (/^table(Cell|Header)$/.test($p.node(d).type.name))
            return $p.node(d).attrs.background ?? 'none'
        return ''
      },
      run: (arg) => dispatch(setCellAttr(st(), 'background', arg && arg !== 'none' ? toHex(arg) : null)),
    },
    {
      id: 'table.borders',
      label: 'Table borders',
      aliases: ['table', 'border', 'lines', 'gridlines'],
      scope: 'text',
      menu: 'format',
      submenu: 'Table',
      group: 'table-style',
      control: 'select',
      requires: 'edit',
      hidden: editOnly,
      enabled: needTable,
      value: () => tableNode(st())?.node.attrs.borders ?? 'all',
      options: () => [
        { value: 'all', label: 'All borders' },
        { value: 'outer', label: 'Outer border' },
        { value: 'horizontal', label: 'Horizontal lines' },
        { value: 'none', label: 'No borders' },
      ],
      run: (arg) => {
        const t = tableNode(st())
        if (t && arg) dispatch(st().tr.setNodeAttribute(t.pos, 'borders', arg === 'all' ? null : arg))
      },
    },

    /* Images */
    {
      id: 'image.wrap',
      label: 'Image wrapping',
      aliases: ['wrap text', 'float', 'inline image', 'break text'],
      scope: 'text',
      menu: 'format',
      submenu: 'Image',
      group: 'image',
      control: 'select',
      requires: 'edit',
      hidden: editOnly,
      enabled: needImage,
      value: () => (selectedImage(st())?.node.attrs as ImageAttrs | undefined)?.wrap ?? '',
      options: () => [
        { value: 'break', label: 'Break text' },
        { value: 'left', label: 'Wrap text (left)' },
        { value: 'right', label: 'Wrap text (right)' },
      ],
      run: (arg) => {
        const img = selectedImage(st())
        if (img && arg) dispatch(st().tr.setNodeAttribute(img.pos, 'wrap', arg))
      },
    },
    {
      id: 'image.align',
      label: 'Image alignment',
      aliases: ['center image'],
      scope: 'text',
      menu: 'format',
      submenu: 'Image',
      group: 'image',
      control: 'select',
      requires: 'edit',
      hidden: editOnly,
      enabled: needImage,
      value: () => (selectedImage(st())?.node.attrs as ImageAttrs | undefined)?.align ?? '',
      options: () => [
        { value: 'left', label: 'Left' },
        { value: 'center', label: 'Center' },
        { value: 'right', label: 'Right' },
      ],
      run: (arg) => {
        const img = selectedImage(st())
        if (img && arg) dispatch(st().tr.setNodeAttribute(img.pos, 'align', arg))
      },
    },
    {
      id: 'image.alt',
      label: 'Alt text…',
      aliases: ['alternative text', 'description', 'accessibility'],
      scope: 'text',
      menu: 'format',
      submenu: 'Image',
      group: 'image',
      requires: 'edit',
      hidden: editOnly,
      enabled: needImage,
      context: ['text'],
      run: () => void ctx.open({ kind: 'imageAlt' }),
    },
    {
      id: 'image.caption',
      label: 'Caption',
      aliases: ['figure', 'image caption'],
      scope: 'text',
      menu: 'format',
      submenu: 'Image',
      group: 'image',
      requires: 'edit',
      hidden: editOnly,
      enabled: needImage,
      checked: () => {
        const img = selectedImage(st())
        return !!img && st().doc.resolve(img.pos).parent.type.name === 'figure'
      },
      run: () => dispatch(toggleCaption(st())),
    },
    {
      id: 'image.replace',
      label: 'Replace image…',
      aliases: ['swap image'],
      scope: 'text',
      menu: 'format',
      submenu: 'Image',
      group: 'image',
      requires: 'edit',
      hidden: editOnly,
      enabled: needImage,
      run: () => {
        const img = selectedImage(st())
        if (img) ctx.open({ kind: 'image', source: 'upload', replace: img.pos })
      },
    },
    {
      id: 'image.resetSize',
      label: 'Reset image size',
      aliases: ['original size'],
      scope: 'text',
      menu: 'format',
      submenu: 'Image',
      group: 'image',
      requires: 'edit',
      hidden: editOnly,
      enabled: needImage,
      run: () => {
        const img = selectedImage(st())
        if (img)
          dispatch(
            st().tr.setNodeMarkup(img.pos, undefined, { ...img.node.attrs, width: null, height: null }),
          )
      },
    },

    /* View */
    {
      id: 'view.paged',
      label: 'Pages',
      aliases: ['pageless', 'page view', 'print layout'],
      scope: 'global',
      menu: 'view',
      group: 'layout',
      requires: 'edit',
      hidden: editOnly,
      enabled: () => (ctx.canEdit ? true : 'Only editors can change page setup'),
      checked: () => ctx.model.page.mode === 'paged',
      run: () =>
        pageOp(
          { mode: ctx.model.page.mode === 'paged' ? 'pageless' : 'paged' },
          ctx.model.page.mode === 'paged' ? 'Switch to pageless' : 'Switch to pages',
        ),
    },
    {
      id: 'view.ruler',
      label: 'Show ruler',
      aliases: ['ruler', 'tab stops', 'margins'],
      scope: 'global',
      menu: 'view',
      group: 'show',
      icon: Ruler,
      requires: 'view',
      checked: () => ctx.ruler,
      run: () => ctx.setRuler(!ctx.ruler),
    },
    {
      id: 'view.outline',
      label: 'Outline',
      aliases: ['navigation', 'document outline', 'headings', 'sections'],
      shortcut: 'Mod+Alt+A',
      scope: 'global',
      menu: 'view',
      group: 'show',
      icon: ListTree,
      requires: 'view',
      run: () => ctx.openPanel('outline'),
    },
    {
      id: 'view.suggestions',
      label: 'Suggestions',
      aliases: ['review', 'tracked changes'],
      scope: 'global',
      menu: 'view',
      group: 'show',
      icon: PenLine,
      requires: 'view',
      run: () => ctx.openPanel('suggestions'),
    },

    /* File */
    {
      id: 'file.pageSetup',
      label: 'Page setup…',
      aliases: [
        'page setup',
        'margins',
        'paper size',
        'orientation',
        'landscape',
        'columns',
        'header',
        'footer',
        'page numbers',
      ],
      scope: 'global',
      menu: 'file',
      group: 'print',
      requires: 'edit',
      hidden: editOnly,
      enabled: () => (ctx.canEdit ? true : 'Only editors can change page setup'),
      run: () => void ctx.open({ kind: 'pageSetup' }),
    },
    {
      id: 'file.printPreview',
      label: 'Print preview',
      aliases: ['preview', 'pdf'],
      scope: 'global',
      menu: 'file',
      group: 'print',
      requires: 'view',
      run: () => void ctx.open({ kind: 'printPreview' }),
    },
    {
      id: 'file.print',
      label: 'Print',
      aliases: ['print', 'pdf'],
      shortcut: 'Mod+P',
      scope: 'global',
      menu: 'file',
      group: 'print',
      icon: Printer,
      toolbar: 3,
      requires: 'view',
      run: () => ctx.print(),
    },
    {
      id: 'file.importMarkdown',
      label: 'Import Markdown…',
      aliases: ['markdown', 'md', 'import'],
      scope: 'global',
      menu: 'file',
      group: 'exchange',
      requires: 'edit',
      hidden: editOnly,
      enabled: () => (ctx.editable ? true : 'View only'),
      run: () => void ctx.open({ kind: 'markdownImport' }),
    },
    {
      id: 'file.exportMarkdown',
      label: 'Download as Markdown',
      aliases: ['markdown', 'md', 'export', 'download'],
      scope: 'global',
      menu: 'file',
      group: 'exchange',
      requires: 'view',
      run: () => void ctx.open({ kind: 'markdownExport' }),
    },

    /* Tools */
    {
      id: 'tools.wordCount',
      label: 'Word count',
      aliases: ['characters', 'statistics', 'count'],
      shortcut: 'Mod+Shift+C',
      scope: 'global',
      menu: 'tools',
      group: 'stats',
      requires: 'view',
      run: () => void ctx.open({ kind: 'wordCount' }),
    },
    {
      id: 'tools.suggest',
      label: 'Suggesting',
      aliases: ['suggestion mode', 'track changes', 'review mode', 'editing mode'],
      scope: 'global',
      menu: 'tools',
      group: 'review',
      icon: PenLine,
      toolbar: 80,
      requires: 'comment',
      enabled: () =>
        ctx.forced ? 'You can only suggest changes to this document' : ctx.canEdit ? true : 'View only',
      checked: () => ctx.suggesting,
      run: () => ctx.setSuggesting(!ctx.suggesting),
    },
    {
      id: 'tools.acceptAll',
      label: 'Accept all suggestions',
      aliases: ['accept', 'review'],
      scope: 'global',
      menu: 'tools',
      group: 'review',
      icon: Check,
      requires: 'edit',
      hidden: editOnly,
      enabled: () =>
        !ctx.canAccept
          ? 'Only editors can accept suggestions'
          : findSuggestions(st().doc).length
            ? true
            : 'No suggestions',
      run: () => ctx.decideAll('accept'),
    },
    {
      id: 'tools.rejectAll',
      label: 'Reject all suggestions',
      aliases: ['reject', 'review'],
      scope: 'global',
      menu: 'tools',
      group: 'review',
      icon: X,
      requires: 'edit',
      hidden: editOnly,
      enabled: () =>
        !ctx.canAccept
          ? 'Only editors can reject suggestions'
          : findSuggestions(st().doc).length
            ? true
            : 'No suggestions',
      run: () => ctx.decideAll('reject'),
    },
    {
      id: 'tools.compare',
      label: 'Compare versions…',
      aliases: ['diff', 'compare documents', 'changes between versions'],
      scope: 'global',
      menu: 'tools',
      group: 'review',
      icon: FileDiff,
      requires: 'view',
      run: () => void ctx.open({ kind: 'compare' }),
    },
  ]
  // Commenters see only what they can suggest; viewers keep view-only commands.
  return commands.map((c) => (editOnly && c.requires === 'edit' ? { ...c, hidden: true } : c))
}

/** Text-scope selection helper used by the image and link popovers. */
export function selectionText(state: EditorState) {
  const { from, to } = state.selection
  return state.doc.textBetween(from, to, ' ')
}
