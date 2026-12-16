import {
  Play,
  Plus,
  Type,
  Square,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  X,
  Trash2,
  BringToFront,
  MousePointerClick,
} from 'lucide-react'
import { useState } from 'react'
import { media } from '../../../contracts/src/client'
import { reorder } from '../schema'
import { slide, type Shape, type Slide, type Tool } from '../session/legacy'
export function Slides({ data, change, props }: Tool) {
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
