import { ChevronDown, ChevronRight, FileDiff as FileDiffIcon, Rows2, Columns2 } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { readStored, writeStored } from '../../../ui/src/platform'
import { pairs, parseDiff, pathOf, totals, type FileDiff, type Line } from './diff'
import { plural } from './model'

/** Files with more changed lines than this wait for a click before they are drawn. */
export const LARGE_DIFF = 400
const LAYOUT_KEY = 'diff-layout'

const statusLabel: Record<FileDiff['status'], string> = {
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  modified: 'Modified',
}
function Stat({ f }: { f: Pick<FileDiff, 'additions' | 'deletions'> }) {
  return (
    <span className="diff-stat">
      <span className="plus">+{f.additions.toLocaleString()}</span>
      <span className="minus">−{f.deletions.toLocaleString()}</span>
    </span>
  )
}
const sign = (l: Line) => (l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' ')

function Unified({ f }: { f: FileDiff }) {
  return (
    <table className="diff-table">
      <tbody>
        {f.hunks.map((h, i) => (
          <Fragment key={i}>
            <tr className="diff-hunk">
              <td colSpan={3}>{h.header}</td>
            </tr>
            {h.lines.map((l, j) =>
              l.type === 'note' ? (
                <tr key={j} className="diff-noeol">
                  <td colSpan={3}>{l.text}</td>
                </tr>
              ) : (
                <tr key={j} className={'diff-' + l.type}>
                  <td className="num">{l.old}</td>
                  <td className="num">{l.new}</td>
                  <td className="text">
                    <span className="sign" aria-hidden>
                      {sign(l)}
                    </span>
                    {l.text}
                  </td>
                </tr>
              ),
            )}
          </Fragment>
        ))}
      </tbody>
    </table>
  )
}
function Cell({ l, n }: { l?: Line; n?: number }) {
  if (!l) return <td colSpan={2} className="diff-empty" />
  if (l.type === 'note')
    return (
      <td colSpan={2} className="diff-noeol">
        {l.text}
      </td>
    )
  return (
    <>
      <td className={'num diff-' + l.type}>{n}</td>
      <td className={'text diff-' + l.type}>
        <span className="sign" aria-hidden>
          {sign(l)}
        </span>
        {l.text}
      </td>
    </>
  )
}
function Split({ f }: { f: FileDiff }) {
  return (
    <table className="diff-table split-table">
      <tbody>
        {f.hunks.map((h, i) => (
          <Fragment key={i}>
            <tr className="diff-hunk">
              <td colSpan={4}>{h.header}</td>
            </tr>
            {pairs(h.lines).map((r, j) => (
              <tr key={j}>
                <Cell l={r.left} n={r.left?.old} />
                <Cell l={r.right} n={r.right?.new} />
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
    </table>
  )
}

/**
 * A diff as GitHub-style file sections: a summary with totals, an index of files, and each file
 * with line numbers in a unified or side-by-side layout. The layout choice is remembered.
 */
export function DiffView({
  diff,
  open,
  empty = 'No changes.',
}: {
  diff: string
  /** Opens a changed file, when the files can be browsed on a branch. */
  open?: (path: string) => void
  empty?: string
}) {
  const files = useMemo(() => parseDiff(diff), [diff])
  const [split, setSplit] = useState(() => readStored(LAYOUT_KEY) === 'split')
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set())
  const [shown, setShown] = useState<Set<number>>(() => new Set())
  const sum = totals(files)
  if (!files.length) return <p className="muted diff-none">{empty}</p>
  const layout = (value: boolean) => {
    setSplit(value)
    writeStored(LAYOUT_KEY, value ? 'split' : 'unified')
  }
  const toggle = (i: number) =>
    setCollapsed((c) => {
      const next = new Set(c)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  const allCollapsed = collapsed.size === files.length
  return (
    <div className="diffview">
      <div className="diff-summary">
        <FileDiffIcon />
        <strong>{plural(files.length, 'file')} changed</strong>
        <Stat f={sum} />
        <span className="end" />
        <button
          className="small flat"
          onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(files.map((_, i) => i)))}
        >
          {allCollapsed ? 'Expand all' : 'Collapse all'}
        </button>
        <div className="segmented" role="group" aria-label="Diff layout">
          <button aria-pressed={!split} onClick={() => layout(false)}>
            <Rows2 /> Unified
          </button>
          <button aria-pressed={split} onClick={() => layout(true)}>
            <Columns2 /> Split
          </button>
        </div>
      </div>
      {files.length > 1 && (
        <ul className="diff-index" aria-label="Changed files">
          {files.map((f, i) => (
            <li key={i}>
              <button
                className="flat"
                onClick={() => {
                  setCollapsed((c) => {
                    const next = new Set(c)
                    next.delete(i)
                    return next
                  })
                  document.getElementById('diff-file-' + i)?.scrollIntoView?.({ block: 'start' })
                }}
              >
                <span className={'diff-dot ' + f.status} title={statusLabel[f.status]} />
                <span className="path">{pathOf(f)}</span>
                <Stat f={f} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.map((f, i) => {
        const closed = collapsed.has(i)
        const size = f.additions + f.deletions
        const waiting = size > LARGE_DIFF && !shown.has(i)
        return (
          <section className="diff-file" id={'diff-file-' + i} key={i}>
            <header>
              <button
                className="flat icon"
                aria-expanded={!closed}
                aria-label={(closed ? 'Show ' : 'Hide ') + pathOf(f)}
                onClick={() => toggle(i)}
              >
                {closed ? <ChevronRight /> : <ChevronDown />}
              </button>
              <span className={'badge diff-status ' + f.status}>{statusLabel[f.status]}</span>
              <code className="path" title={pathOf(f)}>
                {f.status === 'renamed' ? f.from + ' → ' + f.to : pathOf(f)}
              </code>
              <Stat f={f} />
              {open && f.status !== 'deleted' && (
                <button className="small end" onClick={() => open(pathOf(f))}>
                  View file
                </button>
              )}
            </header>
            {closed ? null : f.binary ? (
              <p className="diff-message">Binary file not shown.</p>
            ) : !f.hunks.length ? (
              <p className="diff-message">
                {f.status === 'renamed' ? 'Renamed without changes.' : 'No changes to the content.'}
              </p>
            ) : waiting ? (
              <div className="diff-message">
                <span>Large diff: {plural(size, 'changed line')}.</span>
                <button className="small" onClick={() => setShown((s) => new Set(s).add(i))}>
                  Load diff
                </button>
              </div>
            ) : (
              <div className="diff-body">{split ? <Split f={f} /> : <Unified f={f} />}</div>
            )}
          </section>
        )
      })}
    </div>
  )
}
