import {
  ArrowLeft,
  Undo2,
  Redo2,
  Bold,
  Italic,
  Underline,
  List,
  Code2,
  Table2,
  Play,
  Heading1,
  Heading2,
  Download,
  Upload,
  Quote,
  ChartLine,
  Plus,
  Type,
  Square,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  X,
  Trash2,
  BringToFront,
  Share2,
  Copy,
  FileText,
  Sheet as SheetIcon,
  Presentation,
  ListTree,
  MessageSquare,
  MousePointerClick,
} from 'lucide-react'
import { useState, useEffect, useRef, useMemo } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import Papa from 'papaparse'
import type { Open } from '../../features/src/App'
import { action, detail, media, type Detail } from '../../contracts/src/client'
import { reorder } from './schema'
import { calculator, address } from './formulas'
import { Avatar, Loading } from '../../ui/src/Parts'
type Sheet = { name: string; cells: Record<string, string>; bold: string[]; chart: boolean }
type Shape = {
  text: string
  x: number
  y: number
  width: number
  size: number
  color: string
  image?: string
  box?: boolean
}
type Slide = { nodes: Shape[]; notes: string; bg: string; fade: boolean }
type Data = { kind: string; version: number; doc?: object; sheets: Sheet[]; slides: Slide[] }
const sheet = (name: string): Sheet => ({ name, cells: {}, bold: [], chart: false })
const slide = (): Slide => ({ nodes: [], notes: '', bg: '#fffaf0', fade: true })
function download(text: string, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
type Tool = { data: Data; change: (p: Partial<Data>) => void; props: Open }
function Doc({ data, change, props, d, reload }: Tool & { d: Detail; reload: () => Promise<void> }) {
  const [anchor, set] = useState('Document')
  const editor = useEditor({
    extensions: [StarterKit, TableKit, Markdown],
    immediatelyRender: false,
    content: data.doc,
    editable: props.x.level > 1,
    onUpdate: ({ editor }) => change({ doc: editor.getJSON() }),
  })
  if (!editor) return null
  const tool = () => editor.chain().focus()
  return (
    <>
      <div className="row scroll tools formatting" role="toolbar" aria-label="Formatting">
        <button aria-label="Undo" title="Undo" onClick={() => tool().undo().run()}>
          <Undo2 />
        </button>
        <button aria-label="Redo" title="Redo" onClick={() => tool().redo().run()}>
          <Redo2 />
        </button>
        <span className="sep" />
        <button
          aria-label="Heading 1"
          title="Heading 1"
          onClick={() => tool().toggleHeading({ level: 1 }).run()}
        >
          <Heading1 />
        </button>
        <button
          aria-label="Heading 2"
          title="Heading 2"
          onClick={() => tool().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 />
        </button>
        <span className="sep" />
        <button aria-label="Bold" title="Bold" onClick={() => tool().toggleBold().run()}>
          <Bold />
        </button>
        <button aria-label="Italic" title="Italic" onClick={() => tool().toggleItalic().run()}>
          <Italic />
        </button>
        <button aria-label="Underline" title="Underline" onClick={() => tool().toggleUnderline().run()}>
          <Underline />
        </button>
        <span className="sep" />
        <button
          aria-label="Bullet list"
          title="Bullet list"
          onClick={() => tool().toggleBulletList().run()}
        >
          <List />
        </button>
        <button
          aria-label="Code block"
          title="Code block"
          onClick={() => tool().toggleCodeBlock().run()}
        >
          <Code2 />
        </button>
        <button
          aria-label="Insert table"
          title="Insert table"
          onClick={() => tool().insertTable({ rows: 3, cols: 3 }).run()}
        >
          <Table2 />
        </button>
        <span className="sep" />
        <button
          className="text-button"
          title="Download as Markdown"
          onClick={() => download(editor.getMarkdown(), props.x.name + '.md')}
        >
          <Download /> Export
        </button>
        <label className="flat text-button" title="Insert a Markdown file">
          <Upload /> Import
          <input
            type="file"
            accept=".md"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) editor.commands.insertContent(await f.text(), { contentType: 'markdown' })
            }}
          />
        </label>
        <button
          className="text-button"
          title="Comment on the selected text"
          onClick={() => {
            const { from, to } = editor.state.selection
            set(editor.state.doc.textBetween(from, to).slice(0, 240) || 'Document')
          }}
        >
          <Quote /> Quote selection
        </button>
      </div>
      <div className="split editor-body">
        <aside className="outline">
          <h3 className="row">
            <ListTree size={16} /> Outline
          </h3>
          {editor.getJSON().content?.map((n, i) =>
            n.type === 'heading' ? (
              <button
                key={i}
                className={'level-' + (n.attrs?.level || 1)}
                onClick={() => editor.view.dom.children[i]?.scrollIntoView()}
              >
                {n.content?.map((v) => ('text' in v ? v.text : '')).join('') || 'Untitled heading'}
              </button>
            ) : null,
          )}
          {!editor.getJSON().content?.some((n) => n.type === 'heading') && (
            <p className="hint">Add headings to build an outline.</p>
          )}
        </aside>
        <EditorContent className="document" editor={editor} />
        <aside className="discussion">
          <h3 className="row">
            <MessageSquare size={16} /> Comments
          </h3>
          <div className="comments">
            {d.comments.map((c, i) => (
              <div className="comment" key={i}>
                <Avatar name={c.author} />
                <div>
                  <strong>{c.author}</strong>
                  {c.anchor !== 'Document' && <blockquote title={c.anchor}>{c.anchor}</blockquote>}
                  <p>{c.text}</p>
                </div>
              </div>
            ))}
            {!d.comments.length && <p className="hint">No comments yet.</p>}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const f = e.currentTarget
              void props.run(async () => {
                await action('comment', { anchor, id: props.x.id, value: new FormData(f).get('text') })
                f.reset()
                await reload()
              })
            }}
          >
            <div className="anchor">
              <Quote />
              <span title={anchor}>
                {anchor === 'Document' ? 'Commenting on the whole document' : anchor}
              </span>
              {anchor !== 'Document' && (
                <button
                  type="button"
                  className="flat small end"
                  aria-label="Clear quote"
                  onClick={() => set('Document')}
                >
                  <X />
                </button>
              )}
            </div>
            <textarea name="text" placeholder="Add a comment" aria-label="Comment" required />
            <button className="primary small">Post comment</button>
          </form>
        </aside>
      </div>
    </>
  )
}
function Sheets({ data, change, props }: Tool) {
  const [tab, set] = useState(0),
    [cell, focus] = useState('A1'),
    [editing, edit] = useState(false)
  const page = data.sheets[Math.min(tab, data.sheets.length - 1)],
    { cells, bold } = page
  const calc = useMemo(() => calculator(cells), [cells])
  const update = (p: Partial<Sheet>) =>
    change({ sheets: data.sheets.map((v, i) => (i === tab ? { ...v, ...p } : v)) })
  const write = (key: string, value: string) => update({ cells: { ...cells, [key]: value } })
  const rows = Array.from({ length: 100 }, (_, i) => Array.from({ length: 26 }, (_, j) => address(j, i)))
  const nums = rows
    .map((r) => calc(r[cell.charCodeAt(0) - 65]))
    .filter((t) => t && Number.isFinite(+t))
    .map(Number)
  const low = Math.min(...nums, 0),
    span = Math.max(...nums, 1) - low
  function append(next: Sheet) {
    change({ sheets: [...data.sheets, next] })
    set(data.sheets.length)
  }
  return (
    <>
      <div className="row scroll tools formula">
        <span className="cell-name" aria-label="Selected cell">
          {cell}
        </span>
        <span className="fx" aria-hidden>
          ƒx
        </span>
        <input
          className="grow"
          aria-label="Cell value"
          placeholder="Enter a value or formula, e.g. =SUM(B2:B5)"
          value={cells[cell] || ''}
          onChange={(e) => write(cell, e.target.value)}
        />
        <button
          className="toggle"
          aria-pressed={bold.includes(cell)}
          aria-label="Bold"
          title="Bold"
          onClick={() =>
            update({ bold: bold.includes(cell) ? bold.filter((t) => t !== cell) : [...bold, cell] })
          }
        >
          <Bold />
        </button>
        <button
          className="toggle"
          aria-pressed={page.chart}
          title="Chart the selected column"
          onClick={() => update({ chart: !page.chart })}
        >
          <ChartLine /> Chart column
        </button>
        <span className="sep" />
        <button
          title="Download this sheet as CSV"
          onClick={() =>
            download(
              Papa.unparse(
                rows.map((r) => r.map((k) => calc(k))),
                { escapeFormulae: true },
              ),
              page.name + '.csv',
            )
          }
        >
          <Download /> Export CSV
        </button>
        <label title="Import a CSV file as a new sheet">
          <Upload /> Import CSV
          <input
            type="file"
            accept=".csv"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file)
                void props.run(async () => {
                  const result = Papa.parse<string[]>(await file.text(), { skipEmptyLines: true })
                  if (
                    result.errors.length ||
                    result.data.length > 100 ||
                    result.data.some((r) => r.length > 26)
                  )
                    throw Error('Check CSV format. Maximum 100 × 26.')
                  const next = sheet(file.name)
                  result.data.forEach((r, i) => r.forEach((v, j) => (next.cells[address(j, i)] = v)))
                  append(next)
                })
            }}
          />
        </label>
      </div>
      {page.chart && (
        <figure className="chart-card">
          <small>
            Column {cell.charAt(0)} ·{' '}
            {nums.length
              ? nums.length + ' numeric ' + (nums.length === 1 ? 'value' : 'values')
              : 'No numbers to chart in this column yet'}
          </small>
          <svg className="chart" viewBox="0 0 600 110" preserveAspectRatio="none" role="img">
            <title>{'Line chart of column ' + cell.charAt(0)}</title>
            <line x1="0" x2="600" y1="105" y2="105" stroke="#2a2b2e" />
            <polyline
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.5"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              points={nums
                .map((n, i) =>
                  [(i * 590) / Math.max(1, nums.length - 1), 105 - (100 * (n - low)) / span].join(','),
                )
                .join(' ')}
            />
          </svg>
        </figure>
      )}
      <div className="workbook">
        <table>
          <thead>
            <tr>
              <th />
              {rows[0].map((k) => (
                <th key={k}>{k[0]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th>{i + 1}</th>
                {r.map((k) => (
                  <td key={k}>
                    <input
                      aria-label={k}
                      style={{ fontWeight: bold.includes(k) ? 700 : 400 }}
                      onFocus={() => {
                        focus(k)
                        edit(true)
                      }}
                      onBlur={() => edit(false)}
                      value={cell === k && editing ? cells[k] || '' : calc(k)}
                      onChange={(e) => write(k, e.target.value)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav className="sheet-tabs" aria-label="Sheets">
        {data.sheets.map((v, i) => (
          <button
            key={i}
            aria-current={i === tab ? 'page' : undefined}
            className={i === tab ? 'active' : ''}
            onClick={() => set(i)}
          >
            {v.name}
          </button>
        ))}
        <button
          className="add"
          aria-label="Add sheet"
          title="Add sheet"
          onClick={() => append(sheet('Sheet ' + (data.sheets.length + 1)))}
        >
          <Plus />
        </button>
      </nav>
    </>
  )
}
function Slides({ data, change, props }: Tool) {
  const [i, set] = useState(0),
    [index, choose] = useState(0),
    [present, start] = useState(false)
  const list = data.slides,
    page = list[Math.min(list.length - 1, i)],
    node = page.nodes[index]
  const update = (v: Partial<Slide>) =>
    change({ slides: list.map((t) => (t === page ? { ...t, ...v } : t)) })
  const patch = (v: Partial<Shape>) =>
    update({ nodes: page.nodes.map((n) => (n === node ? { ...n, ...v } : n)) })
  function add(box = false, image?: string) {
    update({
      nodes: [
        ...page.nodes,
        {
          x: 10,
          y: 20,
          text: image || box ? '' : 'New title',
          size: 6,
          width: 45,
          color: box ? '#ff6729' : '#161616',
          image,
          box,
        },
      ],
    })
    choose(page.nodes.length)
  }
  const canvas = (p: Slide, thumb = false) => (
    <div
      className={'canvas ' + (p.fade ? 'fade' : '')}
      key={list.indexOf(p)}
      style={{ background: p.bg }}
    >
      {p.nodes.map((n, j) => {
        const item = props.s.items.find((x) => x.id === n.image && x.kind === 'file')
        return (
          <div
            key={j}
            onClick={() => choose(j)}
            style={{
              position: 'absolute',
              left: n.x + '%',
              top: n.y + '%',
              width: n.width + '%',
              fontSize: n.size + 'cqw',
              color: n.color,
              background: n.box ? n.color : 'transparent',
              height: n.box ? '25%' : undefined,
              outline: !present && !thumb && p === page && node === n ? '1px dashed #ed7624' : '',
            }}
          >
            {item ? <img src={media(item)} alt="" /> : n.text}
          </div>
        )
      })}
    </div>
  )
  if (present)
    return (
      <div
        className="present"
        tabIndex={0}
        autoFocus
        onKeyDown={(e) => {
          if (e.key === 'Escape') start(false)
          if (e.key === 'ArrowRight') set(Math.min(list.length - 1, i + 1))
          if (e.key === 'ArrowLeft') set(Math.max(0, i - 1))
        }}
      >
        {canvas(page)}
        <div className="row">
          <button
            className="flat icon"
            aria-label="Previous slide"
            disabled={!i}
            onClick={() => set(i - 1)}
          >
            <ChevronLeft />
          </button>
          <span>
            {i + 1} / {list.length}
          </span>
          <button
            className="flat icon"
            aria-label="Next slide"
            disabled={i >= list.length - 1}
            onClick={() => set(i + 1)}
          >
            <ChevronRight />
          </button>
          <button className="flat" onClick={() => start(false)}>
            <X /> Exit
          </button>
        </div>
      </div>
    )
  return (
    <>
      <div className="row tools wrap">
        <button
          onClick={() => {
            change({ slides: [...list, slide()] })
            set(list.length)
          }}
        >
          <Plus /> New slide
        </button>
        <span className="sep" />
        <button className="flat" onClick={() => add()}>
          <Type /> Text
        </button>
        <button className="flat" onClick={() => add(true)}>
          <Square /> Shape
        </button>
        <select
          aria-label="Insert image from Drive"
          value=""
          onChange={(e) => add(false, e.target.value)}
        >
          <option value="">Insert image from Drive…</option>
          {props.s.items
            .filter((x) => !x.trashed && x.kind === 'file' && /\.(png|jpe?g|webp)$/i.test(x.name))
            .map((x) => (
              <option value={x.id} key={x.id}>
                {x.name}
              </option>
            ))}
        </select>
        <button className="primary end" onClick={() => start(true)}>
          <Play /> Present
        </button>
      </div>
      <div className="split slides-body">
        <aside aria-label="Slides">
          {list.map((p, j) => (
            <button
              className={'thumb' + (p === page ? ' chosen' : '')}
              aria-label={'Slide ' + (j + 1)}
              aria-current={p === page ? 'true' : undefined}
              key={j}
              onClick={() => {
                set(j)
                choose(0)
              }}
            >
              {j + 1}
              {canvas(p, true)}
            </button>
          ))}
          <button
            className="secondary small"
            style={{ marginTop: 6, alignSelf: 'flex-start' }}
            disabled={!i}
            onClick={() => {
              const slides = reorder(list, i, i - 1)
              change({ slides })
              set(i - 1)
            }}
          >
            <ArrowUp /> Move slide up
          </button>
        </aside>
        <main>
          {canvas(page)}
          <label>
            Speaker notes
            <textarea
              placeholder="Add notes for this slide"
              value={page.notes}
              onChange={(e) => update({ notes: e.target.value })}
            />
          </label>
        </main>
        <aside className="inspector" aria-label="Properties">
          <section>
            <h3>Slide {Math.min(i, list.length - 1) + 1}</h3>
            <label className="color-row">
              Background
              <input type="color" value={page.bg} onChange={(e) => update({ bg: e.target.value })} />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={page.fade}
                onChange={(e) => update({ fade: e.target.checked })}
              />
              Fade in when presenting
            </label>
          </section>
          {node ? (
            <section>
              <h3>{node.image ? 'Image' : node.box ? 'Shape' : 'Text'}</h3>
              {!node.image && (
                <label>
                  Text
                  <textarea value={node.text} onChange={(e) => patch({ text: e.target.value })} />
                </label>
              )}
              {(['x', 'y', 'width', 'size'] as const).map((k) => (
                <label key={k}>
                  <span className="range-label">
                    {{ x: 'Left', y: 'Top', width: 'Width', size: 'Font size' }[k]}
                    <output>{node[k]}</output>
                  </span>
                  <input
                    type="range"
                    max={k === 'size' ? 18 : 100}
                    value={node[k]}
                    onChange={(e) => patch({ [k]: +e.target.value })}
                  />
                </label>
              ))}
              <label className="color-row">
                {node.box ? 'Fill' : 'Text colour'}
                <input
                  type="color"
                  value={node.color}
                  onChange={(e) => patch({ color: e.target.value })}
                />
              </label>
              <div className="actions">
                <button
                  className="small"
                  onClick={() => {
                    update({ nodes: [...page.nodes.filter((n) => n !== node), node] })
                    choose(page.nodes.length - 1)
                  }}
                >
                  <BringToFront /> Bring to front
                </button>
                <button
                  className="small danger"
                  onClick={() => update({ nodes: page.nodes.filter((n) => n !== node) })}
                >
                  <Trash2 /> Delete
                </button>
              </div>
            </section>
          ) : (
            <section>
              <p className="hint row" style={{ padding: 0 }}>
                <MousePointerClick size={16} /> Select an element on the slide to edit it, or add text, a
                shape or an image.
              </p>
            </section>
          )}
        </aside>
      </div>
    </>
  )
}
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
