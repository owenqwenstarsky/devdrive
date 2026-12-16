// Print preview and printing. The preview mounts a read-only copy of the current tab in paged mode
// (also for pageless documents) using the same extensions, measurement and pagination as the editor.
// Printing clones that paged paper into a hidden frame with the page gap collapsed and an @page size
// equal to the sheet, so the printed pages match the preview.
import { Printer } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Editor } from '@tiptap/react'
import { EditorContent, useEditor } from '@tiptap/react'
import { Modal } from '../shell/Menu'
import type { RichNode } from '../model/richtext'
import type { DocFile, PageSetup } from '../model/v2'
import { pageSizes } from '../model/v2'
import type { AssetResolver } from './extensions'
import { docExtensions } from './extensions'
import { pageGeometry } from './layout'
import { PageLayout, PageView } from './PageView'
import type { PageInfo } from './PageView'
import { TabStops } from './Ruler'
import { hasSuggestions, rejectAllSuggestions } from './suggestionsCore'
import { styleVars } from './styles'

/** CSS for the print frame: one sheet per physical page, no gaps, no app chrome. */
export function printCss(page: PageSetup) {
  const size = pageSizes[page.size] ?? pageSizes.letter
  const g = pageGeometry(size, page.orientation, page.margins)
  return (
    '@page { size: ' +
    g.width +
    'px ' +
    g.height +
    'px; margin: 0 }\n' +
    'html, body { margin: 0; padding: 0; background: #fff; }\n' +
    '.doc-print-frame .doc-paper { box-shadow: none !important; margin: 0 !important; }\n' +
    '.doc-print-frame .doc-sheet { box-shadow: none !important; border: 0 !important; }\n' +
    '.doc-print-frame .doc-anchor, .doc-print-frame .doc-match { background: none !important; outline: 0 !important; }\n' +
    '.doc-print-frame .doc-sheet-overflow { display: none; }\n' +
    '* { -webkit-print-color-adjust: exact; print-color-adjust: exact; }\n'
  )
}

/** Print a paged paper element through a hidden frame. Resolves after the print dialog is opened. */
export async function printPaper(
  paper: HTMLElement,
  page: PageSetup,
  title: string,
  rootStyle?: Record<string, string>,
) {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  document.body.appendChild(frame)
  // Removed after printing, or after two minutes whatever happens (including a failed print).
  setTimeout(() => frame.isConnected && frame.remove(), 120_000)
  const doc = frame.contentDocument
  const win = frame.contentWindow
  if (!doc || !win) {
    frame.remove()
    return
  }
  doc.open()
  doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>')
  doc.close()
  doc.title = title
  for (const attr of Array.from(document.documentElement.attributes))
    if (attr.name === 'class' || attr.name.startsWith('data-'))
      doc.documentElement.setAttribute(attr.name, attr.value)
  for (const el of Array.from(document.querySelectorAll('style, link[rel="stylesheet"]')))
    doc.head.appendChild(el.cloneNode(true))
  const style = doc.createElement('style')
  style.textContent = printCss(page)
  doc.head.appendChild(style)
  const root = doc.createElement('div')
  root.className = 'editor-root doc-print-frame'
  root.setAttribute('data-editor-root', '')
  root.setAttribute('data-kind', 'doc')
  for (const [k, v] of Object.entries(rootStyle ?? {})) root.style.setProperty(k, v)
  const clone = paper.cloneNode(true) as HTMLElement
  clone.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'))
  root.appendChild(clone)
  doc.body.appendChild(root)
  // Wait for styles, images and fonts, but never hang the print.
  const loads = [
    ...Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).map(
      (l) =>
        new Promise<void>(
          (r) => ((l as HTMLLinkElement).onload = (l as HTMLLinkElement).onerror = () => r()),
        ),
    ),
    ...Array.from(doc.images).map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((r) => (img.onload = img.onerror = () => r())),
    ),
  ]
  await Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, 3000))])
  await Promise.race([doc.fonts?.ready, new Promise((r) => setTimeout(r, 1500))])
  const cleanup = () => setTimeout(() => frame.remove(), 500)
  win.addEventListener('afterprint', cleanup, { once: true })
  win.focus()
  win.print()
}

export type PrintPreviewProps = {
  editor: Editor
  model: DocFile
  title: string
  resolveAsset?: AssetResolver
  /** Print as soon as the preview is laid out (Print command). */
  autoPrint?: boolean
  /** Content after the text (footnotes) for a given editor. */
  trailing?: (editor: Editor) => ReactNode
  onClose: () => void
}

export function PrintPreview({
  editor,
  model,
  title,
  resolveAsset,
  autoPrint,
  trailing,
  onClose,
}: PrintPreviewProps) {
  const source = useMemo(() => editor.getJSON() as RichNode, [editor])
  const suggested = useMemo(() => hasSuggestions(source), [source])
  const [showSuggestions, setShowSuggestions] = useState(false)
  const content = useMemo(
    () => (suggested && !showSuggestions ? rejectAllSuggestions(source) : source),
    [source, suggested, showSuggestions],
  )
  const preview = useEditor(
    {
      extensions: docExtensions({ resolveAsset, extra: [PageLayout, TabStops] }),
      content,
      editable: false,
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
    },
    [content],
  )
  const paper = useRef<HTMLDivElement | null>(null)
  const [info, setInfo] = useState<PageInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const printed = useRef(false)
  const vars = styleVars(model.styles) as Record<string, string>
  /** Resolves false when printing failed (the preview then stays open so Print can be retried). */
  const print = async () => {
    if (!paper.current || busy) return false
    setBusy(true)
    try {
      await printPaper(paper.current, model.page, title, vars)
      return true
    } catch {
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!autoPrint || printed.current || !info) return
    printed.current = true
    const t = setTimeout(() => void print().then((ok) => ok && onClose()), 120)
    return () => clearTimeout(t)
  }, [autoPrint, info])
  return (
    <Modal title="Print preview" onClose={onClose} wide className="doc-print-preview">
      <div className="doc-print-bar">
        <span aria-live="polite">
          {info ? info.count + (info.count === 1 ? ' page' : ' pages') : 'Laying out pages…'}
        </span>
        {model.page.mode === 'pageless' && (
          <span className="ed-note">Pageless documents print with the page setup size and margins.</span>
        )}
        {suggested && (
          <label className="doc-check">
            <input
              type="checkbox"
              checked={showSuggestions}
              onChange={(e) => setShowSuggestions(e.target.checked)}
            />
            Show suggestions
          </label>
        )}
        <span className="spacer" />
        <button type="button" className="flat" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => void print()}
          disabled={!info || busy}
          data-autofocus
        >
          <Printer size={16} /> Print
        </button>
      </div>
      <div className="doc-print-scroll" style={vars}>
        {preview && (
          <PageView
            editor={preview}
            page={model.page}
            forcePaged
            paperRef={paper}
            onLayout={setInfo}
            trailing={trailing?.(preview)}
          >
            <EditorContent editor={preview} className="doc-content" />
          </PageView>
        )}
      </div>
    </Modal>
  )
}
