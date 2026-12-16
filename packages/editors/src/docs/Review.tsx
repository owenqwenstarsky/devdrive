// Review: the Suggestions panel (each suggestion with author, time and text; accept or reject one or
// all; preview the document as accepted or as the original) and Compare versions (any two saved
// versions or the working copy, block by block, with jumps into the current document).
import { Check, GitCompare, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { detail } from '../../../contracts/src/client'
import type { RevisionInfo } from '../../../contracts/src/client'
import { when } from '../../../ui/src/Parts'
import { Modal } from '../shell/Menu'
import { PanelState } from '../shell/Panel'
import { openBody } from '../schema'
import type { DocFile } from '../model/v2'
import type { DiffResult, DiffChange } from '../session/diff'
import type { Location } from '../session/types'
import { diffDocs } from './diff'
import { decideSuggestions, suggestionGroups } from './Suggestions'
import { snippet } from './diff'
import { useSelectionRect } from './LinkPopover'

export type SuggestView = 'markup' | 'accepted' | 'original'

export function decideOne(editor: Editor, id: string, decision: 'accept' | 'reject') {
  const tr = decideSuggestions(editor.state, new Set([id]), decision)
  if (tr) editor.view.dispatch(tr)
  return !!tr
}

export function SuggestionsPanel({
  editor,
  canAccept,
  me,
  view,
  setView,
}: {
  editor: Editor
  /** Accept and reject anyone's suggestions (edit rights). */
  canAccept: boolean
  /** Current user ID: people can withdraw their own suggestions. */
  me: string
  view: SuggestView
  setView: (v: SuggestView) => void
}) {
  useSelectionRect(editor) // re-render on edits and selection
  const groups = suggestionGroups(editor.state.doc)
  const sel = editor.state.selection
  const current = groups.find((g) => sel.from >= g.from && sel.from <= g.to)?.id
  const jump = (from: number, to: number) => {
    editor
      .chain()
      .setTextSelection({ from, to: Math.min(to, editor.state.doc.content.size) })
      .scrollIntoView()
      .run()
    editor.view.focus()
  }
  const all = (decision: 'accept' | 'reject') => {
    const ids = canAccept ? null : new Set(groups.filter((g) => g.author === me).map((g) => g.id))
    const tr = decideSuggestions(editor.state, ids, decision)
    if (tr) editor.view.dispatch(tr)
  }
  const mine = groups.filter((g) => g.author === me).length
  return (
    <div className="doc-review">
      <div className="doc-review-bar">
        <label>
          Show
          <select value={view} onChange={(e) => setView(e.target.value as SuggestView)}>
            <option value="markup">Suggestions</option>
            <option value="accepted">Preview accepted</option>
            <option value="original">Original</option>
          </select>
        </label>
        {groups.length > 0 && canAccept && (
          <>
            <button type="button" className="small" onClick={() => all('accept')}>
              <Check size={14} /> Accept all
            </button>
            <button type="button" className="small" onClick={() => all('reject')}>
              <X size={14} /> Reject all
            </button>
          </>
        )}
        {!canAccept && mine > 0 && (
          <button type="button" className="small" onClick={() => all('reject')}>
            Withdraw all mine
          </button>
        )}
      </div>
      {!groups.length && (
        <PanelState kind="empty">
          No suggestions. Turn on suggesting (Tools › Suggest edits) to propose changes.
        </PanelState>
      )}
      <ul className="doc-review-list" aria-label="Suggestions">
        {groups.map((g) => {
          const own = g.author === me
          const describe = [
            g.inserted && 'Add “' + snippet(g.inserted.replace(/¶/g, ' ¶ '), 80) + '”',
            g.deleted && 'Delete “' + snippet(g.deleted, 80) + '”',
            g.format &&
              !g.inserted &&
              !g.deleted &&
              (g.block ? 'Change paragraph style' : 'Change formatting'),
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <li key={g.id} className={g.id === current ? 'is-active' : ''}>
              <button type="button" className="doc-review-item" onClick={() => jump(g.from, g.to)}>
                <strong>{g.authorName}</strong>
                {g.time && <small>{when(g.time)}</small>}
                <span>{describe || 'Suggestion'}</span>
              </button>
              <div className="doc-review-actions">
                {canAccept && (
                  <button
                    type="button"
                    className="flat icon"
                    aria-label="Accept suggestion"
                    title="Accept"
                    onClick={() => decideOne(editor, g.id, 'accept')}
                  >
                    <Check size={16} />
                  </button>
                )}
                {(canAccept || own) && (
                  <button
                    type="button"
                    className="flat icon"
                    aria-label={canAccept ? 'Reject suggestion' : 'Withdraw suggestion'}
                    title={canAccept ? 'Reject' : 'Withdraw'}
                    onClick={() => decideOne(editor, g.id, 'reject')}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/* ───────────────────────── Compare versions ───────────────────────── */

type Side = number | 'current'

export function CompareDialog({
  item,
  current,
  onJump,
  onClose,
  load = loadRevision,
  revisions: given,
}: {
  item: string
  current: DocFile
  onJump: (location: Location) => void
  onClose: () => void
  /** Loads a saved version (injectable for tests). */
  load?: (item: string, revision: number) => Promise<DocFile | null>
  /** Known versions; fetched when omitted. */
  revisions?: RevisionInfo[]
}) {
  const [revisions, setRevisions] = useState<RevisionInfo[] | null>(given ?? null)
  const [a, setA] = useState<Side | null>(null)
  const [b, setB] = useState<Side>('current')
  const [result, setResult] = useState<DiffResult | 'loading' | 'error' | null>(null)
  useEffect(() => {
    if (given) return
    let live = true
    detail(item)
      .then((d) => live && setRevisions(d.revisions.slice().sort((x, y) => y.number - x.number)))
      .catch(() => live && setRevisions([]))
    return () => {
      live = false
    }
  }, [item, given])
  useEffect(() => {
    if (a === null && revisions?.length) setA(revisions[0].number)
  }, [revisions, a])
  useEffect(() => {
    if (a === null) return
    let live = true
    setResult('loading')
    const get = (s: Side) => (s === 'current' ? Promise.resolve(current) : load(item, s))
    Promise.all([get(a), get(b)])
      .then(([x, y]) => live && setResult(x && y ? diffDocs(x, y) : 'error'))
      .catch(() => live && setResult('error'))
    return () => {
      live = false
    }
  }, [a, b, item, current, load])
  const label = (s: Side) => (s === 'current' ? 'Current document' : 'Version ' + s)
  const options = (
    <>
      <option value="current">Current document</option>
      {revisions?.map((r) => (
        <option key={r.number} value={r.number}>
          Version {r.number}
          {r.label ? ' “' + r.label + '”' : ''} · {when(r.created)}
        </option>
      ))}
    </>
  )
  const parse = (v: string): Side => (v === 'current' ? 'current' : Number(v))
  return (
    <Modal title="Compare versions" onClose={onClose} wide>
      {revisions === null ? (
        <PanelState kind="loading">Loading versions…</PanelState>
      ) : !revisions.length ? (
        <PanelState kind="empty">No saved versions yet. Save a version to compare.</PanelState>
      ) : (
        <>
          <div className="doc-form-row">
            <label>
              From
              <select
                value={String(a ?? '')}
                onChange={(e) => setA(parse(e.target.value))}
                data-autofocus
              >
                {options}
              </select>
            </label>
            <GitCompare size={16} aria-hidden />
            <label>
              To
              <select value={String(b)} onChange={(e) => setB(parse(e.target.value))}>
                {options}
              </select>
            </label>
          </div>
          {result === 'loading' && <PanelState kind="loading">Comparing…</PanelState>}
          {result === 'error' && <PanelState kind="error">That version could not be opened.</PanelState>}
          {result && typeof result === 'object' && (
            <DiffList
              result={result}
              title={label(a!) + ' → ' + label(b)}
              onJump={
                b === 'current'
                  ? (c) => {
                      if (c.location) {
                        onJump(c.location)
                        onClose()
                      }
                    }
                  : undefined
              }
            />
          )}
        </>
      )}
      <div className="dialog-actions">
        <button type="button" className="flat" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  )
}

function DiffList({
  result,
  title,
  onJump,
}: {
  result: DiffResult
  title: string
  onJump?: (c: DiffChange) => void
}) {
  return (
    <div className="doc-diff" aria-label={title}>
      <p className="doc-diff-summary" role="status">
        {result.summary}
      </p>
      <ul>
        {result.changes.slice(0, 300).map((c, i) => (
          <li key={i} className={'is-' + c.kind}>
            <span className="doc-diff-kind">{c.kind}</span>
            {onJump && c.location ? (
              <button type="button" className="flat small" onClick={() => onJump(c)}>
                {c.label}
              </button>
            ) : (
              <span>{c.label}</span>
            )}
            {c.before !== undefined && <del>{c.before}</del>}
            {c.after !== undefined && <ins>{c.after}</ins>}
          </li>
        ))}
        {result.changes.length > 300 && <li>…and {result.changes.length - 300} more</li>}
      </ul>
    </div>
  )
}

async function loadRevision(item: string, revision: number): Promise<DocFile | null> {
  const d = await detail(item, revision)
  const o = openBody(d.body, 'doc', { file: item, revision })
  return o.status === 'ready' ? (o.file as DocFile) : null
}
