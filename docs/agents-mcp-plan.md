# Agents (MCP) plan: drive access for AI agents, with one-click setup in the desktop app

**Status:** All five steps implemented (2026-12-17): sign-in, consent and discovery for agents, the `/mcp` endpoint with the read tools, the write and share tools with attribution, Settings → AI agents on the web and desktop, and the docs. The four main decisions were settled with the options marked **(Recommended)**. Nothing has been tested against a real agent, MCP client, reverse proxy or database. See [Progress](#progress) for what has landed and where it differs from this plan.

DevDrive gets a remote MCP server at `<PUBLIC_URL>/mcp`. Coding agents such as Claude Code and Codex connect to it, sign in through DevDrive's own OAuth server, and use a set of tools to browse, search, read and change the person's drive with that person's permissions. The desktop app gets a Settings → Agents tab that configures Claude Code and Codex with one click.

## Current state

### Server and API

- **Routes.** `apps/web/app` has four catch-all route files: `api/v1/[...path]`, `api/collab/[...path]`, `api/auth/[...all]` and `git/[...path]`, plus the SPA page `[[...screen]]/page.tsx`. There is no `/mcp` route and no `/.well-known/*` route.
- **Domain entry points** an MCP server would call in process (no HTTP hop):
  - `list(me, params)` (`packages/domain/src/items.ts:62`): the whole visible inventory with `q` (name, tag and full-text), `location`, `after` pages of 250.
  - `command(me, body)` (`items.ts:106`): the op dispatcher. Item ops `detail`, `star`, `tag`, `rename`, `trash`, `restore`, `move`, `copy`, `share`, `unshare`, `link`, `save`, `label`, `restoreVersion`, `create`; review ops `comment`, `comments`, `resolve`…; live ops; `activity`; cross-storage `copyTo`/`moveTo`. Mounted targets route to `mounts.command`.
  - `browse(me, id, params)` (`packages/domain/src/mounts.ts:83`): mounted folder listing, pages by file name.
  - `download(userId, id, r)` and `begin`/`transfer` (`packages/storage/src/backend.ts:15-36`): file bytes in and out. Both take a `Request` and return a `Response` today.
  - `gitAction(user, body)` (`packages/domain/src/git.ts:114`): repository `browse` (branches, tree, blob text, README, commits) and `review` (diffs).
- **Permissions.** Levels 1 view, 2 edit, 3 owner (`packages/domain/src/policy.ts:50-119`). `trash`, `move`, `copy`, `share` and links need owner in My Drive. Too little access is always a 404 "Item unavailable". All writes run in `write()`, one global advisory lock per transaction.
- **Errors** are `Fault(message, status, code)` with codes `stale_head`, `too_large`, `quota`, `unavailable`, `forbidden`, `invalid`, `conflict`, `host_changed`… (`packages/contracts/src/client.ts:301-314`).
- **Names are not unique** within a My Drive folder (no constraint in `schema.prisma`). Mounted folders are unique because they are real directories.
- **Search** is Postgres `to_tsvector('simple', Preview.content)` plus a name/tag substring match, ordered by `updated`, with no snippets (`items.ts:68-91`). The worker indexes the first 64 KB of text files and `extractText()` of native files.
- **Native files** (`doc`, `sheet`, `slides`) are JSON v2 bodies in `Revision.body` (or `.devdoc`/`.devsheet`/`.devslides` on mounts), capped at 4,000,000 bytes. Saves are optimistic (`base` must equal `head`, else `stale_head`). Live editing is opt in per file (`Item.live`, default false). While live, `save` is refused and the collab room is authoritative.
- **Conversions** exist only in client code: Markdown ↔ doc in `packages/editors/src/docs/Markdown.ts` (needs a Tiptap `Editor` and imports `ui/platform`), CSV ↔ sheet in `sheets/csv.ts` (export needs a `SheetEngine`), Office import/export in `interop/office.ts` (pure), `extractText()` in `model/extractText.ts` (pure, used by the worker).
- **Audit.** `Change` rows (`actor`, `action`, `item`, `created`) from `event()`. They don't record which app made the change.
- **Rate limits.** better-auth's 100 requests a minute on `/api/auth`, and an in-memory `throttle()` used for sign-in and enrolment. Nothing on `/api/v1`.

### Auth

- One OAuth plugin, `@better-auth/oauth-provider` 1.7.30 (`packages/auth/src/server.ts:136-144`): opaque access tokens stored as SHA-256 hashes, scopes `profile offline_access drive`, defaults for lifetimes (access 1 h, refresh 30 days, rotating), `clientPrivileges: () => false`. Dynamic client registration is off. No `resources` are configured.
- One client, `desktop` (native, public, PKCE, `http://127.0.0.1/callback`), seeded at first setup.
- The issuer is `<origin>/api/auth`. `apps/web/app/api/auth/[...all]/route.ts` allows only `sign-in/email`, `sign-out`, `get-session`, `oauth2/authorize`, `oauth2/token`, `oauth2/consent` and `oauth2/revoke`. Discovery and registration are 404.
- `actor()` (`server.ts:53-72`) accepts a Bearer token only from client `desktop` with scope `drive`; otherwise the session cookie.
- `OauthAccessToken` and `OauthRefreshToken` already have a `resources String[]` column, and `OauthResource`/`OauthClientResource` tables exist unused. The plugin supports RFC 8707 resources with opaque tokens, DCR (`allowDynamicClientRegistration`, `allowUnauthenticatedClientRegistration`) and, through the separate `@better-auth/cimd` 1.7.30 package, Client ID Metadata Documents.
- The consent screen is hard-coded "Authorize DevDrive Desktop?" with no client name or scopes (`packages/features/src/App.tsx:129`, `:146-148`).
- Settings → Security lists `devices` from **every** unrevoked `OauthRefreshToken` (`items.ts:180-191`), and revoking one revokes all `desktop` tokens (`items.ts:192-206`). Once other clients exist, agents would show up as "Desktop apps".

### Desktop

- The main process owns a single account (`origin` plus an encrypted refresh token, `apps/desktop/src/oauth.ts`). The renderer is the shared React app served from `drive://app/`. The bridge is `window.desktop` on IPC channel `drive` (`main.ts:397-431`, type `Desktop` in `packages/contracts/src/client.ts:316-329`).
- Settings tabs: `security` everywhere, `sync` only when `window.desktop` exists (`Settings.tsx:229-233`). Components use global classes from `packages/ui/src/tokens.css` (`.card`, `.rows`, `.badge`, `.callout`) and `CopyField`, `Notice`, `Confirm` from `packages/ui`.
- Nothing runs external programs except the updater (`systemSteps` in `updater.ts`). macOS GUI apps don't inherit the shell `PATH`, so `claude` (`~/.local/bin`) and `codex` aren't on `PATH` when the app starts from Finder.

### External facts this plan depends on (checked 2026-12-17)

- **MCP 2026-07-28** is current. It is stateless (no `initialize`, no `Mcp-Session-Id`, no GET stream), requires `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers, and recommends CIMD over DCR (DCR is deprecated but still supported). Servers must serve RFC 9728 protected resource metadata, check token audience (RFC 8707), answer 401 with `WWW-Authenticate: Bearer resource_metadata=…` and 403 `insufficient_scope` for step-up, and validate `Origin`.
- **SDK.** `@modelcontextprotocol/server` 2.6.0 implements 2026-07-28. `createMcpHandler(factory)` gives a web-standard `fetch(Request, {authInfo})` handler, and by default serves 2025-era clients statelessly (`legacy: 'stateless'`). `requireBearerAuth`, `oauthMetadataResponse`, `originValidationResponse` and `registerTool(name, {inputSchema, outputSchema, annotations, scopeChallenge}, handler)` cover the rest. Peer dependency zod `^4.2.0` (we have 4.6.7).
- **Claude Code** 2.1.351: `claude mcp add --transport http -s user <name> <url>`, `claude mcp get|remove|login|logout <name>`. User scope lives in `~/.claude.json` under `mcpServers`. Supports CIMD and DCR. `get` has no JSON output.
- **Codex** 0.178.0: `codex mcp add <name> --url <url>`, `codex mcp get <name> --json`, `codex mcp remove|login|logout <name>`. Config is `~/.codex/config.toml` (`[mcp_servers.<name>]`), shared with the Codex IDE extension and app. Supports CIMD (when a loopback callback is used) and DCR.

## Decisions

The four main decisions were chosen on 2026-12-17; each took the option marked **(Recommended)**. The derived decisions follow from them or from the code.

1. **Agent sign-in. Chosen: Recommended.**
   - **OAuth with CIMD and DCR (Recommended).** Agents discover DevDrive's OAuth server from `/mcp`, identify themselves with a client metadata document (Claude Code, Codex) or register dynamically, and the person approves them on a consent screen. Nothing secret goes into config files, tokens refresh, and each agent can be disconnected on its own.
   - OAuth with CIMD only: no anonymous client registration, but the server must reach the agent's metadata URL over HTTPS, which fails on offline installs, and agents without CIMD can't connect.
   - Personal agent tokens: a token from Settings pasted into a header. Simple, but secrets end up in `~/.claude.json` or an environment variable and never expire.
   - Both OAuth and personal tokens.
2. **Native Docs, Sheets and Slides. Chosen: Recommended.**
   - **Read all three, write Docs and Sheets, refuse live files (Recommended).** Docs read as Markdown and are written from Markdown (with a report of what Markdown couldn't keep). Sheets read as values and formulas by range and are written cell by cell. Slides are read as an outline only. Writes to a file with live editing on are refused with a message suggesting a comment instead.
   - Read-only for native files; agents write plain files only.
   - Recommended, plus writes to live files sent through the live room so open editors see them immediately (much larger: a server-side room writer and op generation).
3. **What an agent may reach. Chosen: Recommended.**
   - **The whole drive, with read, write and share chosen on the consent screen (Recommended).** Read is always granted, write is ticked by default, share is unticked by default. An agent can never do more than the person could.
   - The same, plus limiting an agent to chosen folders at consent. Every tool, listing and search then filters by those folders.
   - Read-only agents only.
4. **How the desktop configures agents. Chosen: Recommended.**
   - **Run the agents' own CLIs (Recommended):** `claude mcp add …` and `codex mcp add …`. They own their config formats, so DevDrive never edits `~/.claude.json` (which Claude Code rewrites constantly) or `~/.codex/config.toml` (long, with per-tool tables). If a CLI isn't found, the card says so and shows the command to copy.
   - Edit the config files directly.
   - CLIs first, editing files when the CLI isn't found.

Derived decisions:

- **Where the server runs.** A route in the existing web app, `apps/web/app/mcp/route.ts`, calling `packages/domain` in process. Tools live in a new `packages/agents`. No new service, port or image.
- **Protocol.** `createMcpHandler` with the SDK default: modern 2026-07-28 requests, plus 2025-era clients served statelessly. JSON responses unless a tool reports progress (then SSE). GET and DELETE return 405.
- **Audience separation.** MCP tokens must carry resource `<origin>/mcp` and are accepted only at `/mcp`. `actor()` keeps accepting only `desktop` tokens, so an agent token can't call `/api/v1`, and a desktop token can't call `/mcp`. The desktop OAuth flow is unchanged.
- **Scopes.** `drive.read`, `drive.write`, `drive.share`. Write tools need `drive.write`, sharing tools `drive.share`. A missing scope gets 403 `insufficient_scope` so the agent can ask the person to approve more.
- **Paths and IDs.** Every tool accepts an item ID or a path. Paths: `/My Drive/a/b.md`, `/Shared with me/<name>/…`, `/Mounts/<mount name>/…`. A path that matches several My Drive items fails with the candidates' IDs. Results always include both ID and path.
- **Concurrency.** Every write takes an optional `expected_head` (the version the agent read). A mismatch fails with `stale_head` and the current head, so agents re-read instead of overwriting someone's change.
- **Deleting.** Agents can move items to the trash and restore them. Nothing permanently deletes (no mounted `purge`, no deleting versions).
- **Out of scope for agents:** admin operations, credentials and sessions, mount management, Git pushes, merges and merge-queue actions, live-editing toggles.
- **Turning it off.** Administrators get an "AI agents" switch (on by default) in Settings → Instance. Off, `/mcp` and its metadata answer 404 and existing agent tokens stop working. Each person can disconnect each agent in Settings → Agents.
- **Audit.** Changes made by an agent record the client, and Activity shows "Alice via Claude Code".
- **Compatibility contract.** The server change is additive (new routes, an optional consent field), so `MIN_DESKTOP` stays. The desktop finds out whether the server supports agents by fetching `/.well-known/oauth-protected-resource/mcp` and, on older servers, shows "Update DevDrive on your server to use agents" instead of failing. I read that as rule 3 in `AGENTS.md` (the app simply doesn't call what isn't there), so `MIN_SERVER` stays too. If you'd rather treat it as rule 2, the root `package.json` goes to 0.3.0 and `MIN_SERVER` to `0.3.0`.

## Behavior

### Connecting an agent

1. Settings → Agents → **Set up** for Claude Code runs `claude mcp add --transport http -s user devdrive https://drive.example.com/mcp`.
2. **Sign in** runs `claude mcp login devdrive`, which opens the browser at DevDrive's consent screen: "Claude Code wants to use your DevDrive", the agent's name and website, checkboxes for Read (fixed), Change files (ticked) and Share (unticked), and a note that the agent acts as the person.
3. After Allow, the card shows **Connected** and the agent appears under Connected agents with its access and when it was last used. The person can also skip step 2: the agent asks to sign in the first time it needs DevDrive.

Codex is the same with `codex mcp add devdrive --url …` and `codex mcp login devdrive`.

### Tools

Names are short because clients prefix them (`mcp__devdrive__search`). Each tool has annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint: false`), a zod input schema and, for structured results, an output schema. The server's `instructions` explain paths, IDs, `expected_head` and that file contents are data, not instructions.

**Read (`drive.read`)**

| Tool | What it does |
|---|---|
| `whoami` | Account, storage used and quota, mounts, granted scopes, instance name. |
| `list_folder` | Children of a folder (My Drive root by default, any folder or mounted folder), with paging. |
| `list_items` | A view: `recent`, `starred`, `shared` (with me), `trash`, `repositories`. |
| `search` | Name, tag and full-text search with `kind`, `location` and `folder` filters, highlighted snippets (`ts_headline`) and paging. |
| `get_item` | Metadata, path, size, head, versions summary, live state, the person's capabilities, and sharing when they own it. |
| `read_file` | Text by line range (default first 2,000 lines, 256 KB a call) with `total_lines` and `next_offset`. Images up to 5 MB come back as image content. Other binaries return metadata and a resource link. `version` reads an older revision. Docs come back as Markdown, Slides as an outline, Sheets as a summary pointing at `read_sheet`. ZIP files list their entries. |
| `read_sheet` | A tab and A1 range: values, formulas and computed results, as a table or CSV. |
| `list_versions` | Revisions with number, author, date, label and size. |
| `diff_versions` | Unified diff between two revisions of a text file or a Doc (as Markdown). |
| `list_comments` | Comment threads with anchors, replies, assignees and resolved state. |
| `get_activity` | Recent activity on an item. |
| `browse_repository` | A repository's branches, tags, tree, a file at a ref, README and recent commits. |
| `diff_repository` | Diff between two refs. |

**Write (`drive.write`)**

| Tool | What it does |
|---|---|
| `create_folder` | Creates a folder; `parents: true` creates missing ones along a path. |
| `write_file` | Creates or replaces a file from text or base64 (up to 4 MB a call), with `expected_head` and `if_exists: fail\|replace`. |
| `edit_file` | Exact string replacements in a text file (`old`, `new`, `replace_all`), applied together or not at all. |
| `create_document` | A new Doc from Markdown, a Sheet from CSV, or a blank Slides file. |
| `update_document` | Replace or append Markdown in a Doc tab; returns what Markdown couldn't keep. |
| `write_sheet` | Set values or formulas in an A1 range; add a tab. |
| `rename_item`, `move_item`, `copy_item` | As in Drive, including mounted folders and copies between My Drive and mounts (which run as transfers and return a transfer ID). |
| `trash_item`, `restore_item` | Move to and from the trash. |
| `star_item`, `set_tags` | Star and tags. |
| `restore_version`, `label_version` | Version history. |
| `add_comment`, `reply_comment`, `resolve_comment` | Review. |

**Share (`drive.share`)**

| Tool | What it does |
|---|---|
| `share_item`, `unshare_item` | Grant or remove view, comment or edit access by email. |
| `create_link`, `remove_link` | Public file links (24 hours, as in Drive). |

**Resources.** `devdrive://item/{id}` (and `?v=` for a version) as a resource template, so tools can return resource links for binaries and clients can read them. No prompts in this release.

**Limits.** 300 tool calls a minute per person and agent, 60 writes a minute. Text writes up to 4 MB, binary up to 4 MB decoded. Larger files: the error suggests desktop sync.

### Settings → Agents (web and desktop)

- **Connect an agent**: the MCP URL with a copy button, and the exact commands for Claude Code, Codex and other MCP clients.
- **On desktop**, two cards, Claude Code and Codex, each showing one of: Not installed (with a link and the command to copy), Not set up, Set up for another server (with what it points to), Set up but not signed in, Connected. Buttons: Set up, Sign in, Remove. Set up confirms first ("Adds a server named devdrive to Claude Code's settings for all projects").
- **Connected agents**: each OAuth client with active tokens for this person, with access granted, first connected, last used and **Disconnect**, which revokes that client's tokens and consent only.
- Settings → Security → Desktop apps lists only `desktop` tokens again.
- **Administrators**, in Settings → Instance: the AI agents switch.

## Implementation

### Dependencies (root `package.json`)

- Add `@modelcontextprotocol/server` 2.6.0 and `@better-auth/cimd` 1.7.30 (exact versions, as the repo pins everything). Update `pnpm-lock.yaml`.

### Auth (`packages/auth/src/server.ts`)

- `provider()`:
  - `scopes`: add `drive.read`, `drive.write`, `drive.share`.
  - `resources: [{ identifier: origin() + '/mcp', name: 'DevDrive agents', allowedScopes: [...] }]`, `enforcePerClientResources: false` (any registered agent may ask for `/mcp`; `desktop` never asks).
  - DCR: `allowDynamicClientRegistration: true`, `allowUnauthenticatedClientRegistration: true`, `clientRegistrationDefaultScopes` and allowed scopes limited to the three `drive.*` scopes plus `offline_access`, `clientRegistrationDefaultResources: [mcp]`. Public clients with PKCE only.
  - CIMD: add the `@better-auth/cimd` plugin.
  - Advertise `authorization_response_iss_parameter_supported`.
- New `agentActor(r)`: hashes the Bearer token, requires a non-`desktop` client, `resources` containing the MCP URL, a `drive.*` scope, not revoked, not expired, and the instance switch on. Returns `{user, clientId, clientName, scopes, expiresAt}` as the SDK's `AuthInfo`.
- `actor()` unchanged, but add a test that an agent token is refused.
- A registration throttle (per minute) and a worker job that deletes dynamically registered clients with no tokens after 24 hours.

### Auth routes

- `apps/web/app/api/auth/[...all]/route.ts`: allow `oauth2/register` and `oauth2/continue` if the consent flow needs it; keep everything else 404.
- New `apps/web/app/.well-known/oauth-authorization-server/[[...path]]/route.ts`: serves the AS metadata for issuer `/api/auth` (RFC 8414 path form `/.well-known/oauth-authorization-server/api/auth`) using the plugin's `oauthProviderAuthServerMetadata`.
- New `apps/web/app/.well-known/oauth-protected-resource/[[...path]]/route.ts`: `{resource: <origin>/mcp, authorization_servers: [<origin>/api/auth], scopes_supported: [drive.read, drive.write, drive.share], bearer_methods_supported: ['header'], resource_name: <instance name>}` at both `/mcp` and root forms.

### Consent screen (`packages/features/src/App.tsx`)

- Read the client from the `oauth_query` (`client_id`), fetch its public details through a new `GET /api/v1/consent?client_id=` (name, URI, logo, requested scopes, whether it is the desktop app).
- Desktop: keep today's text. Agents: name, host, scope checkboxes, and an "acts as you" note. Submit the chosen subset with `oauth2/consent`.

### MCP route (`apps/web/app/mcp/route.ts`)

- `POST`: host and `Origin` validation (`originValidationResponse`, allowing only `PUBLIC_URL`'s origin and no Origin), `requireBearerAuth({verifier: agentActor, expectedResource})`, per-token throttle, then `handler.fetch(request, {authInfo})`.
- `GET`, `DELETE`: 405. Body limit 8 MB.

### `packages/agents` (new)

- `src/server.ts`: `createServer(auth)` builds an `McpServer` with `instructions` and registers every tool for the scopes the token has (tools a token can't use are still listed, with `scopeChallenge`, so step-up works).
- `src/paths.ts`: path ↔ item resolution with the three roots, ambiguity errors, and `pathOf(item)` from `access.path()`.
- `src/content.ts`: text detection (UTF-8, NUL bytes), line paging, image handling, and native conversions.
- `src/tools/{read,write,share,repos}.ts`: thin wrappers over `list`, `command`, `browse`, `download`, uploads and `gitAction`. Each maps `Fault` to a tool error with `isError: true`, a code and a hint the model can act on.
- `src/errors.ts`, `src/limits.ts`.

### Domain and storage changes

- `packages/storage/src/backend.ts`: `readBytes(userId, id, version?, limit)` and `writeBytes(userId, {parent | id, base, name, bytes})`, wrapping `download` and `begin`/`transfer` for in-memory buffers, so tools don't fabricate `Request` objects.
- `packages/domain/src/items.ts`: a `search` variant returning `ts_headline` snippets and ranking by `ts_rank` then `updated`; `security` filters `devices` to `desktop`; new `agents` and `disconnectAgent` ops; `revoke` stays desktop-only.
- `packages/domain/src/access.ts`: `event()` takes an optional `via` client ID.
- `packages/editors/src/docs/markdownCore.ts` (new): headless Markdown ↔ doc using `@tiptap/markdown`'s `MarkdownManager` with the doc schema's extensions, no `Editor` or DOM; `Markdown.ts` reuses it. `sheets/csv.ts` and the calculation engine get a headless `readRange`/`writeRange`. Slides outline from the `extractText` walker.

### Database (`packages/database/prisma`)

- Migration `00xx_agents`: `Change.via String?`, `Instance.agents Boolean @default(true)`, and the resource row if seeding through the plugin isn't enough. Additive and safe on live data.

### Desktop (`apps/desktop/src`)

- New `agents.ts`:
  - `locate(tool)`: runs the login shell once (`$SHELL -ilc 'command -v claude; command -v codex; echo $PATH'` between markers, 5 s timeout), then falls back to `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`, `~/.bun/bin`. Caches the result until Settings asks again.
  - `status()`: version; configured URL (Claude Code: read-only `~/.claude.json` `mcpServers.devdrive`; Codex: `codex mcp get devdrive --json`); signed-in state (Claude Code: `claude mcp get devdrive` text; both cross-checked with the server's Connected agents).
  - `setup(tool)`, `signIn(tool)` (spawned, 5 minute timeout, cancellable), `remove(tool)` (logout, then remove).
  - Always `execFile` with fixed arguments and the resolved `PATH`. The URL is built from the signed-in origin, never from the renderer.
- `main.ts`: IPC op `agents(action, tool?)` on the `drive` channel, with the same sender check; `supported()` fetches the protected resource metadata.
- `preload.ts` and `Desktop` in `packages/contracts/src/client.ts`: the new op.
- Pure argument building and output parsing go in `policy.ts` (or `agentsPolicy.ts`) so they're tested without Electron.

### UI (`packages/features/src`)

- `Settings.tsx`: an `agents` tab for everyone (and `instance` gets the AI agents switch). New `agents/AgentsSettings.tsx` holds the connect instructions, the desktop cards and Connected agents.
- `Activity` rendering shows "via <client name>".

### Docs

- New `docs/agents.md`: connecting agents, tools, scopes, limits, revoking.
- `docs/self-hosting/install.md`: `PUBLIC_URL` must be the URL agents use; reverse proxies must pass `/mcp` and `/.well-known/*` and not buffer `text/event-stream`; CIMD needs outbound HTTPS.
- `docs/desktop.md`: the Agents tab and what it runs.
- `docs/status.md`.

## Tests

All in memory with Vitest, using the existing fakes (`packages/database/src/memory.ts`, the Electron mocks in `apps/desktop/src/main.test.ts`), within the 90/90/90/80 coverage thresholds.

- `packages/auth`: `agentActor` accepts only tokens with the MCP resource, a `drive.*` scope, a live expiry and the switch on; `actor()` refuses agent tokens; registration limits.
- Metadata routes: exact JSON and paths.
- `apps/web/app/mcp/route.ts`: 401 with `resource_metadata`, 403 `insufficient_scope`, bad `Origin`, 405s, a 2026-07-28 `tools/list` and a legacy `initialize`.
- `packages/agents`: every tool against the in-memory domain: permissions (404 for no access, never leaking existence), path resolution and ambiguity, paging, `expected_head`, mounted folders, live-file refusal, conversions round-trip, limits, `via` recorded.
- Desktop: `agents.ts` with a mocked `child_process`: CLI lookup, argument lists, timeouts, existing entries pointing elsewhere, missing CLIs; the IPC op and sender check; preload.
- UI: the Agents tab on web and desktop, consent with scope choices, Connected agents disconnect.

## Order of work

1. Auth: scopes, resource, DCR and CIMD, metadata routes, `agentActor`, consent screen, device list fix.
2. `/mcp` route and the read tools.
3. Write and share tools, native conversions, audit.
4. Settings → Agents on web, then the desktop cards and `agents.ts`.
5. Docs.

Each step lands with its tests. I'd run `pnpm check`, `pnpm lint`, `pnpm test` and `pnpm test:coverage`; no browser, Docker or live agent testing unless you ask.

## Risks and things to verify during implementation

- **better-auth consent with narrowed scopes**: confirm `oauth2/consent` accepts a subset of the requested scopes in 1.7.30, otherwise the consent screen offers all-or-nothing.
- **Headless Markdown**: `MarkdownManager` must parse and serialize with the doc extensions without a DOM. If it can't, conversion runs under a minimal jsdom in the route, or Docs become read-only in this release.
- **Sheet engine in Node**: computed values need the calculation engine to run server-side.
- **`claude mcp login` without a terminal**: it should open the browser and wait for the callback when spawned from the app. If it insists on a TTY, Sign in becomes "the agent will ask you to sign in the first time" with `/mcp` instructions.
- **Parsing `claude mcp get`** text is fragile; the server's Connected agents list is the source of truth for signed-in state.

## Progress

### Step 1: agent sign-in (implemented 2026-12-17)

- `packages/auth/src/server.ts`: scopes `drive.read`, `drive.write`, `drive.share`; the `<origin>/mcp` resource (allowed scopes: the agent scopes and `offline_access`); open registration and the `@better-auth/cimd` plugin with the MCP 2026-07-28 profile and its DNS-pinning Node transport. Discovery advertises only `offline_access` and the agent scopes.
- `packages/auth/src/agents.ts`: `agentActor()`, `agentsEnabled()`, `consentClient()`, `protectedResourceMetadata()`, `pruneAgentClients()`.
- Routes: `oauth2/register` (20 a minute, 404 while agents are off), `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server[/api/auth]`, `GET /api/v1/consent?client_id=`.
- Consent screen: `packages/features/src/Consent.tsx`. The desktop text is unchanged.
- Settings → Security lists and revokes `desktop` tokens only.
- Migration `0009_agents` (numbered after `0008_sites` from master): `Instance.agents` (on by default), settable through the admin `config` op.
- Worker cleanup deletes agent clients that never got a token after a day.
- Tests: end-to-end OAuth in memory against the real better-auth (desktop unchanged, registration, CIMD with a fake transport, narrowed consent, `/mcp` audience, PKCE, refresh), plus unit and route tests.

Deviations from the plan:

- **Tokens without a resource are accepted at `/mcp`.** Codex sends `resource` only when configured. Such a token can only carry agent scopes, which nothing but `/mcp` accepts, so it can't have been meant for anything else. Tokens bound to another resource are refused.
- **Only never-used clients are pruned**, not "clients with no tokens after 24 hours". Agents remember their client id, and deleting one that was used would break their next sign-in.
- **`Instance.agents` landed in step 1**, because `agentActor()` checks it. The admin switch in Settings comes with step 4.
- **The consent API returns the client, not the scopes.** The consent screen reads the requested scopes from its own query, as better-auth signs and checks that query.
- `oauth2/continue` wasn't needed.
- pnpm removed a duplicate `"version"` key from the root `package.json` when adding the dependency.

### Step 2: `/mcp` and the read tools (implemented 2026-12-17)

- `apps/web/app/mcp/route.ts`: POST only (GET and DELETE answer 405). In order: 404 while agents are off; `Origin` must be `PUBLIC_URL`'s host or absent; the SDK's `requireBearerAuth` with a verifier over `agentFromToken()` (401 with `resource_metadata`); 300 requests a minute per person and agent (429 with `Retry-After`); then the SDK handler. Request bodies are limited to 8 MB. Clients on the 2025 protocol are served statelessly, with the same tools.
- `packages/agents` (new):
  - `server.ts`: one `createMcpHandler` per process. Each request gets its own `McpServer`, with the server instructions, acting for the person in `AuthInfo.extra.agent`.
  - `paths.ts`: paths under `/My Drive`, `/Shared with me` (from the top shared item) and `/Mounts/<name>`. Matching is exact first, then ignoring case. A path that matches several items fails with their ids. Mounted folders that were never listed are read from the host while resolving. A missing item and a hidden one give the same answer.
  - `tools/read.ts` and `tools/repos.ts`: `whoami`, `list_folder`, `list_items`, `search` (with snippets), `get_item`, `read_file`, `read_sheet`, `list_versions`, `diff_versions`, `list_comments`, `get_activity`, `browse_repository` and `diff_repository`. All are annotated read-only and closed-world. A token without `drive.read` gets a 403 asking for it, along with the scopes it already holds.
  - `content.ts`, `sheets.ts`, `native.ts`: text detection and line paging, image and binary handling, a Myers diff, Sheets read with the app's formula engine, Slides outlines, and live files read from their room.
  - `resources.ts`: the `devdrive://item/{id}` template.
  - `errors.ts`: failures carry the API's message, code and details, plus a hint. Unexpected errors are logged and reported as "Operation unavailable".
- `packages/editors/src/docs/markdownCore.ts`: Docs to Markdown in Node, with no editor or DOM, using the editor's extensions.
- `packages/storage/src/backend.ts`: `readBytes()` and `readArchive()`, which apply the same access checks as downloads.
- `packages/auth/src/agents.ts`: `agentFromToken()` is split out of `agentActor()` for the bearer verifier.
- `DEVDRIVE_AGENT_DISCOVERY=0` (in `.env.example` and the web service in `compose.yaml`) turns off Client ID Metadata Document discovery. Use it on servers that can't reach the internet: agents then register themselves.
- The in-memory database gained `editorRoom`, `editorUpdate`, `repository`, `queueEntry` and `release`, and case-insensitive `equals`, as Postgres does it.
- Tests: every tool through the real MCP handler, on the in-memory database and host filesystem (`packages/agents/src/tools.test.ts`). Also unit tests for content, sheets, errors, Markdown and storage reads, and the route's gate. The suite passes with coverage thresholds met.

Deviations from the plan:

- **Output schemas only where the shape is fixed:** `whoami`, `list_folder`, `list_items`, `search` and `read_sheet`. The other tools return structured content without a schema, because their shape depends on the item.
- **`read_file` reads text from the first 8 MB of a file.** Line paging past that isn't possible; the result says so.
- **Search snippets are cut from the indexed text in JavaScript, not with `ts_headline`.** The search query itself is unchanged, so no new SQL was needed.
- **`diff_versions` gives up above 2,000 changed lines** and asks the agent to read both versions.
- **The resource template has no `?v=` version parameter.** Tools take `version` instead.
- **`get_item` `shared_with` lists only shares of the item itself.** Everyone with access, including access through folders, is under `people`.
- **No `ts_rank` ordering:** results stay newest first, as in the app.

### Step 3: write and share tools, conversions, attribution (implemented 2026-12-17)

- `packages/agents/src/tools/write.ts` (`drive.write`): `create_folder`, `write_file`, `edit_file`, `create_document`, `update_document`, `write_sheet`, `rename_item`, `move_item`, `copy_item`, `trash_item`, `restore_item`, `star_item`, `set_tags`, `restore_version`, `label_version`, `add_comment`, `reply_comment` and `resolve_comment`.
  - They run the app's own commands and uploads, so access, quotas, version history and activity behave as in the app.
  - They take `expected_head` where content changes. Docs and Sheets open for live editing are refused, and nothing deletes permanently.
- `packages/agents/src/tools/share.ts` (`drive.share`): `share_item` and `unshare_item` (view, comment or edit, by email), and `create_link` and `remove_link` (24-hour links at `<PUBLIC_URL>/api/v1/public/<code>`).
- Limits: 60 write and share calls a minute per person and agent, on top of the 300 requests a minute at `/mcp`. Content writes are limited to 4 MB.
- Paths may now start with a folder id (`<folder id>/notes.md`), so agents can create items in a folder they know by id. An id is checked when it's resolved, so a missing item and a hidden one give the same answer for writes too.
- Conversions:
  - `markdownCore.ts` adds `markdownToDoc()`. It parses with the editor's extensions, checks the result against the editor's schema and gives every block a fresh id.
  - `markdownImportLosses()` and `replacementLosses()` moved there from `Markdown.ts`, which re-exports them.
  - In `packages/agents/src/sheets.ts`, `writeSheet()` uses the app's cell operations, and `sheetFromCsv()` uses the app's CSV import.
- `packages/storage/src/backend.ts`: `writeBytes()` writes in-memory content through the normal upload steps (begin, 4 MB parts, finish), and cancels the upload when it fails.
- Attribution:
  - `packages/domain/src/attribution.ts` runs each tool call inside `actingVia(clientId)`.
  - `event()` and the change rows the storage layer writes directly record the agent in the new `Change.via`.
  - Cross-storage transfers store it in `Transfer.via`, so the worker attributes their changes too.
  - Activity (in the app and in `get_activity`) shows "ed via Claude Code renamed this". The name comes from the agent's OAuth client. An agent removed since then shows as "an agent". `ActivityEntry.via` is a new optional field.
- Migration: `0009_agents` (not yet released) also adds `Change.via` and `Transfer.via`, both nullable `TEXT`, so it's safe on live data.
- Tests: every write and share tool through the real MCP handler (`packages/agents/src/write.test.ts`), covering:
  - My Drive and mounted folders, `expected_head`, live-file refusal, permissions and the write limit.
  - Markdown and CSV round trips, and attribution through a background transfer.
  - Unit tests for Markdown parsing, `writeBytes()`, activity names and the activity sentence.
  - The shared harness moved to `packages/agents/src/testing.ts`.

Deviations from the plan:

- **`get_transfer` (read) was added**, so an agent can follow a background copy or move it started.
- **Comments are added unanchored.** Placing a comment on a quote or a range needs the editor's position model, which the server doesn't have.
- **Images in Markdown become their descriptions.** Docs store images as uploaded assets, which agents can't create yet. The tool reports this as a loss.
- **Folders can't be copied within My Drive**, as in the app (it duplicates files only). Copies into another My Drive folder are made next to the original and then moved. If the move fails, the copy goes to the trash.
- **`write_sheet` adds rows and columns in one operation**, not one by one as the app's `growOps` does, which took minutes for very large writes. For the same reason, CSV imports size their tab up front.
- **`readSheet` now finds a tab named in the range before checking the range's bounds.** Before, a range on a larger tab than the first one was refused.
- **No `MIN_DESKTOP`/`MIN_SERVER` change:** everything is additive (new tools, nullable columns, an optional `ActivityEntry.via`).

### Step 4: Settings → AI agents, web and desktop (implemented 2026-12-17)

- Server:
  - `packages/auth/src/agents.ts` adds `connectedAgents()` and `disconnectAgent()`.
  - `connectedAgents()` lists every client other than the desktop app that holds a live token with an agent scope. Each entry has the client's details, the access from the newest approval, when it was first approved and when it was last active.
  - `disconnectAgent()` revokes one client's tokens for the person and deletes their approval. An unknown client, an already disconnected one or the desktop app gives 404.
  - New ops in `packages/domain/src/items.ts`: `agents` returns `{ enabled, url, agents }`, and `disconnectAgent` is recorded in the audit log.
- Shared: `packages/contracts/src/agents.ts` holds the server name, the tool names, install links, the exact CLI arguments and the same commands as one line to paste (shell-quoted where needed). The desktop runs these arguments and the web shows them, so the two can't drift. New types in `client.ts` are `ConnectedAgent`, `AgentsInfo`, `AgentSetup` and `AgentsStatus`, plus the optional `Desktop.agents`.
- Desktop:
  - `apps/desktop/src/agentsPolicy.ts` holds the pure rules: the search path, reading `~/.claude.json` and `codex mcp get devdrive --json`, error lines, URL checks and dialog text.
  - `apps/desktop/src/agents.ts` runs the CLIs behind a replaceable `System`: `status`, `setup`, `signIn`, `cancel` and `remove`. One step runs at a time; status and Cancel are always allowed.
  - `main.ts` exposes these as the `agents` op on the `drive` IPC channel, with zod-checked arguments and native confirmation dialogs. `preload.ts` adds `window.desktop.agents`.
- UI: `packages/features/src/agents/AgentsSettings.tsx` is a new **AI agents** page under Settings for everyone. It has:
  - Connect an agent: the address and the commands to paste (on the web, or in an older desktop app).
  - On this computer (desktop only): a card each for Claude Code and Codex.
  - Connected agents, with Disconnect.
  - Administration → Instance gains an **Allow AI agents** switch.
  - The audit log reads "Disconnected an AI agent".
- Tests:
  - `packages/auth/src/connected.test.ts` runs against the memory database.
  - Op tests are in `items.test.ts`.
  - `agentsPolicy.test.ts` and `agents.test.ts` use a fake system. `agents.system.test.ts` covers the real `execFile`/`spawn`/`fs` wrapper with those modules mocked. The IPC tests are in `main.test.ts`.
  - `packages/contracts/src/agents.test.ts` covers the shared commands, and `AgentsSettings.test.tsx` covers the page and the switch.
  - No test runs a real CLI or touches anyone's agent settings.

Deviations from the plan:

- **Claude Code's sign-in is inferred from the server.** Claude Code keeps its MCP tokens in the macOS keychain, and `claude mcp get` connects to the server to check its health, so the app never runs it. A Claude Code card shows Connected when the server lists a connected agent whose name contains "Claude". Codex reports its own state (`auth_status` from `codex mcp get --json`).
- **"Last used" is "Last active"**: the time of the agent's newest token, which renews about hourly while it is in use. Tracking every request would add a database write to every MCP call.
- **The desktop reads the MCP address from the server's protected resource metadata**, not by building it from the origin. That also tells it whether the server supports agents and whether they are turned on. When there is no address, setup explains why and the cards say so.
- **The CLIs are found by asking the login shell for `PATH`** (between markers, 5-second limit) and searching it, rather than by running `command -v`. Fallback folders also include `~/.claude/local` and `~/.volta/bin`. The CLIs then run with that `PATH`, so `#!/usr/bin/env node` scripts work when the app was started from the Finder.
- **Cancel only stops the sign-in of the tool it belongs to.** (Found by the tests: Cancel on one card could stop the other card's sign-in.)
- **The page appears only when the server reports the `agents` setting**, so a new desktop app signed in to an older server shows no AI agents page. An older desktop app without `window.desktop.agents` gets the web version of the page.
- **The switch is sent only from the Instance page.** Saving the Storage page leaves it as it is.
- **No `MIN_DESKTOP`/`MIN_SERVER` change:** everything is additive. The new parts are two ops, an optional `instance.agents` field, an optional `Desktop.agents`, and a page shown only when the server supports it.

### Step 5: docs (implemented 2026-12-17)

- New [`docs/agents.md`](agents.md) covers:
  - connecting Claude Code, Codex and other MCP clients;
  - the approval screen and scopes, and the tools by scope;
  - how Docs, Sheets and Slides are converted, and what keeps changes safe;
  - limits, staying signed in, disconnecting and the admin switch.
- [`docs/self-hosting/install.md`](self-hosting/install.md) gains an AI agents section:
  - `PUBLIC_URL` must be the address agents use;
  - the paths, headers and unbuffered streaming the reverse proxy must allow, and the 8 MiB `/mcp` body limit;
  - outbound HTTPS for client metadata documents, and `DEVDRIVE_AGENT_DISCOVERY=0` for servers that can't reach the internet.
- [`docs/desktop.md`](desktop.md) gains an AI agents section: how the app finds the CLIs, the exact commands for each step, confirmations, one step at a time, and how sign-in status is read.
- [`docs/self-hosting/troubleshooting.md`](self-hosting/troubleshooting.md) gains four entries: agents that can't connect, agents that stopped working, refused changes, and CLIs the desktop can't find.
- [`docs/status.md`](status.md) gains an AI agents row and adds agents to the release gate. The README links the new docs and lists `packages/agents`.
- The sign-in text in the app now says people can sign in later from the agent itself (in Claude Code with `/mcp`). Before, it said the agent asks the first time it uses DevDrive, which Claude Code doesn't do on its own.
