import { test, expect } from 'vitest'
import { betterAuth } from 'better-auth'
import { memoryAdapter, type MemoryDB } from 'better-auth/adapters/memory'
import { createHash } from 'node:crypto'
import { desktopClient, provider, hash, secret } from './server'
test('desktop authorization, consent, code exchange, token storage and rotation in memory', async () => {
  const baseURL = 'https://drive.example.test'
  const memory: MemoryDB = {
    user: [],
    session: [],
    account: [],
    verification: [],
    oauthClient: [desktopClient()],
    oauthConsent: [],
    oauthAccessToken: [],
    oauthRefreshToken: [],
    oauthResource: [],
    oauthClientResource: [],
  }
  const auth = betterAuth({
    baseURL,
    secret: secret(),
    database: memoryAdapter(memory),
    emailAndPassword: { enabled: true },
    plugins: [provider()],
  })
  const send = (path: string, data?: object, cookie = '') =>
    auth.handler(
      new Request(baseURL + '/api/auth/' + path, {
        headers: {
          origin: baseURL,
          cookie,
          accept: 'application/json',
          'content-type':
            data instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json',
        },
        method: data ? 'POST' : 'GET',
        body: data instanceof URLSearchParams ? data : data ? JSON.stringify(data) : undefined,
      }),
    )
  const verifier = secret(),
    challenge = createHash('sha256').update(verifier).digest('base64url')
  const redirect_uri = 'http://127.0.0.1:34567/callback'
  const params = new URLSearchParams({
    scope: 'profile drive offline_access',
    state: 'random-state',
    prompt: 'consent',
    response_type: 'code',
    client_id: 'desktop',
    redirect_uri,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  })
  const login = await (await send('oauth2/authorize?' + params)).json()
  expect(login.url).toContain('/login?')
  const account = { email: 'test@example.test', password: secret(), name: 'Tester' }
  await send('sign-up/email', account)
  const signed = await send('sign-in/email', { ...account, oauth_query: login.url.split('?')[1] })
  const cookie = signed.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ')
  const consent = await signed.json()
  expect(consent.url).toContain('/consent?')
  const result = await (
    await send('oauth2/consent', { oauth_query: consent.url.split('?')[1], accept: true }, cookie)
  ).json()
  expect(result.url).toContain(redirect_uri)
  expect(new URL(result.url).searchParams.get('iss')).toBe(baseURL + '/api/auth')
  const code = new URL(result.url).searchParams.get('code')!
  const body = new URLSearchParams({
    client_id: 'desktop',
    grant_type: 'authorization_code',
    code,
    redirect_uri,
    code_verifier: verifier,
  })
  const tokens = await (await send('oauth2/token', body)).json()
  expect(tokens.access_token).toBeTruthy()
  expect(memory.oauthAccessToken[0].token).toBe(hash(tokens.access_token))
  expect(tokens.refresh_token).toBeTruthy()
  const rotated = await (
    await send(
      'oauth2/token',
      new URLSearchParams({
        client_id: 'desktop',
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
      }),
    )
  ).json()
  expect(rotated.refresh_token).toBeTruthy()
  expect(rotated.refresh_token).not.toBe(tokens.refresh_token)
})
