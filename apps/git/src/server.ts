import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { z } from 'zod'
import { execute, repository, pack, mountedRepository, packMounted } from './repository'
import { gitSecret } from '../../../packages/domain/src/git'
import { Fault } from '../../../packages/domain/src/policy'
import { ssh } from './ssh'
// Internal HTTP endpoint the web app calls with the shared secret: /rpc for repository operations and
// /<repo>/<service>/<info|rpc> for smart-HTTP pack transport. Repositories in mounted folders use
// /_mount/<service>/<info|rpc> with their location in the x-devdrive-repo header, and only serve
// clones and fetches.
const location = z.object({
  root: z.string().min(1).max(200),
  path: z.string().max(4096),
  bare: z.boolean(),
  device: z.string().min(1).max(40),
  inode: z.string().min(1).max(40),
})
async function open(id: string, service: string, header: string | string[] | undefined) {
  if (id !== '_mount') return { dir: await repository(id), mounted: false }
  if (service !== 'git-upload-pack') throw Error('Read-only repository')
  const repo = location.parse(JSON.parse(Buffer.from(String(header), 'base64').toString()))
  return { dir: await mountedRepository(repo), mounted: true }
}
export const gitService = (secret: string) => async (req: IncomingMessage, res: ServerResponse) => {
  try {
    if (req.headers.authorization !== secret) {
      res.writeHead(403).end()
      return
    }
    if (req.url === '/rpc') {
      let input = ''
      req.setEncoding('utf8')
      for await (const s of req) {
        input += s
        if (input.length > 32000) throw Error()
      }
      res.end(JSON.stringify(await execute(JSON.parse(input))))
      return
    }
    const [, id, service, mode] = req.url!.split('/')
    const { dir, mounted } = await open(id, service, req.headers['x-devdrive-repo'])
    const advertise = mode === 'info',
      args = ['--stateless-rpc', ...(advertise ? ['--advertise-refs'] : [])]
    const proc = mounted ? packMounted(dir, args) : pack(dir, service === 'git-receive-pack', args)
    res.setHeader(
      'Content-Type',
      'application/x-' + service + (advertise ? '-advertisement' : '-result'),
    )
    if (advertise) {
      const line = '# service=' + service + '\n'
      res.write((line.length + 4).toString(16).padStart(4, '0') + line + '0000')
      proc.stdin.end()
    } else req.pipe(proc.stdin)
    proc.stdin.on('error', () => {})
    proc.stderr.resume()
    proc.stdout.pipe(res)
    res.on('close', () => proc.kill())
  } catch (e) {
    // Our own refusals carry a message meant for people; anything else stays a bare 409.
    if (!res.headersSent && e instanceof Fault)
      res
        .writeHead(e.status, { 'content-type': 'application/json' })
        .write(JSON.stringify({ error: e.message }))
    else if (!res.headersSent) res.writeHead(409)
    res.end()
  }
}
export function start() {
  const secret = gitSecret()
  createServer(gitService(secret)).listen(4100)
  if (process.env.SSH_HOST_KEY) ssh(process.env.SSH_HOST_KEY)
}
start()
