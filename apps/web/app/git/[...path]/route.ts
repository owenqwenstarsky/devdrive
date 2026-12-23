import { gitSecret, gitUrl, transport } from '../../../../../packages/domain/src/git'
import { Fault, check } from '../../../../../packages/domain/src/policy'
async function handle(r: Request) {
  try {
    const url = new URL(r.url),
      m =
        /^\/git\/([a-z0-9._-]+\/[a-z0-9._-]+\.git)\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(
          url.pathname,
        )
    check(m)
    const info = m[2] === 'info/refs',
      service = info ? url.searchParams.get('service') : m[2]
    check(
      (service === 'git-upload-pack' || service === 'git-receive-pack') &&
        r.method === (info ? 'GET' : 'POST'),
    )
    const basic = r.headers.get('authorization') || ''
    check(basic.startsWith('Basic '), 'Authentication required', 401)
    const [username, key] = Buffer.from(basic.slice(6), 'base64').toString().split(':')
    check(key, 'API key required', 401)
    const target = await transport(m[1], key, 'key', service === 'git-receive-pack', username)
    const encoding = r.headers.get('content-encoding')
    check(!encoding || encoding === 'identity' || encoding === 'gzip', 'Unsupported encoding', 415)
    const body =
      encoding === 'gzip' && r.body ? r.body.pipeThrough(new DecompressionStream('gzip')) : r.body
    // A repository in a mounted folder travels as its location; the Git service verifies it.
    const upstream = await fetch(
      [gitUrl(), target.mount ? '_mount' : target.id, service, info ? 'info' : 'rpc'].join('/'),
      {
        method: r.method,
        body,
        duplex: 'half',
        cache: 'no-store',
        headers: {
          authorization: gitSecret(),
          ...(target.mount
            ? { 'x-devdrive-repo': Buffer.from(JSON.stringify(target.mount)).toString('base64') }
            : {}),
        },
      } as RequestInit,
    )
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'content-type': upstream.headers.get('content-type') || 'text/plain',
        'cache-control': 'no-store',
      },
    })
  } catch (e) {
    return new Response('Git unavailable', {
      status: e instanceof Fault ? e.status : 503,
      headers: { 'www-authenticate': 'Basic realm="DevDrive"' },
    })
  }
}
export { handle as GET, handle as POST }
