// Turns a site's source into the complete document viewers receive. The publish path (server) and the
// editor preview (browser) both call renderSite, so the preview matches the published page.
//
// Markdown goes through unified (remark-parse, remark-gfm, remark-rehype) to an HTML syntax tree,
// which is serialized with hast-util-to-html. No React: Next.js doesn't allow react-dom/server in
// route handlers.
//
// HTML inside Markdown goes into the page as written, styles and scripts included, so authors can
// restyle the page and embed diagrams. That gives Markdown sites no more power than HTML sites have:
// both are served and previewed in the sandbox in headers.ts, with an opaque origin. Never put this
// output into DevDrive's own pages. Links and images written in Markdown syntax still lose their
// address when its protocol is unsafe; images can also be data URLs.
import type { Element, ElementContent, Root, RootContent } from 'hast'
import { toHtml } from 'hast-util-to-html'
import { common, createLowlight } from 'lowlight'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import type { PageFormat } from './rules'
import remarkSvgBlock from './svgBlock'

const syntax = createLowlight(common)
const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkSvgBlock)
  .use(remarkRehype, { allowDangerousHtml: true })

const safeProtocol = /^(https?|ircs?|mailto|xmpp)$/i
/** Keeps relative URLs and safe protocols; anything else (javascript:, data:, vbscript:…) becomes ''. */
export function safeUrl(value: string) {
  const colon = value.indexOf(':')
  const before = (c: string) => {
    const i = value.indexOf(c)
    return i !== -1 && colon > i
  }
  if (colon === -1 || before('/') || before('?') || before('#')) return value
  return safeProtocol.test(value.slice(0, colon)) ? value : ''
}

/** An image inside the page itself, which is how a single-document site carries its own images. */
const dataImage = /^data:image\//i

function clean(nodes: (RootContent | ElementContent)[], parent?: Element) {
  nodes.forEach((node) => {
    if (node.type !== 'element') return
    for (const key of ['href', 'src'])
      if (typeof node.properties[key] === 'string') {
        const url = node.properties[key] as string
        const image = node.tagName === 'img' && key === 'src' && dataImage.test(url)
        node.properties[key] = image ? url : safeUrl(url)
      }
    if (node.tagName === 'code' && parent?.tagName === 'pre') highlight(node)
    clean(node.children, node)
  })
}
/** Fenced code with a known language is highlighted; everything else stays plain. */
function highlight(code: Element) {
  const names = Array.isArray(code.properties.className) ? code.properties.className.map(String) : []
  const lang = names.find((n) => n.startsWith('language-'))?.slice('language-'.length)
  if (!lang || !syntax.registered(lang)) return
  // remark-rehype puts a fenced block's contents in text nodes only.
  const text = code.children.map((c) => (c.type === 'text' ? c.value : '')).join('')
  code.properties.className = ['hljs', ...names]
  code.children = syntax.highlight(lang, text).children as ElementContent[]
}

/** GitHub-flavoured Markdown, with any HTML in it, as an HTML fragment. Only for sandboxed pages. */
export function renderMarkdown(source: string) {
  const tree = markdown.runSync(markdown.parse(source)) as Root
  clean(tree.children)
  return toHtml(tree, { allowDangerousHtml: true })
}

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  )

export function renderSite({
  format,
  source,
  title,
}: {
  format: PageFormat
  source: string
  title: string
}) {
  if (format === 'html') return source
  return (
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="color-scheme" content="light dark">' +
    '<title>' +
    escape(title) +
    '</title><style>' +
    THEME +
    '</style></head><body><main>' +
    renderMarkdown(source) +
    '</main></body></html>\n'
  )
}

/**
 * Built-in stylesheet for Markdown sites, light and dark. It is in a cascade layer, so any CSS in the
 * page wins over it whatever the selectors. Authors use the :root variables (docs/self-hosting/sites.md),
 * so keep their names.
 */
export const THEME = `
@layer devdrive{
:root{--bg:#fff;--fg:#1f2328;--muted:#59636e;--line:#d1d9e0;--soft:#f6f8fa;--link:#0969da;--mark:#fff8c5;
--k:#cf222e;--s:#0a3069;--n:#0550ae;--c:#59636e;--f:#8250df;--t:#953800;--g:#116329}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--muted:#9198a1;--line:#3d444d;--soft:#151b23;
--link:#4493f8;--mark:#bb800926;--k:#ff7b72;--s:#a5d6ff;--n:#79c0ff;--c:#9198a1;--f:#d2a8ff;--t:#ffa657;--g:#7ee787}}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--fg);-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:46rem;margin:0 auto;padding:3rem 1rem 4rem;overflow-wrap:break-word}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.6em 0 .6em;font-weight:600}
h1{font-size:2em;padding-bottom:.3em;border-bottom:1px solid var(--line)}
h2{font-size:1.5em;padding-bottom:.3em;border-bottom:1px solid var(--line)}
h3{font-size:1.25em}h4{font-size:1em}h5{font-size:.875em}h6{font-size:.85em;color:var(--muted)}
main>:first-child{margin-top:0}
main>:nth-child(1 of :not(style,script,link,meta,template)){margin-top:0}
main>svg,main>video,main>iframe{max-width:100%}
p,ul,ol,blockquote,pre,table,dl{margin:0 0 1em}
a{color:var(--link);text-decoration:underline;text-underline-offset:.2em}
img{max-width:100%;height:auto}
hr{border:0;border-top:1px solid var(--line);margin:2em 0}
blockquote{padding:0 1em;color:var(--muted);border-left:.25em solid var(--line)}
ul,ol{padding-left:2em}li+li{margin-top:.25em}
li:has(>input[type=checkbox]){list-style:none}li>input[type=checkbox]{margin:0 .4em 0 -1.4em}
code,pre{font:.875em/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
:not(pre)>code{padding:.15em .35em;border-radius:6px;background:var(--soft);border:1px solid var(--line)}
pre{padding:1em;overflow:auto;border-radius:8px;background:var(--soft);border:1px solid var(--line)}
pre code{font-size:1em}
table{border-collapse:collapse;display:block;max-width:100%;overflow:auto}
th,td{padding:.4em .8em;border:1px solid var(--line)}th{font-weight:600;background:var(--soft)}
mark{background:var(--mark);color:inherit}
del{color:var(--muted)}
.footnotes{font-size:.875em;color:var(--muted);border-top:1px solid var(--line);margin-top:2em}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
.hljs-keyword,.hljs-selector-tag,.hljs-meta .hljs-keyword,.hljs-doctag,.hljs-template-tag{color:var(--k)}
.hljs-string,.hljs-regexp,.hljs-meta .hljs-string{color:var(--s)}
.hljs-number,.hljs-literal,.hljs-attr,.hljs-attribute,.hljs-variable,.hljs-built_in,.hljs-symbol{color:var(--n)}
.hljs-comment,.hljs-quote,.hljs-meta{color:var(--c)}
.hljs-title,.hljs-title.function_,.hljs-section{color:var(--f)}
.hljs-type,.hljs-title.class_,.hljs-params{color:var(--t)}
.hljs-name,.hljs-selector-id,.hljs-selector-class,.hljs-addition{color:var(--g)}
.hljs-emphasis{font-style:italic}.hljs-strong{font-weight:600}
}
`
