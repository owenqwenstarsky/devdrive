// RFC 8414 authorization server metadata. The issuer is <origin>/api/auth, so the standard location is
// /.well-known/oauth-authorization-server/api/auth. The root form is served too, for clients that
// only look there.
import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider'
import { auth } from '../../../../../../packages/auth/src/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(r: Request) {
  const path = new URL(r.url).pathname.replace(/\/+$/, '')
  const known = [
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/api/auth',
  ]
  if (!known.includes(path)) return new Response(null, { status: 404 })
  const res = await oauthProviderAuthServerMetadata(auth())(r)
  res.headers.set('access-control-allow-origin', '*')
  return res
}
