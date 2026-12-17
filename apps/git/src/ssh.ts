import { db } from '../../../packages/database/src/client'
import { hash } from '../../../packages/auth/src/server'
import ssh2 from 'ssh2'
import { readFileSync } from 'node:fs'
import { transport } from '../../../packages/domain/src/git'
import { repository, pack, mountedRepository, packMounted } from './repository'
export function ssh(path: string) {
  const { Server, utils } = ssh2
  new Server({ hostKeys: [readFileSync(path)] }, (client) => {
    let identity = ''
    client
      .on('error', () => {})
      .on('authentication', (ctx) => {
        if (ctx.method !== 'publickey' || ctx.username !== 'git' || ctx.key.algo !== 'ssh-ed25519')
          return ctx.reject(['publickey'])
        const key = utils.parseKey(ctx.key.data)
        if (key instanceof Error) return ctx.reject()
        if (ctx.signature) {
          if (key.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) !== true) return ctx.reject()
          identity = ctx.key.data.toString('base64')
          void db.credential
            .findFirst({ where: { id: hash(identity), kind: 'ssh' } })
            .then((row) => (row ? ctx.accept() : ctx.reject()))
            .catch(() => ctx.reject())
          return
        }
        ctx.accept()
      })
      .on('ready', () =>
        client.on('session', (accept) => {
          accept().on('exec', async (accept, reject, info) => {
            const m = /^git-(upload|receive)-pack '\/?([a-z0-9._-]+\/[a-z0-9._-]+\.git)'$/.exec(
              info.command,
            )
            if (!identity || !m) return reject()
            try {
              const push = m[1] === 'receive',
                target = await transport(m[2], identity, 'ssh', push)
              // Repositories in mounted folders are served read-only; transport() refuses pushes.
              const dir = target.mount
                ? await mountedRepository(target.mount)
                : await repository(target.id)
              const stream = accept(),
                child = target.mount ? packMounted(dir, []) : pack(dir, push, [])
              stream.pipe(child.stdin)
              child.stdin.on('error', () => {})
              child.stdout.pipe(stream, { end: false })
              child.stderr.pipe(stream.stderr, { end: false })
              child.on('close', (code) => {
                stream.exit(code ?? 1)
                stream.end()
              })
              stream.on('close', () => child.kill())
            } catch {
              reject()
            }
          })
        }),
      )
  }).listen(2222)
}
