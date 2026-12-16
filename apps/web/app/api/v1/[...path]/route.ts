import { actor, enroll, sameOrigin, hash } from '../../../../../../packages/auth/src/server'
import { db } from '../../../../../../packages/database/src/client'
import { Fault, check } from '../../../../../../packages/domain/src/policy'
import { command, list } from '../../../../../../packages/domain/src/items'
import { gitAction } from '../../../../../../packages/domain/src/git'
import { limited } from '../../../../../../packages/storage/src/local'
import { begin, download, transfer } from '../../../../../../packages/storage/src/backend'
import { browse, manage } from '../../../../../../packages/domain/src/mounts'
import { ZodError } from 'zod'
const json = (v: unknown, status = 200) =>
  new Response(
    JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? Number(x) : x)),
    { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
  )
async function handle(r: Request) {
  try {
    const url = new URL(r.url),
      [route, id] = url.pathname.slice('/api/v1/'.length).split('/')
    const body = async () => JSON.parse((await limited(r, 5000000)).toString())
    if (r.method !== 'GET') sameOrigin(r)
    if (route === 'setup')
      return json(
        r.method === 'GET' ? { ready: !!(await db.instance.count()) } : await enroll(await body()),
      )
    if (route === 'public' && r.method === 'GET' && id) {
      const link = await db.shareLink.findFirst({ where: { id: hash(id), expires: { gt: new Date() } } })
      check(link, 'Link expired', 404)
      const file = await db.item.findUnique({ where: { id: link.item } })
      check(file?.kind === 'file' && !file.mount, 'File unavailable', 404)
      url.search = '?save&v=' + link.version
      return await download(file.owner, file.id, new Request(url, { headers: r.headers }))
    }
    const user = await actor(r)
    if (route === 'changes' && r.method === 'GET' && url.searchParams.has('cursor')) {
      const latest = await db.change.findFirst({ orderBy: { id: 'desc' } })
      return json({ cursor: latest?.id ?? 0 })
    }
    if (r.method === 'GET') {
      if (route === 'download') return await download(user.id, id, r)
      if (route === 'browse' && id) return json(await browse(user, id, url.searchParams))
      if (['items', 'search', 'changes'].includes(route)) return json(await list(user, url.searchParams))
    }
    if (route === 'uploads' && id)
      return json(await transfer(user.id, id, r.method, Number(url.searchParams.get('offset')), r))
    check(r.method === 'POST', 'Unknown route', 404)
    if (route === 'uploads') return json(await begin(user.id, await body()))
    if (route === 'git') return json(await gitAction(user.id, await body()))
    if (route === 'mounts') return json(await manage(user, await body()))
    if (['items', 'shares'].includes(route)) return json(await command(user, await body()))
    throw new Fault('Unknown route', 404)
  } catch (e) {
    if (e instanceof Fault) return json({ error: e.message }, e.status)
    if (e instanceof SyntaxError || e instanceof ZodError)
      return json({ error: 'Check the supplied fields' }, 400)
    if ((e as { code?: string }).code === 'P2002')
      return json({ error: 'Already exists or operation in progress' }, 409)
    return json({ error: 'Operation unavailable' }, 500)
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE }
