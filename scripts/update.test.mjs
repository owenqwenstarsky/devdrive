import { mkdtemp, readFile, readlink, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as contracts from '../packages/contracts/src/version'
import {
  REPO,
  compareVersions,
  decide,
  main,
  migrateExit,
  parseArgs,
  parseVersion,
  readEnv,
  rollbackSteps,
  setEnv,
  system,
} from './update.mjs'

describe('versions', () => {
  it('match the app’s own parsing and ordering', () => {
    const values = ['0.1.57', 'v1.2.3', '1.2', 'dev', '01.0.0', '1.2.3-beta', ' 0.0.1 ', '', null, 1]
    for (const a of values) {
      expect(parseVersion(a)).toEqual(contracts.parseVersion(a))
      for (const b of values) expect(compareVersions(a, b)).toBe(contracts.compareVersions(a, b))
    }
    expect(REPO).toBe(contracts.RELEASE_REPO)
  })
})

describe('parseArgs', () => {
  it('reads a version and options', () => {
    expect(parseArgs(['v0.1.60', '--yes', '--skip-backup'])).toMatchObject({
      version: '0.1.60',
      yes: true,
      skipBackup: true,
      check: false,
    })
    expect(parseArgs([])).toMatchObject({ version: undefined })
  })
  it('rejects anything unexpected', () => {
    expect(() => parseArgs(['latest'])).toThrow('Not a release version')
    expect(() => parseArgs(['--force'])).toThrow('Unknown option')
    expect(() => parseArgs(['0.1.1', '0.1.2'])).toThrow('Unknown option')
  })
})

describe('.env handling', () => {
  it('reads values like Compose does', () => {
    expect(
      readEnv('# c\nPORT=8080\nexport A="x y"\nB=\'z\'\nC=1 # note\nbad line\nPORT=9090\n'),
    ).toEqual({ PORT: '9090', A: 'x y', B: 'z', C: '1' })
  })
  it('replaces the pinned version and keeps everything else', () => {
    expect(setEnv('A=1\nDEVDRIVE_VERSION=0.1.1\n# keep\n', 'DEVDRIVE_VERSION', '0.1.2')).toBe(
      'A=1\nDEVDRIVE_VERSION=0.1.2\n# keep\n',
    )
    expect(setEnv('A=1\n', 'DEVDRIVE_VERSION', '0.1.2')).toBe('A=1\nDEVDRIVE_VERSION=0.1.2\n')
    expect(setEnv('A=1', 'DEVDRIVE_VERSION', '0.1.2')).toBe('A=1\nDEVDRIVE_VERSION=0.1.2\n')
    expect(setEnv('', 'DEVDRIVE_VERSION', '0.1.2')).toBe('DEVDRIVE_VERSION=0.1.2\n')
    expect(setEnv('A=1\r\nDEVDRIVE_VERSION=0.1.1\r\n', 'DEVDRIVE_VERSION', '0.1.2')).toBe(
      'A=1\r\nDEVDRIVE_VERSION=0.1.2\r\n',
    )
    expect(setEnv('DEVDRIVE_VERSION=1\nDEVDRIVE_VERSION=2\n', 'DEVDRIVE_VERSION', '3')).toBe(
      'DEVDRIVE_VERSION=3\n',
    )
    expect(setEnv('MY_DEVDRIVE_VERSION=1\n', 'DEVDRIVE_VERSION', '3')).toBe(
      'MY_DEVDRIVE_VERSION=1\nDEVDRIVE_VERSION=3\n',
    )
  })
})

describe('decide', () => {
  it('updates forward and stops when already there', () => {
    expect(decide({ current: '0.1.1', target: '0.1.2' })).toEqual({ action: 'update' })
    expect(decide({ current: '0.1.2', target: '0.1.2' }).action).toBe('none')
  })
  it('refuses to go back unless told to', () => {
    expect(decide({ current: '0.2.0', target: '0.1.9' })).toMatchObject({ action: 'refuse' })
    expect(decide({ current: '0.2.0', target: '0.1.9', allowDowngrade: true }).action).toBe('update')
  })
  it('moves source builds and unknown installs onto releases, with a note', () => {
    expect(decide({ current: 'dev', target: '0.1.2' })).toMatchObject({
      action: 'update',
      note: expect.any(String),
    })
    expect(decide({ current: 'unknown', target: '0.1.2' }).action).toBe('update')
  })
})

describe('migrateExit', () => {
  it('reads both JSON shapes Compose prints', () => {
    const row = { Service: 'migrate', State: 'exited', ExitCode: 0 }
    expect(migrateExit(JSON.stringify([row]))).toBe(0)
    expect(migrateExit(JSON.stringify({ ...row, ExitCode: 1 }) + '\n')).toBe(1)
  })
  it('is null when it hasn’t finished or can’t be read', () => {
    expect(migrateExit('')).toBeNull()
    expect(migrateExit('not json')).toBeNull()
    expect(migrateExit(JSON.stringify({ Service: 'migrate', State: 'running', ExitCode: 0 }))).toBeNull()
  })
})

it('rollback steps name the previous commit, version and backup', () => {
  const text = rollbackSteps({
    previousCommit: 'abc123',
    previousVersion: '0.1.1',
    backup: 'backups/pre-x',
  })
  expect(text).toContain('git checkout --detach abc123')
  expect(text).toContain('DEVDRIVE_VERSION=0.1.1')
  expect(text).toContain('backups/pre-x')
  expect(rollbackSteps({ previousCommit: 'a', previousVersion: null, backup: null })).toContain(
    '--skip-backup',
  )
})

/** A scripted server: records commands and answers like git, Docker and GitHub would. */
function fake(over = {}) {
  const calls = []
  const lines = []
  const files = { '.env': 'POSTGRES_PASSWORD=x\nDEVDRIVE_VERSION=0.1.1\n', ...over.files }
  let running = over.running ?? '0.1.1'
  let clock = 0
  const io = {
    calls,
    lines,
    files,
    async run(cmd, args, env = {}) {
      const line = [cmd, ...args].join(' ')
      calls.push(Object.keys(env).length ? line + ' ' + JSON.stringify(env) : line)
      const failure = over.fail?.test(line) && Error(line + ' exited with 1')
      if (failure && over.failWith && !env.DOCKER_CONFIG) failure.stderr = over.failWith
      if (failure && (!env.DOCKER_CONFIG || over.failAgain)) throw failure
      if (line === 'docker compose up -d')
        running = over.startsAs ?? readEnv(files['.env']).DEVDRIVE_VERSION
    },
    async capture(cmd, args) {
      const line = [cmd, ...args].join(' ')
      calls.push(line)
      if (over.fail?.test(line)) throw Error(line + ' exited with 1')
      if (line.startsWith('git status')) return over.dirty ? ' M compose.yaml\n' : ''
      if (line === 'git rev-parse HEAD') return 'abc123\n'
      if (line.includes('ps -a --format json migrate'))
        return JSON.stringify({ Service: 'migrate', State: 'exited', ExitCode: over.migrateExit ?? 0 })
      return ''
    },
    async fetch(url) {
      if (url.includes('api.github.com')) return Response.json({ tag_name: over.latest ?? 'v0.1.5' })
      if (url === 'http://127.0.0.1:' + (over.port ?? '3000') + '/api/v1/version')
        return running ? Response.json({ version: running }) : new Response('', { status: 404 })
      throw Error('unexpected ' + url)
    },
    read: async (f) => {
      if (!(f in files)) throw Error('ENOENT')
      return files[f]
    },
    write: async (f, t) => void (files[f] = t),
    mkdir: async (d) => void calls.push('mkdir ' + d),
    dockerConfigWithoutLogins: async () => '/tmp/docker-x',
    remove: async (p) => void calls.push('remove ' + p),
    log: (l = '') => lines.push(l),
    confirm: async () => over.confirm ?? true,
    sleep: async (ms) => void (clock += ms),
    now: () => new Date(Date.UTC(2026, 11, 17) + clock),
  }
  return io
}

describe('main', () => {
  it('pulls, backs up, checks out the tag, pins it and waits for the new version', async () => {
    const io = fake()
    await main([], io)
    expect(io.calls).toEqual([
      'git status --porcelain --untracked-files=no',
      'git fetch --tags --force origin',
      'git rev-parse --verify --quiet refs/tags/v0.1.5^{commit}',
      'docker compose pull --quiet migrate web worker git {"DEVDRIVE_VERSION":"0.1.5"}',
      'git rev-parse HEAD',
      'mkdir backups',
      'scripts/backup backups/pre-0.1.5-2026-12-17T00-00-00-000Z {"DEVDRIVE_BACKUP_KEEP_STOPPED":"1"}',
      'git checkout --detach v0.1.5',
      'docker compose up -d',
      'docker compose ps -a --format json migrate',
    ])
    expect(io.files['.env']).toBe('POSTGRES_PASSWORD=x\nDEVDRIVE_VERSION=0.1.5\n')
    expect(io.lines.join('\n')).toContain('DevDrive 0.1.5 is running.')
  })
  it('installs a named version and honours PORT', async () => {
    const io = fake({ files: { '.env': 'PORT=8080\n' }, port: '8080', running: null })
    await main(['0.1.3', '--yes', '--skip-backup'], io)
    expect(io.calls).not.toContain('mkdir backups')
    expect(io.calls).toContain('git checkout --detach v0.1.3')
    expect(io.files['.env']).toBe('PORT=8080\nDEVDRIVE_VERSION=0.1.3\n')
  })
  it('only reports with --check', async () => {
    const io = fake()
    await main(['--check'], io)
    expect(io.calls).toEqual([])
    expect(io.lines).toEqual(['Running: 0.1.1', 'Newest:  0.1.5', 'Update with: scripts/update 0.1.5'])
  })
  it('does nothing when already up to date, or when the person says no', async () => {
    const same = fake({ latest: 'v0.1.1' })
    await main([], same)
    expect(same.calls).toEqual([])
    const no = fake({ confirm: false })
    await expect(main([], no)).rejects.toThrow('Cancelled')
    expect(no.calls).toEqual(['git status --porcelain --untracked-files=no'])
  })
  it('refuses downgrades, local changes, missing tags and a missing .env', async () => {
    await expect(main(['0.1.0'], fake())).rejects.toThrow('older than the running')
    await expect(main([], fake({ dirty: true }))).rejects.toThrow('changes to tracked files')
    const tagless = fake({ fail: /rev-parse --verify/ })
    await expect(main([], tagless)).rejects.toThrow('v0.1.5 was not found')
    expect(tagless.calls.some((c) => c.startsWith('docker'))).toBe(false)
    const io = fake()
    delete io.files['.env']
    await expect(main([], io)).rejects.toThrow('No .env here')
  })
  it('restarts the current version when the backup fails', async () => {
    const io = fake({ fail: /scripts\/backup/ })
    await expect(main([], io)).rejects.toThrow('scripts/backup')
    expect(io.calls.at(-1)).toBe('docker compose start git worker web')
    expect(io.calls).not.toContain('git checkout --detach v0.1.5')
    expect(io.files['.env']).toContain('DEVDRIVE_VERSION=0.1.1')
  })
  it('stops writers and explains the rollback when the migration fails', async () => {
    const io = fake({ migrateExit: 1 })
    const error = await main([], io).catch((e) => e)
    expect(error.message).toContain('migration did not finish (exit code 1)')
    expect(error.message).toContain('git checkout --detach abc123')
    expect(error.message).toContain('DEVDRIVE_VERSION=0.1.1')
    expect(error.message).toContain('backups/pre-0.1.5-')
    expect(io.calls.at(-1)).toBe('docker compose stop -t 120 web worker git')
  })
  it('pulls without a login when Docker can’t read its credentials', async () => {
    const keychain =
      'error getting credentials - err: exit status 1, out: `keychain cannot be accessed because the current session does not allow user interaction.`\n'
    const io = fake({ fail: /compose pull/, failWith: keychain })
    await main([], io)
    const pull = 'docker compose pull --quiet migrate web worker git'
    expect(io.calls.slice(3, 6)).toEqual([
      pull + ' {"DEVDRIVE_VERSION":"0.1.5"}',
      pull + ' {"DEVDRIVE_VERSION":"0.1.5","DOCKER_CONFIG":"/tmp/docker-x"}',
      'remove /tmp/docker-x',
    ])
    expect(io.lines.join('\n')).toContain('without a login')
    expect(io.lines.join('\n')).toContain('DevDrive 0.1.5 is running.')

    const again = fake({ fail: /compose pull/, failWith: keychain, failAgain: true })
    const error = await main([], again).catch((e) => e)
    expect(error.message).toContain('security unlock-keychain')
    expect(again.calls.at(-1)).toBe('remove /tmp/docker-x')
    expect(again.calls).not.toContain('mkdir backups')
  })
  it('stops on other pull failures without retrying', async () => {
    const io = fake({ fail: /compose pull/, failWith: 'manifest unknown\n' })
    await expect(main([], io)).rejects.toThrow('compose pull')
    expect(io.calls.filter((c) => c.includes('compose pull'))).toHaveLength(1)
    expect(io.calls).not.toContain('mkdir backups')
  })
  it('stops writers when Compose fails or the new version never answers', async () => {
    const up = fake({ fail: /compose up/ })
    await expect(main([], up)).rejects.toThrow('Starting 0.1.5 failed')
    expect(up.calls.at(-1)).toBe('docker compose stop -t 120 web worker git')
    const silent = fake({ startsAs: '0.1.1' })
    await expect(main([], silent)).rejects.toThrow('did not answer on port 3000 within 3 minutes')
    expect(silent.calls.at(-1)).toBe('docker compose stop -t 120 web worker git')
  })
})

describe('system', () => {
  it('copies the Docker config without credential helpers and links the rest', async () => {
    const source = await mkdtemp(join(tmpdir(), 'devdrive-test-'))
    const saved = process.env.DOCKER_CONFIG
    let dir
    try {
      await mkdir(join(source, 'contexts'))
      await writeFile(
        join(source, 'config.json'),
        JSON.stringify({
          auths: { 'ghcr.io': {} },
          credsStore: 'desktop',
          credHelpers: { 'ghcr.io': 'osxkeychain' },
          currentContext: 'desktop-linux',
        }),
      )
      process.env.DOCKER_CONFIG = source
      dir = await system.dockerConfigWithoutLogins()
      expect(JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'))).toEqual({
        auths: { 'ghcr.io': {} },
        currentContext: 'desktop-linux',
      })
      expect(await readlink(join(dir, 'contexts'))).toBe(join(source, 'contexts'))
      await system.remove(dir)
      expect(await readdir(source)).toEqual(expect.arrayContaining(['config.json', 'contexts']))
      expect(JSON.parse(await readFile(join(source, 'config.json'), 'utf8')).credsStore).toBe('desktop')
    } finally {
      if (saved === undefined) delete process.env.DOCKER_CONFIG
      else process.env.DOCKER_CONFIG = saved
      await rm(source, { recursive: true, force: true })
      if (dir) await rm(dir, { recursive: true, force: true })
    }
  })
  it('keeps the error output of a failed command when asked', async () => {
    const error = await system
      .run('sh', ['-c', 'echo "error getting credentials" >&2; exit 3'], {}, { keepErrors: true })
      .catch((e) => e)
    expect(error.message).toContain('exited with 3')
    expect(error.stderr).toContain('error getting credentials')
  })
})
