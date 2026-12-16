// File-kind dispatcher: loads the file, manages drafts and history, renders the kind editor.
import { ArrowLeft, Undo2, Share2, Copy, FileText, Sheet as SheetIcon, Presentation } from 'lucide-react'
import { useState, useEffect, useRef } from 'react'
import type { Open } from '../../features/src/App'
import { action, detail, type Detail } from '../../contracts/src/client'
import { Loading } from '../../ui/src/Parts'
import { sheet, slide, type Data } from './session/legacy'
import { Doc } from './docs/Editor'
import { Sheets } from './sheets/Workbook'
import { Slides } from './slides/Editor'
export function Editors(props: Open) {
  const { x, go, run, refresh, share } = props
  const [data, set] = useState<Data>(),
    [d, details] = useState<Detail>(),
    [base, head] = useState(x.head),
    [status, report] = useState(''),
    [version, mount] = useState(0)
  const dirty = useRef(false),
    chain = useRef(Promise.resolve()),
    undo = useRef<Data[]>([])
  const key = 'draft:' + props.s.me.id + ':' + x.id
  function change(p: Partial<Data>) {
    if (x.level < 2 || !data) return
    undo.current = [...undo.current.slice(-30), data]
    dirty.current = true
    set({ ...data, ...p })
    report('Editing')
  }
  useEffect(() => {
    void run(async () => {
      const initial = await detail(x.id)
      details(initial)
      head(initial.head)
      const local = localStorage.getItem(key),
        draft = local ? JSON.parse(local) : initial.draft
      let body = initial.body
      if (draft && draft.body !== body && confirm('Recover your unsaved draft?')) {
        body = draft.body
        head(draft.base)
        dirty.current = true
      }
      set(
        body
          ? JSON.parse(body)
          : { version: 1, kind: x.kind, sheets: [sheet('Sheet 1')], slides: [slide()] },
      )
    })
  }, [])
  useEffect(() => {
    if (!data || !dirty.current) return
    const body = JSON.stringify(data)
    let cached = true
    try {
      localStorage.setItem(key, JSON.stringify({ base, body }))
    } catch {
      cached = false
      report('Local storage full. Saving to server…')
    }
    const timer = setTimeout(() => {
      chain.current = chain.current
        .then(async () => {
          await action('draft', { id: x.id, base, value: body })
          report('Draft saved')
        })
        .catch(() => report(cached ? 'Local draft only' : 'Draft unsaved. Save a copy before leaving.'))
    }, 700)
    return () => clearTimeout(timer)
  }, [data, base])
  if (!data || !d)
    return (
      <main>
        <Loading label="Opening editor…" />
      </main>
    )
  async function reload() {
    details(await detail(x.id))
  }
  const tool = { data, change, props }
  async function save(copy = false) {
    const body = JSON.stringify(data)
    const destination = copy
      ? await action('create', { name: x.name + ' (recovered ' + Date.now() + ')', kind: x.kind })
      : x
    await chain.current
    const item = await action('save', { id: destination.id, value: body, base: copy ? 0 : base })
    if (copy) {
      await refresh()
      go('/' + props.parts[0] + '/' + item.id)
      return
    }
    head(item.head)
    if (JSON.parse(localStorage.getItem(key) || '{}').body === body) {
      localStorage.removeItem(key)
      dirty.current = false
    }
    report('Saved v' + item.head)
    await reload()
    await refresh()
  }
  const KindIcon = x.kind === 'doc' ? FileText : x.kind === 'sheet' ? SheetIcon : Presentation
  const tone = /full|unsaved/i.test(status) ? 'bad' : /saved/i.test(status) ? 'ok' : status ? 'busy' : ''
  return (
    <div className="editor" data-kind={x.kind}>
      <div className="editor-bar">
        <button
          className="icon"
          aria-label="Back to folder"
          title="Back to folder"
          onClick={() => go('/files/' + (x.parent || ''))}
        >
          <ArrowLeft />
        </button>
        <div className="doc-title">
          <KindIcon />
          <strong title={x.name}>{x.name}</strong>
        </div>
        <small className="status-pill" data-tone={tone} role="status">
          {status || (x.level < 2 ? 'View only' : '')}
        </small>
        <span className="end" />
        {x.kind !== 'doc' && (
          <button
            className="flat"
            title="Undo"
            disabled={!undo.current.length}
            onClick={() => {
              set(undo.current.pop())
              mount((v) => v + 1)
              dirty.current = true
            }}
          >
            <Undo2 /> Undo
          </button>
        )}
        <select
          aria-label="Versions"
          title="Open an earlier version"
          value=""
          onChange={(e) => {
            const n = +e.target.value
            void run(async () => {
              const old = await detail(x.id, n)
              if (old.body) {
                change(JSON.parse(old.body))
                mount((v) => v + 1)
              }
            })
          }}
        >
          <option value="">Version history</option>
          {d.revisions.map((v) => (
            <option key={v.number} value={v.number}>
              v{v.number} · {new Date(v.created).toLocaleString()}
            </option>
          ))}
        </select>
        {x.level > 1 && (
          <>
            <button title="Save as a new file" onClick={() => run(() => save(true))}>
              <Copy /> Save a copy
            </button>
            <button className="primary" onClick={() => run(() => save())}>
              Save version
            </button>
          </>
        )}
        {x.level === 3 && (
          <button onClick={() => share(x)}>
            <Share2 /> Share
          </button>
        )}
      </div>
      <div key={version}>
        {x.kind === 'doc' ? (
          <Doc {...tool} d={d} reload={reload} />
        ) : x.kind === 'sheet' ? (
          <Sheets {...tool} />
        ) : (
          <Slides {...tool} />
        )}
      </div>
    </div>
  )
}
