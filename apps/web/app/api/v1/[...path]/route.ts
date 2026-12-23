import { actor, enroll, sameOrigin, hash } from '../../../../../../packages/auth/src/server'
import type { User } from '@prisma/client'
import { consentClient } from '../../../../../../packages/auth/src/agents'
import { bearsKey } from '../../../../../../packages/auth/src/keys'
import { db } from '../../../../../../packages/database/src/client'
import { Fault, check } from '../../../../../../packages/domain/src/policy'
import { toResponse } from '../../../../../../packages/domain/src/errors'
import { actingVia } from '../../../../../../packages/domain/src/attribution'
import { keyCaller } from '../../../../../../packages/domain/src/keyAccess'
import { command, list } from '../../../../../../packages/domain/src/items'
import { gitAction } from '../../../../../../packages/domain/src/git'
import { limited } from '../../../../../../packages/storage/src/local'
import { begin, download, transfer } from '../../../../../../packages/storage/src/backend'
import { browse, manage, publicFile } from '../../../../../../packages/domain/src/mounts'
import { serverVersion, updateChecker } from '../../../../../../packages/domain/src/updates'
import { siteCommand } from '../../../../../../packages/domain/src/sites'
import { downloadFiles, message } from '../../../../../../packages/domain/src/siteFiles'
import { receive, uploadSite } from '../../../../../../packages/domain/src/siteUpload'
import { sitesUrl } from '../../../../../../packages/domain/src/sitesConfig'

// Uses node:fs, Prisma and per-request auth: never cache or prerender.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
// JSON request cap; the domain separately caps native bodies at 4,000,000 UTF-8 bytes.
const REQUEST_LIMIT = 5000000
// One cached GitHub release check per web process, shared by every administrator.
const updates = updateChecker()
const json = (v: unknown, status = 200) =>
  new Response(
    JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? Number(x) : x)),
    { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
  )
async function handle(r: Request) {
  try {
    const url = new URL(r.url),
      [route, id] = url.pathname.slice('/api/v1/'.length).split('/')
    let read: Promise<unknown> | undefined
    // Read once: an API key's scopes are checked against the body before the operation gets it.
    const body = () => (read ??= parse())
    const parse = async () => {
      const raw = await limited(r, REQUEST_LIMIT).catch((e) => {
        throw e instanceof Fault && e.status === 413
          ? new Fault('Request too large', 413, 'too_large', { limit: REQUEST_LIMIT })
          : e
      })
      return JSON.parse(raw.toString())
    }
    // Site builds pushed from a terminal. They carry their own key and no cookies, so there is no
    // session another site could misuse, and curl sends no Origin.
    if (route === 'site-upload' && r.method === 'POST') return json(await uploadSite(r))
    // Browsers never send an API key by themselves, so another site can't misuse one, and scripts send
    // no Origin.
    const keyed = bearsKey(r) && route !== 'setup'
    if (r.method !== 'GET' && !keyed) sameOrigin(r)
    // Public, so the desktop app can check compatibility before or without signing in.
    if (route === 'version' && r.method === 'GET') return json(serverVersion())
    if (route === 'setup')
      return json(
        r.method === 'GET' ? { ready: !!(await db.instance.count()) } : await enroll(await body()),
      )
    if (route === 'public' && r.method === 'GET' && id) {
      const link = await db.shareLink.findFirst({ where: { id: hash(id), expires: { gt: new Date() } } })
      check(link, 'Link expired', 404)
      const file = await db.item.findUnique({ where: { id: link.item } })
      check(file?.kind === 'file', 'File unavailable', 404)
      if (file.mount) return await publicFile(file, link, r)
      url.search = '?save&v=' + link.version
      return await download(file.owner, file.id, new Request(url, { headers: r.headers }))
    }
    if (!keyed) return await serve(await actor(r))
    const { user, via } = await keyCaller(r, {
      route,
      id,
      method: r.method,
      params: url.searchParams,
      body,
    })
    return await actingVia(via, () => serve(user))
    async function serve(user: User) {
      if (route === 'changes' && r.method === 'GET' && url.searchParams.has('cursor')) {
        const latest = await db.change.findFirst({ orderBy: { id: 'desc' } })
        return json({ cursor: latest?.id ?? 0 })
      }
      if (r.method === 'GET') {
        if (route === 'updates') {
          check(user.admin, 'Administrators only')
          return json(await updates())
        }
        if (route === 'download' && url.searchParams.has('site'))
          return await downloadFiles(user, id, url.searchParams)
        if (route === 'download') return await download(user.id, id, r)
        // The app asking for access on the consent screen (shown only after signing in).
        if (route === 'consent') {
          const client = url.searchParams.get('client_id') ?? ''
          check(client && client.length <= 2048, 'Unknown app', 404)
          // Publish sites is offered only where there are sites to publish.
          return json({ ...(await consentClient(client)), sites: sitesUrl() !== null })
        }
        if (route === 'browse' && id) return json(await browse(user, id, url.searchParams))
        if (['items', 'search', 'changes'].includes(route))
          return json(await list(user, url.searchParams))
      }
      if (route === 'uploads' && id)
        return json(await transfer(user.id, id, r.method, Number(url.searchParams.get('offset')), r))
      check(r.method === 'POST', 'Unknown route', 404)
      if (route === 'uploads') return json(await begin(user.id, await body()))
      if (route === 'git') return json(await gitAction(user.id, await body()))
      if (route === 'mounts') return json(await manage(user, await body()))
      // A site's files, as an archive in the request body.
      if (route === 'sites' && id)
        return json(
          await receive(user, id, r, {
            publish: url.searchParams.get('publish') === '1',
            message: message.parse(url.searchParams.get('message') ?? ''),
          }),
        )
      if (route === 'sites') return json(await siteCommand(user, await body()))
      if (['items', 'shares'].includes(route)) return json(await command(user, await body()))
      throw new Fault('Unknown route', 404)
    }
  } catch (e) {
    const { status, body } = toResponse(e)
    return json(body, status)
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE }
