// On-stage text editing. A contenteditable region seeded from the object's paragraphs is left
// uncontrolled while editing (so the caret and input method composition are never disturbed) and
// parsed back into paragraphs and runs after each input. Explicit formatting is carried in inline
// styles; inherited (theme and layout) styling sits on the container, so parsing keeps the two apart.
// Tables get a grid of cell inputs instead.
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import type { Paragraph, TextRun } from '../model/v2'
import type { SceneObject, SceneText } from './scene'
import { INDENT } from './scene'
import { openableLink } from './SceneView'
import { escapeXml as esc } from './shapes'

/* ───────────────────────── Serialization ───────────────────────── */

const isBold = (w: string) => w === 'bold' || w === 'bolder' || (Number(w) || 0) >= 600

/** Normalize CSS colors (#abc, #aabbcc, rgb()) to #rrggbb, or undefined. */
export function normColor(c: string | null | undefined): string | undefined {
  if (!c) return undefined
  const s = c.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(s)) return s
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]
  const m = /^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\)$/.exec(s)
  if (m) {
    if (m[4] !== undefined && Number(m[4]) === 0) return undefined
    return (
      '#' +
      [m[1], m[2], m[3]].map((v) => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('')
    )
  }
  return undefined
}

function runCss(r: TextRun): string {
  const css: string[] = []
  if (r.bold !== undefined) css.push('font-weight:' + (r.bold ? '700' : '400'))
  if (r.italic !== undefined) css.push('font-style:' + (r.italic ? 'italic' : 'normal'))
  const deco = [r.underline ? 'underline' : '', r.strike ? 'line-through' : ''].filter(Boolean)
  if (r.underline !== undefined || r.strike !== undefined)
    css.push('text-decoration:' + (deco.join(' ') || 'none'))
  if (r.color) css.push('color:' + r.color)
  if (r.highlight) css.push('background-color:' + r.highlight)
  if (r.size) css.push('font-size:' + r.size + 'px')
  if (r.font) css.push('font-family:' + r.font.replace(/"/g, "'"))
  if (r.baseline) css.push('vertical-align:' + r.baseline)
  return css.join(';')
}

/** HTML for the editable region. Only explicit paragraph and run properties are written. */
export function paragraphsToHtml(paragraphs: Paragraph[], text?: SceneText): string {
  const list = paragraphs.length ? paragraphs : [{ runs: [] }]
  return list
    .map((p, i) => {
      const sp = text?.paragraphs[i]
      const attrs: string[] = ['class="sl-p"']
      if (p.bullet && p.bullet !== 'none') attrs.push(`data-bullet="${p.bullet}"`)
      if (p.level) attrs.push(`data-level="${p.level}"`)
      if (p.lineHeight !== undefined) attrs.push(`data-lh="${p.lineHeight}"`)
      if (p.spaceAfter !== undefined) attrs.push(`data-sa="${p.spaceAfter}"`)
      const css: string[] = []
      if (p.align) css.push('text-align:' + p.align)
      if (sp) css.push('line-height:' + sp.lineHeight)
      if (css.length) attrs.push(`style="${css.join(';')}"`)
      const runs = p.runs.filter((r) => r.text)
      const body = runs.length
        ? runs
            .map((r) => {
              let h = esc(r.text).replace(/\n/g, '<br>')
              const css = runCss(r)
              if (css) h = `<span style="${esc(css)}">${h}</span>`
              // Same policy as SceneView: only openable links get an href. Any other stored link
              // keeps its text and value (inert, so editing the text doesn't drop it).
              const href = openableLink(r.link)
              if (href) h = `<a href="${esc(href)}">${h}</a>`
              else if (r.link) h = `<a data-sl-link="${esc(r.link)}">${h}</a>`
              return h
            })
            .join('')
        : '<br>'
      return `<div ${attrs.join(' ')}>${body}</div>`
    })
    .join('')
}

type Marks = Omit<TextRun, 'text'>

function marksOf(el: HTMLElement, base: Marks): Marks {
  const m: Marks = { ...base }
  const tag = el.tagName
  if (tag === 'B' || tag === 'STRONG') m.bold = true
  if (tag === 'I' || tag === 'EM') m.italic = true
  if (tag === 'U' || tag === 'INS') m.underline = true
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') m.strike = true
  if (tag === 'SUP') m.baseline = 'super'
  if (tag === 'SUB') m.baseline = 'sub'
  if (tag === 'A') {
    // Pasted or browser-made links count only when openable; a kept inert link round-trips as is.
    const link = openableLink(el.getAttribute('href') ?? undefined) ?? el.getAttribute('data-sl-link')
    if (link) m.link = link
  }
  if (tag === 'FONT') {
    const c = normColor(el.getAttribute('color'))
    if (c) m.color = c
    const face = el.getAttribute('face')
    if (face) m.font = face
  }
  const st = el.style
  if (st) {
    if (st.fontWeight) m.bold = isBold(st.fontWeight)
    if (st.fontStyle) m.italic = st.fontStyle === 'italic' || st.fontStyle === 'oblique'
    const deco = st.textDecorationLine || st.textDecoration
    if (deco) {
      m.underline = deco.includes('underline')
      m.strike = deco.includes('line-through')
    }
    const c = normColor(st.color)
    if (c) m.color = c
    const bg = normColor(st.backgroundColor)
    if (bg) m.highlight = bg
    const size = /^([\d.]+)px$/.exec(st.fontSize)
    if (size) m.size = Math.max(1, Math.min(1000, Math.round(Number(size[1]) * 10) / 10))
    if (st.fontFamily) m.font = st.fontFamily.replace(/"/g, "'").slice(0, 200)
    if (st.verticalAlign === 'super' || st.verticalAlign === 'sub') m.baseline = st.verticalAlign
  }
  return m
}

const sameMarks = (a: Marks, b: Marks) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))
function sortKeys(o: Marks) {
  return Object.fromEntries(
    Object.entries(o)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
}

function collect(node: Node, marks: Marks, out: TextRun[]) {
  if (node.nodeType === 3) {
    const text = (node.nodeValue ?? '').replace(/[​﻿]/g, '').replace(/ /g, ' ')
    if (text) out.push({ ...sortKeys(marks), text } as TextRun)
    return
  }
  if (node.nodeType !== 1) return
  const el = node as HTMLElement
  if (el.tagName === 'BR') {
    // Soft line break. A trailing one only keeps an empty line open; mergeRuns drops it.
    out.push({ ...sortKeys(marks), text: '\n' } as TextRun)
    return
  }
  if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return
  const m = marksOf(el, marks)
  el.childNodes.forEach((c) => collect(c, m, out))
}

function mergeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = []
  for (const r of runs) {
    const last = out[out.length - 1]
    const { text: _a, ...ma } = r
    if (last) {
      const { text: _b, ...mb } = last
      if (sameMarks(ma, mb)) {
        last.text += r.text
        continue
      }
    }
    out.push({ ...r })
  }
  // Drop a trailing soft break.
  const last = out[out.length - 1]
  if (last && last.text.endsWith('\n')) {
    last.text = last.text.slice(0, -1)
    if (!last.text) out.pop()
  }
  return out
}

const blockTags = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE'])

function paragraphOf(el: HTMLElement | null, runs: TextRun[]): Paragraph {
  const p: Paragraph = { runs: mergeRuns(runs) }
  if (!el) return p
  const align = el.style?.textAlign
  if (align === 'left' || align === 'center' || align === 'right' || align === 'justify') p.align = align
  const bullet = el.getAttribute('data-bullet')
  if (bullet === 'disc' || bullet === 'number' || bullet === 'dash') p.bullet = bullet
  const level = Number(el.getAttribute('data-level'))
  if (level > 0) p.level = Math.min(8, Math.floor(level))
  const lh = el.getAttribute('data-lh')
  if (lh !== null && Number.isFinite(Number(lh))) p.lineHeight = Number(lh)
  const sa = el.getAttribute('data-sa')
  if (sa !== null && Number.isFinite(Number(sa))) p.spaceAfter = Number(sa)
  return p
}

/** Parse the editable region back into paragraphs and runs. */
export function domToParagraphs(root: HTMLElement): Paragraph[] {
  const out: Paragraph[] = []
  let loose: TextRun[] = []
  const flushLoose = () => {
    if (loose.length) out.push(paragraphOf(null, loose))
    loose = []
  }
  root.childNodes.forEach((n) => {
    if (n.nodeType === 1 && blockTags.has((n as HTMLElement).tagName)) {
      flushLoose()
      const el = n as HTMLElement
      // Nested blocks (some browsers wrap on paste) become their own paragraphs.
      const nested = Array.from(el.children).filter((c) => blockTags.has(c.tagName))
      if (nested.length && nested.length === el.children.length) {
        nested.forEach((c) => {
          const runs: TextRun[] = []
          collect(c, marksOf(el, {}), runs)
          out.push(paragraphOf(c as HTMLElement, runs))
        })
        return
      }
      const runs: TextRun[] = []
      el.childNodes.forEach((c) => collect(c, {}, runs))
      out.push(paragraphOf(el, runs))
    } else collect(n, {}, loose)
  })
  flushLoose()
  return out.length ? out : [{ runs: [] }]
}

/** Recompute list markers and indents on the editable paragraphs (CSS draws them). */
export function refreshMarkers(root: HTMLElement, size: number) {
  const counters: number[] = []
  root.querySelectorAll<HTMLElement>(':scope > .sl-p, :scope > div, :scope > p').forEach((el) => {
    if (!el.classList.contains('sl-p')) el.classList.add('sl-p')
    const level = Math.max(0, Math.min(8, Number(el.getAttribute('data-level')) || 0))
    const bullet = el.getAttribute('data-bullet')
    let marker = ''
    if (bullet === 'number') {
      counters.length = level + 1
      counters[level] = (counters[level] ?? 0) + 1
      marker = counters[level] + '.'
    } else {
      counters.length = Math.min(counters.length, level)
      if (bullet === 'disc') marker = ['•', '◦', '▪'][level % 3]
      else if (bullet === 'dash') marker = '–'
    }
    if (marker) el.setAttribute('data-marker', marker)
    else el.removeAttribute('data-marker')
    el.style.setProperty('--mx', level * INDENT + 'px')
    el.style.paddingLeft = level * INDENT + (marker ? size * 1.2 : 0) + 'px'
  })
}

/* ───────────────────────── Component ───────────────────────── */

export type TextCommand =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'color'
  | 'highlight'
  | 'size'
  | 'font'
  | 'align'
  | 'bullet'
  | 'indent'
  | 'outdent'
  | 'clear'
  | 'link'

export type InlineTextHandle = {
  exec: (cmd: TextCommand, value?: string) => void
  /** Commit pending edits now. */
  flush: () => void
  element: () => HTMLElement | null
  /** Formatting state at the caret, for checked toolbar buttons. */
  state: () => { bold: boolean; italic: boolean; underline: boolean; strike: boolean }
}

type Props = {
  object: SceneObject
  paragraphs: Paragraph[]
  /** Commit parsed paragraphs (debounced while typing; immediately on exit). */
  onChange: (paragraphs: Paragraph[]) => void
  onExit: () => void
  /** Client point to place the caret at (double-click); otherwise all text is selected. */
  caret?: { x: number; y: number } | null
  handle?: Ref<InlineTextHandle>
}

function caretAt(doc: Document, x: number, y: number): Range | null {
  const d = doc as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  if (d.caretRangeFromPoint) return d.caretRangeFromPoint(x, y)
  const pos = d.caretPositionFromPoint?.(x, y)
  if (!pos) return null
  const r = doc.createRange()
  r.setStart(pos.offsetNode, pos.offset)
  r.collapse(true)
  return r
}

const exec = (doc: Document, cmd: string, value?: string) => {
  try {
    return doc.execCommand(cmd, false, value)
  } catch {
    return false
  }
}

export function InlineText({ object, paragraphs, onChange, onExit, caret, handle }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const latest = useRef<Paragraph[]>(paragraphs)
  const committed = useRef(JSON.stringify(paragraphs))
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saved = useRef<Range | null>(null)
  const change = useRef(onChange)
  change.current = onChange
  const text = object.text
  const first = text?.paragraphs[0]
  const size = first?.size ?? 32

  const flush = () => {
    clearTimeout(timer.current)
    const json = JSON.stringify(latest.current)
    if (json !== committed.current) {
      committed.current = json
      change.current(latest.current)
    }
  }
  const parse = () => {
    const el = ref.current
    if (!el || composing.current) return
    refreshMarkers(el, size)
    latest.current = domToParagraphs(el)
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 400)
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.innerHTML = paragraphsToHtml(paragraphs, text)
    refreshMarkers(el, size)
    const doc = el.ownerDocument
    el.focus({ preventScroll: true })
    exec(doc, 'defaultParagraphSeparator', 'div')
    exec(doc, 'styleWithCSS', 'false')
    const sel = doc.getSelection()
    const range = caret ? caretAt(doc, caret.x, caret.y) : null
    if (sel) {
      sel.removeAllRanges()
      if (range && el.contains(range.startContainer)) sel.addRange(range)
      else {
        const all = doc.createRange()
        all.selectNodeContents(el)
        sel.addRange(all)
      }
    }
    return () => flush()
    // Seed once per editing session; later model changes must not reset the caret.
  }, [])

  useEffect(() => {
    const doc = ref.current?.ownerDocument
    if (!doc) return
    const save = () => {
      const sel = doc.getSelection()
      const el = ref.current
      if (sel && sel.rangeCount && el && el.contains(sel.anchorNode))
        saved.current = sel.getRangeAt(0).cloneRange()
    }
    doc.addEventListener('selectionchange', save)
    return () => doc.removeEventListener('selectionchange', save)
  }, [])

  const paragraphsInSelection = (): HTMLElement[] => {
    const el = ref.current!
    const all = Array.from(el.querySelectorAll<HTMLElement>(':scope > .sl-p'))
    const r = saved.current
    if (!r) return all
    const hit = all.filter((p) => r.intersectsNode(p))
    return hit.length ? hit : all
  }

  const restore = () => {
    const el = ref.current
    if (!el) return
    const doc = el.ownerDocument
    if (doc.activeElement !== el) el.focus({ preventScroll: true })
    const sel = doc.getSelection()
    if (saved.current && sel && el.contains(saved.current.startContainer)) {
      sel.removeAllRanges()
      sel.addRange(saved.current)
    }
  }

  const replaceFonts = (attr: 'size' | 'face', marker: string, css: (el: HTMLElement) => void) => {
    const el = ref.current!
    el.querySelectorAll<HTMLElement>(`font[${attr}="${marker}"]`).forEach((f) => {
      const span = el.ownerDocument.createElement('span')
      css(span)
      while (f.firstChild) span.appendChild(f.firstChild)
      f.replaceWith(span)
    })
    // Some browsers emit spans with a keyword size instead of <font>.
    if (attr === 'size')
      el.querySelectorAll<HTMLElement>('span').forEach((s) => {
        if (s.style.fontSize === 'xxx-large' || s.style.fontSize === '-webkit-xxx-large') css(s)
      })
  }

  const run = (cmd: TextCommand, value?: string) => {
    const el = ref.current
    if (!el) return
    const doc = el.ownerDocument
    restore()
    switch (cmd) {
      case 'bold':
      case 'italic':
      case 'underline':
        exec(doc, cmd)
        break
      case 'strike':
        exec(doc, 'strikeThrough')
        break
      case 'color':
        if (value) exec(doc, 'foreColor', value)
        break
      case 'highlight':
        exec(doc, 'styleWithCSS', 'true')
        exec(doc, 'hiliteColor', value || 'transparent')
        exec(doc, 'styleWithCSS', 'false')
        break
      case 'size':
        if (value && Number(value) > 0) {
          exec(doc, 'fontSize', '7')
          replaceFonts('size', '7', (s) => (s.style.fontSize = Number(value) + 'px'))
        }
        break
      case 'font':
        if (value) {
          exec(doc, 'fontName', '__sl_font__')
          replaceFonts('face', '__sl_font__', (s) => (s.style.fontFamily = value))
        }
        break
      case 'link':
        {
          const href = openableLink(value)
          if (href) exec(doc, 'createLink', href)
          else if (!value) exec(doc, 'unlink')
          break
        }
        break
      case 'clear':
        exec(doc, 'removeFormat')
        break
      case 'align':
        for (const p of paragraphsInSelection()) p.style.textAlign = value ?? ''
        break
      case 'bullet': {
        const ps = paragraphsInSelection()
        const on = !ps.every((p) => p.getAttribute('data-bullet') === value)
        for (const p of ps) {
          if (on && value && value !== 'none') p.setAttribute('data-bullet', value)
          else p.removeAttribute('data-bullet')
        }
        break
      }
      case 'indent':
      case 'outdent':
        for (const p of paragraphsInSelection()) {
          const level = Math.max(
            0,
            Math.min(8, (Number(p.getAttribute('data-level')) || 0) + (cmd === 'indent' ? 1 : -1)),
          )
          if (level) p.setAttribute('data-level', String(level))
          else p.removeAttribute('data-level')
        }
        break
    }
    parse()
    flush()
  }

  useImperativeHandle(handle, () => ({
    exec: run,
    flush: () => {
      parse()
      flush()
    },
    element: () => ref.current,
    state: () => {
      const doc = ref.current?.ownerDocument
      const q = (c: string) => {
        try {
          return !!doc?.queryCommandState(c)
        } catch {
          return false
        }
      }
      return {
        bold: q('bold'),
        italic: q('italic'),
        underline: q('underline'),
        strike: q('strikeThrough'),
      }
    },
  }))

  if (!text) return null
  const justify =
    text.valign === 'middle' ? 'center' : text.valign === 'bottom' ? 'flex-end' : 'flex-start'
  const tplAlign = text.paragraphs.find((p) => p.align)?.align ?? 'left'
  return (
    <div
      className="sl-inline"
      style={{
        left: object.x,
        top: object.y,
        width: object.w,
        minHeight: object.h,
        transform: object.rotation ? `rotate(${object.rotation}deg)` : undefined,
        padding: text.padding,
        justifyContent: justify,
      }}
    >
      <div
        ref={ref}
        className="sl-inline-edit"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={'Edit text of ' + (object.placeholder ?? object.type)}
        data-scope="text"
        spellCheck
        style={{
          fontSize: size,
          fontFamily: first?.font,
          color: first?.color,
          fontWeight: first?.bold ? 700 : 400,
          textAlign: tplAlign,
          lineHeight: first?.lineHeight ?? 1.2,
        }}
        onInput={parse}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => {
          composing.current = false
          parse()
        }}
        onBlur={() => {
          parse()
          flush()
        }}
        onPaste={(e) => {
          e.preventDefault()
          const t = e.clipboardData.getData('text/plain')
          if (t) exec(e.currentTarget.ownerDocument, 'insertText', t)
          parse()
        }}
        onDrop={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          const mod = e.metaKey || e.ctrlKey
          const key = e.key.toLowerCase()
          let handled = true
          if (e.key === 'Escape') {
            parse()
            flush()
            onExit()
          } else if (e.key === 'Tab') run(e.shiftKey ? 'outdent' : 'indent')
          else if (mod && !e.altKey && !e.shiftKey && key === 'b') run('bold')
          else if (mod && !e.altKey && !e.shiftKey && key === 'i') run('italic')
          else if (mod && !e.altKey && !e.shiftKey && key === 'u') run('underline')
          else if (mod && e.shiftKey && key === 'x') run('strike')
          else if (e.key === 'Enter' && e.shiftKey)
            exec(e.currentTarget.ownerDocument, 'insertLineBreak')
          else handled = false
          if (handled) {
            e.preventDefault()
            e.stopPropagation()
          } else if (!mod || ['z', 'y', 'a', 'c', 'x', 'v'].includes(key)) {
            // Plain typing and native text shortcuts belong to the text box.
            e.stopPropagation()
          }
        }}
      />
    </div>
  )
}

/* ───────────────────────── Tables ───────────────────────── */

export function TableEditor({
  object,
  rows,
  onChange,
  onExit,
}: {
  object: SceneObject
  rows: string[][]
  onChange: (rows: string[][]) => void
  onExit: () => void
}) {
  const t = object.table
  const ref = useRef<HTMLTableElement>(null)
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
  }, [])
  if (!t) return null
  const focusCell = (r: number, c: number) =>
    ref.current?.querySelector<HTMLInputElement>(`input[data-cell="${r}:${c}"]`)?.focus()
  const cols = Math.max(1, ...rows.map((r) => r.length))
  return (
    <div
      className="sl-inline sl-table-edit"
      style={{
        left: object.x,
        top: object.y,
        width: object.w,
        height: object.h,
        transform: object.rotation ? `rotate(${object.rotation}deg)` : undefined,
      }}
      data-scope="text"
    >
      <table ref={ref} style={{ fontFamily: t.font, fontSize: t.size }}>
        <colgroup>
          {t.colWidths.map((w, i) => (
            <col key={i} style={{ width: w }} />
          ))}
        </colgroup>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} style={{ height: t.rowHeight }}>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c}>
                  <input
                    data-cell={r + ':' + c}
                    aria-label={`Row ${r + 1}, column ${c + 1}`}
                    value={row[c] ?? ''}
                    style={{ fontSize: t.size, fontWeight: r === 0 && t.header ? 700 : 400 }}
                    onChange={(e) => {
                      const next = rows.map((x) => x.slice())
                      while (next[r].length < cols) next[r].push('')
                      next[r][c] = e.target.value
                      onChange(next)
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        onExit()
                      } else if (e.key === 'Tab') {
                        e.preventDefault()
                        const i = r * cols + c + (e.shiftKey ? -1 : 1)
                        if (i >= 0 && i < rows.length * cols) focusCell(Math.floor(i / cols), i % cols)
                      } else if (e.key === 'Enter') {
                        e.preventDefault()
                        focusCell(Math.min(rows.length - 1, Math.max(0, r + (e.shiftKey ? -1 : 1))), c)
                      }
                    }}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
