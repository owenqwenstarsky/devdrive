import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as contracts from '../packages/contracts/src/version'
import {
  USAGE,
  VERSION_FILE,
  bumpVersion,
  collect,
  main,
  parseChange,
  plan,
  readFloor,
  stamp,
  summary,
} from './release.mjs'

const root = join(import.meta.dirname, '..')
const minorFile = () => "export const MIN_DESKTOP = '0.3.0'\nexport const MIN_SERVER = '0.4.0'\n"
const minor = (raises = 'min-desktop') => `---\nbump: minor\nraises: ${raises}\n---\nA note.\n`

describe('parseChange', () => {
  it('reads a bump, the minimums it raises and the note', () => {
    expect(parseChange('.changes/a.md', minor())).toEqual({
      path: '.changes/a.md',
      bump: 'minor',
      raises: ['min-desktop'],
      note: 'A note.',
    })
    expect(
      parseChange(
        'x',
        '---\r\nbump: minor # why\r\n\r\nraises: [min-desktop, min-server]\r\n---\r\nBoth.',
      ),
    ).toMatchObject({ bump: 'minor', raises: ['min-desktop', 'min-server'], note: 'Both.' })
    expect(parseChange('x', '---\nbump: major\n---\nBig.')).toMatchObject({ bump: 'major', raises: [] })
    expect(parseChange('x', '---\nbump: major\nraises: min-server\n---\n\nBig.\n')).toMatchObject({
      raises: ['min-server'],
      note: 'Big.',
    })
  })
  it('names the file and the reason for anything else', () => {
    const cases = [
      ['bump: minor\nraises: min-desktop\nA note.', 'front matter'],
      ['---\nbump: minor\nraises: min-desktop\n---\n', 'add a line'],
      ['---\nbump: minor\nraises: min-desktop\n---', 'add a line'],
      ['---\nbump: patch\n---\nx', 'a patch needs no change file'],
      ['---\nbump: huge\n---\nx', 'bump must be minor or major'],
      ['---\nraises: min-desktop\n---\nx', 'bump must be minor or major'],
      ['---\nbump: minor\n---\nx', 'must say which minimum'],
      ['---\nbump: minor\nraises: []\n---\nx', 'must say which minimum'],
      ['---\nbump: minor\nraises: min-web\n---\nx', 'not “min-web”'],
      ['---\nbump: minor\nraises: [min-server, min-server]\n---\nx', 'twice'],
      ['---\nbump: minor\nbump: major\n---\nx', '“bump” is given twice'],
      ['---\nbump: minor\nnote: x\n---\nx', 'unknown key “note”'],
      ['---\nbump minor\n---\nx', 'can’t read the line'],
    ]
    for (const [text, why] of cases) {
      expect(() => parseChange('.changes/bad.md', text)).toThrow('.changes/bad.md: ')
      expect(() => parseChange('.changes/bad.md', text)).toThrow(why)
    }
  })
})

it('bumps one level and restarts the lower numbers', () => {
  expect(bumpVersion('0.4.18', 'patch')).toBe('0.4.19')
  expect(bumpVersion('0.4.18', 'minor')).toBe('0.5.0')
  expect(bumpVersion('0.4.18', 'major')).toBe('1.0.0')
})

describe('version.ts', () => {
  it('reads the floors and stamps release minimums into the real file', async () => {
    const text = await readFile(join(root, VERSION_FILE), 'utf8')
    expect(readFloor(text)).toEqual({
      minDesktop: contracts.MIN_DESKTOP,
      minServer: contracts.MIN_SERVER,
    })
    const stamped = stamp(text, { minDesktop: '0.5.0', minServer: '0.6.0' })
    expect(readFloor(stamped)).toEqual({ minDesktop: '0.5.0', minServer: '0.6.0' })
    expect(stamped.split('\n').length).toBe(text.split('\n').length)
    expect(stamp(stamped, readFloor(text))).toBe(text)
  })
  it('refuses versions that are not plain release versions', () => {
    const text = "export const MIN_DESKTOP = '0.3.0'\nexport const MIN_SERVER = '0.4.0'\n"
    for (const bad of ['v0.5.0', 'dev', ' 0.5.0', undefined])
      expect(() => stamp(text, { minDesktop: bad, minServer: '0.4.0' })).toThrow('Not a release version')
    expect(() => readFloor(text.replace("'0.4.0'", "'dev'"))).toThrow('not a release version: dev')
  })
  it('refuses a file without exactly one line for each minimum', () => {
    const one = "export const MIN_DESKTOP = '0.3.0'\n"
    expect(() => readFloor(one)).toThrow('has no line export const MIN_SERVER')
    expect(() => stamp(one + one + "export const MIN_SERVER = '0.4.0'", readFloor(minorFile()))).toThrow(
      'more than once',
    )
  })
})

/** A release with the given change files (path → blob id). */
const release = (version, files = {}, commit = 'c' + version) => ({
  version,
  commit,
  files: new Map(Object.entries(files)),
})
/** The commit to release: change files as { path: [blob, parsed] }. */
function head(files = {}, over = {}) {
  return {
    commit: 'head',
    files: new Map(Object.entries(files).map(([p, [blob]]) => [p, blob])),
    changes: Object.entries(files).map(([p, [, text]]) => parseChange(p, text)),
    floor: { minDesktop: '0.3.0', minServer: '0.4.0' },
    descends: true,
    released: [],
    ...over,
  }
}
const old = [release('0.2.15'), release('0.3.17'), release('0.4.18')]

describe('plan', () => {
  it('is a patch with the floors when nothing is pending', () => {
    expect(plan({ releases: [...old].reverse(), head: head() })).toEqual({
      version: '0.4.19',
      latest: '0.4.18',
      bump: 'patch',
      pending: [],
      minDesktop: '0.3.0',
      minServer: '0.4.0',
      problems: [],
    })
  })
  it('makes a minor release the new minimum it raises', () => {
    const p = plan({ releases: old, head: head({ '.changes/a.md': ['b1', minor()] }) })
    expect(p).toMatchObject({ version: '0.5.0', bump: 'minor', minDesktop: '0.5.0', minServer: '0.4.0' })
    expect(p.pending.map((c) => c.path)).toEqual(['.changes/a.md'])
  })
  it('keeps the version of a minimum that already shipped', () => {
    const releases = [
      ...old,
      release('0.5.0', { '.changes/a.md': 'b1' }),
      release('0.5.1', { '.changes/a.md': 'b1' }),
    ]
    expect(plan({ releases, head: head({ '.changes/a.md': ['b1', minor()] }) })).toMatchObject({
      version: '0.5.2',
      bump: 'patch',
      pending: [],
      minDesktop: '0.5.0',
    })
    const both = head({
      '.changes/a.md': ['b1', minor()],
      '.changes/b.md': ['b2', minor('[min-desktop, min-server]')],
    })
    expect(plan({ releases, head: both })).toMatchObject({
      version: '0.6.0',
      minDesktop: '0.6.0',
      minServer: '0.6.0',
    })
  })
  it('takes the highest pending level and never goes below a floor', () => {
    const p = plan({
      releases: old,
      head: head(
        {
          '.changes/a.md': ['b1', minor('min-server')],
          '.changes/b.md': ['b2', '---\nbump: major\n---\nBig.'],
        },
        { floor: { minDesktop: '0.3.0', minServer: '2.0.0' } },
      ),
    })
    expect(p).toMatchObject({ version: '1.0.0', bump: 'major', minDesktop: '0.3.0', minServer: '2.0.0' })
  })
  it('lists what makes a commit unfit to release', () => {
    const releases = [...old, release('0.5.0', { '.changes/a.md': 'b1', '.changes/b.md': 'b2' })]
    const p = plan({
      releases,
      head: head({ '.changes/a.md': ['b9', minor()] }, { descends: false, released: ['0.4.18'] }),
    })
    expect(p.problems).toEqual([
      expect.stringContaining('already released as 0.4.18'),
      expect.stringContaining('doesn’t include the latest release, 0.5.0'),
      expect.stringContaining('.changes/a.md shipped in 0.5.0 and was edited'),
      expect.stringContaining('.changes/b.md shipped in 0.5.0 and was deleted or renamed'),
    ])
  })
  it('needs at least one release tag', () => {
    expect(() => plan({ releases: [], head: head() })).toThrow('git fetch --tags')
  })
})

/** Answers the git commands collect() runs, from an in-memory repository. */
function fakeGit(repo) {
  const calls = []
  const ok = (stdout) => ({ code: 0, stdout, stderr: '' })
  const tree = (rev) =>
    Object.entries(repo.trees[rev] ?? {})
      .map(([path, [blob]]) => `100644 blob ${blob}\t${path}`)
      .join('\n')
  const git = async (args) => {
    calls.push(args.join(' '))
    const [cmd, ...rest] = args
    if (cmd === 'rev-parse') {
      const commit = repo.refs[rest[2].replace('^{commit}', '')]
      return commit ? ok(commit + '\n') : { code: 1, stdout: '', stderr: '' }
    }
    if (cmd === 'for-each-ref') return ok(repo.tags.join('\n') + '\n')
    if (cmd === 'ls-tree') return ok(tree(repo.refs[rest[2]] ?? rest[2]) + '\n')
    if (cmd === 'cat-file') {
      for (const files of Object.values(repo.trees))
        for (const [blob, text] of Object.values(files)) if (blob === rest[1]) return ok(text)
    }
    if (cmd === 'show')
      return repo.versionTs ? ok(repo.versionTs) : { code: 128, stdout: '', stderr: 'no file\n' }
    if (cmd === 'merge-base') return { code: repo.mergeBase ?? 0, stdout: '', stderr: 'bad object\n' }
    throw Error('unexpected git ' + args.join(' '))
  }
  return { git, calls }
}
const repo = (over = {}) => ({
  refs: { HEAD: 'h1', h1: 'h1', 'v0.4.18': 'c18', 'v0.5.0': 'c50' },
  tags: [
    'v0.4.18 c18 ',
    'v0.5.0 t50 c50', // annotated: the commit is the peeled object
    'nightly c1 ',
    'v01.0.0 c2 ',
    '',
  ],
  trees: {
    c50: { '.changes/a.md': ['b1', minor()], '.changes/README.md': ['r', 'docs'] },
    h1: {
      '.changes/a.md': ['b1', minor()],
      '.changes/b.md': ['b2', minor('min-server')],
      '.changes/notes.txt': ['n', 'x'],
      '.changes/sub/c.md': ['s', 'x'],
    },
  },
  versionTs: minorFile(),
  ...over,
})

describe('collect', () => {
  it('reads tags, change files, floors and ancestry from git', async () => {
    const { git } = fakeGit(repo())
    const { releases, head } = await collect(git)
    expect(releases.map((r) => [r.version, r.commit, [...r.files.keys()]])).toEqual([
      ['0.4.18', 'c18', []],
      ['0.5.0', 'c50', ['.changes/a.md']],
    ])
    expect(head).toMatchObject({
      commit: 'h1',
      floor: { minDesktop: '0.3.0', minServer: '0.4.0' },
      descends: true,
      released: [],
    })
    expect(head.changes.map((c) => c.path)).toEqual(['.changes/a.md', '.changes/b.md'])
    expect(plan({ releases, head })).toMatchObject({
      version: '0.6.0',
      minDesktop: '0.5.0',
      minServer: '0.6.0',
    })
  })
  it('notices a commit behind the latest release or already released', async () => {
    expect((await collect(fakeGit(repo({ mergeBase: 1 })).git)).head.descends).toBe(false)
    const tagged = repo({ refs: { ...repo().refs, HEAD: 'c50' } })
    expect((await collect(fakeGit(tagged).git)).head.released).toEqual(['0.5.0'])
  })
  it('skips the ancestry check without tags, and reports git failures', async () => {
    const { git, calls } = fakeGit(repo({ tags: [] }))
    expect((await collect(git)).releases).toEqual([])
    expect(calls.some((c) => c.startsWith('merge-base'))).toBe(false)
    await expect(collect(fakeGit(repo()).git, 'nope')).rejects.toThrow('Not a commit: nope')
    await expect(collect(fakeGit(repo({ versionTs: null })).git)).rejects.toThrow('failed: no file')
    await expect(collect(fakeGit(repo({ mergeBase: 128 })).git)).rejects.toThrow(
      'merge-base failed: bad object',
    )
  })
})

describe('main', () => {
  const io = (over = {}) => {
    const log = [],
      appended = {},
      written = {}
    return {
      log: (line) => log.push(line),
      lines: log,
      appended,
      written,
      env: {},
      git: fakeGit(repo()).git,
      read: async () => minorFile(),
      write: async (path, text) => void (written[path] = text),
      append: async (path, text) => void (appended[path] = (appended[path] ?? '') + text),
      ...over,
    }
  }
  it('previews a plan, problems included, without writing anything', async () => {
    const x = io({ env: { GITHUB_OUTPUT: 'out' }, git: fakeGit(repo({ mergeBase: 1 })).git })
    expect(await main(['plan'], x)).toMatchObject({ version: '0.6.0' })
    expect(x.lines[0]).toContain('Next release:   0.6.0')
    expect(x.lines[0]).toContain('.changes/b.md (minor, raises min-server)')
    expect(x.lines[0]).toContain('Problem: ')
    expect(x.appended).toEqual({})
  })
  it('writes the workflow outputs for a release', async () => {
    const x = io({ env: { GITHUB_OUTPUT: 'out', GITHUB_STEP_SUMMARY: 'sum' } })
    await main(['plan', '--release', 'h1'], x)
    expect(x.appended.out).toBe('version=0.6.0\nmin_desktop=0.5.0\nmin_server=0.6.0\n')
    expect(x.appended.sum).toContain('Next release:   0.6.0')
    const quiet = io()
    await main(['plan', '--release', 'h1'], quiet)
    expect(quiet.appended).toEqual({})
  })
  it('refuses to release a commit with problems', async () => {
    const x = io({ env: { GITHUB_OUTPUT: 'out' }, git: fakeGit(repo({ mergeBase: 1 })).git })
    await expect(main(['plan', '--release', 'h1'], x)).rejects.toThrow('Not releasing:')
    expect(x.appended).toEqual({})
  })
  it('stamps version.ts', async () => {
    const x = io()
    await main(['stamp', '0.5.0', '0.6.0'], x)
    expect(readFloor(x.written[VERSION_FILE])).toEqual({ minDesktop: '0.5.0', minServer: '0.6.0' })
  })
  it('shows the usage for anything else', async () => {
    for (const argv of [
      [],
      ['plan', '--release'],
      ['plan', 'a', 'b'],
      ['plan', '--x'],
      ['stamp', '0.5.0'],
      ['go'],
    ])
      await expect(main(argv, io())).rejects.toThrow(USAGE)
  })
})

it('summarises a plan with nothing pending', () => {
  const text = summary(plan({ releases: old, head: head() }))
  expect(text).toContain('none, so this is a patch')
  expect(text).not.toContain('Problem')
})

it('every change file in the repository is valid', async () => {
  const dir = join(root, '.changes')
  for (const name of await readdir(dir)) {
    if (name === 'README.md') continue
    expect(name).toMatch(/^[^/]+\.md$/)
    parseChange('.changes/' + name, await readFile(join(dir, name), 'utf8'))
  }
})
