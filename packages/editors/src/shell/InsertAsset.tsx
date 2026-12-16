// Drive asset picker and asset rendering. Assets are resolved by ID with the viewer's permissions,
// independently of the inventory loaded in Drive, so links and IDs from other folders work. Missing
// or inaccessible assets render as a replaceable placeholder instead of a broken image.
import { ImageOff, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { media, type Item } from '../../../contracts/src/client'
import { assetUrl, resolveAsset, type AssetResult } from '../interop/assets'
import { Modal } from './Menu'
import type { PickAssetOptions, PickedAsset } from './slots'

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export function InsertAsset({
  items,
  options = {},
  onPick,
  onClose,
  resolve = resolveAsset,
}: {
  items: Item[]
  options?: PickAssetOptions
  onPick: (asset: PickedAsset) => void
  onClose: () => void
  resolve?: (id: string) => Promise<AssetResult>
}) {
  const [q, setQ] = useState('')
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const images = options.accept === 'any'
  const candidates = items
    .filter((x) => !x.trashed && x.kind === 'file' && (images || IMAGE.test(x.name)))
    .filter((x) => x.name.toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 120)
  return (
    <Modal
      title={options.title ?? 'Insert image from Drive'}
      onClose={onClose}
      wide
      className="ed-assets"
    >
      <div className="ed-search-field">
        <Search aria-hidden />
        <input
          data-autofocus
          aria-label="Search images"
          placeholder="Search images in Drive"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {candidates.length ? (
        <div className="ed-asset-grid" role="list">
          {candidates.map((x) => (
            <button
              key={x.id}
              type="button"
              role="listitem"
              className="ed-asset"
              onClick={() => onPick({ id: x.id, name: x.name, head: x.head, kind: x.kind })}
            >
              {IMAGE.test(x.name) ? (
                <img src={media(x)} alt="" loading="lazy" />
              ) : (
                <span className="ed-asset-file" aria-hidden />
              )}
              <span>{x.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="ed-note">
          {q
            ? 'No matching images.'
            : 'No images in your Drive yet. Upload one from Drive, or paste a link below.'}
        </p>
      )}
      <form
        className="ed-asset-link"
        onSubmit={async (e) => {
          e.preventDefault()
          const id = UUID.exec(link)?.[0]
          if (!id) return setError('Paste a DevDrive file link or ID.')
          setBusy(true)
          setError('')
          try {
            const r = await resolve(id)
            if (r.status === 'ok')
              onPick({ id: r.asset.id, name: r.asset.name, head: r.asset.head, kind: r.asset.kind })
            else setError(r.placeholder.message)
          } catch {
            setError('Couldn’t check that file. Try again.')
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          From a link or ID
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://…/preview/…"
          />
        </label>
        <button disabled={busy || !link.trim()}>{busy ? 'Checking…' : 'Use'}</button>
        {error && (
          <p role="alert" className="ed-note bad">
            {error}
          </p>
        )}
      </form>
    </Modal>
  )
}

/** Resolve an asset by ID for rendering. */
export function useAsset(id: string | undefined, resolve = resolveAsset) {
  const [state, setState] = useState<AssetResult | { status: 'loading' } | { status: 'error' }>({
    status: 'loading',
  })
  useEffect(() => {
    if (!id) return
    let live = true
    setState({ status: 'loading' })
    resolve(id).then(
      (r) => live && setState(r),
      () => live && setState({ status: 'error' }),
    )
    return () => {
      live = false
    }
  }, [id])
  return state
}

/** An image by Drive asset ID, or a replaceable placeholder when it is missing or inaccessible. */
export function AssetImage({
  id,
  alt,
  onReplace,
  className,
}: {
  id: string
  alt?: string
  onReplace?: () => void
  className?: string
}) {
  const state = useAsset(id)
  if (state.status === 'ok')
    return <img className={className} src={assetUrl(state.asset)} alt={alt ?? ''} draggable={false} />
  const label =
    state.status === 'loading'
      ? 'Loading image…'
      : state.status === 'error'
        ? 'Image unavailable'
        : state.placeholder.label
  const message =
    state.status === 'missing' || state.status === 'denied'
      ? state.placeholder.message
      : state.status === 'error'
        ? 'Couldn’t load this image. Check your connection.'
        : ''
  return (
    <div
      className={'ed-asset-missing' + (className ? ' ' + className : '')}
      role="img"
      aria-label={alt || label}
    >
      {state.status !== 'loading' && <ImageOff aria-hidden />}
      <strong>{label}</strong>
      {message && <small>{message}</small>}
      {onReplace && state.status !== 'loading' && (
        <button type="button" className="small" onClick={onReplace}>
          Replace image
        </button>
      )}
    </div>
  )
}
