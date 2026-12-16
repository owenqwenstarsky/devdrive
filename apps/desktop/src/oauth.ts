import { shell, safeStorage, app } from 'electron'
import { randomBytes, createHash } from 'node:crypto'
import { type AddressInfo } from 'node:net'
import { createServer as http } from 'node:http'
import { join } from 'node:path'
import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { callback } from '../../../packages/sync/src/planner'
type Token = { access_token: string; refresh_token: string; expires_in: number }
const file = () => join(app.getPath('userData'), 'credentials')
export let origin = ''
export const sessionEpoch = () => generation
let access = '',
  expires = 0,
  pending: Promise<void> | undefined,
  generation = 0
async function store(url: string, grant: Record<string, string>, epoch: number) {
  const r = await fetch(url + '/api/auth/oauth2/token', {
    redirect: 'error',
    method: 'POST',
    body: new URLSearchParams({ client_id: 'desktop', ...grant }),
    signal: AbortSignal.timeout(25000),
  })
  if (!r.ok) throw Error('Reconnect your account')
  const t = (await r.json()) as Token
  if (!t.access_token || !t.refresh_token || generation !== epoch) throw Error('Invalid token response')
  const encrypted = safeStorage.encryptString(JSON.stringify([url, t.refresh_token]))
  await writeFile(file() + '.tmp', encrypted, { mode: 0o600 })
  if (epoch !== generation) throw Error('Session changed')
  await rename(file() + '.tmp', file())
  origin = url
  access = t.access_token
  expires = Date.now() + 1000 * t.expires_in
}
export async function restore() {
  try {
    const [url] = JSON.parse(safeStorage.decryptString(await readFile(file())))
    origin = url
  } catch {
    origin = ''
  }
}
export async function authorized(path: string, options: RequestInit = {}) {
  if (!origin || !/^\/api\/(v1|collab)\//.test(path)) throw Error('Connection required')
  const session = generation
  if (!access || expires < Date.now() + 60000) {
    pending ??= (async () => {
      const [url, refresh_token] = JSON.parse(safeStorage.decryptString(await readFile(file())))
      if (url !== origin) throw Error('Instance changed')
      await store(url, { grant_type: 'refresh_token', refresh_token }, generation)
    })().finally(() => {
      pending = undefined
    })
    await pending
  }
  if (session !== generation) throw Error('Session changed')
  const headers = new Headers(options.headers)
  headers.set('Authorization', 'Bearer ' + access)
  headers.set('X-DevDrive', '1')
  headers.delete('origin')
  headers.delete('cookie')
  return fetch(origin + path, { ...options, redirect: 'error', headers })
}
export async function logout() {
  generation++
  access = ''
  origin = ''
  await rm(file(), { force: true })
}
export async function login(input: string) {
  const url = new URL(input)
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw Error('Use HTTPS')
  if (!safeStorage.isEncryptionAvailable()) throw Error('Unlock the system credential store')
  const epoch = ++generation,
    state = randomBytes(32).toString('base64url'),
    verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const result = await new Promise<{ code: string; redirect_uri: string }>((resolve, reject) => {
    let redirect_uri = ''
    const server = http((req, res) => {
      try {
        const response = new URL(req.url!, 'http://127.0.0.1')
        if (response.searchParams.get('iss') !== url.origin + '/api/auth') throw Error('Wrong issuer')
        if (response.searchParams.get('state') === state && response.searchParams.has('error')) {
          res.end('Authorization canceled.')
          reject(Error('Authorization canceled'))
          finish()
          return
        }
        const code = callback(response, state)
        res.end('Return to DevDrive.')
        resolve({ code, redirect_uri })
        finish()
      } catch {
        res.writeHead(400).end('Invalid authorization response')
      }
    })
    const timer = setTimeout(() => {
      finish()
      reject(Error('Sign-in timed out'))
    }, 180000)
    function finish() {
      clearTimeout(timer)
      server.close()
    }
    server.on('error', (e) => {
      finish()
      reject(e)
    })
    server.listen(0, '127.0.0.1', () => {
      redirect_uri = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/callback'
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: 'desktop',
        scope: 'profile drive offline_access',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        redirect_uri,
        state,
        prompt: 'consent',
      })
      shell.openExternal(url.origin + '/api/auth/oauth2/authorize?' + query).catch((e) => {
        finish()
        reject(e)
      })
    })
  })
  await store(
    url.origin,
    { grant_type: 'authorization_code', code_verifier: verifier, ...result },
    epoch,
  )
  return origin
}
