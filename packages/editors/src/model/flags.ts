// Per-kind read, write and collaboration switches. The server is authoritative: it resolves these from
// DEVDRIVE_EDITOR_FLAGS (for example "doc:write=1,sheet:collab=0") and reports them in item detail,
// so clients and server always agree on which format a kind may write.
export type EditorKind = 'doc' | 'sheet' | 'slides'
export type KindFlags = {
  /** Format versions this build can open for editing. Higher known versions open read-only. */
  read: number[]
  /** Format version new writes use. Never lower than a file's current version. */
  write: number
  /** Whether new live (simultaneous) sessions may start for this kind. */
  collab: boolean
}
export type EditorFlags = Record<EditorKind, KindFlags>
export const editorKinds: EditorKind[] = ['doc', 'sheet', 'slides']
export const LATEST_FORMAT = 2

export const defaultFlags = (): EditorFlags => ({
  doc: { read: [1, 2], write: 2, collab: true },
  sheet: { read: [1, 2], write: 2, collab: true },
  slides: { read: [1, 2], write: 2, collab: true },
})

/** Parse an override string. Unknown keys are ignored; writers are clamped to supported versions. */
export function resolveFlags(spec = ''): EditorFlags {
  const flags = defaultFlags()
  for (const part of spec.split(',')) {
    const m = /^\s*(doc|sheet|slides):(write|collab)=(\w+)\s*$/.exec(part)
    if (!m) continue
    const kind = m[1] as EditorKind
    if (m[2] === 'write') {
      const v = Number(m[3])
      if (flags[kind].read.includes(v)) flags[kind].write = v
    } else flags[kind].collab = m[3] === '1' || m[3] === 'true'
  }
  return flags
}

export const isEditorKind = (kind: string): kind is EditorKind =>
  (editorKinds as string[]).includes(kind)
