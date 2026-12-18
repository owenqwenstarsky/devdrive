// Reading `git diff` output: files, statuses, renames, binaries, line numbers and split pairing.
import { expect, test } from 'vitest'
import { pairs, parseDiff, pathOf, totals } from './diff'

const DIFF = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1..2 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,3 +1,4 @@ function main() {',
  ' keep',
  '-old',
  '+new',
  '+more',
  ' end',
  '\\ No newline at end of file',
  'diff --git a/added file.txt b/added file.txt',
  'new file mode 100644',
  'index 0000000..3',
  '--- /dev/null',
  '+++ b/added file.txt',
  '@@ -0,0 +1 @@',
  '+hello',
  'diff --git a/gone.md b/gone.md',
  'deleted file mode 100644',
  '--- a/gone.md',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-bye',
  'diff --git a/old.ts b/new.ts',
  'similarity index 100%',
  'rename from old.ts',
  'rename to new.ts',
  'diff --git a/logo.png b/logo.png',
  'index 1..2 100644',
  'Binary files a/logo.png and b/logo.png differ',
].join('\n')

test('splits a diff into files with statuses, paths and counts', () => {
  const files = parseDiff(DIFF)
  expect(files.map((f) => [f.status, f.from, f.to, f.additions, f.deletions, f.binary])).toEqual([
    ['modified', 'src/app.ts', 'src/app.ts', 2, 1, false],
    ['added', '', 'added file.txt', 1, 0, false],
    ['deleted', 'gone.md', '', 0, 1, false],
    ['renamed', 'old.ts', 'new.ts', 0, 0, false],
    ['modified', 'logo.png', 'logo.png', 0, 0, true],
  ])
  expect(files.map(pathOf)).toEqual(['src/app.ts', 'added file.txt', 'gone.md', 'new.ts', 'logo.png'])
  expect(totals(files)).toEqual({ additions: 3, deletions: 2 })
})

test('numbers lines in the old and new file and keeps the hunk section', () => {
  const [f] = parseDiff(DIFF)
  expect(f.hunks[0].section).toBe('function main() {')
  expect(f.hunks[0].lines).toEqual([
    { type: 'ctx', text: 'keep', old: 1, new: 1 },
    { type: 'del', text: 'old', old: 2 },
    { type: 'add', text: 'new', new: 2 },
    { type: 'add', text: 'more', new: 3 },
    { type: 'ctx', text: 'end', old: 3, new: 4 },
    { type: 'note', text: 'No newline at end of file' },
  ])
})

test('pairs removed lines with the lines that replaced them', () => {
  const [f] = parseDiff(DIFF)
  const rows = pairs(f.hunks[0].lines)
  expect(rows.map((r) => [r.left?.text, r.right?.text])).toEqual([
    ['keep', 'keep'],
    ['old', 'new'],
    [undefined, 'more'],
    ['end', 'end'],
    ['No newline at end of file', 'No newline at end of file'],
  ])
  // Additions before removals start a new block.
  expect(
    pairs([
      { type: 'add', text: 'a', new: 1 },
      { type: 'del', text: 'b', old: 1 },
    ]).map((r) => [r.left?.text, r.right?.text]),
  ).toEqual([
    [undefined, 'a'],
    ['b', undefined],
  ])
})

test('empty context lines count, but a trimmed trailing line does not', () => {
  const [f] = parseDiff(['diff --git a/x b/x', '@@ -1,2 +1,2 @@', '-a', '+b', '', ''].join('\n'))
  expect(f.hunks[0].lines.map((l) => l.type)).toEqual(['del', 'add', 'ctx'])
  const [g] = parseDiff(['diff --git a/x b/x', '@@ -1 +1 @@', '-a', '+b', ''].join('\n'))
  expect(g.hunks[0].lines.map((l) => l.type)).toEqual(['del', 'add'])
})

test('paths with spaces and quotes, and text before the first file, are handled', () => {
  const [f] = parseDiff(
    ['junk', 'diff --git "a/my file" "b/my file"', 'old mode 1', 'new mode 2'].join('\n'),
  )
  expect(f).toMatchObject({ from: 'my file', to: 'my file', hunks: [] })
  const [g] = parseDiff('diff --git odd')
  expect(g).toMatchObject({ from: 'odd', to: 'odd' })
  expect(parseDiff('')).toEqual([])
})
