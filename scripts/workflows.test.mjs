// Checks the GitHub workflow files against what their steps rely on, without running Actions.
// A small indentation reader stands in for a YAML parser, so it expects this repository's layout:
// two-space indents and steps written as `- uses:` / `- run:` list items.
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { VERSION_FILE, main } from './release.mjs'

const root = join(import.meta.dirname, '..')
const indent = (line) => line.length - line.trimStart().length
const meaningful = (line) => line.trim() !== '' && !line.trim().startsWith('#')

/** Every `steps:` list in a file, as arrays of step texts. Also the job each list belongs to. */
function stepLists(text) {
  const lines = text.split('\n')
  const lists = []
  let job = null
  lines.forEach((line, i) => {
    const jobKey = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)
    if (jobKey && lines.slice(0, i).some((l) => /^jobs:\s*$/.test(l))) job = jobKey[1]
    if (!/^\s*steps:\s*$/.test(line)) return
    const base = indent(line)
    const steps = []
    for (const next of lines.slice(i + 1)) {
      if (meaningful(next) && indent(next) <= base) break
      if (/^\s*- /.test(next) && indent(next) === base + 2) steps.push(next.trim().slice(2))
      else if (steps.length) steps[steps.length - 1] += '\n' + next.trim()
    }
    lists.push({ job, steps })
  })
  return lists
}

/** The `env:` values declared directly on a job. */
function jobEnv(text, job) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l === `  ${job}:`)
  const env = {}
  let inEnv = false
  for (const line of lines.slice(start + 1)) {
    if (meaningful(line) && indent(line) <= 2) break
    if (/^ {4}env:\s*$/.test(line)) inEnv = true
    else if (meaningful(line) && indent(line) <= 4) inEnv = false
    else if (inEnv) {
      const m = /^ {6}([A-Z_]+):\s*(.*)$/.exec(line)
      if (m) env[m[1]] = m[2]
    }
  }
  return env
}

async function workflowFiles() {
  const out = []
  const walk = async (dir) => {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const path = dir + '/' + entry.name
      if (entry.isDirectory()) await walk(path)
      else if (/\.ya?ml$/.test(entry.name)) out.push([path, await readFile(join(root, path), 'utf8')])
    }
  }
  await walk('.github')
  return out
}

describe('stepLists', () => {
  it('reads jobs, steps and their continuation lines', () => {
    const text = [
      'jobs:',
      '  a:',
      '    steps:',
      '      # comment',
      '      - uses: x@1',
      '        with:',
      '          k: v',
      '      - run: echo',
      '  b:',
      '    steps:',
      '      - run: y',
    ].join('\n')
    expect(stepLists(text)).toEqual([
      { job: 'a', steps: ['uses: x@1\nwith:\nk: v', 'run: echo'] },
      { job: 'b', steps: ['run: y'] },
    ])
    expect(jobEnv('jobs:\n  a:\n    env:\n      A: 1\n    steps:\n      - run: x\n', 'a')).toEqual({
      A: '1',
    })
  })
})

describe('workflows', () => {
  it('only let setup-node cache pnpm where pnpm is installed first', async () => {
    // setup-node v5 turns on caching for the packageManager named in package.json (pnpm) unless
    // told not to, and fails when pnpm isn't installed. That broke the image jobs of release #19.
    for (const [path, text] of await workflowFiles())
      for (const { job, steps } of stepLists(text))
        steps.forEach((step, i) => {
          if (!/uses: actions\/setup-node@/.test(step)) return
          const pnpmFirst = steps.slice(0, i).some((s) => /uses: pnpm\/action-setup@/.test(s))
          expect(
            pnpmFirst || /package-manager-cache: false/.test(step),
            `${path} ${job ?? ''}: setup-node needs package-manager-cache: false without pnpm`,
          ).toBe(true)
        })
  })

  it('set up Node before any step runs node', async () => {
    for (const [path, text] of await workflowFiles())
      for (const { job, steps } of stepLists(text))
        steps.forEach((step, i) => {
          if (!/^run: node /m.test(step)) return
          const ready = steps
            .slice(0, i)
            .some((s) => /uses: actions\/setup-node@|uses: \.\/\.github\/actions\/setup/.test(s))
          expect(ready, `${path} ${job}: "${step.split('\n')[0]}" runs before Node is set up`).toBe(true)
        })
  })

  it('wire the release script’s outputs into the jobs that stamp them', async () => {
    const text = await readFile(join(root, '.github/workflows/release.yml'), 'utf8')
    const repo = {
      'rev-parse': 'h1\n',
      'for-each-ref': 'v0.4.18 c18 \n',
      'ls-tree': '\n',
      show: await readFile(join(root, VERSION_FILE), 'utf8'),
    }
    const git = async ([cmd]) =>
      cmd === 'merge-base'
        ? { code: 0, stdout: '', stderr: '' }
        : { code: 0, stdout: repo[cmd], stderr: '' }
    const appended = {}
    const written = {}
    const io = {
      log: () => {},
      git,
      read: async (path) => readFile(join(root, path), 'utf8'),
      write: async (path, value) => void (written[path] = value),
      append: async (path, value) => void (appended[path] = (appended[path] ?? '') + value),
    }
    // Shell words of a step's `run:` line, with "$VAR" taken from the job's env.
    const argv = (step, env) =>
      /run: node scripts\/release\.mjs (.*)/
        .exec(step)[1]
        .split(' ')
        .map((word) => word.replace(/^"\$([A-Z_]+)"$/, (_, name) => env[name]))

    // The version job's plan writes every output that the job declares.
    const version = stepLists(text).find((l) => l.job === 'version')
    const plan = version.steps.find((s) => s.includes('scripts/release.mjs plan'))
    await main(argv(plan, { GITHUB_SHA: 'h1' }), { ...io, env: { GITHUB_OUTPUT: 'out' } })
    const outputs = Object.fromEntries(
      appended.out
        .trim()
        .split('\n')
        .map((l) => l.split('=')),
    )
    const declared = [...text.matchAll(/^ {6}(\w+): \$\{\{ steps\.version\.outputs\.(\w+) \}\}$/gm)]
    expect(declared.map((m) => m[1]).sort()).toEqual(Object.keys(outputs).sort())
    for (const [, name, from] of declared) expect(from).toBe(name)
    for (const [, name] of text.matchAll(/needs\.version\.outputs\.(\w+)/g))
      expect(outputs).toHaveProperty(name)

    // Every stamp step gets two release versions from its job's env, and the stamp succeeds.
    const stamps = stepLists(text).flatMap(({ job, steps }) =>
      steps.filter((s) => s.includes('scripts/release.mjs stamp')).map((s) => [job, s]),
    )
    expect(stamps.map(([job]) => job).sort()).toEqual(['desktop', 'desktop-windows', 'images'])
    for (const [job, step] of stamps) {
      const env = Object.fromEntries(
        Object.entries(jobEnv(text, job)).map(([k, v]) => [
          k,
          v.replace(/^\$\{\{ needs\.version\.outputs\.(\w+) \}\}$/, (_, name) => outputs[name]),
        ]),
      )
      await main(argv(step, env), { ...io, env: {} })
      expect(written[VERSION_FILE]).toContain(`export const MIN_DESKTOP = '${outputs.min_desktop}'`)
      expect(written[VERSION_FILE]).toContain(`export const MIN_SERVER = '${outputs.min_server}'`)
    }
  })

  it('publish every file the desktop updaters look for', async () => {
    const text = await readFile(join(root, '.github/workflows/release.yml'), 'utf8')
    const needs = /^ {2}publish:\n(?: {4}.*\n)*? {4}needs: \[(.*)\]$/m.exec(text)[1].split(', ')
    expect(needs).toEqual(
      expect.arrayContaining(['ci', 'desktop', 'desktop-windows', 'images-manifest']),
    )
    const create = stepLists(text)
      .find((l) => l.job === 'publish')
      .steps.find((s) => s.includes('gh release create'))
    for (const file of [
      '"DevDrive-$VERSION-arm64.dmg"',
      '"DevDrive-$VERSION-arm64.zip"',
      '"DevDrive-Setup-$VERSION-x64.exe"',
      'latest-mac.json',
      'latest-win.json',
    ])
      expect(create).toContain(file)
  })
})
