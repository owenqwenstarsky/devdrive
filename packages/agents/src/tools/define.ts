// How tools are declared: input and output schemas, the scope they need, annotations, and one place
// that runs every call as the agent (attribution, the write limit) and turns failures into tool errors.
import type { User } from '@prisma/client'
import type { z } from 'zod'
import {
  requireScopes,
  type CallToolResult,
  type JSONRPCRequest,
  type McpServer,
} from '@modelcontextprotocol/server'
import type { Agent } from '../../../auth/src/agents'
import type { ApiScope } from '../../../contracts/src/apiKeys'
import { isAgentScope, throttle, type AgentScope } from '../../../auth/src/server'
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
  /**
   * Scope an API key needs instead, where keys tell apart what agent sign-in doesn't. Repository tools
   * need git.read, as on the REST API.
   */
  keyScope?: ApiScope
  /** Changes something (write and share tools). Read tools are read-only and idempotent. */
  writes?: { destructive: boolean; idempotent: boolean }
  /** Reaches beyond the drive, such as publishing a page others can open. */
  openWorld?: boolean
  /**
   * A further scope some calls need, decided from their arguments as sent, before the call runs. A
   * token without it gets a step-up challenge. API keys skip this, since their scopes can't grow.
   * Arguments haven't been checked yet, so treat them with care, and recheck in `run`.
   */
  stepUp?: (args: Record<string, unknown>) => Promise<AgentScope | null>
  /** Hints for failure codes, in place of the general ones (errors.ts). */
  hints?: Record<string, string>
  run: (args: z.infer<I>) => Promise<CallToolResult>
}
export type Define = <I extends z.ZodObject>(name: string, spec: ToolSpec<I>) => void
export type Tools = (define: Define, ctx: Context) => void

/**
 * Registers tools on a server. A token without the tool's scope gets a step-up challenge for it.
 * Calls run attributed to the agent, so changes they make record it. For an API key, tools outside
 * its scopes aren't registered at all, so they are neither listed nor callable.
 */
export function registrar(server: McpServer, { me, agent }: Context): Define {
  return (name, spec) => {
    const scope = spec.scope ?? 'drive.read'
    if (agent.key && !agent.key.scopes.includes(spec.keyScope ?? scope)) return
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
          openWorldHint: spec.openWorld ?? false,
        },
        scopeChallenge: async (c) => {
          if (!c.authInfo || agent.key) return undefined
          const held = c.authInfo.scopes.filter(isAgentScope)
          const missing = await challenge(c)
          // Ask for everything the call needs at once, so the person approves once.
          const extra = spec.stepUp ? await stepUp(spec.stepUp, c.request) : null
          if (!missing && (!extra || held.includes(extra))) return undefined
          const scopes = [...new Set([...held, scope, ...(extra ? [extra] : [])])]
          return { ...missing, scopes: scopes as [string, ...string[]] }
        },
      },
      (async (args: z.infer<typeof spec.input>) => {
        try {
          if (spec.writes) throttle('mcp-write:' + me.id + ':' + agent.clientId, WRITE_RATE)
          return await actingVia(agent.clientId, () => spec.run(args))
        } catch (e) {
          return toolError(e, spec.hints)
        }
      }) as never,
    )
  }
}

/** The scope a step-up check asks for. A check that fails asks for nothing; the call then decides. */
async function stepUp(check: NonNullable<ToolSpec<z.ZodObject>['stepUp']>, request: JSONRPCRequest) {
  const args = (request.params as { arguments?: unknown } | undefined)?.arguments
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  try {
    return await check(args as Record<string, unknown>)
  } catch {
    return null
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
