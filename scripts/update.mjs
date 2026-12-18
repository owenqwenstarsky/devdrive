// Updates a Docker Compose installation of DevDrive to a published release. Run it as
// scripts/update from the checkout on the server. See docs/self-hosting/upgrades.md.
//
// Order: find the release, check the checkout, pull the new images while the old version keeps
// running, back up (writers stay stopped), check out the release tag, pin it in .env, start it
// (the migrate service runs first), then wait until the server reports the new version. On a
// failure after the backup, writers are stopped again and rollback steps are printed.
import { spawn } from 'node:child_process'
import { readFile, writeFile, mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'

export const REPO = 'owenqwenstarsky/devdrive'
export const USAGE = `Usage: scripts/update [version] [options]

Updates this DevDrive server to a release (default: the newest one).

  --check            Show the running and newest versions, change nothing
  --yes              Don't ask for confirmation
  --skip-backup      Don't back up first (not recommended)
  --allow-downgrade  Allow an older version (needs a restore, see upgrades.md)
  --help             Show this help`

// Mirrors parseVersion/compareVersions in packages/contracts/src/version.ts (this script runs on
// the server with plain Node and no dependencies). A test keeps the two in step.
const PATTERN = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
export function parseVersion(value) {
  if (typeof value !== 'string') return null
  const m = PATTERN.exec(value.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}
export function compareVersions(a, b) {
  const x = parseVersion(a),
    y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}
const clean = (v) => parseVersion(v).join('.')

export function parseArgs(argv) {
  const options = { check: false, yes: false, skipBackup: false, allowDowngrade: false, help: false }
  let version
  for (const arg of argv) {
    if (arg === '--check') options.check = true
    else if (arg === '--yes' || arg === '-y') options.yes = true
    else if (arg === '--skip-backup') options.skipBackup = true
    else if (arg === '--allow-downgrade') options.allowDowngrade = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (!arg.startsWith('-') && version === undefined) {
      if (!parseVersion(arg)) throw Error('Not a release version: ' + arg + ' (expected e.g. 0.4.19)')
      version = clean(arg)
    } else throw Error('Unknown option: ' + arg + '\n\n' + USAGE)
  }
  return { ...options, version }
}

/** Values from a .env file. Later lines win, as in Compose. */
export function readEnv(text) {
  const env = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    let value = m[2].trim()
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1)
    else value = value.replace(/\s+#.*$/, '')
    env[m[1]] = value
  }
  return env
}
/** Sets one key in .env text, keeping every other line, comment and the file's line endings. */
export function setEnv(text, key, value) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.length ? text.split(/\r?\n/) : []
  const match = new RegExp('^\\s*(?:export\\s+)?' + key + '\\s*=')
  let found = false
  const out = []
  for (const line of lines) {
    if (!match.test(line)) out.push(line)
    else if (!found) {
      out.push(key + '=' + value)
      found = true
    }
  }
  if (!found) {
    if (out.length && out[out.length - 1] === '') out.pop()
    out.push(key + '=' + value, '')
  } else if (out[out.length - 1] !== '') out.push('')
  return out.join(eol)
}

/** Whether to go ahead: `update`, `none` (already there) or `refuse`, with the reason. */
export function decide({ current, target, allowDowngrade = false }) {
  const order = compareVersions(target, current)
  if (order === null)
    return {
      action: 'update',
      note:
        'The running version is ' +
        (current || 'unknown') +
        ', not a release. Updating switches this server to release images.',
    }
  if (order === 0) return { action: 'none', reason: 'DevDrive ' + current + ' is already running.' }
  if (order < 0 && !allowDowngrade)
    return {
      action: 'refuse',
      reason:
        target +
        ' is older than the running ' +
        current +
        '. Going back needs the backup made before the update; see "Rolling back" in docs/self-hosting/upgrades.md. Pass --allow-downgrade only if this release has no new migrations.',
    }
  return { action: 'update' }
}

/** Exit code of the migrate container from `docker compose ps --format json`, or null. */
export function migrateExit(output) {
  const text = output.trim()
  if (!text) return null
  let rows
  try {
    rows = text.startsWith('[') ? JSON.parse(text) : text.split('\n').map((l) => JSON.parse(l))
  } catch {
    return null
  }
  const row = rows.find((r) => r.Service === 'migrate')
  return row && typeof row.ExitCode === 'number' && row.State === 'exited' ? row.ExitCode : null
}

export function rollbackSteps({ previousCommit, previousVersion, backup }) {
  return [
    'Writers (web, worker, Git) are stopped so nothing changes while you decide.',
    'Check the logs:  docker compose logs migrate web',
    'To return to the previous version:',
    '  git checkout --detach ' + previousCommit,
    previousVersion
      ? '  set DEVDRIVE_VERSION=' + previousVersion + ' in .env'
      : '  remove DEVDRIVE_VERSION from .env (the previous install was not a release)',
    backup
      ? '  if the migration changed the database, restore ' +
        backup +
        ' as described in docs/self-hosting/backup-restore.md'
      : '  no backup was made (--skip-backup); restore your own most recent backup if the migration ran',
    '  docker compose up -d',
  ].join('\n')
}

// Docker prints this when a credential helper fails, for example when the macOS keychain is
// locked because the session came in over SSH.
const CREDENTIAL_ERROR = /error getting credentials/i
const PULL = ['compose', 'pull', '--quiet', 'migrate', 'web', 'worker', 'git']

/**
 * Downloads the release images. The images are public, so when Docker can't read its saved
 * registry logins, it tries once more with a Docker config that has no credential helpers.
 */
async function pullImages(io, target) {
  try {
    return await io.run('docker', PULL, { DEVDRIVE_VERSION: target }, { keepErrors: true })
  } catch (e) {
    if (!CREDENTIAL_ERROR.test(e.stderr ?? '')) throw e
  }
  io.log(
    'Docker couldn’t read its saved registry logins (on macOS, usually because the keychain is locked in an SSH session). The images are public, so downloading them again without a login…',
  )
  const dir = await io.dockerConfigWithoutLogins()
  try {
    await io.run('docker', PULL, { DEVDRIVE_VERSION: target, DOCKER_CONFIG: dir })
  } catch (e) {
    throw Error(
      e.message +
        '\n\nNothing was changed. If your Docker needs a registry login for these images, unlock the keychain with\n  security unlock-keychain ~/Library/Keychains/login.keychain-db\nand run scripts/update again.',
    )
  } finally {
    await io.remove(dir).catch(() => {})
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** Real process, network, file and terminal access. Tests pass their own. */
export const system = {
  /** Runs a command on this terminal. With keepErrors, a failure's error carries its stderr. */
  run(cmd, args, env = {}, { keepErrors = false } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, {
        stdio: keepErrors ? ['inherit', 'inherit', 'pipe'] : 'inherit',
        env: { ...process.env, ...env },
      })
      let stderr = ''
      child.stderr?.on('data', (d) => {
        process.stderr.write(d)
        stderr = (stderr + d).slice(-16384)
      })
      child.on('error', reject)
      child.on('close', (code) =>
        code === 0
          ? resolve()
          : reject(
              Object.assign(Error(cmd + ' ' + args.join(' ') + ' exited with ' + code), { stderr }),
            ),
      )
    })
  },
  /**
   * A temporary copy of the Docker config without credential helpers, so pulls go out without a
   * login. Everything else (contexts, CLI plugins) is linked from the real config directory.
   */
  async dockerConfigWithoutLogins() {
    const source = process.env.DOCKER_CONFIG || join(homedir(), '.docker')
    const dir = await mkdtemp(join(tmpdir(), 'devdrive-docker-'))
    let config = {}
    try {
      config = JSON.parse(await readFile(join(source, 'config.json'), 'utf8'))
    } catch {}
    delete config.credsStore
    delete config.credHelpers
    await writeFile(join(dir, 'config.json'), JSON.stringify(config, null, 2), { mode: 0o600 })
    for (const name of await readdir(source).catch(() => []))
      if (name !== 'config.json') await symlink(join(source, name), join(dir, name))
    return dir
  },
  remove: (path) => rm(path, { recursive: true, force: true }),
  capture(cmd, args, env = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: { ...process.env, ...env },
      })
      let out = ''
      child.stdout.on('data', (d) => (out += d))
      child.on('error', reject)
      child.on('exit', (code) =>
        code === 0 ? resolve(out) : reject(Error(cmd + ' ' + args.join(' ') + ' exited with ' + code)),
      )
    })
  },
  fetch: (...a) => fetch(...a),
  read: (file) => readFile(file, 'utf8'),
  write: (file, text) => writeFile(file, text, { mode: 0o600 }),
  mkdir: (dir) => mkdir(dir, { recursive: true }),
  log: (line = '') => console.log(line),
  async confirm(question) {
    if (!process.stdin.isTTY) return false
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      return /^y(es)?$/i.test((await rl.question(question + ' [y/N] ')).trim())
    } finally {
      rl.close()
    }
  },
  sleep,
  now: () => new Date(),
}

async function latestRelease(io) {
  const r = await io.fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'DevDrive-update' },
    signal: AbortSignal.timeout(20000),
  })
  if (!r.ok) throw Error('Couldn’t find the newest release (GitHub answered ' + r.status + ')')
  const { tag_name } = await r.json()
  if (!parseVersion(tag_name)) throw Error('The newest release has an unexpected tag: ' + tag_name)
  return clean(tag_name)
}
async function runningVersion(io, port) {
  try {
    const r = await io.fetch('http://127.0.0.1:' + port + '/api/v1/version', {
      signal: AbortSignal.timeout(5000),
    })
    if (!r.ok) return null
    const { version } = await r.json()
    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

/** Waits for the new version to answer on the loopback port. */
async function waitFor(io, port, target, timeoutMs) {
  const end = io.now().getTime() + timeoutMs
  while (io.now().getTime() < end) {
    if ((await runningVersion(io, port)) === target) return true
    await io.sleep(3000)
  }
  return false
}

export async function main(argv, io = system) {
  const opts = parseArgs(argv)
  if (opts.help) return io.log(USAGE)
  let envText = ''
  try {
    envText = await io.read('.env')
  } catch {
    throw Error('No .env here. Run scripts/update from the DevDrive checkout on the server.')
  }
  const env = readEnv(envText)
  const port = /^\d+$/.test(env.PORT ?? '') ? env.PORT : '3000'
  const reported = await runningVersion(io, port)
  const pinned = parseVersion(env.DEVDRIVE_VERSION) ? clean(env.DEVDRIVE_VERSION) : null
  const current = reported ?? pinned ?? 'unknown'
  const target = opts.version ?? (await latestRelease(io))

  if (opts.check) {
    io.log('Running: ' + current + (reported ? '' : ' (server not answering; from .env)'))
    io.log('Newest:  ' + target)
    io.log(
      compareVersions(target, current) === 1 ? 'Update with: scripts/update ' + target : 'Up to date.',
    )
    return
  }
  const decision = decide({ current, target, allowDowngrade: opts.allowDowngrade })
  if (decision.action === 'none') return io.log(decision.reason)
  if (decision.action === 'refuse') throw Error(decision.reason)

  if ((await io.capture('git', ['status', '--porcelain', '--untracked-files=no'])).trim())
    throw Error(
      'This checkout has changes to tracked files. Commit or undo them first; keep local settings in .env or compose.override.yaml.',
    )

  const stamp = io.now().toISOString().replace(/[:.]/g, '-')
  const backup = opts.skipBackup ? null : 'backups/pre-' + target + '-' + stamp
  io.log('DevDrive ' + current + ' → ' + target)
  if (decision.note) io.log(decision.note)
  io.log(
    backup
      ? 'Web, worker and Git stop during the backup and start again on the new version. Backup: ' +
          backup
      : 'No backup will be made.',
  )
  if (!opts.yes && !(await io.confirm('Update now?'))) throw Error('Cancelled. Nothing was changed.')

  await io.run('git', ['fetch', '--tags', '--force', 'origin'])
  try {
    await io.capture('git', ['rev-parse', '--verify', '--quiet', 'refs/tags/v' + target + '^{commit}'])
  } catch {
    throw Error('Release tag v' + target + ' was not found. Nothing was changed.')
  }
  io.log('Downloading the ' + target + ' images (the current version keeps running)…')
  await pullImages(io, target)

  const previousCommit = (await io.capture('git', ['rev-parse', 'HEAD'])).trim()
  let stopped = false
  try {
    if (backup) {
      await io.mkdir('backups')
      stopped = true
      await io.run('scripts/backup', [backup], { DEVDRIVE_BACKUP_KEEP_STOPPED: '1' })
    }
  } catch (e) {
    io.log('The backup failed, so nothing was updated. Starting the current version again…')
    if (stopped) await io.run('docker', ['compose', 'start', 'git', 'worker', 'web']).catch(() => {})
    throw e
  }

  const failed = async (message) => {
    await io.run('docker', ['compose', 'stop', '-t', '120', 'web', 'worker', 'git']).catch(() => {})
    throw Error(message + '\n\n' + rollbackSteps({ previousCommit, previousVersion: pinned, backup }))
  }
  try {
    await io.run('git', ['checkout', '--detach', 'v' + target])
    await io.write('.env', setEnv(envText, 'DEVDRIVE_VERSION', target))
    io.log('Starting ' + target + ' (database migrations run first)…')
    await io.run('docker', ['compose', 'up', '-d'])
  } catch (e) {
    return failed('Starting ' + target + ' failed: ' + e.message)
  }
  const exit = migrateExit(
    await io.capture('docker', ['compose', 'ps', '-a', '--format', 'json', 'migrate']).catch(() => ''),
  )
  if (exit !== 0) return failed('The database migration did not finish (exit code ' + exit + ').')
  if (!(await waitFor(io, port, target, 180000)))
    return failed('DevDrive ' + target + ' did not answer on port ' + port + ' within 3 minutes.')
  io.log('DevDrive ' + target + ' is running.' + (backup ? ' The backup is in ' + backup + '.' : ''))
  io.log(
    'Check sign-in, a file download and a Git clone, as described in docs/self-hosting/upgrades.md.',
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (typeof fetch !== 'function') {
    console.error('scripts/update needs Node 18 or newer.')
    process.exit(1)
  }
  main(process.argv.slice(2)).catch((e) => {
    console.error('\n' + e.message)
    process.exit(1)
  })
}
