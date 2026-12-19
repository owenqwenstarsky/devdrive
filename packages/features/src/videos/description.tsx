// Video descriptions as text with clickable links and timestamps, built as React nodes so nothing from
// YouTube is ever parsed as HTML.
import type { ReactNode } from 'react'

const TOKEN =
  /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])|(?<![\d:])((?:\d{1,2}:)?\d{1,2}:\d{2})(?![\d:])/g

/** Seconds of a "1:23:45" or "12:34" timestamp. */
export function seconds(stamp: string) {
  return stamp
    .split(':')
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0)
}
/** Splits text into plain strings, links and timestamps. */
export function tokens(text: string) {
  const out: ({ text: string } | { url: string } | { time: number; label: string })[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) })
    if (m[1]) out.push({ url: m[1] })
    else out.push({ time: seconds(m[2]), label: m[2] })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

export function Description({ text, seek }: { text: string; seek?: (seconds: number) => void }) {
  const nodes: ReactNode[] = tokens(text).map((t, i) =>
    'url' in t ? (
      <a key={i} href={t.url} target="_blank" rel="noreferrer noopener">
        {t.url.replace(/^https?:\/\/(www\.)?/, '')}
      </a>
    ) : 'time' in t ? (
      seek ? (
        <button key={i} type="button" className="timestamp" onClick={() => seek(t.time)}>
          {t.label}
        </button>
      ) : (
        t.label
      )
    ) : (
      t.text
    ),
  )
  return <div className="description">{nodes}</div>
}
