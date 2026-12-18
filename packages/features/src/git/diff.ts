// Reads `git diff` output into files, hunks and numbered lines, and pairs lines for the split view.

export type Line = {
  type: 'add' | 'del' | 'ctx' | 'note'
  text: string
  /** Line numbers in the old and new file. */
  old?: number
  new?: number
}
export type Hunk = { header: string; section: string; lines: Line[] }
export type FileDiff = {
  /** Path before and after. One side is empty for added and deleted files. */
  from: string
  to: string
  status: 'added' | 'deleted' | 'renamed' | 'modified'
  binary: boolean
  /** Only the file mode changed, or a rename without edits. */
  hunks: Hunk[]
  additions: number
  deletions: number
}
/** The path a file diff is best known by: the new path, or the old one for deletions. */
export const pathOf = (f: Pick<FileDiff, 'from' | 'to'>) => f.to || f.from

const unquote = (s: string) => (s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s)
/** A side of `--- a/x` or `+++ b/x`; /dev/null is no file. */
function side(s: string) {
  const p = unquote(s.replace(/\t.*$/, ''))
  return p === '/dev/null' ? '' : p.replace(/^[ab]\//, '')
}
/** Both paths from `diff --git a/x b/x`. Paths with spaces are split where both halves agree. */
function header(line: string): [string, string] {
  const rest = line.slice('diff --git '.length)
  // Git quotes paths with unusual characters.
  const quoted = /^"a\/(.*)" "b\/(.*)"$/.exec(rest)
  if (quoted) return [quoted[1], quoted[2]]
  const cuts: number[] = []
  for (let i = rest.indexOf(' b/'); i >= 0; i = rest.indexOf(' b/', i + 1)) cuts.push(i)
  const pick = cuts.find((i) => rest.slice(0, i).replace(/^a\//, '') === rest.slice(i + 3)) ?? cuts[0]
  if (pick === undefined) return [rest, rest]
  return [side(rest.slice(0, pick)), side(rest.slice(pick + 1))]
}
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/

export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = []
  let file: FileDiff | undefined,
    hunk: Hunk | undefined,
    oldLine = 0,
    newLine = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const [from, to] = header(line)
      file = { from, to, status: 'modified', binary: false, hunks: [], additions: 0, deletions: 0 }
      hunk = undefined
      files.push(file)
      continue
    }
    if (!file) continue
    const m = HUNK.exec(line)
    if (m) {
      oldLine = Number(m[1])
      newLine = Number(m[2])
      hunk = { header: line, section: m[3], lines: [] }
      file.hunks.push(hunk)
      continue
    }
    if (!hunk) {
      // File header lines between "diff --git" and the first hunk.
      if (line.startsWith('new file mode')) file.status = 'added'
      else if (line.startsWith('deleted file mode')) file.status = 'deleted'
      else if (line.startsWith('rename from ')) {
        file.from = unquote(line.slice(12))
        file.status = 'renamed'
      } else if (line.startsWith('rename to ')) {
        file.to = unquote(line.slice(10))
        file.status = 'renamed'
      } else if (line.startsWith('--- ')) file.from = side(line.slice(4))
      else if (line.startsWith('+++ ')) file.to = side(line.slice(4))
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true
      continue
    }
    if (line.startsWith('+')) {
      hunk.lines.push({ type: 'add', text: line.slice(1), new: newLine++ })
      file.additions++
    } else if (line.startsWith('-')) {
      hunk.lines.push({ type: 'del', text: line.slice(1), old: oldLine++ })
      file.deletions++
    } else if (line.startsWith('\\')) hunk.lines.push({ type: 'note', text: line.slice(1).trim() })
    else if (line.startsWith(' ') || line === '')
      // An empty line is a context line whose trailing space was trimmed, unless the hunk is over.
      hunk.lines.push({ type: 'ctx', text: line.slice(1), old: oldLine++, new: newLine++ })
  }
  for (const f of files) {
    if (f.status === 'added') f.from = ''
    if (f.status === 'deleted') f.to = ''
    // A trailing empty "context" line is the end of the output, not part of the file.
    const last = f.hunks.at(-1)
    while (last && last.lines.at(-1)?.type === 'ctx' && last.lines.at(-1)?.text === '' && overrun(last))
      last.lines.pop()
  }
  return files
}
/** Whether a hunk has more lines than its header promised, which only output trimming causes. */
function overrun(h: Hunk) {
  const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(h.header)
  const oldCount = m?.[1] === undefined ? 1 : Number(m[1]),
    newCount = m?.[2] === undefined ? 1 : Number(m[2])
  const olds = h.lines.filter((l) => l.type === 'ctx' || l.type === 'del').length
  const news = h.lines.filter((l) => l.type === 'ctx' || l.type === 'add').length
  return olds > oldCount || news > newCount
}

export type Row = { left?: Line; right?: Line }
/** Pairs a hunk's lines side by side: removed lines next to the lines that replaced them. */
export function pairs(lines: Line[]): Row[] {
  const rows: Row[] = []
  let dels: Line[] = [],
    adds: Line[] = []
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++)
      rows.push({ left: dels[i], right: adds[i] })
    dels = []
    adds = []
  }
  for (const l of lines) {
    if (l.type === 'del') {
      if (adds.length) flush()
      dels.push(l)
    } else if (l.type === 'add') adds.push(l)
    else {
      flush()
      rows.push({ left: l, right: l })
    }
  }
  flush()
  return rows
}

export function totals(files: FileDiff[]) {
  return files.reduce(
    (t, f) => ({ additions: t.additions + f.additions, deletions: t.deletions + f.deletions }),
    { additions: 0, deletions: 0 },
  )
}
