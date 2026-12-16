// References: footnotes (numbered references in the text, notes listed after the text and in print),
// bookmarks, cross-references to headings, bookmarks, figures, tables and footnotes, and citations
// with a generated bibliography.
import { useMemo, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Modal } from '../shell/Menu'
import { newId } from '../model/ids'
import type { CitationAttrs } from './extensions'
import { citationLabel, citedSources, numbering, selectAt } from './extensions'
import { useSelectionRect } from './LinkPopover'

/* ───────────────────────── Footnotes ───────────────────────── */

export type FootnoteEntry = { pos: number; id: string | null; n: number; note: string }

/** Footnote references in document order with their numbers and text. */
export function footnotesOf(doc: PMNode): FootnoteEntry[] {
  const nums = numbering(doc).footnotes
  const out: FootnoteEntry[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'footnoteReference')
      out.push({
        pos,
        id: (node.attrs.id as string | null) ?? null,
        n: nums.get(pos) ?? out.length + 1,
        note: (node.attrs.note as string) ?? '',
      })
  })
  return out
}

/** Notes after the text (also measured as part of the last page and printed). */
export function FootnotesList({
  editor,
  editable,
  onEdit,
}: {
  editor: Editor
  editable: boolean
  onEdit: (pos: number) => void
}) {
  useSelectionRect(editor) // re-render on edits
  const notes = footnotesOf(editor.state.doc)
  if (!notes.length) return null
  return (
    <section className="doc-footnotes" role="doc-endnotes" aria-label="Footnotes">
      <hr />
      <ol>
        {notes.map((f) => (
          <li key={f.pos} value={f.n} id={f.id ? 'fn-' + f.id : undefined}>
            <button
              type="button"
              className="doc-footnote-back"
              aria-label={'Go to reference ' + f.n}
              onClick={() => {
                selectAt(editor, f.pos)
                editor.view.focus()
              }}
            >
              {f.n}
            </button>
            {editable ? (
              <button
                type="button"
                className="doc-footnote-text"
                onClick={() => onEdit(f.pos)}
                title="Edit footnote"
              >
                {f.note || <em>Empty footnote</em>}
              </button>
            ) : (
              <span className="doc-footnote-text">{f.note || <em>Empty footnote</em>}</span>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}

export function FootnoteDialog({
  editor,
  pos,
  onClose,
}: {
  editor: Editor
  pos: number
  onClose: () => void
}) {
  const node = editor.state.doc.nodeAt(pos)
  const valid = node?.type.name === 'footnoteReference'
  const [note, setNote] = useState(valid ? ((node!.attrs.note as string) ?? '') : '')
  const n = valid ? numbering(editor.state.doc).footnotes.get(pos) : undefined
  if (!valid) return null
  const fresh = !(node!.attrs.note as string)
  const close = (save: boolean) => {
    const current = editor.state.doc.nodeAt(pos)
    if (current?.type.name === 'footnoteReference') {
      const text = note.trim()
      if (save && text) {
        if (text !== current.attrs.note)
          editor.view.dispatch(
            editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, note: text }),
          )
      } else if (fresh && !current.attrs.note) {
        // A new footnote left empty is removed without its own undo step.
        editor.view.dispatch(
          editor.state.tr.delete(pos, pos + current.nodeSize).setMeta('addToHistory', false),
        )
      }
    }
    editor.view.focus()
    onClose()
  }
  return (
    <Modal title={'Footnote ' + (n ?? '')} onClose={() => close(false)}>
      <form
        className="doc-form"
        onSubmit={(e) => {
          e.preventDefault()
          close(true)
        }}
      >
        <label>
          Note text
          <textarea
            rows={4}
            maxLength={5000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            data-autofocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                close(true)
              }
            }}
          />
        </label>
        <div className="dialog-actions">
          {!fresh && (
            <button
              type="button"
              className="flat danger"
              onClick={() => {
                const current = editor.state.doc.nodeAt(pos)
                if (current?.type.name === 'footnoteReference')
                  editor.view.dispatch(editor.state.tr.delete(pos, pos + current.nodeSize))
                onClose()
              }}
            >
              Remove footnote
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="flat" onClick={() => close(false)}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!note.trim()}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  )
}

/* ───────────────────────── Bookmarks ───────────────────────── */

export function bookmarksOf(doc: PMNode) {
  const out: { pos: number; id: string; name: string }[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'bookmark' && node.attrs.id)
      out.push({ pos, id: node.attrs.id as string, name: (node.attrs.name as string) || 'Bookmark' })
  })
  return out
}

export function BookmarkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const existing = bookmarksOf(editor.state.doc)
  const sel = editor.state.selection
  const [name, setName] = useState(() =>
    editor.state.doc.textBetween(sel.from, sel.to, ' ').trim().slice(0, 80),
  )
  const clash = existing.some((b) => b.name.toLowerCase() === name.trim().toLowerCase())
  const insert = () => {
    const at = editor.state.selection.from
    editor
      .chain()
      .focus()
      .insertContentAt(at, { type: 'bookmark', attrs: { id: newId('b'), name: name.trim() } })
      .run()
    onClose()
  }
  return (
    <Modal title="Bookmark" onClose={onClose}>
      <form
        className="doc-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() && !clash) insert()
        }}
      >
        <label>
          Name
          <input
            type="text"
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            data-autofocus
            aria-invalid={clash || undefined}
          />
        </label>
        {clash && <p className="doc-error">A bookmark with this name already exists</p>}
        <p className="ed-note">Link to a bookmark from Insert › Link or Insert › Cross-reference.</p>
        {existing.length > 0 && (
          <ul className="doc-pick-list" aria-label="Bookmarks in this tab">
            {existing.map((b) => (
              <li key={b.id}>
                <span>{b.name}</span>
                <button
                  type="button"
                  className="flat small"
                  onClick={() => {
                    selectAt(editor, b.pos)
                    onClose()
                  }}
                >
                  Go to
                </button>
                <button
                  type="button"
                  className="flat small"
                  onClick={() => {
                    const node = editor.state.doc.nodeAt(b.pos)
                    if (node?.type.name === 'bookmark')
                      editor.view.dispatch(editor.state.tr.delete(b.pos, b.pos + node.nodeSize))
                    onClose()
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="dialog-actions">
          <button type="button" className="flat" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!name.trim() || clash}>
            Add bookmark
          </button>
        </div>
      </form>
    </Modal>
  )
}

/* ───────────────────────── Cross-references ───────────────────────── */

export type ReferenceTarget = { id: string; kind: string; label: string }

/** Things a cross-reference can point at, in document order. */
export function referenceTargets(doc: PMNode): ReferenceTarget[] {
  return [...numbering(doc).byId].map(([id, v]) => ({
    id,
    kind: v.kind,
    label: v.kind === 'footnote' ? 'Footnote ' + v.label : v.label,
  }))
}

const KIND_LABELS: Record<string, string> = {
  heading: 'Headings',
  bookmark: 'Bookmarks',
  figure: 'Figures',
  table: 'Tables',
  footnote: 'Footnotes',
}

export function CrossReferenceDialog({
  editor,
  paged,
  onClose,
}: {
  editor: Editor
  paged: boolean
  onClose: () => void
}) {
  const targets = useMemo(() => referenceTargets(editor.state.doc), [editor])
  const [target, setTarget] = useState(targets[0]?.id ?? '')
  const [show, setShow] = useState<'text' | 'number' | 'page'>('text')
  const chosen = targets.find((t) => t.id === target)
  const numbered = chosen && ['figure', 'table', 'footnote'].includes(chosen.kind)
  const groups = [...new Set(targets.map((t) => t.kind))]
  return (
    <Modal title="Cross-reference" onClose={onClose}>
      <form
        className="doc-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!chosen) return
          editor
            .chain()
            .focus()
            .insertContent({
              type: 'crossReference',
              attrs: { target, show: show === 'number' && !numbered ? 'text' : show },
            })
            .run()
          onClose()
        }}
      >
        {targets.length ? (
          <label>
            Refer to
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              data-autofocus
              size={Math.min(10, targets.length + groups.length)}
            >
              {groups.map((g) => (
                <optgroup key={g} label={KIND_LABELS[g] ?? g}>
                  {targets
                    .filter((t) => t.kind === g)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        ) : (
          <p className="ed-note">Add headings, bookmarks, images or tables first.</p>
        )}
        <fieldset className="doc-radios">
          <legend>Show</legend>
          <label>
            <input type="radio" name="show" checked={show === 'text'} onChange={() => setShow('text')} />
            Text
          </label>
          <label>
            <input
              type="radio"
              name="show"
              checked={show === 'number'}
              disabled={!numbered}
              onChange={() => setShow('number')}
            />
            Number
          </label>
          <label title={paged ? undefined : 'Page numbers appear in paged layout'}>
            <input
              type="radio"
              name="show"
              checked={show === 'page'}
              disabled={!paged}
              onChange={() => setShow('page')}
            />
            Page number
          </label>
        </fieldset>
        <p className="ed-note">Cross-references update when the target moves or is renamed.</p>
        <div className="dialog-actions">
          <button type="button" className="flat" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!chosen}>
            Insert
          </button>
        </div>
      </form>
    </Modal>
  )
}

/* ───────────────────────── Citations ───────────────────────── */

const EMPTY: CitationAttrs = {
  key: '',
  author: '',
  title: '',
  year: '',
  publisher: '',
  url: '',
  page: '',
}

export function CitationDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const sources = useMemo(() => citedSources(editor.state.doc), [editor])
  const [key, setKey] = useState<string>(sources.length ? sources[0].key : '')
  const [draft, setDraft] = useState<CitationAttrs>(EMPTY)
  const [page, setPage] = useState('')
  const isNew = !key
  const source = isNew ? draft : (sources.find((s) => s.key === key) ?? draft)
  const valid = isNew ? !!(draft.author.trim() || draft.title.trim()) : true
  const field = (k: keyof CitationAttrs, label: string, type = 'text') => (
    <label>
      {label}
      <input
        type={type}
        value={draft[k]}
        maxLength={k === 'url' ? 2000 : 300}
        onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
      />
    </label>
  )
  return (
    <Modal title="Citation" onClose={onClose}>
      <form
        className="doc-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid) return
          const attrs: CitationAttrs = {
            ...EMPTY,
            ...Object.fromEntries(
              Object.entries(source).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]),
            ),
            key: isNew ? newId('c') : key,
            page: page.trim(),
          }
          if (attrs.url && !/^https?:\/\//i.test(attrs.url)) attrs.url = ''
          editor.chain().focus().insertContent({ type: 'citation', attrs }).run()
          onClose()
        }}
      >
        {sources.length > 0 && (
          <label>
            Source
            <select value={key} onChange={(e) => setKey(e.target.value)} data-autofocus>
              {sources.map((s) => (
                <option key={s.key} value={s.key}>
                  {citationLabel({ ...s, page: '' })} {s.title}
                </option>
              ))}
              <option value="">New source…</option>
            </select>
          </label>
        )}
        {isNew && (
          <>
            {field('author', 'Author(s)')}
            {field('title', 'Title')}
            <div className="doc-form-row">
              {field('year', 'Year')}
              {field('publisher', 'Publisher')}
            </div>
            {field('url', 'URL', 'url')}
          </>
        )}
        <label>
          Page (optional)
          <input type="text" value={page} maxLength={40} onChange={(e) => setPage(e.target.value)} />
        </label>
        <p className="ed-note">
          Preview: {citationLabel({ ...source, page })}. Insert › Citations › Bibliography lists cited
          sources.
        </p>
        <div className="dialog-actions">
          <button type="button" className="flat" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!valid}>
            Insert citation
          </button>
        </div>
      </form>
    </Modal>
  )
}
