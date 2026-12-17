import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { execute, repository, pack } from './repository'
import { gitSecret } from '../../../packages/domain/src/git'
import { ssh } from './ssh'
// Internal HTTP endpoint the web app calls with the shared secret: /rpc for repository operations and
// /<repo>/<service>/<info|rpc> for smart-HTTP pack transport.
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
    const dir = await repository(id),
      advertise = mode === 'info'
    const proc = pack(dir, service === 'git-receive-pack', [
      '--stateless-rpc',
      ...(advertise ? ['--advertise-refs'] : []),
    ])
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
  } catch {
    if (!res.headersSent) res.writeHead(409)
    res.end()
  }
}
export function start() {
  const secret = gitSecret()
  createServer(gitService(secret)).listen(4100)
  if (process.env.SSH_HOST_KEY) ssh(process.env.SSH_HOST_KEY)
}
start()
