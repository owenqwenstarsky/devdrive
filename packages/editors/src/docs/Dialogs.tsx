// Small Docs dialogs: Markdown import (insert or replace, with a loss preview), Markdown export with
// a loss preview, table size picker and tab rename.
import { FileDown, FileUp } from 'lucide-react'
import { useState } from 'react'
import type { Editor } from '@tiptap/react'
import { Fragment as PMFragment, Slice } from '@tiptap/pm/model'
import { Modal } from '../shell/Menu'
import type { RichNode } from '../model/richtext'
import {
  analyzeMarkdownImport,
  downloadText,
  markdownExportLosses,
  replacementLosses,
  toMarkdown,
  type MarkdownReport,
} from './Markdown'

export function MarkdownImportDialog({
  editor,
  anchored,
  canReplace,
  onClose,
}: {
  editor: Editor
  /** Number of comment threads anchored in this tab. */
  anchored: number
  canReplace: boolean
  onClose: () => void
}) {
  const [file, setFile] = useState<{
    name: string
    doc: RichNode | null
    report: MarkdownReport
  } | null>(null)
  const [mode, setMode] = useState<'insert' | 'replace'>('insert')
  const losses = file
    ? [
        ...file.report.losses,
        ...(mode === 'replace' ? replacementLosses(editor.getJSON() as RichNode, anchored) : []),
      ]
    : []
  const run = () => {
    if (!file?.doc) return
    const schema = editor.schema
    const content = PMFragment.fromArray((file.doc.content ?? []).map((n) => schema.nodeFromJSON(n)))
    const tr = editor.state.tr
    if (mode === 'replace') tr.replaceWith(0, tr.doc.content.size, content)
    else tr.replaceSelection(new Slice(content, 0, 0))
    editor.view.dispatch(tr.scrollIntoView())
    editor.view.focus()
    onClose()
  }
  const s = file?.report.summary
  return (
    <Modal title="Import Markdown" onClose={onClose}>
      <label className="doc-file-pick">
        <FileUp size={16} /> {file ? file.name : 'Choose a .md file'}
        <input
          type="file"
          accept=".md,.markdown,text/markdown,text/plain"
          data-autofocus
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            if (f.size > 3_000_000) {
              setFile({
                name: f.name,
                doc: null,
                report: {
                  summary: {
                    headings: 0,
                    paragraphs: 0,
                    lists: 0,
                    tables: 0,
                    images: 0,
                    links: 0,
                    code: 0,
                  },
                  losses: ['This file is too large to import (3 MB maximum)'],
                },
              })
              return
            }
            const r = analyzeMarkdownImport(editor, await f.text())
            setFile({ name: f.name, ...r })
          }}
        />
      </label>
      {file && (
        <>
          <fieldset className="doc-radios">
            <legend>Where should it go?</legend>
            <label>
              <input
                type="radio"
                name="mode"
                checked={mode === 'insert'}
                onChange={() => setMode('insert')}
              />{' '}
              Insert at the cursor
            </label>
            <label>
              <input
                type="radio"
                name="mode"
                checked={mode === 'replace'}
                disabled={!canReplace}
                onChange={() => setMode('replace')}
              />{' '}
              Replace this tab’s content
            </label>
          </fieldset>
          {s && file.doc && (
            <p className="ed-note">
              {s.headings} headings, {s.paragraphs} paragraphs, {s.lists} lists, {s.tables} tables,{' '}
              {s.links} links
            </p>
          )}
          {losses.length > 0 && (
            <div className="doc-losses" role="note">
              <strong>Before you import</strong>
              <ul>
                {losses.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!file?.doc} onClick={run}>
          {mode === 'replace' ? 'Replace content' : 'Insert'}
        </button>
      </div>
    </Modal>
  )
}

export function MarkdownExportDialog({
  editor,
  name,
  onClose,
}: {
  editor: Editor
  name: string
  onClose: () => void
}) {
  const doc = editor.getJSON() as RichNode
  const losses = markdownExportLosses(doc)
  return (
    <Modal title="Download as Markdown" onClose={onClose}>
      <p>Markdown keeps headings, lists, links, tables, code and emphasis.</p>
      <div className="doc-losses" role="note">
        <strong>Not included</strong>
        <ul>
          {losses.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          data-autofocus
          onClick={() => {
            downloadText(toMarkdown(editor, doc), name.replace(/\.[^.]+$/, '') + '.md')
            onClose()
          }}
        >
          <FileDown size={16} /> Download
        </button>
      </div>
    </Modal>
  )
}

/** Grid picker for a new table. */
export function TableDialog({
  onInsert,
  onClose,
}: {
  onInsert: (rows: number, cols: number) => void
  onClose: () => void
}) {
  const [hover, setHover] = useState({ r: 3, c: 3 })
  const [rows, setRows] = useState(3)
  const [cols, setCols] = useState(3)
  return (
    <Modal title="Insert table" onClose={onClose}>
      <div
        className="doc-table-grid"
        role="grid"
        aria-label="Table size"
        onMouseLeave={() => setHover({ r: rows, c: cols })}
      >
        {Array.from({ length: 8 }, (_, r) => (
          <div role="row" key={r}>
            {Array.from({ length: 10 }, (_, c) => (
              <button
                type="button"
                role="gridcell"
                key={c}
                aria-label={r + 1 + ' by ' + (c + 1)}
                className={r < hover.r && c < hover.c ? 'on' : ''}
                onMouseEnter={() => setHover({ r: r + 1, c: c + 1 })}
                onFocus={() => setHover({ r: r + 1, c: c + 1 })}
                onClick={() => onInsert(r + 1, c + 1)}
              />
            ))}
          </div>
        ))}
      </div>
      <p className="ed-note" aria-live="polite">
        {hover.r} × {hover.c}
      </p>
      <div className="doc-inline-fields">
        <label>
          Rows{' '}
          <input
            type="number"
            min={1}
            max={50}
            value={rows}
            onChange={(e) => setRows(Math.max(1, Math.min(50, +e.target.value || 1)))}
          />
        </label>
        <label>
          Columns{' '}
          <input
            type="number"
            min={1}
            max={20}
            value={cols}
            onChange={(e) => setCols(Math.max(1, Math.min(20, +e.target.value || 1)))}
          />
        </label>
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" onClick={() => onInsert(rows, cols)}>
          Insert
        </button>
      </div>
    </Modal>
  )
}

export function TabRenameDialog({
  title,
  onSave,
  onClose,
}: {
  title: string
  onSave: (title: string) => void
  onClose: () => void
}) {
  const [value, setValue] = useState(title)
  const clean = value.trim().slice(0, 200)
  return (
    <Modal title="Rename tab" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (clean) onSave(clean)
        }}
      >
        <label>
          Tab name
          <input
            value={value}
            maxLength={200}
            data-autofocus
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={!clean}>
            Rename
          </button>
        </div>
      </form>
    </Modal>
  )
}
