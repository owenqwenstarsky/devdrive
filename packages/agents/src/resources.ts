// Items as MCP resources: devdrive://item/<id>. Tools link to binary files this way, and clients
// that read resources get the content: text as text, other files (up to 5 MB) as base64.
import { ResourceTemplate, requireScopes, type McpServer } from '@modelcontextprotocol/server'
import { Fault } from '../../domain/src/policy'
import { readBytes } from '../../storage/src/backend'
import { decodeText, IMAGE_LIMIT, mimeType } from './content'
import { nativeFile, nativeText } from './native'
import { describe } from './paths'
import { failure } from './errors'
import type { Context } from './tools/define'

export const itemUri = (id: string) => 'devdrive://item/' + id

export function registerResources(server: McpServer, { me, agent }: Context) {
  // An API key's scopes can't grow, so there's no challenge to answer: it has this or it doesn't.
  if (agent.key && !agent.key.scopes.includes('drive.read')) return
  server.registerResource(
    'item',
    new ResourceTemplate('devdrive://item/{id}', { list: undefined }),
    {
      title: 'DevDrive item',
      description:
        'A file, Doc, Sheet or Slides file by id. Docs read as Markdown, Slides as an outline.',
      ...(!agent.key && { scopeChallenge: requireScopes('drive.read') }),
    },
    async (uri, { id }) => {
      try {
        return await read(uri, String(id))
      } catch (e) {
        // Same message as the tool error, never an unexpected error's own.
        throw new Error(failure(e).error)
      }
    },
  )
  async function read(uri: URL, id: string) {
    const d = await describe(me, id)
    const x = d.item
    if (x.kind === 'doc' || x.kind === 'sheet' || x.kind === 'slides') {
      const { text, format } = nativeText((await nativeFile(me, x)).file)
      const type = format === 'markdown' ? 'text/markdown' : 'text/plain'
      return { contents: [{ uri: uri.href, mimeType: type, text }] }
    }
    if (x.kind !== 'file') throw new Fault('Only files can be read as resources', 400, 'invalid')
    const r = await readBytes(me.id, x.id, IMAGE_LIMIT)
    if (r.truncated) throw new Fault('Files over 5 MB can’t be read as resources', 413, 'too_large')
    const t = decodeText(r.data)
    const type = mimeType(x.name)
    return {
      contents: [
        t === null
          ? { uri: uri.href, mimeType: type, blob: r.data.toString('base64') }
          : {
              uri: uri.href,
              mimeType: type === 'application/octet-stream' ? 'text/plain' : type,
              text: t,
            },
      ],
    }
  }
}
