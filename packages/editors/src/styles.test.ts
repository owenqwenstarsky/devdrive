// Static checks on the editor stylesheets. Tests run without layout or CSS, so collisions with the
// app's global element styles (packages/ui/src/tokens.css) only show in a browser. editors.css is
// loaded on every page, so its rules must stay inside the editor.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Copy } from 'lucide-react'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

/** Split a selector list on top-level commas (not those inside :is(), :where() or :not()). */
function splitList(prelude: string) {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < prelude.length; i++) {
    const ch = prelude[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === ',' && depth === 0) {
      out.push(prelude.slice(start, i))
      start = i + 1
    }
  }
  out.push(prelude.slice(start))
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

/** Style rule selectors, including those inside @media and @supports; @keyframes steps excluded. */
function selectors(css: string) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: string[] = []
  const stack: ('group' | 'rule' | 'skip')[] = []
  let start = 0
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    const top = stack[stack.length - 1]
    if (ch === '{') {
      const prelude = src.slice(start, i).trim()
      if (top === 'rule' || top === 'skip' || prelude.startsWith('@keyframes')) stack.push('skip')
      else if (prelude.startsWith('@')) stack.push('group')
      else {
        stack.push('rule')
        out.push(...splitList(prelude))
      }
      start = i + 1
    } else if (ch === '}') {
      stack.pop()
      start = i + 1
    } else if (ch === ';' && top !== 'rule' && top !== 'skip') start = i + 1
  }
  return out
}

describe('editor stylesheets', () => {
  it('parses selector lists, groups and keyframes', () => {
    expect(
      selectors(
        '@import "x.css"; a, :is(b, c) d { x: 1 } @media print { e { y: 2 } } @keyframes k { from { z: 0 } }',
      ),
    ).toEqual(['a', ':is(b, c) d', 'e'])
  })

  it('scope every rule to the editor (or to a prefixed class) so nothing leaks into the app', () => {
    const scoped = [
      /^\.editor-root(?![\w-])/,
      /^:where\(\.editor-root\)/,
      /^\.(app-header|workspace-nav) ~ \.editor-root$/,
      // The template picker is also rendered by Drive; review and live classes carry a prefix.
      /^\.ed-template(s|-grid)?(?![\w-])/,
      /^\.(review|live)-[\w-]+/,
    ]
    for (const file of [
      'shell/editor.css',
      'docs/docs.css',
      'review/review.css',
      'interop/interop.css',
    ]) {
      const list = selectors(read('./' + file))
      if (!file.startsWith('interop/')) expect(list.length, file).toBeGreaterThan(20)
      expect(
        list.filter((s) => !scoped.some((re) => re.test(s))),
        file,
      ).toEqual([])
    }
  })

  it('print the doc frame with collapsed page gaps, whatever other print rules hide', () => {
    const css = read('./docs/docs.css').replace(/\s+/g, ' ')
    // PageView sets --doc-page-gap inline on the paper; only !important overrides it.
    expect(css).toMatch(
      /\.editor-root\.doc-print-frame \.doc-paper \{ --doc-page-gap: 0px !important; \}/,
    )
    expect(css).toMatch(
      /@media print \{.*\.editor-root \.doc-paper \{ --doc-page-gap: 0px !important; \}/,
    )
    // Two classes outrank `body > *:not(.sheet-print)` and similar print rules.
    expect(css).toMatch(/\.editor-root\.doc-print-frame \{ display: block !important;/)
  })

  it('zoom docs on the page area only, so popovers and dialogs keep viewport coordinates', () => {
    const shell = read('./shell/editor.css').replace(/\s+/g, ' ')
    const docs = read('./docs/docs.css').replace(/\s+/g, ' ')
    expect(shell).toContain('.ed-live:not(:has(.doc-editor)) { zoom: var(--ed-zoom, 1); }')
    expect(docs).toContain('.editor-root .doc-scroll > .doc-canvas { zoom: var(--ed-zoom, 1); }')
  })

  it('let explicitly sized lucide icons keep their size over the app-wide 17px `button svg`', () => {
    // lucide-react renders `size` as width/height attributes (24 by default) and a `lucide` class.
    const sized = renderToStaticMarkup(createElement(Copy, { size: 14 }))
    const plain = renderToStaticMarkup(createElement(Copy))
    expect(sized).toMatch(/^<svg [^>]*width="14" height="14"[^>]*class="lucide /)
    expect(plain).toMatch(/^<svg [^>]*width="24" height="24"/)
    const shell = read('./shell/editor.css').replace(/\s+/g, ' ')
    expect(read('../../ui/src/tokens.css').replace(/\s+/g, ' ')).toContain(
      'button svg, nav svg, .button svg, .meta svg { flex: none; width: 17px; height: 17px;',
    )
    for (const n of [11, 12, 13, 14, 15, 16]) {
      expect(shell).toContain(`:where(.editor-root) svg:where(.lucide)[width='${n}'] { width: ${n}px; }`)
      expect(shell).toContain(
        `:where(.editor-root) svg:where(.lucide)[height='${n}'] { height: ${n}px; }`,
      )
    }
    // Default-size icons keep the app's 17px.
    expect(shell).not.toMatch(/\[(width|height)='24'\]/)
  })

  it('reset form styles from tokens.css that leak into editor dialogs and prompts', () => {
    const shell = read('./shell/editor.css').replace(/\s+/g, ' ')
    const docs = read('./docs/docs.css').replace(/\s+/g, ' ')
    expect(shell).toContain(
      '.editor-root :where(.doc-editor, .ed-panel, .ed-dialog) label :is(input, select, textarea) { font-size: inherit; }',
    )
    expect(docs).toMatch(/\.editor-root \.doc-form legend \{[^}]*margin: 0;/)
    // The link confirmation is a neutral prompt, not tokens.css's red [role='alert'].
    expect(docs).toMatch(/\.editor-root \.doc-link-confirm \{[^}]*color: var\(--text\);/)
  })
})
