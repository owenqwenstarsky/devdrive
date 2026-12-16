// Docs editor inside the shell's work surface. One ProseMirror editor shows the active document tab;
// its text changes go to the session as a single `set` of the tab's document (ProseMirror owns text
// undo), while page setup, styles and tab changes are session operations with normal history.
// Undo follows focus: text undo while typing, otherwise the most recent kind of change.
import { GitPullRequestDraft, ListTree } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AnyExtension } from '@tiptap/react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { scopeProps } from '../commands/focus'
import { useCommands, useRegistry } from '../commands/registry'
import { set, type Op } from '../model/ops'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import type {
  AnchorAdapter,
  CommentTarget,
  KindEditorProps,
  Location,
  Transaction as SessionTransaction,
} from '../session/types'
import { usePanel, useSlots } from '../shell/slots'
import {
  AnchorTracker,
  anchorKey,
  captureSelection,
  resolveDocTarget,
  setAnchorTargets,
  trackedAnchors,
  type DocTarget,
} from './Anchors'
import {
  applyPaint,
  capturePaint,
  docCommands,
  type DocCommandContext,
  type DocDialog,
  type PaintFormat,
} from './commands'
import { MarkdownExportDialog, MarkdownImportDialog, TableDialog, TabRenameDialog } from './Dialogs'
import { addTabOps, DocTabs, duplicateTabOps, moveTabOps, removeTabOps, renameTabOps } from './DocTabs'
import { docExtensions, findTarget, fixBlockIds, selectAt } from './extensions'
import { FormatBar } from './FormatBar'
import { activateLink, LinkPopover } from './LinkPopover'
import { parseMarkdown } from './Markdown'
import {
  ImageAltDialog,
  ImageDialog,
  ImageToolbar,
  insertImages,
  makeResolver,
  uploadImages,
} from './Media'
import { OutlinePanel } from './Outline'
import { PageSetupDialog } from './PageSetup'
import { PageLayout, PageView, type PageInfo } from './PageView'
import { DocPaste } from './Paste'
import { PrintPreview } from './PrintPreview'
import {
  BookmarkDialog,
  CitationDialog,
  CrossReferenceDialog,
  FootnoteDialog,
  FootnotesList,
} from './References'
import { CompareDialog, SuggestionsPanel, type SuggestView } from './Review'
import { Ruler, TabStops } from './Ruler'
import { SearchHighlight, useDocFind } from './Search'
import { DocStatus, useDocStats, WordCountDialog } from './Statistics'
import { styleVars } from './styles'
import { decideSuggestions, SKIP_TRACKING, setSuggesting, suggesting, Suggestions } from './Suggestions'
import { snippet } from './diff'
import { TableControls } from './Tables'
import { requestComment } from '../review/compose'

type EditKind = 'text' | 'model'
type Highlight = { id: string; target: CommentTarget; active: boolean }

const RULER_KEY = 'devdrive.docs.ruler'
const readRuler = () => {
  try {
    return localStorage.getItem(RULER_KEY) === '1'
  } catch {
    return false
  }
}

/** The text-change transaction for a tab (ProseMirror keeps the text history). */
export function textTransaction(tab: string, doc: RichNode): SessionTransaction {
  return { ops: [set(['tabs', tab, 'doc'], doc)], label: 'Edit text', history: false, broadcast: false }
}

export function DocEditor({ host, session, setAnchors }: KindEditorProps<DocFile>) {
  const model = session.model
  const caps = session.caps
  const slots = useSlots()
  const registry = useRegistry()
  const canEdit = !session.readOnly
  /** Commenters who may suggest: text changes are always tracked as suggestions. */
  const forced = !caps.edit && !!caps.suggest
  const editable = canEdit || forced
  const canAccept = canEdit && caps.accept !== false

  /* ───────────── Tabs ───────────── */
  const [tabId, setTabId] = useState(() => model.tabs[0].id)
  const tab = model.tabs.find((t) => t.id === tabId) ?? model.tabs[0]
  useEffect(() => {
    if (tab.id !== tabId) setTabId(tab.id)
  }, [tab.id, tabId])
  const live = session.live?.textExtension?.(tab.id) as AnyExtension | undefined

  /* ───────────── Latest values for long-lived callbacks ───────────── */
  const latest = useRef({ session, model, tab, editable, canEdit, forced })
  latest.current = { session, model, tab, editable, canEdit, forced }
  const lastDoc = useRef<{ tab: string; doc: RichNode } | null>(null)
  const syncing = useRef(false)
  const cache = useRef(new Map<string, { state: EditorState; scroll: number }>())
  const suggestOn = useRef(forced)
  const kinds = useRef<{ undo: EditKind[]; redo: EditKind[] }>({ undo: [], redo: [] })
  const pending = useRef<{
    jump?: { block: string } | { from: number; to: number }
    reveal?: DocTarget
  }>({})
  const highlights = useRef<Highlight[]>([])
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Editor | null>(null)
  /** The tab the editor currently shows (lags `tab` until the switch effect runs). */
  const editorTab = useRef(model.tabs[0].id)

  const items = host.state.items
  const resolver = useMemo(() => makeResolver(items), [items])
  const resolverRef = useRef(resolver)
  resolverRef.current = resolver
  const resolveAsset = useCallback((id: string) => resolverRef.current(id), [])

  const notify = useCallback(
    (m: string, a?: { label: string; run: () => void }) => slots.notify(m, a),
    [slots],
  )
  const notifyRef = useRef(notify)
  notifyRef.current = notify

  const [dialog, setDialog] = useState<DocDialog | null>(null)
  const [autoPrint, setAutoPrint] = useState(false)
  const [linkEditing, setLinkEditing] = useState(false)
  /** An external link activated in the text, for the link popover to confirm. */
  const [linkRequest, setLinkRequest] = useState<{ href: string } | null>(null)
  /** Activate a link from the text: DevDrive links navigate in the app, others ask first. */
  const openLink = (href: string) => {
    const pending = activateLink(href, host.go)
    if (pending) setLinkRequest({ href: pending })
  }
  const openLinkRef = useRef(openLink)
  openLinkRef.current = openLink
  const [paint, setPaint] = useState<PaintFormat | null>(null)
  const [ruler, setRulerState] = useState(readRuler)
  const [view, setView] = useState<SuggestView>('markup')
  const [pageInfo, setPageInfo] = useState<PageInfo | null>(null)
  const openRef = useRef(setDialog)
  openRef.current = setDialog

  /* ───────────── Images from paste and drop ───────────── */
  const uploadAndInsert = useCallback(
    async (files: File[], pos?: number) => {
      const ed = editorRef.current
      if (!ed || !latest.current.editable) return
      try {
        notifyRef.current(
          files.length === 1 ? 'Uploading image…' : 'Uploading ' + files.length + ' images…',
        )
        const up = await uploadImages(files, host.item.parent, host.state.items)
        if (!up.length)
          throw new Error('The image could not be found after upload. Insert it from Drive.')
        if (!ed.isDestroyed) await insertImages(ed, up, { pos, resolve: resolverRef.current })
        void host.refresh().catch(() => {})
      } catch (e) {
        notifyRef.current('Image upload failed: ' + ((e as Error).message || 'unknown error'))
      }
    },
    [host],
  )

  /* ───────────── Editor ───────────── */
  const extensions = useMemo(
    () =>
      docExtensions({
        placeholder: editable ? undefined : '',
        resolveAsset,
        extra: [
          PageLayout,
          TabStops,
          SearchHighlight,
          AnchorTracker,
          Suggestions.configure({
            user: { id: host.state.me.id, name: host.state.me.handle },
            enabled: suggestOn.current || forced,
            forced,
          }),
          DocPaste.configure({
            item: host.item.id,
            name: host.item.name,
            notify: (m, a) => notifyRef.current(m, a),
            images: (files, pos) => void uploadAndInsert(files, pos),
            markdown: (text) => (editorRef.current ? parseMarkdown(editorRef.current, text) : null),
          }),
          ...(live ? [live] : []),
        ],
      }),
    // Recreated when live editing starts or stops, and per tab while live (the room binds one tab).
    [live ? tab.id : '', live, forced],
  )

  const editor = useEditor(
    {
      extensions,
      content: tab.doc,
      editable,
      immediatelyRender: true,
      shouldRerenderOnTransaction: true,
      editorProps: {
        attributes: {
          class: 'doc-prose',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': 'Document text',
          spellcheck: 'true',
        },
        handleClickOn: (_view, pos, node) => {
          if (node.type.name === 'footnoteReference' && latest.current.editable) {
            openRef.current({ kind: 'footnote', pos })
            return true
          }
          return false
        },
        handleDOMEvents: {
          click: (_view, event) => {
            // Links never navigate by themselves. When reading, or with Mod+click while editing,
            // DevDrive links navigate inside the app (EditorHost.go) and other links ask for
            // confirmation in the link popover (interop/links.ts); otherwise the popover opens them.
            const any = (event.target as HTMLElement | null)?.closest?.(
              'a[href]',
            ) as HTMLAnchorElement | null
            if (
              any &&
              !any.getAttribute('href')?.startsWith('#') &&
              !any.classList.contains('doc-xref')
            ) {
              event.preventDefault()
              if (latest.current.editable && !(event.metaKey || event.ctrlKey)) return false
              openLinkRef.current(any.getAttribute('href') ?? '')
              return true
            }
            const a = (event.target as HTMLElement | null)?.closest?.(
              'a[data-target], a.doc-xref, a[href^="#"]',
            ) as HTMLAnchorElement | null
            if (!a) return false
            // Ordinary internal links follow on click when reading, or with Mod+click while editing.
            const plain = !a.dataset.target && !a.classList.contains('doc-xref')
            if (plain && latest.current.editable && !(event.metaKey || event.ctrlKey)) return false
            const id = a.dataset.target ?? a.getAttribute('href')?.slice(1)
            if (!id) return false
            event.preventDefault()
            jumpRef.current(id)
            return true
          },
        },
      },
      onCreate: ({ editor: ed }) => {
        editorRef.current = ed
        editorTab.current = latest.current.tab.id
        // A new editor instance (first open, or live editing started/stopped) starts from the stored
        // document; tab switches without live editing reuse this instance (see the effect below).
        prepare(ed, latest.current.tab.id, null)
      },
      onUpdate: ({ editor: ed, transaction }) => {
        if (syncing.current) return
        commitText(
          ed,
          editorTab.current,
          transaction.getMeta('addToHistory') !== false && !transaction.getMeta('history$'),
        )
      },
    },
    [extensions],
  )
  editorRef.current = editor

  /**
   * After the editor shows a tab: add missing block IDs, then restore scroll, thread highlights and
   * any pending jump once the view has laid out.
   */
  function prepare(ed: Editor, id: string, scroll: number | null) {
    const tr = ed.state.tr
    fixBlockIds(tr)
    if (tr.docChanged) {
      syncing.current = true
      ed.view.dispatch(tr.setMeta('addToHistory', false).setMeta(SKIP_TRACKING, true))
      syncing.current = false
      // Persist missing IDs so comment anchors point at stable blocks (editors only).
      if (latest.current.canEdit) commitText(ed, id, false)
    }
    if (lastDoc.current?.tab !== id) lastDoc.current = { tab: id, doc: latest.current.tab.doc }
    requestAnimationFrame(() => {
      if (ed.isDestroyed) return
      if (scroll !== null && scrollRef.current) scrollRef.current.scrollTop = scroll
      applyHighlights(ed)
      runPending(ed)
    })
  }

  // Switch tabs within one editor instance: each tab keeps its own EditorState (undo history,
  // selection) for the session. With live editing the editor is recreated per tab instead.
  useEffect(() => {
    if (!editor || editor.isDestroyed || live || editorTab.current === tab.id) return
    const from = editorTab.current
    cache.current.set(from, { state: editor.state, scroll: scrollRef.current?.scrollTop ?? 0 })
    const cached = cache.current.get(tab.id)
    let next: EditorState | null = null
    if (cached && JSON.stringify(cached.state.doc.toJSON()) === JSON.stringify(tab.doc))
      next = cached.state
    else {
      try {
        next = EditorState.create({
          doc: editor.schema.nodeFromJSON(tab.doc),
          plugins: editor.state.plugins,
        })
      } catch {
        return notify('This tab could not be opened.')
      }
    }
    editorTab.current = tab.id
    lastDoc.current = { tab: tab.id, doc: tab.doc }
    editor.view.updateState(next)
    // Keep suggesting on or off across tabs; let listeners (outline, counts, layout) see the new tab.
    if (suggesting(editor.state) !== (suggestOn.current || forced))
      editor.view.dispatch(setSuggesting(editor.state, suggestOn.current || forced, forced))
    else editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
    editor.view.dom.dispatchEvent(new CustomEvent('doc-layout', { bubbles: true }))
    prepare(editor, tab.id, cached && next === cached.state ? cached.scroll : 0)
  }, [editor, tab.id, live])

  /** Send the tab's current text to the session. */
  function commitText(ed: Editor, id: string, userEdit: boolean) {
    const l = latest.current
    if (!l.editable) return
    const json = ed.getJSON() as RichNode
    lastDoc.current = { tab: id, doc: json }
    l.session.apply(textTransaction(id, json))
    if (userEdit) {
      kinds.current.undo.push('text')
      if (kinds.current.undo.length > 1000) kinds.current.undo.splice(0, 500)
      kinds.current.redo = []
    }
  }

  // Editable state follows permissions.
  useEffect(() => {
    if (editor && !editor.isDestroyed && editor.isEditable !== editable) editor.setEditable(editable)
  }, [editor, editable])
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const on = suggesting(editor.state)
    if (forced && !on) editor.view.dispatch(setSuggesting(editor.state, true, true))
  }, [editor, forced])

  // External changes to the tab's document (session restore, another session's tab edits).
  useEffect(() => {
    if (!editor || editor.isDestroyed || editorTab.current !== tab.id) return
    const stored = tab.doc
    if (lastDoc.current?.tab === tab.id && lastDoc.current.doc === stored) return
    if (live) {
      lastDoc.current = { tab: tab.id, doc: stored }
      return
    }
    const current = editor.getJSON()
    if (JSON.stringify(current) === JSON.stringify(stored)) {
      lastDoc.current = { tab: tab.id, doc: stored }
      return
    }
    let node
    try {
      node = editor.schema.nodeFromJSON(stored)
    } catch {
      return
    }
    const { from, to } = editor.state.selection
    const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, node.content)
    const size = tr.doc.content.size
    try {
      tr.setSelection(TextSelection.create(tr.doc, Math.min(from, size), Math.min(to, size)))
    } catch {
      /* keep the mapped selection */
    }
    syncing.current = true
    editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta(SKIP_TRACKING, true))
    syncing.current = false
    lastDoc.current = { tab: tab.id, doc: stored }
  }, [editor, tab.doc, tab.id, live])

  // Refresh command state (checked, enabled) after transactions, at most once per frame.
  useEffect(() => {
    if (!editor) return
    let frame = 0
    const bump = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          registry.bump()
        })
    }
    editor.on('transaction', bump)
    return () => {
      editor.off('transaction', bump)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [editor, registry])

  /* ───────────── Navigation ───────────── */
  const switchTab = useCallback((id: string) => {
    if (id === latest.current.tab.id) return
    setTabId(id)
    setLinkEditing(false)
  }, [])

  function runPending(ed: Editor) {
    const p = pending.current
    pending.current = {}
    if (p.reveal) reveal(ed, p.reveal)
    else if (p.jump) {
      if ('block' in p.jump) {
        const pos = findTarget(ed.state.doc, p.jump.block)
        if (pos !== null) selectAt(ed, pos + 1)
      } else {
        const size = ed.state.doc.content.size
        ed.view.dispatch(
          ed.state.tr
            .setSelection(
              TextSelection.create(ed.state.doc, Math.min(p.jump.from, size), Math.min(p.jump.to, size)),
            )
            .scrollIntoView(),
        )
      }
    }
  }

  const jumpTo = (id: string) => {
    const ed = editorRef.current
    if (!ed) return
    const pos = findTarget(ed.state.doc, id)
    if (pos === null) return notify('That heading or bookmark is no longer in this tab.')
    const node = ed.state.doc.nodeAt(pos)
    selectAt(ed, node?.isTextblock ? pos + 1 : pos)
    ed.view.focus()
  }
  const jumpRef = useRef(jumpTo)
  jumpRef.current = jumpTo

  const restoreLocation = (loc: Location | undefined) => {
    if (!loc) return
    const sel = loc.selection as { block?: string; from?: number; to?: number } | undefined
    const jump = sel?.block
      ? { block: sel.block }
      : typeof sel?.from === 'number'
        ? { from: sel.from, to: sel.to ?? sel.from }
        : undefined
    if (
      loc.tab &&
      loc.tab !== latest.current.tab.id &&
      latest.current.model.tabs.some((t) => t.id === loc.tab)
    ) {
      pending.current = { jump }
      switchTab(loc.tab)
      return
    }
    if (jump && editorRef.current) {
      pending.current = { jump }
      runPending(editorRef.current)
    }
    if (loc.scroll && scrollRef.current) scrollRef.current.scrollTop = loc.scroll.y
  }
  const restoreRef = useRef(restoreLocation)
  restoreRef.current = restoreLocation

  // The shell announces where to return after its own undo/redo.
  useEffect(() => {
    const root = rootRef.current?.closest('[data-editor-root]')
    if (!root) return
    const on = (e: Event) => restoreRef.current((e as CustomEvent<Location | undefined>).detail)
    root.addEventListener('editor:location', on)
    return () => root.removeEventListener('editor:location', on)
  }, [])

  // Image placeholders ask to be replaced.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const on = (e: Event) => {
      const pos = (e as CustomEvent<{ pos?: number }>).detail?.pos
      if (typeof pos === 'number' && latest.current.editable)
        setDialog({ kind: 'image', source: 'upload', replace: pos })
    }
    root.addEventListener('doc-image-replace', on)
    return () => root.removeEventListener('doc-image-replace', on)
  }, [])

  // Paint format applies to the next selection made with the pointer; Escape cancels.
  useEffect(() => {
    if (!paint || !editor) return
    const dom = editor.view.dom
    const up = () =>
      setTimeout(() => {
        if (editor.isDestroyed) return
        editor.view.dispatch(applyPaint(editor.state, paint))
        setPaint(null)
      }, 0)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setPaint(null)
    dom.addEventListener('mouseup', up)
    window.addEventListener('keydown', key)
    return () => {
      dom.removeEventListener('mouseup', up)
      window.removeEventListener('keydown', key)
    }
  }, [paint, editor])

  /* ───────────── Session operations (page, styles, tabs) ───────────── */
  const apply = (ops: Op[], label: string, before?: Location, after?: Location) => {
    if (!ops.length) return
    const here: Location = { tab: latest.current.tab.id }
    session.apply({ ops, label, before: before ?? here, after: after ?? here })
    kinds.current.undo.push('model')
    kinds.current.redo = []
  }

  /* ───────────── Undo routing ───────────── */
  const undoFrom = (which: 'undo' | 'redo') => {
    const ed = editorRef.current
    const textCan =
      !!ed && !ed.isDestroyed && (which === 'undo' ? undoDepth(ed.state) : redoDepth(ed.state)) > 0
    const modelCan = which === 'undo' ? session.canUndo : session.canRedo
    const stack = kinds.current[which]
    const recent = stack[stack.length - 1]
    // Focus in the text undoes text; from anywhere else, the most recent kind of change.
    const useText = textCan && (!modelCan || ed!.view.hasFocus() || recent !== 'model')
    if (useText) ed!.commands[which]()
    else if (modelCan) restoreLocation(which === 'undo' ? session.undo() : session.redo())
    else return
    const kind: EditKind = useText ? 'text' : 'model'
    const i = stack.lastIndexOf(kind)
    if (i >= 0) stack.splice(i, 1)
    kinds.current[which === 'undo' ? 'redo' : 'undo'].push(kind)
  }

  /* ───────────── Anchors for review threads ───────────── */
  function applyHighlights(ed: Editor) {
    if (ed.isDestroyed) return
    const id = latest.current.tab.id
    const targets = highlights.current
      .filter((h) => h.target.kind === 'doc' && h.target.tab === id)
      .map((h) => ({ id: h.id, target: h.target as DocTarget, active: h.active }))
    ed.view.dispatch(setAnchorTargets(ed.state.tr, targets))
  }
  function rangeOf(ed: Editor, target: DocTarget) {
    const key = JSON.stringify(target)
    const tracked = trackedAnchors(ed.state).find((a) => a.key === key && !a.lost)
    return tracked ? { from: tracked.from, to: tracked.to } : resolveDocTarget(ed.state.doc, target)
  }
  function reveal(ed: Editor, target: DocTarget) {
    const r = rangeOf(ed, target)
    if (!r) return notify('The commented text is no longer in the document.')
    ed.view.dispatch(
      ed.state.tr
        .setSelection(TextSelection.create(ed.state.doc, r.from, r.to))
        .setMeta(anchorKey, { type: 'flash', range: r })
        .scrollIntoView(),
    )
    setTimeout(
      () =>
        !ed.isDestroyed &&
        ed.view.dispatch(ed.state.tr.setMeta(anchorKey, { type: 'flash', range: null })),
      1600,
    )
  }
  const anchorImpl = {
    capture: (): CommentTarget | null => {
      const ed = editorRef.current
      return ed ? captureSelection(ed.state, latest.current.tab.id) : null
    },
    resolve: (target: CommentTarget) => {
      if (target.kind !== 'doc') return { placed: false, label: 'Not in this document' }
      const ed = editorRef.current
      const t = latest.current.model.tabs.find((x) => x.id === target.tab)
      if (!t) return { placed: false, label: 'Tab deleted' }
      let placed = false
      if (ed && t.id === latest.current.tab.id) placed = !!rangeOf(ed, target)
      else if (ed)
        try {
          placed = !!resolveDocTarget(ed.schema.nodeFromJSON(t.doc), target)
        } catch {
          placed = false
        }
      const quote = '“' + snippet(target.quote, 60) + '”'
      return { placed, label: latest.current.model.tabs.length > 1 ? quote + ' · ' + t.title : quote }
    },
    reveal: (target: CommentTarget) => {
      if (target.kind !== 'doc') return
      if (target.tab !== latest.current.tab.id) {
        if (!latest.current.model.tabs.some((t) => t.id === target.tab))
          return notify('That tab was deleted.')
        pending.current = { reveal: target }
        switchTab(target.tab)
        return
      }
      if (editorRef.current) reveal(editorRef.current, target)
    },
    highlight: (targets: Highlight[]) => {
      highlights.current = targets
      if (editorRef.current) applyHighlights(editorRef.current)
    },
  }
  const anchorRef = useRef(anchorImpl)
  anchorRef.current = anchorImpl
  useEffect(() => {
    const adapter: AnchorAdapter = {
      capture: () => anchorRef.current.capture(),
      resolve: (t) => anchorRef.current.resolve(t),
      reveal: (t) => anchorRef.current.reveal(t),
      highlight: (t) => anchorRef.current.highlight(t),
    }
    setAnchors(adapter)
    return () => setAnchors(null)
  }, [setAnchors])

  /* ───────────── Tabs ───────────── */
  const tabs = {
    add: () => {
      const r = addTabOps(latest.current.model, latest.current.tab.id)
      if (!r) return notify('A document can have up to 100 tabs.')
      apply(r.ops, 'Add tab', { tab: latest.current.tab.id }, { tab: r.tab.id })
      switchTab(r.tab.id)
    },
    duplicate: (id: string) => {
      const r = duplicateTabOps(latest.current.model, id)
      if (!r) return
      apply(r.ops, 'Duplicate tab', { tab: id }, { tab: r.tab.id })
      switchTab(r.tab.id)
    },
    remove: (id: string) => {
      const r = removeTabOps(latest.current.model, id)
      if (!r) return notify('A document needs at least one tab.')
      const title = latest.current.model.tabs.find((t) => t.id === id)?.title ?? 'Tab'
      apply(r.ops, 'Delete tab', { tab: id }, { tab: r.next })
      switchTab(r.next)
      notify('Deleted “' + title + '”', {
        label: 'Undo',
        run: () => restoreLocation(latest.current.session.undo()),
      })
    },
    move: (id: string, dir: -1 | 1) => {
      const ops = moveTabOps(latest.current.model, id, dir)
      if (ops) apply(ops, 'Move tab', { tab: id }, { tab: id })
    },
  }

  /* ───────────── Commands ───────────── */
  const ctx: DocCommandContext | null = editor
    ? {
        editor,
        model,
        tab: tab.id,
        editable,
        canEdit,
        canAccept,
        forced,
        suggesting: suggesting(editor.state),
        setSuggesting: (on) => {
          if (forced) return
          suggestOn.current = on
          editor.view.dispatch(setSuggesting(editor.state, on))
          notify(
            on ? 'Suggesting: your edits are tracked for review' : 'Editing: changes apply directly',
          )
        },
        decideAll: (decision) => {
          const tr = decideSuggestions(editor.state, null, decision)
          if (tr) editor.view.dispatch(tr)
        },
        apply: (ops, label) => apply(ops, label),
        open: (d) => {
          if (d.kind === 'link') setLinkEditing(true)
          else setDialog(d)
        },
        openPanel: (id) => slots.openPanel(id),
        ruler,
        setRuler: (on) => {
          setRulerState(on)
          try {
            localStorage.setItem(RULER_KEY, on ? '1' : '0')
          } catch {
            /* private mode */
          }
        },
        painting: !!paint,
        startPaint: () => setPaint(paint ? null : capturePaint(editor.state)),
        undo: () => undoFrom('undo'),
        redo: () => undoFrom('redo'),
        canUndo: () => (editable && undoDepth(editor.state) > 0) || session.canUndo,
        canRedo: () => (editable && redoDepth(editor.state) > 0) || session.canRedo,
        tabs,
        print: () => {
          setAutoPrint(true)
          setDialog({ kind: 'printPreview' })
        },
        insertComment: () => {
          if (!caps.comment) return notify('You can’t comment on this file.')
          slots.openPanel('threads')
          requestComment()
        },
      }
    : null
  useCommands(ctx ? docCommands(ctx) : [])

  /* ───────────── Panels, find, status ───────────── */
  usePanel({
    id: 'outline',
    title: 'Outline',
    icon: ListTree,
    side: 'left',
    render: () =>
      editorRef.current ? (
        <OutlinePanel editor={editorRef.current} scroller={() => scrollRef.current} />
      ) : null,
  })
  usePanel({
    id: 'suggestions',
    title: 'Suggestions',
    icon: GitPullRequestDraft,
    render: () =>
      editorRef.current ? (
        <SuggestionsPanel
          editor={editorRef.current}
          canAccept={canAccept}
          me={host.state.me.id}
          view={view}
          setView={setView}
        />
      ) : null,
  })
  useDocFind(editor, editable)
  const stats = useDocStats(editor)
  const paged = model.page.mode === 'paged'
  const isSuggesting = !!editor && suggesting(editor.state)
  const currentPage = paged && pageInfo && editor ? pageInfo.pageAt(editor.state.selection.from) : null
  const anchored = highlights.current.filter(
    (h) => h.target.kind === 'doc' && h.target.tab === tab.id,
  ).length

  if (!editor) return null
  const close = () => {
    setDialog(null)
    setAutoPrint(false)
  }
  const footnotes = (ed: Editor, canChange: boolean) => (
    <FootnotesList
      editor={ed}
      editable={canChange}
      onEdit={(pos) => setDialog({ kind: 'footnote', pos })}
    />
  )
  return (
    <div
      ref={rootRef}
      className={'doc-editor' + (paint ? ' is-painting' : '')}
      data-suggest-view={view}
      data-readonly={!editable || undefined}
      style={styleVars(model.styles)}
    >
      <DocTabs
        tabs={model.tabs}
        active={tab.id}
        canEdit={canEdit}
        onSelect={switchTab}
        onAdd={tabs.add}
        onRename={(id) => setDialog({ kind: 'tabRename', tab: id })}
        onDuplicate={tabs.duplicate}
        onRemove={tabs.remove}
        onMove={tabs.move}
      />
      {forced && (
        <div className="doc-mode-note" role="status">
          You can suggest changes. The owner or an editor reviews them.
        </div>
      )}
      <div className="doc-scroll" ref={scrollRef}>
        <PageView
          editor={editor}
          page={model.page}
          onLayout={setPageInfo}
          before={
            ruler ? (
              <Ruler
                editor={editor}
                page={model.page}
                editable={editable}
                canEditPage={canEdit}
                apply={(ops, label) => apply(ops, label)}
              />
            ) : null
          }
          trailing={footnotes(editor, editable)}
        >
          <div className="doc-content" {...scopeProps('text')}>
            <EditorContent editor={editor} />
          </div>
        </PageView>
      </div>
      <FormatBar editor={editor} hidden={linkEditing || !editable} />
      <LinkPopover
        editor={editor}
        editing={linkEditing}
        setEditing={setLinkEditing}
        editable={editable}
        jump={jumpTo}
        go={host.go}
        request={linkRequest}
      />
      <TableControls editor={editor} editable={editable} />
      <ImageToolbar editor={editor} editable={editable} />
      <DocStatus
        stats={stats}
        onOpen={() => setDialog({ kind: 'wordCount' })}
        extra={
          <>
            {isSuggesting && <span className="doc-status-mode">Suggesting</span>}
            {currentPage !== null && pageInfo && (
              <span className="doc-status-page">
                Page {currentPage} of {pageInfo.count}
              </span>
            )}
          </>
        }
      />
      {dialog?.kind === 'pageSetup' && (
        <PageSetupDialog
          editor={editor}
          page={model.page}
          canEdit={canEdit}
          apply={(ops, label) => apply(ops, label)}
          onClose={close}
        />
      )}
      {dialog?.kind === 'printPreview' && (
        <PrintPreview
          editor={editor}
          model={model}
          title={host.item.name + (model.tabs.length > 1 ? ' – ' + tab.title : '')}
          resolveAsset={resolveAsset}
          autoPrint={autoPrint}
          trailing={(ed) => footnotes(ed, false)}
          onClose={close}
        />
      )}
      {dialog?.kind === 'wordCount' && <WordCountDialog stats={stats} onClose={close} />}
      {dialog?.kind === 'image' && (
        <ImageDialog
          editor={editor}
          source={dialog.source}
          replace={dialog.replace}
          parent={host.item.parent}
          items={host.state.items}
          resolve={resolveAsset}
          notify={(m) => {
            notify(m)
            void host.refresh().catch(() => {})
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === 'imageAlt' && <ImageAltDialog editor={editor} onClose={close} />}
      {dialog?.kind === 'footnote' && (
        <FootnoteDialog editor={editor} pos={dialog.pos} onClose={close} />
      )}
      {dialog?.kind === 'bookmark' && <BookmarkDialog editor={editor} onClose={close} />}
      {dialog?.kind === 'crossReference' && (
        <CrossReferenceDialog editor={editor} paged={paged} onClose={close} />
      )}
      {dialog?.kind === 'citation' && <CitationDialog editor={editor} onClose={close} />}
      {dialog?.kind === 'table' && (
        <TableDialog
          onInsert={(rows, cols) => {
            editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run()
            close()
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === 'markdownImport' && (
        <MarkdownImportDialog editor={editor} anchored={anchored} canReplace={canEdit} onClose={close} />
      )}
      {dialog?.kind === 'markdownExport' && (
        <MarkdownExportDialog editor={editor} name={host.item.name} onClose={close} />
      )}
      {dialog?.kind === 'compare' && (
        <CompareDialog item={host.item.id} current={model} onJump={restoreLocation} onClose={close} />
      )}
      {dialog?.kind === 'tabRename' && (
        <TabRenameDialog
          title={model.tabs.find((t) => t.id === dialog.tab)?.title ?? ''}
          onSave={(title) => {
            const ops = renameTabOps(model, dialog.tab, title)
            if (ops) apply(ops, 'Rename tab', { tab: dialog.tab }, { tab: dialog.tab })
            close()
          }}
          onClose={close}
        />
      )}
    </div>
  )
}
