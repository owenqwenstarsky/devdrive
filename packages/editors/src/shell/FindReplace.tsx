// Find and replace bar driven by the editor's FindAdapter (useFind). Match count, case and whole-word
// options, previous/next, replace and replace all (edit permission only). Escape closes, clears
// highlights and returns focus to the document.
import { ArrowDown, ArrowUp, CaseSensitive, Replace, WholeWord, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { rememberFocus } from '../commands/focus'
import type { FindAdapter, FindOptions } from './slots'

export function FindReplace({
  adapter,
  replace: startReplace,
  canEdit,
  onClose,
}: {
  adapter: FindAdapter | null
  replace: boolean
  canEdit: boolean
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [options, setOptions] = useState<FindOptions>({ caseSensitive: false, wholeWord: false })
  const [count, setCount] = useState(0)
  const [current, setCurrent] = useState(-1)
  const [showReplace, setShowReplace] = useState(startReplace && canEdit)
  const input = useRef<HTMLInputElement>(null)
  const restore = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    restore.current = rememberFocus()
    input.current?.focus()
    input.current?.select()
  }, [])
  useEffect(() => setShowReplace(startReplace && canEdit), [startReplace, canEdit])
  useEffect(() => {
    if (!adapter) return
    const n = query ? adapter.search(query, options) : 0
    if (!query) adapter.clear()
    setCount(n)
    setCurrent(adapter.current())
  }, [adapter, query, options.caseSensitive, options.wholeWord])
  useEffect(() => () => adapter?.clear(), [adapter])
  const sync = () => adapter && setCurrent(adapter.current())
  const close = () => {
    adapter?.clear()
    onClose()
    restore.current?.()
  }
  const step = (back: boolean) => {
    if (!adapter || !count) return
    if (back) adapter.previous()
    else adapter.next()
    sync()
  }
  const status = !query
    ? ''
    : !adapter
      ? 'Find isn’t available here'
      : count
        ? current + 1 + ' of ' + count
        : 'No results'
  return (
    <div
      className="ed-find"
      role="search"
      aria-label="Find and replace"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="ed-find-row">
        <input
          ref={input}
          aria-label="Find"
          placeholder="Find"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              step(e.shiftKey)
            }
          }}
        />
        <output className="ed-find-count" aria-live="polite">
          {status}
        </output>
        <button
          type="button"
          className="ed-tool"
          aria-label="Match case"
          title="Match case"
          aria-pressed={options.caseSensitive}
          onClick={() => setOptions((o) => ({ ...o, caseSensitive: !o.caseSensitive }))}
        >
          <CaseSensitive size={17} />
        </button>
        <button
          type="button"
          className="ed-tool"
          aria-label="Whole words"
          title="Whole words"
          aria-pressed={options.wholeWord}
          onClick={() => setOptions((o) => ({ ...o, wholeWord: !o.wholeWord }))}
        >
          <WholeWord size={17} />
        </button>
        <button
          type="button"
          className="ed-tool"
          aria-label="Previous match"
          title="Previous (Shift+Enter)"
          disabled={!count}
          onClick={() => step(true)}
        >
          <ArrowUp size={17} />
        </button>
        <button
          type="button"
          className="ed-tool"
          aria-label="Next match"
          title="Next (Enter)"
          disabled={!count}
          onClick={() => step(false)}
        >
          <ArrowDown size={17} />
        </button>
        {canEdit && adapter?.replace && (
          <button
            type="button"
            className="ed-tool"
            aria-label="Replace"
            title="Replace"
            aria-expanded={showReplace}
            onClick={() => setShowReplace(!showReplace)}
          >
            <Replace size={17} />
          </button>
        )}
        <button
          type="button"
          className="ed-tool"
          aria-label="Close find"
          title="Close (Esc)"
          onClick={close}
        >
          <X size={17} />
        </button>
      </div>
      {showReplace && canEdit && adapter?.replace && (
        <div className="ed-find-row">
          <input
            aria-label="Replace with"
            placeholder="Replace with"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                adapter.replace!(replacement)
                setCount(adapter.search(query, options))
                sync()
              }
            }}
          />
          <button
            type="button"
            disabled={!count}
            onClick={() => {
              adapter.replace!(replacement)
              setCount(adapter.search(query, options))
              sync()
            }}
          >
            Replace
          </button>
          {adapter.replaceAll && (
            <button
              type="button"
              disabled={!count}
              onClick={() => {
                adapter.replaceAll!(replacement)
                setCount(adapter.search(query, options))
                sync()
              }}
            >
              Replace all
            </button>
          )}
        </div>
      )}
    </div>
  )
}
