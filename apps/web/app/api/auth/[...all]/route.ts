import { auth, throttle } from '../../../../../../packages/auth/src/server'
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
    ].includes(path)
  )
    return new Response(null, { status: 404 })
  if (path === 'sign-in/email')
    try {
      throttle('signin', 60)
    } catch {
      return new Response(null, { status: 429 })
    }
  return auth().handler(r)
}
export { handle as GET, handle as POST }
