// How tools are declared: input and output schemas, the scope they need, annotations, and one place
// that runs every call as the agent (attribution, the write limit) and turns failures into tool errors.
import type { User } from '@prisma/client'
import type { z } from 'zod'
import { requireScopes, type CallToolResult, type McpServer } from '@modelcontextprotocol/server'
import type { Agent } from '../../../auth/src/agents'
import { throttle, type AgentScope } from '../../../auth/src/server'
import { actingVia } from '../../../domain/src/attribution'
import { toolError } from '../errors'

/** Write and share tool calls a minute, per person and agent (all calls are limited at /mcp). */
export const WRITE_RATE = 60

export type Context = { me: User; agent: Agent }

export type ToolSpec<I extends z.ZodObject> = {
  title: string
  description: string
  input: I
  output?: z.ZodObject
  /** Scope the tool needs. Defaults to drive.read. */
  scope?: AgentScope
  /** Changes something (write and share tools). Read tools are read-only and idempotent. */
  writes?: { destructive: boolean; idempotent: boolean }
  run: (args: z.infer<I>) => Promise<CallToolResult>
}
export type Define = <I extends z.ZodObject>(name: string, spec: ToolSpec<I>) => void
export type Tools = (define: Define, ctx: Context) => void

/**
 * Registers tools on a server. A token without the tool's scope gets a step-up challenge for it.
 * Calls run attributed to the agent, so changes they make record it.
 */
export function registrar(server: McpServer, { me, agent }: Context): Define {
  return (name, spec) => {
    const scope = spec.scope ?? 'drive.read'
    // Ask for every scope the agent already has plus the missing one, so stepping up never drops one.
    const challenge = requireScopes(scope)
    server.registerTool(
      name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.input,
        ...(spec.output && { outputSchema: spec.output }),
        annotations: {
          title: spec.title,
          readOnlyHint: !spec.writes,
          destructiveHint: spec.writes?.destructive ?? false,
          idempotentHint: spec.writes?.idempotent ?? true,
          openWorldHint: false,
        },
        scopeChallenge: async (c) => {
          const missing = await challenge(c)
          if (!missing) return undefined
          const held = (c.authInfo?.scopes ?? []).filter((s) => s.startsWith('drive.'))
          return { ...missing, scopes: [...new Set([...held, scope])] as [string, ...string[]] }
        },
      },
      (async (args: z.infer<typeof spec.input>) => {
        try {
          if (spec.writes) throttle('mcp-write:' + me.id + ':' + agent.clientId, WRITE_RATE)
          return await actingVia(agent.clientId, () => spec.run(args))
        } catch (e) {
          return toolError(e)
        }
      }) as never,
    )
  }
}

/** A JSON result: the object as structured content and as text. */
export const json = (data: Record<string, unknown>): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  structuredContent: data,
})
/** Structured content with readable text instead of the JSON. */
export const text = (data: Record<string, unknown>, body: string | string[]): CallToolResult => ({
  content: [body].flat().map((t) => ({ type: 'text' as const, text: t })),
  structuredContent: data,
})
