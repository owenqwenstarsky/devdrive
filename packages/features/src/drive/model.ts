import type { Item, MountSummary } from '../../../contracts/src/client'
export const views = [
  'All files',
  'Repositories',
  'Recent',
  'Starred',
  'Shared',
  'Mounted folders',
  'Trash',
]
export const routes = ['files', 'repositories', 'recent', 'starred', 'shared', 'mounts', 'trash']
/** Drive views an editor's Back can return to. */
export const driveViews = ['files', 'repositories', 'recent', 'starred', 'shared', 'mounts']
/** Native editor kinds (open in the focused editor workspace). */
export const editorKinds = ['doc', 'sheet', 'slides']
export const isEditorItem = (x: Pick<Item, 'kind'>) => editorKinds.includes(x.kind)
export const link = (x: Item) =>
  '/' +
  // A bare repository in a mounted folder has no files to browse, so it opens as a repository.
  (x.repo === 'bare'
    ? 'repositories'
    : {
        repo: 'repositories',
        folder: 'files',
        doc: 'docs',
        sheet: 'sheets',
        slides: 'slides',
        site: 'sites',
      }[x.kind] || 'preview') +
  '/' +
  x.id
/** Repositories created in DevDrive, and Git repositories found in mounted folders. */
export const isRepository = (x: Pick<Item, 'kind' | 'repo'>) => x.kind === 'repo' || !!x.repo
export function trail(rows: Item[], id?: string) {
  const out: Item[] = []
  let x = rows.find((t) => t.id === id)
  while (x && !out.includes(x)) {
    out.unshift(x)
    x = rows.find((t) => t.id === x!.parent)
  }
  return out
}
export function filter(
  items: Item[],
  view: string,
  id: string | undefined,
  user: string,
  q: string,
  kind: string,
  sort: string,
) {
  return items
    .filter(
      (x) =>
        !!x.trashed === (view === 'trash') &&
        (!kind || kind === x.kind) &&
        (!q || [x.name, ...x.tags].join(' ').toLowerCase().includes(q.toLowerCase())) &&
        (q ||
          (view === 'files'
            ? x.parent === (id || null) && (id || x.owner === user)
            : view === 'repositories'
              ? isRepository(x)
              : view === 'starred'
                ? x.star
                : view === 'shared'
                  ? x.owner !== user && !x.mount
                  : view === 'mounts'
                    ? !!x.mount && !x.parent
                    : true)),
    )
    .sort((a, b) =>
      sort === 'Name'
        ? a.name.localeCompare(b.name)
        : sort === 'Largest'
          ? b.size - a.size
          : b.updated.localeCompare(a.updated),
    )
}
export function select(current: string[], id: string, multi: boolean) {
  return !multi ? [id] : current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
}
/** Folders a mounted item can move to: loaded folders of the same mount, excluding itself. */
export function destinations(items: Item[], moving: Item[]) {
  const mount = moving[0]?.mount
  if (!mount || moving.some((x) => x.mount !== mount)) return []
  return items.filter(
    (f) =>
      f.kind === 'folder' &&
      f.mount === mount &&
      !f.trashed &&
      !moving.some((x) => trail(items, f.id).some((t) => t.id === x.id)),
  )
}
/** Names in a folder that collide with an upload, compared case-insensitively. */
export function collisions(items: Item[], folder: string, names: string[]) {
  const taken = new Set(
    items
      .filter((x) => x.parent === folder && !x.trashed)
      .map((x) => x.name.normalize('NFC').toLowerCase()),
  )
  return names.filter((n) => taken.has(n.normalize('NFC').toLowerCase()))
}
/** A Move to or Copy to destination. `id` null is the My Drive root. */
export type Target = { id: string | null; label: string; mount: string | null; group: string }
/**
 * Destinations for Move to and Copy to across storage: My Drive and its folders, and the loaded
 * folders of every writable, available mount the person can add to (not for sites, which stay in My
 * Drive). Folders inside the selection are excluded. Copy omits My Drive when everything selected is already in My Drive, since
 * that's what Duplicate is for.
 */
export function targets(
  items: Item[],
  mounts: MountSummary[],
  me: string,
  moving: Item[],
  copy: boolean,
): Target[] {
  const inside = (f: Item) => moving.some((x) => trail(items, f.id).some((t) => t.id === x.id))
  const label = (f: Item) =>
    trail(items, f.id)
      .map((t) => t.name)
      .join(' / ')
  const out: Target[] = []
  if (!(copy && moving.every((x) => !x.mount))) {
    out.push({ id: null, label: 'All files', mount: null, group: 'My Drive' })
    for (const f of items)
      if (f.kind === 'folder' && !f.mount && !f.trashed && f.owner === me && !inside(f))
        out.push({ id: f.id, label: label(f), mount: null, group: 'My Drive' })
  }
  // Sites live only in My Drive.
  if (moving.some((x) => x.kind === 'site')) return out
  for (const m of mounts) {
    if (m.level < 2 || !m.writable || !m.available) continue
    for (const f of items)
      if (f.kind === 'folder' && f.mount === m.id && !f.trashed && !inside(f))
        out.push({ id: f.id, label: label(f), mount: m.id, group: m.name })
  }
  return out
}
/**
 * How a move reaches its destination: a plain move when everything stays in one storage
 * location, otherwise a verified background transfer.
 */
export const crossing = (moving: Item[], target: Pick<Target, 'mount'>) =>
  moving.some((x) => (x.mount ?? null) !== target.mount)
