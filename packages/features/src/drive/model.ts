import type { Item } from '../../../contracts/src/client'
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
  ({ repo: 'repositories', folder: 'files', doc: 'docs', sheet: 'sheets', slides: 'slides' }[x.kind] ||
    'preview') +
  '/' +
  x.id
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
              ? x.kind === 'repo'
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
