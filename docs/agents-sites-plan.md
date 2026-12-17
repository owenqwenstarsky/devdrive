# Sites for AI agents: plan

**Status:** All 5 steps implemented (2026-12-17). The four decisions were settled with the recommended options; see [Decisions](#decisions) and [Progress](#progress).

Agents connected over MCP ([AI agents](agents.md)) should be able to make sites: draft a Markdown or HTML page, publish it to the tailnet, change it, and take it down. They should use the same rules, limits and audit trail as the Sites page in DevDrive.

## Current state

### Sites (merged from master, PR #9)

- **Model.** A site is one Markdown or HTML document owned by one person (`Site`), with a private **draft** and up to 20 published **versions** (`SiteVersion`, which stores source and rendered HTML). `Site.live` is the number of the live version, or null. The address is `<SITES_URL>/<handle>/<slug>`.
- **Operations** are in `packages/domain/src/sites.ts` and are called through `siteCommand(me, body)`:
  - `list`, `get`, `create`, `save` (autosave, no audit row), `settings` (title, slug, format), `publish`, `unpublish`;
  - `versions`, `version` (one version's source), `rollback` (make a version live), `restore` (copy a version into the draft), `delete`;
  - administrators also have `all`, `enable`, `adminUnpublish` and `adminDelete`.
- **Rules** (`packages/sites/src/rules.ts`):
  - a document can be up to 2,000,000 bytes;
  - 200 sites per person;
  - slugs are lowercase letters, digits and hyphens (`slugPattern`), and `slugify()` suggests one;
  - titles are up to 120 characters.
  - Drafts and versions count toward the owner's quota.
- **Availability.**
  - Sites exist only when `SITES_URL` is set (`sitesUrl()`); otherwise every op fails with "Sites aren’t set up".
  - While an administrator has Sites turned off (`Instance.sites`), owners can only `list`.
- **Rendering.** `renderSite()` turns Markdown into a themed page when it is published. HTML is stored as written. Pages are served sandboxed (scripts run in an opaque origin) to anyone on the tailnet who can reach the Service. Single documents only: images have to be data URLs or external addresses.
- **Audit.** Every op except `save` records an event through `event()`, so changes an agent makes are already attributed to it through `actingVia()` (`Change.via`). `SiteVersion.author` records the person, but not the agent.
- **Editor** (`packages/features/src/sites/SiteEditor.tsx`):
  - It loads the draft once and autosaves the whole draft after a pause in typing. It never checks whether the draft changed elsewhere, and never reloads.
  - So today an agent's change and an open editor would silently overwrite each other. Drafts have no history, so an overwritten draft can't be recovered.

### Agents (this branch)

- Scopes are `drive.read`, `drive.write` and `drive.share` (`AGENT_SCOPES` in `packages/auth/src/server.ts`). They're chosen on the consent screen (`packages/features/src/Consent.tsx`) and shown in Settings → AI agents.
- Tools are declared with `define()` (`packages/agents/src/tools/define.ts`). It handles the scope check with step-up, read-only and destructive annotations, attribution, and the limit of 60 write calls a minute.
- The server instructions (`packages/agents/src/server.ts`) describe paths, versions and safety.
- After merging master, the agents migration is `0009_agents`. It hasn't been released, so new columns can still go in it.

## Decisions

Settled on 2026-12-17 with the recommended option in each case.

1. **Permissions.**
   - **Recommended:** editing drafts uses the existing **Change your files** (`drive.write`), and publishing, unpublishing and making an earlier version live need a new consent choice, **Publish sites** (`sites.publish`). Drafts are private like files, while publishing shows a page to everyone on the tailnet.
   - Or: one new choice covers both drafting and publishing.
   - Or: no new choice. Drafting uses Change your files and publishing uses **Share your files**.
2. **Publish sites when approving an agent.**
   - **Recommended:** off by default, like Share your files. People tick it for agents they want publishing.
   - Or: on by default.
3. **Deleting sites.**
   - **Recommended:** no delete tool. Deleting removes every version for good, and agents otherwise can't delete anything permanently. Agents can unpublish; people delete in DevDrive.
   - Or: agents may delete sites that were never published.
   - Or: agents may delete any of their person's sites.
4. **Agent and editor overwriting each other.**
   - **Recommended:** fix it on both sides. Agent tools must pass the draft they read, and the editor checks too: it warns when the draft changed elsewhere, and reloads it when the window regains focus with nothing unsaved.
   - Or: only agent tools check. The open editor can still overwrite an agent's draft.


## Behavior

### Tools

| Tool | Scope | What it does |
| --- | --- | --- |
| `list_sites` | `drive.read` | The person's sites, newest edit first: id, title, address, format, whether it's published, whether the draft has unpublished changes, size. |
| `get_site` | `drive.read` | One site: its details, `draft_digest`, number of versions, and the draft by lines (`offset`/`limit`, the same paging as `read_file`). |
| `create_site` | `drive.write` | Makes a site from `source`, or from a drive item (`from_item`: a `.md`, `.markdown`, `.html` or `.htm` file, or a Doc converted to Markdown). It takes a `title`, and a `slug` that defaults to `slugify(title)`. The format comes from the file, or is given. Returns the site with its address and `draft_digest`. It isn't published. |
| `update_site` | `drive.write` | Replaces the draft (`source` or `from_item`), or applies exact replacements (`edits`, the same rules as `edit_file`). Needs `expected_draft`, the `draft_digest` the agent read. Returns a diff and the new digest. |
| `set_site` | `drive.write` | Changes the title, format or slug. Changing the slug of a published site changes its public address, so that also needs `sites.publish`. |
| `publish_site` | `sites.publish` | Publishes the draft as a new version and makes it live. With `expected_draft`, it fails if the draft changed since the agent read it. Returns the address and version number. |
| `unpublish_site` | `sites.publish` | Takes the site offline. Its versions are kept. |
| `list_site_versions` | `drive.read` | Versions, newest first: number, date, author (with the agent, if made through one), size and which one is live. |
| `read_site_version` | `drive.read` | One version's source, by lines. |
| `rollback_site` | `sites.publish` | Makes an earlier version live. The draft is unchanged. |
| `restore_site_version` | `drive.write` | Copies an earlier version into the draft (needs `expected_draft`). |

Sites are separate from the drive, so these tools don't use drive paths. Sites are named by id, and `list_sites` gives the ids.

- **When the tools appear:** only on servers with `SITES_URL` set. While Sites are turned off, `list_sites` works and the others fail with "Sites are turned off on this server", as in the app.
- **Annotations:**
  - Publishing tools are marked as reaching the open world (`openWorldHint: true`), since they make a page visible to other people.
  - `unpublish_site` and `rollback_site` are marked destructive, because they change what viewers see.
- **Limits:**
  - Calls count toward the 60 changes a minute.
  - Content is capped at 2,000,000 bytes by the sites rules, below the 4 MB MCP write limit.
  - `from_item` reads with the same access checks as `read_file`.

### What agents are told

The server instructions gain a Sites paragraph:

- A site is one page at `<address>`. Drafts are private.
- Publishing shows the page to everyone who can open sites on the network. So publish only when the person asks, and never put secrets, credentials or private files in a site.
- HTML runs its scripts in a sandbox.
- Images must be data URLs or external addresses.
- Markdown is GitHub-flavored and gets the site theme.
- Read a site before changing it, and pass `expected_draft`.

### Attribution

- Site events (create, settings, publish, unpublish, rollback) already record the agent through `event()`.
- New: each published version records the agent too, so the Versions list can say "ann via Claude Code".

### Editor (decision 4)

- `SiteSummary` gains `digest`, the digest of the current draft.
- The editor remembers the digest of the draft it last loaded or saved, and sends it as `base` with each autosave.
- When the server says the draft changed elsewhere, the editor stops autosaving and shows "This draft was changed somewhere else, for example by an AI agent", with two choices:
  - **Load the latest** replaces the text and copies the person's version to the clipboard first.
  - **Keep mine** saves over it.
- When the window regains focus and nothing is unsaved, the editor reloads the site so an agent's changes appear.

### Consent and Settings

- The consent screen gains **Publish sites**: "Publish your sites to everyone who can open sites on this network, and take them down." It's off by default (decision 2). It appears only when the agent asks for it, which agents usually do because discovery lists it.
- Settings → AI agents labels the scope "Publish sites".
- Agents connected before this change don't have the scope. Their first publish gets a step-up challenge for it, as for any scope they lack.

## Implementation

### Domain (`packages/domain/src/sites.ts`)

- `save`, `restore` and `publish` accept an optional `base` digest. If it doesn't match the current draft, they fail with 409 `stale_draft` and the current digest.
  - The digest is `digestOf(format, draft)`, so a format change also counts as a change.
  - Callers that don't send `base` (older editors) behave as today.
- `summary()` includes `digest`. `versions` includes `via`: the OAuth client's name, looked up the way `activity.ts` does, or null.
- `publish` stores `via()` on the new `SiteVersion`.
- No new ops. The MCP tools call `siteCommand()`, so quota, limits, the Sites-off rule and audit events are shared with the app.

### Database

- `SiteVersion.via String?` goes in the unreleased `0009_agents` migration (nullable, so it's safe on live data).
- The memory database gets `via: null` as the default for `siteVersion`.

### Auth

- `AGENT_SCOPES` gains `sites.publish`. That carries through to:
  - the resource's allowed scopes;
  - `scopes_supported` in discovery and in the protected resource metadata;
  - `isAgentScope`;
  - `connectedAgents()`.
- Check during implementation: whether better-auth limits a self-registered client to the scopes it registered with. If it does, agents registered before this change can't step up to `sites.publish`, and their user must disconnect and reconnect them. The docs will say so, or the registration scope check will be widened for agent clients.

### MCP (`packages/agents`)

- New `src/tools/sites.ts` holds the tools above. It's registered in `createAgentServer()` only when `sitesUrl()` is set.
- The text-edit logic from `edit_file` moves into `content.ts`, so `update_site` uses the same code.
- `from_item` reuses `resolve()` and the `read_file` readers. A Doc becomes Markdown through `nativeText()`.
- `define()` gains an `openWorld` option for the annotations.
- `server.ts`: the instructions gain the Sites paragraph.

### Contracts

- `ConnectedAgent.scopes` adds `'sites.publish'`.
- `SiteSummary.digest?: string` and `SiteVersionInfo.via?: string | null` are new optional fields.

### UI (`packages/features`)

- `Consent.tsx`: the Publish sites choice.
- `agents/AgentsSettings.tsx`: its label.
- `sites/SiteEditor.tsx`:
  - autosave sends `base`, and handles `stale_draft` with the callout and its two choices;
  - reloads on focus when nothing is unsaved;
  - the Versions dialog shows "via <agent>".

### Docs

- `docs/agents.md`: a Sites section covering the tools, the Publish sites choice, and what viewers can see.
- `docs/self-hosting/sites.md`: a note that agents can make sites, and that turning Sites off stops them too.
- `docs/status.md`: the AI agents and Sites rows.

## Tests

All in memory, as before:

- **Domain:** the `base` checks on save, restore and publish; `digest` in summaries; `via` on versions; and that callers without `base` are unchanged.
- **Auth:** the new scope in discovery and metadata, `connectedAgents()` with it, and a full consent flow that grants and narrows it.
- **MCP:** every site tool through the real MCP handler, covering:
  - scopes and step-up, including slug changes on live sites;
  - `expected_draft` conflicts, `from_item` with files and Docs, and edits;
  - limits and quota;
  - Sites unset (no tools) and turned off;
  - other people's sites reported as unavailable;
  - attribution on events and versions.
- **UI:** the consent choice, the Settings label, the editor's conflict callout and both of its choices, reload on focus, and "via" in Versions.

Coverage stays above the thresholds.

## Version contract

Everything is additive:

- a new scope and new tools;
- the optional `base` parameter, which older servers ignore;
- the optional `digest` and `via` fields;
- a nullable column in an unreleased migration.

A new editor talking to an older server sends `base`, the older server ignores it, and the editor behaves as it does today. No `MIN_DESKTOP`/`MIN_SERVER` change, and no version bump.

## Order of work

1. Domain, database and contracts: `base`, `digest`, `via`, with tests.
2. Auth, consent and Settings: the `sites.publish` scope, with tests.
3. MCP: the site tools and instructions, with tests.
4. Editor: conflict handling, reload on focus, and "via" in Versions, with tests.
5. Docs.

## Risks

- **Clients and step-up.** If an agent's client doesn't support step-up, someone who didn't tick Publish sites has to disconnect the agent and approve it again with it ticked.
- **Published HTML runs scripts.** An agent could publish a misleading page under its person's handle. Mitigations: publishing is a separate, off-by-default choice; it's attributed; administrators can unpublish any site.
- **Agents can't see the result.** The tailnet address may not be reachable from where the agent runs. `get_site` reports the address, and the person checks it.

## Progress

### Step 1: domain, database and contracts (implemented 2026-12-17)

- `packages/domain/src/sites.ts`:
  - `save`, `restore` and `publish` accept an optional `base` digest (64 hex characters). When it doesn't match the current draft, they fail with 409 `stale_draft` and `details.digest`, and change nothing. `publish` checks `base` before rendering; the existing check still catches a draft that changes during rendering. Calls without `base` behave as before.
  - Every summary includes `digest`.
  - `publish` stores the acting agent on the version (`stamp()`), and `versions` returns `via`: the agent's name, "an agent" for a client removed since, or null.
- `packages/domain/src/activity.ts`: the agent-name lookup is now `agentNames()` and `agentName()`, shared by activity and site versions.
- Database: `SiteVersion.via String?`, added to the unreleased `0009_agents` migration. The memory database defaults it to null.
- Contracts: `SiteSummary.digest?` and `SiteVersionInfo.via?`, both optional.
- Tests in `packages/domain/src/sites.test.ts`:
  - digests in summaries, including after a format change;
  - stale saves, publishes and restores refused without changes, current-digest and no-digest saves accepted, and malformed digests rejected;
  - versions and site events recording the agent, with names and the removed-client fallback.

Deviations from the plan:

- **The existing `stale_draft` error code is reused** for sites. It already means "a newer draft is saved" for the editors' session drafts. The site editor will handle it for sites in step 4.

### Step 2: the Publish sites permission (implemented 2026-12-17)

- `packages/auth/src/server.ts`:
  - `AGENT_SCOPES` gains `sites.publish`, so it's in discovery (`scopes_supported`), the protected resource metadata, the `/mcp` resource's allowed scopes, `isAgentScope` and `connectedAgents()`.
  - `AGENT_CLIENT_SCOPES` is exported.
- `packages/auth/src/agents.ts`: `allowAgentScopes(clientId)` sets an agent client's stored scopes to every agent scope when some are missing. The desktop app, disabled clients and up-to-date clients are left alone.
- `apps/web/app/api/auth/[...all]/route.ts` calls it before each `oauth2/authorize` while agents are on.
- `packages/agents/src/tools/define.ts`: step-up challenges keep every agent scope the token holds, not only `drive.*`.
- `GET /api/v1/consent` adds `sites`: whether Sites are set up (`SITES_URL`).
- `Consent.tsx`:
  - offers **Publish sites** unticked, and only when the agent asks for it and the server has Sites;
  - a hidden choice is never granted.
- Settings → AI agents labels the scope "Publish sites". `ConnectedAgent.scopes` includes it.
- Tests:
  - End to end against the real better-auth: registration stores every agent scope; an agent registered with the old list is refused `sites.publish` at authorization, then gets it through consent once widened; metadata-document clients store every agent scope.
  - `allowAgentScopes()` against the memory database; the auth route calling it only for authorize while agents are on.
  - The consent API's `sites` flag; the consent screen with Sites on, off and unreported; step-up keeping `sites.publish`; the Settings label.
  - Updated scope lists in the auth tests.

Deviations from the plan:

- **The registration risk turned out narrower.** Better-auth stores every agent scope at registration for both self-registered and metadata-document clients, whatever `scope` the client asks for. Only clients registered before this change lack `sites.publish`. Agent support hasn't been released, so no live install has such clients, but `allowAgentScopes()` fixes them and any future scope addition without asking anyone to reconnect.
- **Publish sites is also hidden when Sites aren't set up**, using the new `sites` flag on the consent API. Otherwise people would be offered a choice that does nothing.

### Step 3: the site tools (implemented 2026-12-17)

- `packages/agents/src/tools/sites.ts` holds the 11 tools in the table. They call `siteCommand()`, so limits, quota, the Sites-off rule, ownership and audit events are the app's. `createAgentServer()` registers them only when `sitesUrl()` is set.
  - Sites are shown to agents with snake_case fields: `published`, `live_version`, `unpublished_changes` and `draft_digest`, plus the id, title, slug, format, address, size and dates.
  - `get_site` and `read_site_version` page by line like `read_file`. Their text results include the address and `draft_digest`, for clients that ignore structured content.
  - `update_site` checks `expected_draft` before applying anything, then saves with it as `base`, so a change between reading and saving is caught too. An unchanged result isn't saved. Diffs are returned up to 20,000 characters.
  - `from_item` reads files and Docs with the same access checks as `read_file`. A Doc becomes Markdown, and `tab` picks one of its tabs.
  - `list_sites` also reports whether Sites are turned on.
- `packages/agents/src/content.ts`: `applyEdits()` holds the edit rules. `edit_file` and `update_site` both use it, and `textEdits` (the input schema) and `DIFF_LIMIT` are exported from `write.ts`.
- `packages/agents/src/tools/define.ts` gains three options:
  - `openWorld` sets the annotation.
  - `stepUp(args)` names a further scope a call needs, decided from its arguments before it runs. A token without that scope gets a step-up challenge. It asks for the tool's own scope too when that's missing, so the person approves once.
  - `hints` replaces the general failure hints. `errors.ts` takes them through `failure()` and `toolError()`.
- `packages/domain/src/sites.ts` exports `unchanged()` for the early `expected_draft` check.
- `packages/agents/src/server.ts`: `instructions(sites)` adds `SITES_INSTRUCTIONS` before the closing warning about content, only when Sites are set up.
- Tests in `packages/agents/src/sites.test.ts`, through the real MCP handler:
  - tools and instructions with and without `SITES_URL`, and every annotation;
  - step-up for drafting and publishing, and for slug changes on published sites only, including the recheck when the call runs;
  - reading, paging and other people's sites reported as unavailable;
  - `create_site` from source, files of each kind and Docs, and its refusals (format, both sources, a taken address, folders and other kinds, binary, oversized and hidden items);
  - size and quota limits, and the warning about images;
  - `update_site` edits, conflicts, unchanged drafts, replacing from files and Docs, format mismatches and large diffs;
  - `set_site`, publishing, versions with the agent's name, reading versions, rollback, restore, unpublish, and the audit rows recording the agent;
  - Sites turned off.

Deviations from the plan:

- **`update_site` and `restore_site_version` are marked destructive.** Drafts have no history, so replacing one can't be undone. `unpublish_site` and `rollback_site` are marked destructive as planned. All three `sites.publish` tools are marked open-world, not only `publish_site`, since each changes what other people see.
- **Slug changes step up before the call.** The plan asked for `sites.publish` on slug changes to published sites. `stepUp()` asks for it with a challenge, as for any missing scope, rather than failing the call. The call checks again in case the site was published in between. The check skips sites the person doesn't own, so the challenge reveals nothing about other people's sites.
- **Format rules for `from_item`:**
  - A file's format comes from its name. Other text files, such as `.txt`, are accepted when `format` is given.
  - A Doc is always Markdown.
  - `update_site` refuses a Markdown or HTML item that doesn't match the site's format, and points to `set_site`.
- **Images the site can't load are pointed out.** Results of `create_site` and `update_site` include a `notes` entry when Markdown or HTML refers to images by relative or drive addresses, which a single-page site can't serve.
- **Site tools have their own failure hints.** For example, `stale_draft` says to call `get_site` again, and `forbidden` covers Sites being turned off or Publish sites missing. The general hints mention `list_folder` and item access, which would mislead here.

### Step 4: the editor (implemented 2026-12-17)

- `packages/features/src/sites/SiteEditor.tsx`:
  - The editor keeps the digest of the draft it last loaded or saved, and sends it as `base` with autosaves, the save made when leaving the editor, publishing, settings, a format switch from Replace from file, and Copy to draft. It takes the new digest from every result that changes it.
  - When the server answers `stale_draft`, the editor stops autosaving and shows the callout "This draft was changed somewhere else, for example by an AI agent." The status line says "Not saved: the draft changed somewhere else". Publish is disabled, other actions stop at the conflict without reporting an error, and an open Settings or Versions dialog closes so the callout shows.
  - **Load the latest** copies the person's text to the clipboard, then loads the server's draft and says where the person's version went.
  - **Keep mine** saves the person's text using the server's digest from the failure. It saves even when nothing was typed, for example after a refused publish. If the draft changes yet again, the callout comes back.
  - When the window regains focus, the editor reloads the site if nothing is unsaved, no save or action is running, and no conflict is shown. Typing or saving that starts during the reload wins. A changed draft brings the notice "This draft was changed somewhere else. Showing the latest." A site deleted elsewhere shows the "isn't available" page, and other reload failures are ignored.
  - Versions shows "<author> via <agent>".
- `packages/domain/src/sites.ts`: `settings` accepts `base` too.
- `packages/ui/src/tokens.css`: spacing for the callout.
- Tests:
  - `SiteEditor.test.tsx`: `base` on every call that sends it; the callout and its two choices; the fallback to a download and the failure when neither copy works; a failed reload; conflicts from publishing, settings, a format switch and Copy to draft; reloads on focus, including when they're skipped or overtaken; and "via" in Versions. The existing tests run against fixtures without digests, as an older server sends, and pass unchanged.
  - `packages/domain/src/sites.test.ts`: settings refused with an old digest and accepted with the current one.

Deviations from the plan:

- **`settings` checks `base` as well.** A format change changes the digest, so a settings call without a check would hand the editor the digest of a draft it never saw, and its next autosave would overwrite an agent's change. Callers that don't send `base` behave as before, so this is additive.
- **Load the latest falls back to a download.** If copying to the clipboard fails, the person's text is downloaded as `<slug>-mine.md` (or `.html`). If that fails too, nothing is replaced and the person is asked to copy the text first.
- **Leaving the editor during a conflict doesn't save.** The save on leaving also sends `base`. Known limitation: if the draft changes elsewhere within the second before someone leaves the editor, their last unsaved typing is refused rather than saved over the other change. Closing the window still warns about unsaved changes.

### Step 5: docs (written 2026-12-17)

- `docs/agents.md`:
  - The Publish sites choice in the approval table.
  - A Sites section: the tools by scope, private drafts and publishing, starting from files and Docs, single-page limits, no deleting, Sites turned off, and how the editor and agents avoid overwriting each other.
  - "Keeping changes safe" now notes that site drafts have no history, and that site events and versions record the agent.
  - The site size and paging limits.
- `docs/self-hosting/sites.md`: agents making sites and the permissions they need, the editor's conflict check, Sites turned off stopping agents too, and that the versions list and audit activity show agents' site changes.
- `docs/status.md`: the `sites.publish` scope and the 11 site tools in the AI agents row, and the conflict check and agents in the Sites row.
- `docs/self-hosting/troubleshooting.md`: what to check when an agent has no site tools or can't publish.
- `README.md`: the AI agents line mentions sites, and this plan is linked.

Deviations from the plan:

- **The troubleshooting entry and the README link** weren't in the plan. The troubleshooting entry covers the three reasons an agent can't make or publish sites: `SITES_URL`, the Publish sites permission, and Sites turned off.

