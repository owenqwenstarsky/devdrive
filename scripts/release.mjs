// Works out the next release from git, for the Release workflow and for previews. See
// .changes/README.md and AGENTS.md.
//
// The latest release is the highest vX.Y.Z tag. Change files in .changes/ that no release tag
// contains yet are pending, and the next version is the latest one bumped by the highest pending
// level (patch when nothing is pending). A change file's version is the first release that
// contained it, and every minimum a change file raises becomes that version. MIN_DESKTOP and
// MIN_SERVER in packages/contracts/src/version.ts are floors below that; release builds have the
// results stamped in. Nothing is written back to the repository, so merge order never matters.
//
// Plain Node with no dependencies, so the workflow can run it before installing anything.
import { spawn } from 'node:child_process'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { compareVersions, parseVersion } from './update.mjs'

export const VERSION_FILE = 'packages/contracts/src/version.ts'
export const USAGE = `Usage: node scripts/release.mjs <command>

  plan [commit]             Show the release this commit would get (default HEAD). Needs the
                            release tags: git fetch --tags
  plan --release <commit>   As the Release workflow: stop on any problem, and write the result to
                            GITHUB_OUTPUT and GITHUB_STEP_SUMMARY when they are set
  stamp <minDesktop> <minServer>
                            Write the minimums into ${VERSION_FILE} (release builds only;
                            never commit the result)`

const LEVELS = ['patch', 'minor', 'major']
const RAISES = { 'min-desktop': 'minDesktop', 'min-server': 'minServer' }
const CHANGE_FILE = /^\.changes\/(?!README\.md$)[^/]+\.md$/
const clean = (v) => parseVersion(v).join('.')

/** Reads one change file. Throws with the file name and the reason when it isn't valid. */
export function parseChange(path, text) {
  const fail = (why) => {
    throw Error(path + ': ' + why + '. See .changes/README.md.')
  }
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text)
  if (!m) fail('it must start with front matter between two --- lines')
  const fields = {}
  for (const raw of m[1].split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim()
    if (!line) continue
    const kv = /^([a-z-]+):(.*)$/.exec(line)
    if (!kv) fail('can’t read the line “' + raw.trim() + '”')
    if (kv[1] !== 'bump' && kv[1] !== 'raises') fail('unknown key “' + kv[1] + '”')
    if (kv[1] in fields) fail('“' + kv[1] + '” is given twice')
    fields[kv[1]] = kv[2].trim()
  }
  const { bump } = fields
  if (bump === 'patch') fail('a patch needs no change file')
  if (bump !== 'minor' && bump !== 'major') fail('bump must be minor or major')
  const list = (fields.raises ?? '').replace(/^\[(.*)\]$/, '$1')
  const raises = list ? list.split(',').map((r) => r.trim()) : []
  for (const r of raises)
    if (!(r in RAISES)) fail('raises takes min-desktop and min-server, not “' + r + '”')
  if (new Set(raises).size !== raises.length) fail('raises names a minimum twice')
  if (bump === 'minor' && !raises.length)
    fail('a minor bump is for compatibility changes, so it must say which minimum it raises')
  const note = (m[2] ?? '').trim()
  if (!note) fail('add a line after the front matter that says what changed')
  return { path, bump, raises, note }
}

/** `version` raised by one level: patch, minor or major. */
export function bumpVersion(version, level) {
  const [major, minor, patch] = parseVersion(version)
  if (level === 'major') return `${major + 1}.0.0`
  if (level === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

const MIN_LINE = /^export const (MIN_DESKTOP|MIN_SERVER) = '([^']*)'$/gm
function minLines(text) {
  const found = {}
  for (const [, name, value] of text.matchAll(MIN_LINE)) {
    if (name in found) throw Error(VERSION_FILE + ' declares ' + name + ' more than once')
    found[name] = value
  }
  for (const name of ['MIN_DESKTOP', 'MIN_SERVER'])
    if (!(name in found)) throw Error(VERSION_FILE + ' has no line export const ' + name + " = '…'")
  return found
}
/** The MIN_DESKTOP and MIN_SERVER floors written in version.ts. */
export function readFloor(text) {
  const { MIN_DESKTOP, MIN_SERVER } = minLines(text)
  for (const v of [MIN_DESKTOP, MIN_SERVER])
    if (!parseVersion(v) || v.startsWith('v'))
      throw Error(VERSION_FILE + ': not a release version: ' + v)
  return { minDesktop: MIN_DESKTOP, minServer: MIN_SERVER }
}
/** version.ts with the release's minimums in place of the floors. */
export function stamp(text, { minDesktop, minServer }) {
  minLines(text)
  for (const v of [minDesktop, minServer])
    if (typeof v !== 'string' || !parseVersion(v) || v !== clean(v))
      throw Error('Not a release version: ' + v + ' (expected e.g. 0.4.19)')
  const values = { MIN_DESKTOP: minDesktop, MIN_SERVER: minServer }
  return text.replace(MIN_LINE, (_, name) => `export const ${name} = '${values[name]}'`)
}

/**
 * The next release. `releases` are the release tags with the change files in each one's tree
 * (path → blob id). `head` is the commit to release: its change files (parsed and as blob ids), its
 * version.ts floors, whether it descends from the latest release and which releases point at it.
 * Problems that make the commit unfit to release are listed rather than thrown, so a preview can
 * still show a result; the workflow refuses to release when there are any.
 */
export function plan({ releases, head }) {
  if (!releases.length) throw Error('No release tags were found. Fetch them with: git fetch --tags')
  const sorted = [...releases].sort((a, b) => compareVersions(a.version, b.version))
  const latest = sorted.at(-1)
  const problems = []
  if (head.released.length)
    problems.push(`Commit ${head.commit} was already released as ${head.released.join(', ')}.`)
  if (!head.descends)
    problems.push(
      `Commit ${head.commit} doesn’t include the latest release, ${latest.version} (${latest.commit}). ` +
        'Releasing it would publish older code under a newer number.',
    )
  for (const [path, blob] of latest.files) {
    const now = head.files.get(path)
    if (now === blob) continue
    problems.push(
      `${path} shipped in ${latest.version} and was ${now ? 'edited' : 'deleted or renamed'}. ` +
        'Change files that have shipped must stay as they are; restore it and add a new one instead.',
    )
  }
  const shipped = new Map()
  for (const release of sorted)
    for (const path of release.files.keys()) if (!shipped.has(path)) shipped.set(path, release.version)
  const pending = head.changes.filter((c) => !shipped.has(c.path))
  const bump = LEVELS[Math.max(0, ...pending.map((c) => LEVELS.indexOf(c.bump)))]
  const version = bumpVersion(latest.version, bump)
  const minimums = { ...head.floor }
  for (const change of head.changes) {
    const at = shipped.get(change.path) ?? version
    for (const r of change.raises)
      if (compareVersions(at, minimums[RAISES[r]]) === 1) minimums[RAISES[r]] = at
  }
  return { version, latest: latest.version, bump, pending, ...minimums, problems }
}

/** Reads what plan() needs from git. `git(args)` resolves to { code, stdout, stderr }. */
export async function collect(git, ref = 'HEAD') {
  const out = async (...args) => {
    const r = await git(args)
    if (r.code !== 0) throw Error('git ' + args.join(' ') + ' failed: ' + (r.stderr || '').trim())
    return r.stdout
  }
  const changeFiles = async (rev) => {
    const files = new Map()
    for (const line of (await out('ls-tree', '-r', '--full-tree', rev, '--', '.changes')).split('\n')) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line)
      if (m && CHANGE_FILE.test(m[2])) files.set(m[2], m[1])
    }
    return files
  }
  const found = await git(['rev-parse', '--verify', '--quiet', ref + '^{commit}'])
  if (found.code !== 0) throw Error('Not a commit: ' + ref)
  const commit = found.stdout.trim()
  const refs = await out(
    'for-each-ref',
    '--format=%(refname:strip=2) %(objectname) %(*objectname)',
    'refs/tags/v*',
  )
  const releases = []
  for (const line of refs.split('\n')) {
    const [tag, object, peeled] = line.trim().split(' ')
    if (!tag || !parseVersion(tag) || !tag.startsWith('v')) continue
    releases.push({ version: clean(tag), commit: peeled || object, files: await changeFiles(tag) })
  }
  const files = await changeFiles(commit)
  const changes = []
  for (const [path, blob] of files) changes.push(parseChange(path, await out('cat-file', 'blob', blob)))
  const floor = readFloor(await out('show', commit + ':' + VERSION_FILE))
  let descends = true
  const latest = [...releases].sort((a, b) => compareVersions(a.version, b.version)).at(-1)
  if (latest) {
    const r = await git(['merge-base', '--is-ancestor', latest.commit, commit])
    if (r.code > 1) throw Error('git merge-base failed: ' + (r.stderr || '').trim())
    descends = r.code === 0
  }
  const released = releases.filter((r) => r.commit === commit).map((r) => r.version)
  return { releases, head: { commit, files, changes, floor, descends, released } }
}

export function summary(p) {
  const pending = p.pending.length
    ? p.pending.map(
        (c) => `  ${c.path} (${c.bump}${c.raises.length ? ', raises ' + c.raises.join(' and ') : ''})`,
      )
    : ['  none, so this is a patch']
  return [
    'Latest release: ' + p.latest,
    'Pending changes:',
    ...pending,
    'Next release:   ' + p.version,
    'MIN_DESKTOP:    ' + p.minDesktop,
    'MIN_SERVER:     ' + p.minServer,
    ...p.problems.map((problem) => 'Problem: ' + problem),
  ].join('\n')
}

export async function main(argv, io) {
  const [command, ...rest] = argv
  if (command === 'plan') {
    const release = rest[0] === '--release'
    const refs = release ? rest.slice(1) : rest
    if (refs.length > 1 || (release && !refs.length) || refs.some((r) => r.startsWith('-')))
      throw Error(USAGE)
    const p = plan(await collect(io.git, refs[0]))
    io.log(summary(p))
    if (!release) return p
    if (p.problems.length) throw Error('Not releasing:\n' + p.problems.join('\n'))
    if (io.env.GITHUB_OUTPUT)
      await io.append(
        io.env.GITHUB_OUTPUT,
        `version=${p.version}\nmin_desktop=${p.minDesktop}\nmin_server=${p.minServer}\n`,
      )
    if (io.env.GITHUB_STEP_SUMMARY)
      await io.append(io.env.GITHUB_STEP_SUMMARY, '```\n' + summary(p) + '\n```\n')
    return p
  }
  if (command === 'stamp' && rest.length === 2) {
    const [minDesktop, minServer] = rest
    await io.write(VERSION_FILE, stamp(await io.read(VERSION_FILE), { minDesktop, minServer }))
    io.log(`Stamped MIN_DESKTOP ${minDesktop} and MIN_SERVER ${minServer} into ${VERSION_FILE}`)
    return
  }
  throw Error(USAGE)
}

export const system = {
  env: process.env,
  log: (line) => console.log(line),
  read: (path) => readFile(path, 'utf8'),
  write: (path, text) => writeFile(path, text),
  append: (path, text) => appendFile(path, text),
  git: (args) =>
    new Promise((resolve, reject) => {
      const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '',
        stderr = ''
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    }),
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), system).catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
}
