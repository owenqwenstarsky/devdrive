// Runs the real scripts/backup with a fake `docker` first on PATH. It records each call and prints
// stand-in output, so no container, image or volume is touched.
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const fakeDocker = `#!/bin/sh
echo "$*" >> "$FAKE_LOG"
case "$*" in
  "compose ps -aq worker") [ -n "$FAKE_NO_CONTAINERS" ] || echo worker-id ;;
  "compose ps -aq git") [ -n "$FAKE_NO_CONTAINERS" ] || echo git-id ;;
  "inspect -f {{.Image}} worker-id") echo sha256:worker-image ;;
  "inspect -f {{.Image}} git-id") echo sha256:git-image ;;
  "compose exec -T db pg_dump"*) printf 'dump' ;;
  *" tar -C "*) printf 'archive of %s' "$(echo "$*" | sed 's/.* tar -C \\([^ ]*\\).*/\\1/')" ;;
  "compose images") echo images ;;
esac
`

let dir
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'devdrive-backup-test-'))
  await writeFile(join(dir, 'docker'), fakeDocker)
  await chmod(join(dir, 'docker'), 0o755)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

async function backup(env = {}) {
  const out = join(dir, 'backup')
  await promisify(execFile)('sh', ['scripts/backup', out], {
    cwd: root,
    env: { ...process.env, PATH: dir + ':' + process.env.PATH, FAKE_LOG: join(dir, 'log'), ...env },
  })
  const calls = (await readFile(join(dir, 'log'), 'utf8')).trim().split('\n')
  const read = (name) => readFile(join(out, name), 'utf8')
  return { calls, read }
}

it('archives volumes through the existing containers and their own images, without partial downloads', async () => {
  const { calls, read } = await backup({ DEVDRIVE_BACKUP_KEEP_STOPPED: '1' })
  expect(calls).toContain(
    'run --rm --volumes-from worker-id sha256:worker-image tar -C /data/files --exclude=./.youtube/work --exclude=./.youtube/tmp -cf - .',
  )
  expect(calls).toContain('run --rm --volumes-from git-id sha256:git-image tar -C /data/git -cf - .')
  expect(calls.some((c) => c.startsWith('compose run'))).toBe(false)
  expect(await read('db.dump')).toBe('dump')
  expect(await read('files.tar')).toBe('archive of /data/files')
  expect(await read('git.tar')).toBe('archive of /data/git')
  expect(await read('SHA256SUMS')).toContain('files.tar')
  // scripts/update starts the new version itself.
  expect(calls).not.toContain('compose start git worker web')
})

it('starts fresh containers when none exist, and restarts writers afterwards', async () => {
  const { calls, read } = await backup({ FAKE_NO_CONTAINERS: '1' })
  expect(calls).toContain(
    'compose run --rm --no-deps -T worker tar -C /data/files --exclude=./.youtube/work --exclude=./.youtube/tmp -cf - .',
  )
  expect(calls).toContain('compose run --rm --no-deps -T git tar -C /data/git -cf - .')
  expect(await read('files.tar')).toBe('archive of /data/files')
  expect(calls.at(-1)).toBe('compose start git worker web')
})
