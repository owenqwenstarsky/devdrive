# Sites plan: static pages on the tailnet

**Status:** Implemented (2026-12-17). See [Deviations from this plan](#deviations-from-this-plan) for where the implementation differs. Operator documentation is in [Sites](self-hosting/sites.md).

People publish a single Markdown or HTML document from DevDrive to a stable address on the tailnet, such as `https://sites.<tailnet>.ts.net/owen/notes`. Anyone on the tailnet can open it without a DevDrive account. Sites are separate from Drive files and Git repositories.

## Current state

- **No Tailscale integration.** Nothing in the repository mentions Tailscale. `compose.yaml` publishes only the web service, on `127.0.0.1:${PORT:-3000}`, and `docs/self-hosting/install.md` tells operators to put TLS in front with a reverse proxy.
- **Public links** (`ShareLink`, `GET /api/v1/public/<code>` in `apps/web/app/api/v1/[...path]/route.ts`) are per-file and expire after 24 hours. `respond()` in `packages/storage/src/local.ts` serves files with `nosniff` and `content-security-policy: sandbox; default-src 'none'`, so an uploaded `.html` file can't render as a working page. That is correct for Drive files and stays unchanged.
- **The web app has no CSP of its own** and serves the signed-in app, the API and the auth cookies from one origin. Serving user HTML from that origin would let a site's scripts act as whoever opens it, so sites need their own origin.
- **Handles** (`User.handle`, `^[a-z][a-z0-9-]{1,38}$`) are set at enrollment and never change (`packages/auth/src/server.ts`), so they're safe to use in URLs.
- **Markdown**: `react-markdown` 10 renders README files in `packages/features/src/git/Repository.tsx`, without GFM. `lowlight` highlights code in `packages/ui/src/Code.tsx`. `remark-gfm` isn't installed.
- **API shape**: `/api/v1/<route>` POST bodies carry an `op` and go to a domain function (`command`, `manage`, `gitAction`). Admin settings are the `config` op in `packages/domain/src/items.ts`, which updates the single `Instance` row. `list()` returns `State`, which includes `instance`.
- **Change polling**: every `Change` row (from `event()` in `packages/domain/src/access.ts`) moves the cursor that open clients poll every few seconds, and each move makes them refresh. High-frequency events such as draft saves must not write `Change` rows.
- **Images**: the `worker` image is the `base` Dockerfile stage (full source and dependencies) with `CMD pnpm worker`. A new Node service can reuse it with a different `command`, so neither the Dockerfile nor the release workflow needs a new image.
- **Backups**: `scripts/backup` dumps PostgreSQL and archives the blob and Git volumes. `scripts/update` pulls and restarts `migrate web worker git` by name, then runs `docker compose up -d`.

## Decisions (from our discussion)

1. **Address:** a [Tailscale Service](https://tailscale.com/docs/features/tailscale-services) named `svc:sites`, hosted by the DevDrive host's existing Tailscale client. No new machine joins the tailnet. The host proxies HTTPS for the Service to a new `sites` container on loopback, so sites get the origin `https://sites.<tailnet>.ts.net`, separate from DevDrive's.
2. **Content:** a new **Sites** section in DevDrive. Each site is one Markdown or HTML document that you upload, paste or type into a code editor with a live preview.
3. **Publishers:** every signed-in user. Administrators can turn Sites off for the instance and unpublish or delete anyone's site.
4. **URLs:** `/<handle>/<slug>`. The owner chooses the slug, which is unique per owner.
5. **JavaScript:** allowed, isolated. Pages run with `allow-scripts` and without `allow-same-origin`, in an opaque origin. Scripts, forms, popups, `fetch` and CDN scripts work. `localStorage`, `IndexedDB` and cookies don't, and no site can read or change another's data.
6. **History:** edits go to a private draft. **Publish** creates a numbered version and makes it live. Past versions are kept so the owner can view one and roll back to it.
7. **Markdown:** GitHub-flavoured (tables, task lists, strikethrough, autolinks, footnotes), syntax-highlighted code, a built-in light and dark theme. Raw HTML inside Markdown is shown as text (changed later; see [Deviations](#deviations-from-this-plan)).
8. **No index:** `/` on the sites host is a short "DevDrive Sites" page with no list of sites. People find sites through shared links.
9. **Limits:** 2,000,000 bytes per document. Drafts and stored versions count toward the owner's storage quota.

## Behavior

### Security model

- Sites are served only from the sites origin, never from DevDrive's. The web app refuses to enable Sites when `SITES_URL` has the same origin as `PUBLIC_URL`.
- Every site response carries:
  - `content-security-policy: sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads`. Without `allow-same-origin`, the page runs in an opaque origin, so it can't read or set cookies, use storage, or read other sites on the host.
  - `x-content-type-options: nosniff`, `referrer-policy: no-referrer` and `content-type: text/html; charset=utf-8`.
- The sites service only reads PostgreSQL. It has no blob or Git volume and no secrets other than `DATABASE_URL`. Its port is published on host loopback only (`127.0.0.1:${SITES_PORT:-3100}`), where the host's Tailscale client reaches it.
- The Service has its own MagicDNS name and Tailscale address. Tailscale Services don't support Funnel, so sites are reachable only from the tailnet. The operator controls who can reach `svc:sites` with a grant in the tailnet policy, for example `{"src": ["autogroup:member"], "dst": ["svc:sites"], "ip": ["443"]}`.

### Sites section (DevDrive UI)

- A **Sites** page in the left navigation, shown only when the server reports Sites as configured and enabled. It lists your sites with title, address, format, status (Draft only, Live v3, or Live v3 with unpublished changes) and last edit, plus a **New site** button.
- **New site** dialog: title, slug (filled in from the title, editable) and format (Markdown or HTML). You can start empty or pick a `.md`, `.markdown`, `.html` or `.htm` file, which the browser reads locally into the draft.
- **Site editor** (`/sites/<id>`):
  - Left: a source editor (textarea with line numbers, the same look as `Code`).
  - Right: a preview in `<iframe sandbox="allow-scripts …" srcdoc=…>` using the same renderer the published site uses.
  - The draft saves automatically about one second after typing stops, and on leaving the page. A status line shows Saving…, Saved or the error.
  - Toolbar:
    - **Publish** creates version n+1 from the draft and makes it live.
    - **Copy link** and **Open** (both disabled until a version is live).
    - **Unpublish**.
    - **Versions** opens a dialog that lists each version with its time and size, shows it read-only, and offers **Make live** (rollback) and **Copy to draft**.
    - **Replace from file**, **Download source**, **Settings** (title, slug, format) and **Delete** (with a confirmation that names the URL).
  - Changing the slug of a live site moves it right away, and the old URL stops working. The settings dialog says so.
- **Administration → Sites** tab:
  - A switch to turn Sites on or off for the instance (on by default once `SITES_URL` is set).
  - The configured address, or setup instructions when `SITES_URL` is unset.
  - A table of every site with owner, address, status and size, and **Unpublish** and **Delete** actions.

### Sites host (what viewers see)

- `GET|HEAD /<handle>/<slug>` serves the live version's stored HTML. `/<handle>/<slug>/` redirects to the address without the slash.
- Anything else, a site with no live version, a deleted site, or Sites turned off, gets the same plain 404 page. Viewers can't tell an unpublished site from a missing one.
- `/` is a minimal "DevDrive Sites" page. `/_health` returns `ok` for the Compose healthcheck. Handles start with a letter, so `_health` can't collide with a handle.
- Other methods get 405. Responses send `ETag: "<site id>-<version>"` and `cache-control: no-cache`, so browsers revalidate and get 304 until something new is published.

### Rendering

- One function, `renderSite({ format, source, title })`, lives in a new `packages/sites` package. Both the publish path (server) and the editor preview (browser) call it, so the preview matches what viewers get.
- **HTML** is stored and served unchanged. The page's own `<title>` applies.
- **Markdown** goes through `react-markdown` with `remark-gfm`, `skipHtml` off (raw HTML is escaped, which is the default) and the default URL transform (drops `javascript:` links). Code blocks are highlighted with `lowlight`. `renderToStaticMarkup` produces the markup, which is wrapped in a complete document with `<meta charset>`, a viewport tag, `<title>` from the site title, and an inline stylesheet. The stylesheet has a readable measure, GFM tables, task lists, code and highlighting colours, and `prefers-color-scheme` dark styles.
- The rendered HTML is stored with each version at publish time, so the sites service never renders anything. Later theme changes apply to new publishes only.

### Limits

- Source is limited to 2,000,000 UTF-8 bytes per site. The draft travels as JSON through `/api/v1`, which caps requests at 5,000,000 bytes, and escaping can almost double HTML.
- At most 20 versions are kept per site. The live version is never pruned. Publishing deletes the oldest versions that aren't live.
- Draft and stored version bytes count toward the owner's storage quota. Publishing or saving beyond the quota fails with the existing quota error.
- Each user can have at most 200 sites.

## Changes by file

### Database

- `packages/database/prisma/schema.prisma`:
  - `Instance.sites Boolean @default(true)`.
  - `model Site`: `id` (uuid), `owner`, `slug`, `title`, `format` (`markdown` | `html`), `draft` (text), `draftBytes Int`, `live Int?` (the live version number), `created`, `edited @updatedAt`, `@@unique([owner, slug])`, `@@index([owner])`.
  - `model SiteVersion`: `site`, `number`, `format`, `source`, `html`, `bytes Int` (source plus html), `author`, `created`, `@@id([site, number])`, with a relation to `Site` using `onDelete: Cascade`.
- `packages/database/prisma/migrations/0008_sites/migration.sql`: two `CREATE TABLE` statements, indexes, the foreign key, and `ALTER TABLE "Instance" ADD COLUMN "sites" BOOLEAN NOT NULL DEFAULT true`. These are additive only, so they're safe on a live install.
- `packages/database/src/memory.ts`: add `site` (unique `[owner, slug]`) and `siteVersion` (key `[site, number]`) models, cascade delete from site to versions, and `sites: true` in the instance defaults. Add any query features the new domain code uses that the adapter lacks, such as `aggregate` over `siteVersion` and `orderBy` with `take`.

### Contracts

- `packages/contracts/src/client.ts`:
  - `State.sites?: { url: string; enabled: boolean }`. It's present only when the server has `SITES_URL` set.
  - Types `SiteSummary`, `SiteDetail` (draft source included) and `SiteVersionInfo`.
  - Helpers `siteAction(op, body)` → `POST /api/v1/sites` and `siteUrl(state, handle, slug)`.
- `packages/contracts/src/version.ts`: **no change.** The change is additive: the app shows Sites only when `State.sites` is present, older servers never send it, and older apps ignore it. That is rule 3 in `AGENTS.md`, so `package.json` stays at 0.2.

### Sites package (new)

- `packages/sites/package.json` (`@drive/sites`).
- `packages/sites/src/render.tsx`: `renderSite()`, the Markdown document shell and the theme CSS. Exports `SITE_LIMIT`, `VERSION_KEEP` and `slugPattern` (`^[a-z0-9][a-z0-9-]{0,62}$`) so domain, UI and server share one definition.
- `packages/sites/src/headers.ts`: the response header set (CSP sandbox and the rest), used by the sites server.

### Domain

- `packages/domain/src/sites.ts` (new): `siteCommand(me, body)` with zod-validated ops, all inside `write()`:
  - **Owner ops:**
    - `list`
    - `get`
    - `create`: title, slug, format and optional source. It checks the slug, per-owner uniqueness and the 200-site limit.
    - `save`: draft source. Size and quota are checked, and it writes **no** `Change` event.
    - `settings`: title, slug and format.
    - `publish`: renders, writes a version, sets `live`, prunes old versions and logs a `sitePublish` event.
    - `unpublish`, `versions`, `version` (one version's source), `rollback` (sets `live` to an existing number), `delete`.
  - **Admin ops** (`check(me.admin)`): `all`, `adminUnpublish`, `adminDelete`.
  - Every op except the admin ones and `list` is refused with 403 "Sites are turned off" while `Instance.sites` is false.
  - Publish, unpublish, rollback, settings and delete log events (`site*` actions, no item id). Owners can only touch their own sites. Any other id is a 404, not a 403, so ids don't leak.
- `packages/domain/src/access.ts`: `quota()` adds `SiteVersion.bytes` and `Site.draftBytes` for the owner to `used`.
- `packages/domain/src/items.ts`:
  - `config` accepts `sites: z.boolean().optional()`.
  - `list()` adds `sites: { url, enabled }` when `sitesUrl()` returns a URL.
- `packages/domain/src/sitesConfig.ts` (new, small): `sitesUrl()` reads `SITES_URL`, accepts only an origin (http or https, no path), and returns null when it's unset, invalid, or the same origin as `PUBLIC_URL`.

### Web

- `apps/web/app/api/v1/[...path]/route.ts`: `if (route === 'sites') return json(await siteCommand(user, await body()))` after authentication, next to `mounts`. Non-GET requests already pass `sameOrigin`.

### Sites service (new)

- `apps/sites/package.json` (`@drive/sites-server`), `apps/sites/src/server.ts` and `apps/sites/src/main.ts`:
  - `sitesHandler(db)` returns a `node:http` request handler built as described in [Sites host](#sites-host-what-viewers-see). Each request runs one query: find the live version for `handle` + `slug`, join the owner by handle and read `Instance.sites`.
  - `main.ts` listens on `SITES_PORT` (default 3100) and shuts down on SIGTERM.
  - It logs nothing about request paths.
- Root `package.json`: add the script `"sites": "tsx apps/sites/src/main.ts"` and the dependency `remark-gfm` at an exact version, the newest release that's at least two weeks old (4.0.1 at the time of writing). This updates `pnpm-lock.yaml`.

### Compose

- `compose.yaml`:
  - Add `SITES_URL: ${SITES_URL:-}` to the web service.
  - New service `sites`: the `devdrive-worker` image, `command: ['pnpm', 'sites']`, `environment: *database`, `depends_on: *deps`, `profiles: [sites]`, `ports: ['127.0.0.1:${SITES_PORT:-3100}:3100']`, a healthcheck against `/_health`, and `restart: unless-stopped`.
  - With the `sites` profile, an install that doesn't use Sites starts nothing new. Operators turn it on with `COMPOSE_PROFILES=sites` in `.env`, which `docker compose up -d` (and so `scripts/update`) honours.
  - No Tailscale container, image, volume or auth key. Tailscale stays on the host, outside the stack.
- `compose.build.yaml`: a `sites` override that builds `target: worker` with the image `devdrive-local-worker`.
- `.env.example`: `COMPOSE_PROFILES`, `SITES_PORT` and `SITES_URL`, with comments.
- `scripts/update.mjs` and `scripts/backup`: **no change**, and the plan relies on that.
  - Neither script names `sites`, so they still work when the profile is off.
  - `sites` uses the worker image, so pulling `worker` updates it, and `up -d` recreates it.
  - Sites data lives in PostgreSQL, so `pg_dump` covers it.
  - The Service definition and the host's serve configuration belong to Tailscale, not DevDrive, so backups don't include them.

### Tailscale Service (operator steps, documented, not automated)

1. Make sure the DevDrive host runs Tailscale v1.86.0 or later and has a **tag-based identity**, such as `tag:devdrive`. Tailscale doesn't allow a device signed in as a user to host a Service. Turn on MagicDNS and HTTPS certificates for the tailnet.
2. Define the Service in the admin console (**Services → Advertise → Define a Service**): name `sites`, port `tcp:443`.
3. Policy file: add a grant such as `{"src": ["autogroup:member"], "dst": ["svc:sites"], "ip": ["443"]}`. Then either add `"autoApprovers": {"services": {"svc:sites": ["tag:devdrive"]}}` or approve the host by hand on the Services page.
4. On the host: `tailscale serve --service=svc:sites --https=443 http://127.0.0.1:3100`. With `--service`, this runs in the background without `--bg`. Check it with `tailscale serve status`.
5. Set `SITES_URL=https://sites.<tailnet>.ts.net` and `COMPOSE_PROFILES=sites` in `.env`, then run `docker compose up -d`.
6. To take sites offline: `tailscale serve drain svc:sites`, then `tailscale serve clear svc:sites`.

### UI

- `packages/ui/src/Shell.tsx`: `pages()` appends a **Sites** entry (Globe icon, route `sites`) when `s.sites?.enabled`. It does this outside `views`/`routes` in `drive/model.ts`, so Drive filtering and `driveViews` stay unchanged.
- `packages/features/src/App.tsx`: dispatch `view === 'sites'` to `<Sites {...props} />`. `parts[1]` is the site id that opens the editor.
- `packages/features/src/sites/Sites.tsx` (new): the list page and the New site dialog.
- `packages/features/src/sites/SiteEditor.tsx` (new): the editor, preview, autosave, toolbar, Versions dialog and Settings dialog.
- `packages/features/src/Settings.tsx`: a `sites` tab under Administration with the switch, the address or setup hint, and the all-sites table.
- `packages/ui/src/tokens.css`: layout styles for the split editor and preview.

### Docs

- `docs/self-hosting/sites.md` (new) covers:
  - What Sites are and the security model.
  - The [Tailscale Service steps](#tailscale-service-operator-steps-documented-not-automated) above: tagged host, Service definition, grant, auto-approval, the `tailscale serve --service` command, and the `.env` settings.
  - Checking `https://sites.<tailnet>.ts.net/_health` from another tailnet device.
  - Renaming the Service (update `SITES_URL` too), moving it to another host, draining it, and troubleshooting: host not approved, untagged host, old client, missing certificate.
- `docs/self-hosting/install.md`: an optional step that links to it.
- `docs/self-hosting/backup-restore.md`: sites are in the database dump. The Tailscale Service and the host's serve configuration aren't part of the backup. On a new host, repeat steps 1, 3 and 4.
- `docs/self-hosting/upgrades.md`: migration `0008_sites` is additive with no manual step, and Sites stay off until the profile is enabled.
- `README.md`: a source-map row for `apps/sites` and `packages/sites`, and a Start-here link.
- `docs/status.md`: a Sites row.
- This plan: mark it implemented and record deviations.

## Tests (in memory only)

All tests run in Vitest with the memory database adapter and jsdom. There is no Docker, Tailscale, PostgreSQL or browser testing. New code is covered to the CI thresholds (90% lines, statements and functions, 80% branches).

- `packages/sites/src/render.test.tsx`:
  - GFM tables, task lists, strikethrough and footnotes.
  - Escaped raw HTML, dropped `javascript:` links, highlighted fenced code, and unknown languages left plain.
  - The title is escaped and the document is complete.
  - HTML passes through byte for byte.
- `packages/domain/src/sites.test.ts`:
  - Create rules: slug validation, per-owner uniqueness (two users can share a slug), and the 200-site limit.
  - Draft size and quota limits, and no `Change` row on save.
  - Publish numbering, version pruning at 20 that keeps the live version, rollback, unpublish and delete cascading.
  - Ownership isolation: other users' ids give 404.
  - Instance switch off blocks owner ops but not admin ops. Admin ops are refused for non-admins.
  - `list()` adds `sites` only with a valid `SITES_URL` that differs from `PUBLIC_URL`.
  - `config` toggles the switch, and quota includes site bytes.
- `apps/sites/src/server.test.ts`, which drives the handler with in-memory requests and the memory database:
  - The live page comes back with every security header.
  - HEAD, ETag and 304 behave correctly. Trailing slashes redirect.
  - 404 for unpublished, unknown handles, unknown slugs, deleted sites and Sites turned off.
  - 405 for POST. `/` and `/_health` work.
  - It serves the rolled-back version after a rollback.
- `apps/web/test/v1-route.test.ts`: `/api/v1/sites` requires a session, enforces same-origin on POST and dispatches ops.
- `packages/features/src/sites/Sites.test.tsx` and `SiteEditor.test.tsx`:
  - The list and its status labels, and the New site dialog (slug filled in, file import).
  - Autosave debounce and errors, Publish, Copy link and Unpublish.
  - The Versions dialog with rollback and copy to draft, the Settings slug-change warning, and Delete confirmation.
  - The preview iframe uses `sandbox` and `srcdoc`.
- `packages/features/src/App.test.tsx` and `packages/ui/src/Shell.test.tsx`: the nav item appears only when `State.sites.enabled`.
- `packages/features/src/SettingsPages.test.tsx`: the admin Sites tab, the switch, and admin unpublish and delete.
- `packages/database/src/memory` and `scripts/update.test.mjs` keep passing unchanged.

## Out of scope

- Multi-file sites, uploaded images or assets. Single documents can use data URLs and external URLs.
- Building sites from Drive files or Git repositories.
- Public internet exposure (Tailscale Services don't support Funnel), custom domains and per-site subdomains.
- Running Tailscale inside the Compose stack, or configuring the host's Tailscale from DevDrive.
- Per-site access control beyond the tailnet, view counts and analytics.
- Redirects from old slugs, and live collaborative editing of a site.

## Open questions

Neither question changes the code. They only affect the operator steps.

1. **Tagged host.** Tailscale only lets a device with a tag-based identity host a Service. If the DevDrive host is signed in as your user today, it has to be re-authenticated with a tag such as `tag:devdrive`. After that it's owned by the tag, not your account, and ACLs that match it by user stop applying. Is that acceptable for this host?
2. **Certificate for the Service name.** Tailscale's docs show `tailscale serve --service` printing `https://<service>.<tailnet>.ts.net`, and say HTTPS serve provisions a certificate. They don't say outright that the certificate covers the Service name. We'll only know on a real host, and I won't test that without your go-ahead.

## Deviations from this plan

- **Multi-file sites.** They were out of scope here and were added later as the Files format. See the [files sites plan](site-files-plan.md).
- **HTML in Markdown.** Later releases put HTML inside Markdown into the page as written, styles and scripts included, instead of showing it as text. Markdown sites are served in the same sandbox as HTML sites, so they gain nothing HTML sites didn't have. See [Sites](self-hosting/sites.md#html-and-css-in-markdown-sites).
- **Markdown rendering without React.** Next.js refuses `react-dom/server` in route handlers, so `renderSite` doesn't use `react-markdown`. It runs `unified` with `remark-parse`, `remark-gfm` and `remark-rehype`, then serializes with `hast-util-to-html`. As in react-markdown, links and images with unsafe protocols lose their address (`safeUrl`). The file is `packages/sites/src/render.ts`.
- **Extra dependencies.** Besides `remark-gfm` 4.0.1, the root `package.json` now lists `hast-util-to-html` 9.0.7 and `@types/hast` 3.0.5 (dev). It also lists `unified` 11.0.5, `remark-parse` 11.0.0 and `remark-rehype` 11.1.2. Those three were already installed through `react-markdown`, at the same versions.
- **Digests.** `Site.digest` and `SiteVersion.digest` (SHA-256 of format and source) let lists show "Unpublished changes" without loading every source.
- **Admin switch.** The switch is the admin-only `enable` op on `/api/v1/sites`, not an optional field on the `config` op, which requires every instance field. Rows for `sitesOn` and `sitesOff` appear in the activity log.
- **Restore op.** The plan's **Copy to draft** is a server op, `restore`, that copies a version's source and format into the draft.
- **Shared rules module.** Limits, slug rules and helpers live in `packages/sites/src/rules.ts`, not `render.tsx`. Two extra helpers sit there: `slugify` and `formatOf`.
- **Plain source editor.** The source pane is a monospace textarea without line numbers.
- **Health check.** The `sites` Compose service has a healthcheck that calls `/_health` with Node's `fetch`.
