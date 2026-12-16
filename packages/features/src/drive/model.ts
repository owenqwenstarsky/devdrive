import type { Item } from '../../../contracts/src/client'
export const views = ['All files', 'Repositories', 'Recent', 'Starred', 'Shared', 'Trash']
export const routes = ['files', 'repositories', 'recent', 'starred', 'shared', 'trash']
/** Drive views an editor's Back can return to. */
export const driveViews = ['files', 'repositories', 'recent', 'starred', 'shared']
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
                  ? x.owner !== user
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
