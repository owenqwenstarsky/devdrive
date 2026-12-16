// Word and character counts for the document and the selection, shown in the status bar.
import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { formatShortcut } from '../commands/shortcuts'
import { Modal } from '../shell/Menu'
import { useStatus } from '../shell/slots'

export type TextStats = { words: number; characters: number; charactersNoSpaces: number }

type Segmenter = { segment: (s: string) => Iterable<{ isWordLike?: boolean }> }
let segmenter: Segmenter | null | undefined
function wordSegmenter(): Segmenter | null {
  if (segmenter !== undefined) return segmenter
  const Ctor = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => Segmenter }).Segmenter
  segmenter = Ctor ? new Ctor(undefined, { granularity: 'word' }) : null
  return segmenter
}

/** Words in text. Uses the platform word segmenter (handles CJK and Thai) when available. */
export function countWords(text: string): number {
  if (!text.trim()) return 0
  const seg = wordSegmenter()
  if (seg) {
    let n = 0
    for (const s of seg.segment(text)) if (s.isWordLike) n++
    return n
  }
  return text.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu)?.length ?? 0
}

export function textStats(text: string): TextStats {
  const chars = [...text.replace(/\n/g, '')]
  return {
    words: countWords(text),
    characters: chars.length,
    charactersNoSpaces: chars.filter((c) => !/\s/u.test(c)).length,
  }
}

/** Visible text between two positions, excluding text suggested for deletion. */
export function visibleText(doc: PMNode, from = 0, to = doc.content.size) {
  let out = ''
  let lastBlock = -1
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      if (lastBlock >= 0) out += '\n'
      lastBlock = pos
      return true
    }
    if (node.isText) {
      if (node.marks.some((m) => m.type.name === 'deletion')) return false
      const s = Math.max(from, pos) - pos,
        e = Math.min(to, pos + node.nodeSize) - pos
      out += node.text!.slice(s, e)
    } else if (node.type.name === 'hardBreak') out += '\n'
    return true
  })
  return out
}

export function docStats(doc: PMNode, from?: number, to?: number) {
  return textStats(visibleText(doc, from, to))
}

export function useDocStats(editor: Editor | null) {
  const [stats, setStats] = useState<{ doc: TextStats; selection: TextStats | null }>({
    doc: { words: 0, characters: 0, charactersNoSpaces: 0 },
    selection: null,
  })
  useEffect(() => {
    if (!editor) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const compute = () => {
      timer = undefined
      const { from, to, empty } = editor.state.selection
      setStats({
        doc: docStats(editor.state.doc),
        selection: empty ? null : docStats(editor.state.doc, from, to),
      })
    }
    const schedule = () => {
      if (!timer) timer = setTimeout(compute, 250)
    }
    compute()
    editor.on('transaction', schedule)
    return () => {
      editor.off('transaction', schedule)
      if (timer) clearTimeout(timer)
    }
  }, [editor])
  return stats
}

const n = (x: number) => x.toLocaleString()

/** Status bar word count. Clicking opens the full count dialog. */
export function DocStatus({
  stats,
  onOpen,
  extra,
}: {
  stats: ReturnType<typeof useDocStats>
  onOpen: () => void
  extra?: React.ReactNode
}) {
  const label = stats.selection
    ? `${n(stats.selection.words)} of ${n(stats.doc.words)} words`
    : `${n(stats.doc.words)} ${stats.doc.words === 1 ? 'word' : 'words'}`
  useStatus(
    'doc-stats',
    <span className="doc-status">
      {extra}
      <button
        type="button"
        className="doc-status-count"
        onClick={onOpen}
        title={'Word count (' + formatShortcut('Mod+Shift+C') + ')'}
      >
        {label}
      </button>
    </span>,
  )
  return null
}

export function WordCountDialog({
  stats,
  onClose,
}: {
  stats: ReturnType<typeof useDocStats>
  onClose: () => void
}) {
  const row = (label: string, a: number, b?: number) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{n(a)}</td>
      {stats.selection && <td>{n(b ?? 0)}</td>}
    </tr>
  )
  return (
    <Modal title="Word count" onClose={onClose}>
      <table className="doc-wc">
        <thead>
          <tr>
            <td />
            <th scope="col">Document</th>
            {stats.selection && <th scope="col">Selection</th>}
          </tr>
        </thead>
        <tbody>
          {row('Words', stats.doc.words, stats.selection?.words)}
          {row('Characters', stats.doc.characters, stats.selection?.characters)}
          {row(
            'Characters excluding spaces',
            stats.doc.charactersNoSpaces,
            stats.selection?.charactersNoSpaces,
          )}
        </tbody>
      </table>
      <p className="ed-note">Suggested deletions are not counted.</p>
      <div className="dialog-actions">
        <button type="button" className="primary" data-autofocus onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  )
}
