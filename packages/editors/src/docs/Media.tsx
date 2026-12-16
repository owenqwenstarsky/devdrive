// Images: upload (also from paste and drop), choose from Drive or link by URL, replace, alt text, and a
// floating image toolbar (wrap, alignment, caption, size). Uploaded images become Drive files next to
// the document and are referenced by item ID; the editor resolves them with the viewer's permissions
// and shows a replaceable placeholder when they are missing or not shared.
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  HardDrive,
  Link2,
  Type,
  Upload,
  WrapText,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import type { Item } from '../../../contracts/src/client'
import { media, snapshot, upload } from '../../../contracts/src/client'
import { Modal } from '../shell/Menu'
import { usePickAsset } from '../shell/slots'
import { useRegistry, useRegistryVersion } from '../commands/registry'
import { newId } from '../model/ids'
import type { AssetResolver, ImageAttrs } from './extensions'
import { selectedImage } from './commands'
import { useSelectionRect } from './LinkPopover'
import { anchorVisible, clampTop, useScrollArea } from './viewport'

export const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|avif|svg\+xml)$/i
export const IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif|svg)$/i
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024

export const isImageFile = (f: File) => IMAGE_TYPES.test(f.type) || IMAGE_NAME.test(f.name)
export const isImageItem = (x: Item) => !x.trashed && x.kind === 'file' && IMAGE_NAME.test(x.name)

/** Resolve Drive image IDs to download URLs from the loaded inventory (latest revision when absent). */
export function makeResolver(items: readonly Item[]): AssetResolver {
  const byId = new Map(items.map((x) => [x.id, x]))
  return (id) => {
    const x = byId.get(id)
    if (x?.trashed) return null
    return x ? media(x) : media({ id, head: 0 } as Item)
  }
}

/** The page's own protocol ('https:' when unknown, so plain http stays refused). */
const pageProtocol = () => (typeof location === 'undefined' ? 'https:' : location.protocol)

/**
 * Only https URLs can be linked as images. Plain http: is mixed content on a secure page (https
 * sites, and always the desktop app, whose drive://app origin is secure) and would not load, so it is
 * accepted only when the page itself is served over http:.
 */
export function imageUrlIssue(url: string, protocol: string = pageProtocol()): string | null {
  const v = url.trim()
  if (!v) return 'Enter an image address'
  const insecurePage = protocol === 'http:'
  try {
    const u = new URL(v)
    if (u.protocol === 'https:' || (insecurePage && u.protocol === 'http:')) return null
    if (u.protocol === 'http:')
      return 'Use an address that starts with https://. Images from http:// addresses are blocked on this secure page.'
    return insecurePage
      ? 'Use an address that starts with https:// or http://'
      : 'Use an address that starts with https://'
  } catch {
    return 'That is not a valid web address'
  }
}

/** Natural size of an image (null on failure or after a timeout). */
export function naturalSize(
  src: string,
  timeout = 5000,
): Promise<{ width: number; height: number } | null> {
  if (typeof window === 'undefined' || typeof window.Image === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    const img = new window.Image()
    const t = setTimeout(() => resolve(null), timeout)
    img.onload = () => {
      clearTimeout(t)
      resolve(img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : null)
    }
    img.onerror = () => {
      clearTimeout(t)
      resolve(null)
    }
    img.src = src
  })
}

/** Initial display size: natural size scaled down to fit the text column (px). */
export function fitImage(natural: { width: number; height: number } | null, column: number) {
  if (!natural) return { width: null, height: null }
  const scale = Math.min(1, column / natural.width)
  return { width: Math.round(natural.width * scale), height: Math.round(natural.height * scale) }
}

export type UploadedImage = { item: string; name: string }

/**
 * Upload image files into `parent` and return their new Drive item IDs. The IDs come from comparing
 * the inventory before and after, preferring the expected name.
 */
export async function uploadImages(
  files: File[],
  parent: string | null,
  known: readonly Item[],
  progress: (done: number, total: number) => void = () => {},
): Promise<UploadedImage[]> {
  const images = files.filter(isImageFile)
  const before = new Set(known.map((x) => x.id))
  for (const [i, f] of images.entries()) {
    if (f.size > MAX_IMAGE_BYTES) throw new Error(f.name + ' is larger than 25 MB')
    await upload(f, parent, (n) => progress(i + n, images.length))
  }
  const state = await snapshot()
  const fresh = state.items.filter((x) => !before.has(x.id) && x.parent === parent && isImageItem(x))
  const out: UploadedImage[] = []
  for (const f of images) {
    const base = f.name.replace(/\.[^.]+$/, '')
    const match =
      fresh.find((x) => x.name === f.name && !out.some((o) => o.item === x.id)) ??
      fresh.find((x) => x.name.startsWith(base) && !out.some((o) => o.item === x.id))
    if (match) out.push({ item: match.id, name: match.name })
  }
  return out
}

function columnWidth(editor: Editor) {
  const el = editor.view.dom as HTMLElement
  return el.clientWidth || 624
}

/** Insert images at `pos` (or the selection), or replace the image at `replace` keeping its ID and alt. */
export async function insertImages(
  editor: Editor,
  images: { item?: string; src?: string; alt?: string }[],
  opts: { pos?: number; replace?: number; resolve?: AssetResolver } = {},
) {
  const column = columnWidth(editor)
  const nodes = []
  for (const img of images) {
    const url = img.item ? opts.resolve?.(img.item) : img.src
    const size = fitImage(url ? await naturalSize(url) : null, column)
    nodes.push({
      item: img.item ?? null,
      src: img.item ? null : (img.src ?? null),
      alt: img.alt ?? '',
      ...size,
    })
  }
  if (editor.isDestroyed || !nodes.length) return
  const { state } = editor
  const type = state.schema.nodes.image
  if (opts.replace !== undefined) {
    const node = state.doc.nodeAt(opts.replace)
    if (node?.type === type) {
      editor.view.dispatch(
        state.tr.setNodeMarkup(opts.replace, undefined, {
          ...node.attrs,
          ...nodes[0],
          alt: (node.attrs.alt as string) || nodes[0].alt,
        }),
      )
      return
    }
  }
  const content = nodes.map((attrs) => type.create({ ...attrs, id: newId() }))
  const tr = state.tr
  if (opts.pos !== undefined) {
    const $pos = tr.doc.resolve(Math.min(opts.pos, tr.doc.content.size))
    // Drop between blocks at the nearest block boundary.
    const at = $pos.depth ? $pos.after(1) : $pos.pos
    tr.insert(at, content)
  } else tr.replaceSelectionWith(content[0])
  if (opts.pos === undefined) for (const n of content.slice(1)) tr.insert(tr.selection.to, n)
  editor.view.dispatch(tr.scrollIntoView())
}

/* ───────────────────────── Dialogs ───────────────────────── */

export type ImageSource = 'upload' | 'drive' | 'url'

export function ImageDialog({
  editor,
  source: initial,
  replace,
  parent,
  items,
  resolve,
  notify,
  onClose,
}: {
  editor: Editor
  source: ImageSource
  replace?: number
  parent: string | null
  items: readonly Item[]
  resolve: AssetResolver
  notify: (message: string) => void
  onClose: () => void
}) {
  const [source, setSource] = useState<ImageSource>(initial)
  const [url, setUrl] = useState('')
  const [alt, setAlt] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pickAsset = usePickAsset()
  const [picked, setPicked] = useState(false)
  const urlIssue = imageUrlIssue(url)
  const done = async (images: { item?: string; src?: string; alt?: string }[]) => {
    await insertImages(editor, images, { replace, resolve })
    editor.view.focus()
    onClose()
  }
  // Prefer the shell's Drive picker when available.
  useEffect(() => {
    if (source !== 'drive' || picked) return
    setPicked(true)
    void pickAsset({
      accept: 'image',
      title: replace !== undefined ? 'Replace image' : 'Insert image from Drive',
    }).then((a) => {
      if (a) void done([{ item: a.id, alt: '' }])
    })
  }, [source])
  const images = items
    .filter(isImageItem)
    .filter((x) => !query || x.name.toLowerCase().includes(query.toLowerCase()))
  return (
    <Modal
      title={replace !== undefined ? 'Replace image' : 'Insert image'}
      onClose={onClose}
      wide={source === 'drive'}
    >
      <div className="doc-segmented" role="tablist" aria-label="Image source">
        {(
          [
            ['upload', 'Upload', Upload],
            ['drive', 'Drive', HardDrive],
            ['url', 'By URL', Link2],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={source === k}
            className={source === k ? 'is-active' : ''}
            onClick={() => setSource(k)}
          >
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>
      {source === 'upload' && (
        <label className="doc-file-pick">
          <Upload size={16} /> {busy ?? 'Choose image files (PNG, JPEG, GIF, WebP, SVG)'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml"
            multiple={replace === undefined}
            data-autofocus
            disabled={!!busy}
            onChange={async (e) => {
              const files = Array.from(e.target.files ?? [])
              if (!files.length) return
              setError(null)
              try {
                setBusy('Uploading…')
                const up = await uploadImages(files, parent, items, (d, t) =>
                  setBusy('Uploading ' + Math.round((d / t) * 100) + '%'),
                )
                if (!up.length)
                  throw new Error(
                    'The upload finished but the image could not be found. Insert it from Drive.',
                  )
                notify(
                  up.length === 1
                    ? 'Uploaded ' + up[0].name + ' to Drive'
                    : 'Uploaded ' + up.length + ' images to Drive',
                )
                await done(up.map((u) => ({ item: u.item, alt: '' })))
              } catch (err) {
                setError((err as Error).message || 'Upload failed')
              } finally {
                setBusy(null)
              }
            }}
          />
        </label>
      )}
      {source === 'drive' && (
        <div className="doc-drive-pick">
          <input
            type="search"
            placeholder="Search images in Drive"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search images"
            data-autofocus
          />
          <ul role="listbox" aria-label="Images">
            {images.slice(0, 200).map((x) => (
              <li key={x.id} role="option" aria-selected={false}>
                <button type="button" onClick={() => void done([{ item: x.id, alt: '' }])}>
                  <img src={media(x)} alt="" loading="lazy" />
                  <span>{x.name}</span>
                </button>
              </li>
            ))}
            {!images.length && <li className="ed-note">No images found. Upload one first.</li>}
          </ul>
        </div>
      )}
      {source === 'url' && (
        <form
          className="doc-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (!urlIssue) void done([{ src: url.trim(), alt }])
          }}
        >
          <label>
            Image address
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://"
              data-autofocus
              aria-invalid={!!url && !!urlIssue}
              aria-describedby={url && urlIssue ? 'doc-image-url-issue' : undefined}
            />
          </label>
          <label>
            Alt text
            <input
              type="text"
              value={alt}
              onChange={(e) => setAlt(e.target.value)}
              placeholder="Describe the image for people who can’t see it"
            />
          </label>
          <p className="ed-note">The image stays on the other site and loads from there each time.</p>
          {url && urlIssue && (
            <p id="doc-image-url-issue" className="doc-error">
              {urlIssue}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="flat" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!!urlIssue}>
              {replace !== undefined ? 'Replace' : 'Insert'}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="doc-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

export function ImageAltDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const sel = selectedImage(editor.state)
  const a = (sel?.node.attrs ?? {}) as Partial<ImageAttrs>
  const [alt, setAlt] = useState(a.alt ?? '')
  const [title, setTitle] = useState(a.title ?? '')
  const [decorative, setDecorative] = useState(!!sel && !a.alt)
  if (!sel) return null
  const save = () => {
    const pos = selectedImage(editor.state)?.pos
    if (pos === undefined) return onClose()
    const node = editor.state.doc.nodeAt(pos)!
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        alt: decorative ? '' : alt.trim(),
        title: title.trim() || null,
      }),
    )
    editor.view.focus()
    onClose()
  }
  return (
    <Modal title="Alt text" onClose={onClose}>
      <form
        className="doc-form"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label>
          Description
          <textarea
            rows={3}
            value={alt}
            maxLength={1000}
            disabled={decorative}
            onChange={(e) => setAlt(e.target.value)}
            data-autofocus
          />
        </label>
        <label className="doc-check">
          <input
            type="checkbox"
            checked={decorative}
            onChange={(e) => setDecorative(e.target.checked)}
          />
          Decorative (screen readers skip it)
        </label>
        <label>
          Title (optional tooltip)
          <input type="text" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <div className="dialog-actions">
          <button type="button" className="flat" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Save
          </button>
        </div>
      </form>
    </Modal>
  )
}

/* ───────────────────────── Toolbar ───────────────────────── */

const TOOLBAR: { id: string; arg?: string; icon: typeof WrapText; label: string }[] = [
  { id: 'image.wrap', arg: 'break', icon: WrapText, label: 'In line with text' },
  { id: 'image.wrap', arg: 'left', icon: AlignLeft, label: 'Wrap text, image left' },
  { id: 'image.wrap', arg: 'right', icon: AlignRight, label: 'Wrap text, image right' },
  { id: 'image.align', arg: 'left', icon: AlignLeft, label: 'Align left' },
  { id: 'image.align', arg: 'center', icon: AlignCenter, label: 'Align center' },
  { id: 'image.align', arg: 'right', icon: AlignRight, label: 'Align right' },
]

/** Floating bar for the selected image. */
export function ImageToolbar({ editor, editable }: { editor: Editor; editable: boolean }) {
  const registry = useRegistry()
  useRegistryVersion(registry)
  useSelectionRect(editor)
  const area = useScrollArea(editor, editable && editor.state.selection instanceof NodeSelection)
  if (!editable || !(editor.state.selection instanceof NodeSelection)) return null
  const sel = selectedImage(editor.state)
  if (!sel) return null
  const dom = editor.view.nodeDOM(sel.pos) as HTMLElement | null
  const target = dom?.querySelector('img, .doc-image') ?? dom
  if (!target) return null
  const r = (target as HTMLElement).getBoundingClientRect()
  // Hidden while the image is scrolled out of the document's scroll area; otherwise above it, kept
  // inside the scroll area so it never covers the editor toolbar.
  if (!anchorVisible(r, area)) return null
  const a = sel.node.attrs as ImageAttrs
  const textButton = (id: string, label: string) => {
    const c = registry.get(id)
    if (!c || c.hidden || registry.state(c) !== true) return null
    return (
      <button key={id} type="button" className="flat small" onClick={() => void registry.run(id)}>
        {label}
      </button>
    )
  }
  return (
    <div
      className="doc-popover doc-image-bar"
      role="toolbar"
      aria-label="Image"
      style={{
        top: clampTop(Math.max(8, r.top - 44), area, 40),
        left: Math.max(8, Math.min(r.left, window.innerWidth - 420)),
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {TOOLBAR.map((t, i) => {
        const active = t.id === 'image.wrap' ? a.wrap === t.arg : a.align === t.arg
        if (t.id === 'image.align' && a.wrap !== 'break') return null
        return (
          <button
            key={i}
            type="button"
            className="flat icon"
            aria-label={t.label}
            title={t.label}
            aria-pressed={active}
            onClick={() => void registry.run(t.id, t.arg)}
          >
            <t.icon size={16} />
          </button>
        )
      })}
      <span className="doc-sep" />
      {textButton('image.alt', 'Alt text')}
      {textButton('image.caption', 'Caption')}
      {textButton('image.replace', 'Replace')}
      {(a.width || a.height) && textButton('image.resetSize', 'Reset size')}
      {!a.alt && (
        <span className="doc-badge" title="This image has no description for screen readers">
          <Type size={12} /> No alt text
        </span>
      )}
    </div>
  )
}
