# API keys plan: scoped keys for people and for the instance

**Status:** Built 2026-12-22 from Owen's brief and checked in memory only; see [API keys](api-keys.md) for how to use them. The brief set four things: keys are limited by scopes, for one person or for the whole instance; only instance keys can act as other people; MCP is a scope and takes a key for sign-in; keys replace Git access tokens, and Git is a scope. Owen later added OAuth applications for MCP if they weren't already easy. The remaining decisions below were left to the implementer.

## State before

- **REST** (`apps/web/app/api/v1/[...path]/route.ts`). `actor()` in `packages/auth/src/server.ts` accepts the desktop app's OAuth token or a browser session. Neither is limited: whoever holds it can do everything the person can. Nothing is meant for scripts.
- **MCP** (`apps/web/app/mcp/route.ts`). OAuth only, with the scopes `drive.read`, `drive.write`, `drive.share` and `sites.publish`. Clients that can't open a browser can't connect.
- **Git.** `Credential` rows hold HTTPS access tokens (`kind: token`) and SSH public keys (`kind: ssh`), each read-only or read-write. `transport()` in `packages/domain/src/git.ts` checks them. Tokens never expire.
- **Administration** (invitations, quotas, instance settings, mounted folders, all sites) is checked with `me.admin` in each operation.
- **Audit.** `Change.via` names the OAuth client a change was made through.

## Decisions

1. **Two kinds of key.** A *personal* key belongs to one person and always acts as them. An *instance* key is made and managed by administrators.
2. **Scopes.** Both kinds can hold `mcp`, `drive.read`, `drive.write`, `drive.share`, `sites.publish`, `git.read` and `git.write`. Only instance keys can hold `users.impersonate`, `instance.read`, `instance.write`, `users.write` and `mounts.write`. Scopes that make no sense without reading include it (`drive.write` adds `drive.read`, `git.write` adds `git.read`).
3. **`mcp` opens the endpoint and nothing else.** What the tools can do comes from the other scopes, as for REST. Tools a key can't use aren't listed, and no OAuth step-up is offered, because a key's scopes can't grow.
4. **Impersonation is for instance keys only.** The request names the person in `X-DevDrive-User` (handle or email). Over Git, which can't send headers easily, it's the username. The key needs `users.impersonate`, and is made for everyone or for chosen people. The request gets the person's own access, cut down to the key's scopes. Personal keys refuse the header, even with the owner's name in it.
5. **Administration and impersonation don't mix.** Administrative operations run as the administrator who made the key and refuse `X-DevDrive-User`. Impersonating an administrator doesn't give administrative operations.
6. **Denied unless listed.** `packages/domain/src/keyAccess.ts` maps each operation to a scope. Anything not in it is refused. A test fails when an operation is added without deciding.
7. **Never available to a key:** managing API keys, SSH keys, sessions and connected agents, OAuth consent, live-editing rooms, and permanent deletion (`purge`, `deleteVersion`).
8. **Published sites.** Trashing or restoring one, changing its address and pushing with `publish` all change what viewers see, so they need `sites.publish` too. A copy or move that replaces one is checked when it runs, because only then is it known what it replaces. Agents that signed in with OAuth are always refused, as `trash_item` does. A transfer also stops when the key that started it is revoked.
9. **People can see when they were impersonated.** Settings → API keys lists the instance keys that acted as you and when. Changes show "ann via Nightly backup".
10. **Lifetime.** Keys expire after 90 days unless another period or "never" is chosen. Only the SHA-256 hash is stored, and the key is shown once. An instance key stops working when its creator is no longer an administrator.
11. **Git tokens are moved, not dropped.** The migration turns each one into a personal key with the same hash and only Git scopes, so existing clones keep working. SSH keys stay, because SSH needs a key pair. The `token` operation still works for older desktop apps and makes a Git-only key.
12. **Compatibility.** Server changes are additive for older apps. The new app creates Git credentials through operations older servers lack, so there is a change file with `raises: min-server`.

13. **OAuth applications.** Clients that register themselves (Claude Code, Codex) already sign in with nothing to set up. For clients that need fixed credentials, anyone can create an application in Settings → AI agents: a name and redirect addresses give a client ID and, optionally, a secret. Everyone on the server can sign in through it, and each person still approves it on the consent screen, which says who set it up. Deleting it signs everyone out of it. The OAuth plugin accepts a secret only the one way a client registered for, so the token route turns a secret sent in the form into a Basic header and both ways work.

Out of scope: limiting a key to certain folders, and an instance-wide switch for personal keys.

## Changes

| Where | What |
| --- | --- |
| `packages/database/prisma` | `ApiKey` and `ApiKeyUse`; migration `0014_api_keys` moves Git tokens |
| `packages/contracts/src/apiKeys.ts` | Scope names, labels, implied scopes, the header name, response types |
| `packages/auth/src/keys.ts` | Finding a key, who it acts as, recording use, the MCP agent behind a key |
| `packages/domain/src/keyAccess.ts` | Operation to scope map, and the caller behind a REST request |
| `packages/domain/src/apiKeys.ts` | List, create and revoke |
| `packages/auth/src/apps.ts` | OAuth applications: list, create, delete, and the client secret in either form |
| `packages/domain/src/{items,git,activity,siteUpload,sites}.ts` | Dispatch, Git sign-in, names for `via`, upload commands, published-site check |
| `apps/web/app/{api/v1,mcp,git}` | Accept keys |
| `packages/agents` | Tools limited by a key's scopes; repository tools need `git.read` for keys |
| `packages/features` | Settings → API keys, Administration → Instance API keys; Security keeps SSH keys only |
| `docs`, `.changes` | `docs/api-keys.md`, updated pages, the change file |

## Checks

In-memory tests only: the scope map against the real operation lists, each refusal, impersonation, Git, MCP tools per scope, the routes and the settings pages. The migration was run once on an in-memory PostgreSQL (PGlite) after the earlier ones: sample tokens became Git-only keys with the same hash, SSH keys stayed, and the new tables matched the Prisma schema. It hasn't been run on a server's data.
