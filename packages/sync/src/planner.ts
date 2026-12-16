export type RecordState = { id: string; head: number; digest: string }
export function plan(
  prev: RecordState | undefined,
  local: string | undefined,
  remote: RecordState | undefined,
) {
  if (!remote) return prev ? 'hold' : local ? 'upload' : 'skip'
  if (local === remote.digest) return 'record'
  if (!prev) return local ? 'conflict' : 'download'
  if (!local) return 'hold'
  if (prev.id !== remote.id) return 'conflict'
  if (prev.digest === local) return 'download'
  return prev.head === remote.head ? 'upload' : 'conflict'
}
export function safeSegment(name: string) {
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    /[\\/\x00-\x1f:]/.test(name) ||
    name.toLowerCase().startsWith('.git') ||
    name.startsWith('.devdrive')
  )
    throw Error('Unsupported sync path')
  return name
}
export function unique(names: string[]) {
  const entries = new Set(names.map((s) => safeSegment(s).normalize('NFC').toLowerCase()))
  if (entries.size !== names.length) throw Error('Filename collision')
}
export function callback(url: URL, state: string) {
  if (
    url.pathname !== '/callback' ||
    url.searchParams.get('state') !== state ||
    !url.searchParams.get('code')
  )
    throw Error('Authorization canceled or invalid state')
  return url.searchParams.get('code')!
}
