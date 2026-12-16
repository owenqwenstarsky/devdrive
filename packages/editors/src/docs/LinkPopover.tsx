// Link popover: shows the link under the caret (open, copy, edit, remove) and edits links with
// suggestions for headings and bookmarks in this document (internal links use #<block id>).
import { Copy, ExternalLink, Link2Off, Pencil } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { COPY_FAILED, copyText, selectText } from '../../../ui/src/platform'
import { linkActivation } from '../interop/links'
import { isSafeLink } from '../model/richtext'
import { headingsOf } from './extensions'
import { anchorVisible, clampTop, useScrollArea } from './viewport'

/** Client rectangle of the selection, kept current through edits and scrolling. */
export function useSelectionRect(editor: Editor, active = true) {
  const subscribe = useMemo(
    () => (fn: () => void) => {
      if (!active) return () => {}
      editor.on('transaction', fn)
      window.addEventListener('scroll', fn, true)
      window.addEventListener('resize', fn)
      return () => {
        editor.off('transaction', fn)
        window.removeEventListener('scroll', fn, true)
        window.removeEventListener('resize', fn)
      }
    },
    [editor, active],
  )
  const cache = useRef<{
    key: string
    rect: { top: number; bottom: number; left: number; right: number } | null
  }>({ key: '', rect: null })
  const read = () => {
    if (!active || editor.isDestroyed) return null
    try {
      const { from, to } = editor.state.selection
      const a = editor.view.coordsAtPos(from),
        b = editor.view.coordsAtPos(to)
      const rect = {
        top: Math.min(a.top, b.top),
        bottom: Math.max(a.bottom, b.bottom),
        left: Math.min(a.left, b.left),
        right: Math.max(a.right, b.right),
      }
      const key = [rect.top, rect.bottom, rect.left, rect.right].map(Math.round).join()
      if (key !== cache.current.key) cache.current = { key, rect }
      return cache.current.rect
    } catch {
      return null
    }
  }
  return useSyncExternalStore(subscribe, read, () => null)
}

export type LinkTarget = { href: string; label: string; kind: 'heading' | 'bookmark' }

/** Headings and bookmarks to link to. */
export function linkTargets(doc: PMNode): LinkTarget[] {
  const out: LinkTarget[] = headingsOf(doc)
    .filter((h) => h.id)
    .map((h) => ({ href: '#' + h.id, label: h.text || 'Untitled heading', kind: 'heading' }))
  doc.descendants((n) => {
    if (n.type.name === 'bookmark' && n.attrs.id)
      out.push({ href: '#' + n.attrs.id, label: n.attrs.name || 'Bookmark', kind: 'bookmark' })
  })
  return out
}

/** Normalize user input into a safe href (adds https:// to bare domains). */
export function normalizeHref(input: string): string | null {
  const v = input.trim()
  if (!v) return null
  if (isSafeLink(v)) return v
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(v)) return 'https://' + v
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'mailto:' + v
  return null
}

function linkRange(editor: Editor) {
  const { state } = editor
  const type = state.schema.marks.link
  const $from = state.selection.$from
  const mark =
    type.isInSet($from.marks()) ??
    (state.selection.empty ? null : type.isInSet(state.doc.resolve(state.selection.from + 1).marks()))
  if (!mark) return null
  // Expand to the full extent of the link around the caret.
  let start = $from.pos,
    end = $from.pos
  const parent = $from.parent,
    base = $from.start()
  let offset = 0
  const ranges: { from: number; to: number }[] = []
  parent.forEach((child) => {
    if (mark.isInSet(child.marks))
      ranges.push({ from: base + offset, to: base + offset + child.nodeSize })
    offset += child.nodeSize
  })
  for (const r of ranges) {
    if (r.from <= $from.pos && r.to >= $from.pos) {
      start = r.from
      end = r.to
    }
  }
  // Merge adjacent ranges.
  for (const r of ranges) {
    if (r.to === start) start = r.from
    if (r.from === end) end = r.to
  }
  return { from: start, to: end, href: String(mark.attrs.href ?? '') }
}

/**
 * The in-app path of an internal link: a DevDrive path (/files/…), a devdrive:<item> reference (the
 * item's page) or a same-origin URL reduced to its path, query and hash. Null for anything else
 * (in-document #anchors, other origins).
 */
export function appPath(href: string, origin: string = location.origin): string | null {
  const h = href.trim()
  if (h.startsWith('/') && !h.startsWith('//')) return h
  const item = /^devdrive:([A-Za-z0-9-]{1,100})$/i.exec(h)
  if (item) return '/files/' + item[1]
  if (!/^https?:\/\//i.test(h)) return null
  try {
    const u = new URL(h)
    return u.origin === new URL(origin).origin ? u.pathname + u.search + u.hash : null
  } catch {
    return null
  }
}

/**
 * Activate a link: DevDrive and same-origin links navigate inside the app through the host (so the
 * session's unsaved-change protection applies and nothing reloads); anything else needs confirmation
 * (interop/links.ts). Returns the href awaiting confirmation, or null when it was handled.
 */
export function activateLink(
  href: string,
  go: (path: string) => void,
  origin: string = location.origin,
): string | null {
  const a = linkActivation(href, origin)
  if (a.kind !== 'internal') return href
  const path = appPath(a.href, origin)
  if (path) go(path)
  return null
}

/** Open a confirmed external link in a new browsing context without access to this page. */
export function openExternal(href: string) {
  window.open(href, '_blank', 'noopener,noreferrer')
}

function copyLabel(copied: { href: string; ok: boolean } | null, href: string) {
  if (!copied || copied.href !== href) return 'Copy link'
  return copied.ok ? 'Link copied' : COPY_FAILED
}

export function LinkPopover({
  editor,
  editing,
  setEditing,
  editable,
  jump,
  go,
  request,
}: {
  editor: Editor
  editing: boolean
  setEditing: (on: boolean) => void
  editable: boolean
  jump: (id: string) => void
  /** In-app navigation (EditorHost.go). */
  go: (path: string) => void
  /** An external link activated in the text (Mod+click), to confirm here. */
  request?: { href: string } | null
}) {
  const rect = useSelectionRect(editor)
  const area = useScrollArea(editor)
  const current = rect ? linkRange(editor) : null
  const [confirming, setConfirming] = useState<string | null>(null)
  const [copied, setCopied] = useState<{ href: string; ok: boolean } | null>(null)
  const hrefRef = useRef<HTMLAnchorElement>(null)
  const confirmId = useId()
  const confirmRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (request) setConfirming(request.href)
  }, [request])
  // A confirmation is a prompt, not an error: move focus to its primary button (or Cancel).
  useEffect(() => {
    if (!confirming) return
    confirmRef.current?.querySelector<HTMLButtonElement>('button.primary, button')?.focus()
  }, [confirming])
  const cancel = () => {
    setConfirming(null)
    editor.view.focus()
  }
  if (!rect || (!current && !editing)) return null
  // The link view hides while its link is scrolled out of the document's scroll area; the editor
  // (with typed input) stays, clamped inside the scroll area so it never covers the toolbar.
  if (!editing && !anchorVisible(rect, area)) return null
  const style = {
    top: clampTop(rect.bottom + 8, area, 40),
    left: Math.max(8, Math.min(rect.left, window.innerWidth - 380)),
  }
  if (!editing && current)
    return (
      <div className="doc-popover doc-link-view" style={style} role="dialog" aria-label="Link">
        <a
          ref={hrefRef}
          href={current.href}
          className="doc-link-href"
          title={current.href}
          onClick={(e) => {
            e.preventDefault()
            if (current.href.startsWith('#')) jump(current.href.slice(1))
            else setConfirming(activateLink(current.href, go))
          }}
        >
          {current.href.startsWith('#')
            ? (linkTargets(editor.state.doc).find((t) => t.href === current.href)?.label ??
              'Missing heading')
            : current.href}
        </a>
        <button
          type="button"
          className="flat icon"
          aria-label={copyLabel(copied, current.href)}
          title={copyLabel(copied, current.href)}
          onClick={() => {
            const href = current.href
            // Copy inside the click; when the browser refuses, select the address to copy by hand.
            void copyText(href).then((ok) => {
              if (!ok) selectText(hrefRef.current)
              setCopied({ href, ok })
            })
          }}
        >
          <Copy size={15} />
        </button>
        {!current.href.startsWith('#') && (
          <button
            type="button"
            className="flat icon"
            aria-label="Open link"
            title="Open link"
            onClick={() => setConfirming(activateLink(current.href, go))}
          >
            <ExternalLink size={15} />
          </button>
        )}
        {confirming && (
          <span
            ref={confirmRef}
            className="doc-link-confirm"
            role="group"
            aria-labelledby={confirmId}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                cancel()
              }
            }}
          >
            {linkActivation(confirming, location.origin).kind === 'unsafe' ? (
              <span id={confirmId}>This link can’t be opened.</span>
            ) : (
              <>
                <span id={confirmId}>
                  {(linkActivation(confirming, location.origin) as { confirm?: string }).confirm}
                </span>
                <button
                  type="button"
                  className="small primary"
                  onClick={() => {
                    openExternal(confirming)
                    setConfirming(null)
                  }}
                >
                  Open
                </button>
              </>
            )}
            <button type="button" className="small flat" onClick={cancel}>
              Cancel
            </button>
          </span>
        )}
        {editable && (
          <>
            <button
              type="button"
              className="flat icon"
              aria-label="Edit link"
              title="Edit link"
              onClick={() => setEditing(true)}
            >
              <Pencil size={15} />
            </button>
            <button
              type="button"
              className="flat icon"
              aria-label="Remove link"
              title="Remove link"
              onClick={() => {
                editor
                  .chain()
                  .focus()
                  .setTextSelection({ from: current.from, to: current.to })
                  .unsetLink()
                  .run()
              }}
            >
              <Link2Off size={15} />
            </button>
          </>
        )}
      </div>
    )
  return <LinkEditor editor={editor} current={current} style={style} onClose={() => setEditing(false)} />
}

function LinkEditor({
  editor,
  current,
  style,
  onClose,
}: {
  editor: Editor
  current: { from: number; to: number; href: string } | null
  style: { top: number; left: number }
  onClose: () => void
}) {
  const sel = editor.state.selection
  const initialText = current
    ? editor.state.doc.textBetween(current.from, current.to)
    : editor.state.doc.textBetween(sel.from, sel.to, ' ')
  const [text, setText] = useState(initialText)
  const [href, setHref] = useState(current?.href ?? '')
  const [error, setError] = useState('')
  const targets = useMemo(() => linkTargets(editor.state.doc), [editor])
  const matches =
    href && !href.includes('/') && !href.includes('.')
      ? targets
          .filter((t) => t.label.toLowerCase().includes(href.toLowerCase().replace(/^#/, '')))
          .slice(0, 6)
      : []
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const apply = (value: string, label?: string) => {
    const target = targets.find((t) => t.href === value)
    const safe = value.startsWith('#') ? value : normalizeHref(value)
    if (!safe) return setError('Enter a web address, email address or choose a heading')
    const words = (text || label || target?.label || safe).slice(0, 2000)
    const range = current ?? { from: sel.from, to: sel.to }
    const tr = editor.state.tr
    const marks = editor.state.doc
      .resolve(range.from)
      .marks()
      .filter((m) => m.type.name !== 'link')
    const linkMark = editor.schema.marks.link.create({ href: safe })
    const existing = editor.state.doc.textBetween(range.from, range.to)
    if (existing !== words)
      tr.replaceWith(range.from, range.to, editor.schema.text(words, [...marks, linkMark]))
    else tr.addMark(range.from, range.to, linkMark)
    const end = range.from + words.length
    tr.setSelection(TextSelection.create(tr.doc, end)).removeStoredMark(editor.schema.marks.link)
    editor.view.dispatch(tr)
    editor.view.focus()
    onClose()
  }
  return (
    <form
      className="doc-popover doc-link-edit"
      style={style}
      role="dialog"
      aria-label="Edit link"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
          editor.view.focus()
        }
      }}
      onSubmit={(e) => {
        e.preventDefault()
        apply(href)
      }}
    >
      <label>
        Text
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Text to display" />
      </label>
      <label>
        Link
        <input
          ref={input}
          value={href}
          onChange={(e) => {
            setHref(e.target.value)
            setError('')
          }}
          placeholder="Paste a link, or search headings"
          aria-invalid={!!error || undefined}
          aria-describedby={error ? 'doc-link-error' : undefined}
        />
      </label>
      {error && (
        <p id="doc-link-error" className="doc-error" role="alert">
          {error}
        </p>
      )}
      {matches.length > 0 && (
        <ul className="doc-link-targets" role="listbox" aria-label="Headings and bookmarks">
          {matches.map((t) => (
            <li key={t.href} role="option" aria-selected="false">
              <button type="button" onClick={() => apply(t.href, t.label)}>
                <span className="doc-link-kind">{t.kind === 'heading' ? 'Heading' : 'Bookmark'}</span>{' '}
                {t.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button className="primary" disabled={!href.trim()}>
          Apply
        </button>
      </div>
    </form>
  )
}
