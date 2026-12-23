import { auth, throttle } from '../../../../../../packages/auth/src/server'
import { agentsEnabled, allowAgentScopes } from '../../../../../../packages/auth/src/agents'
import { eitherSecret } from '../../../../../../packages/auth/src/apps'
async function handle(r: Request) {
  const path = new URL(r.url).pathname.slice('/api/auth/'.length)
  if (
    ![
      'sign-in/email',
      'sign-out',
      'get-session',
      'oauth2/authorize',
      'oauth2/token',
      'oauth2/consent',
      'oauth2/revoke',
      'oauth2/register',
    ].includes(path)
  )
    return new Response(null, { status: 404 })
  // Agents register themselves (RFC 7591) without signing in, so registration is only open while
  // agents are allowed, and limited per minute across the instance.
  if (path === 'oauth2/register' && !(await agentsEnabled())) return new Response(null, { status: 404 })
  try {
    if (path === 'sign-in/email') throttle('signin', 60)
    if (path === 'oauth2/register') throttle('register', 20)
  } catch {
    return new Response(null, { status: 429 })
  }
  // Before an agent signs in, let it ask for every agent scope (the person still chooses).
  if (path === 'oauth2/authorize' && (await agentsEnabled()))
    await allowAgentScopes(new URL(r.url).searchParams.get('client_id'))
  // OAuth applications may send their secret either way the OAuth standard allows.
  if (path === 'oauth2/token' || path === 'oauth2/revoke') return auth().handler(await eitherSecret(r))
  return auth().handler(r)
}
export { handle as GET, handle as POST }
