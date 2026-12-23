# Sites

Sites let people publish a Markdown or HTML document, or a whole built website, from DevDrive to an address on your tailnet, such as `https://sites.<tailnet>.ts.net/owen/notes`. Anyone on the tailnet who can reach that address can open it without a DevDrive account. Each site is also an item in the owner's files, like a document or a repository.

These instructions have not been deployment-tested. Tailscale Services were in public beta when this was written.

## How it works

- People create sites from **New → Site** in All files, in My Drive or in a folder. A site is one Markdown or HTML document with a draft, or a folder of files (see [Files sites](#files-sites)). **Publish** stores a numbered version and makes it live. The last 20 versions are kept, and an earlier one can be made live again or copied into the draft.
- Sites are Drive items, so they can be renamed (the name is the page title), moved between folders, starred, tagged, duplicated and moved to trash. They can't go in mounted folders. **Duplicate** makes an unpublished copy of the draft at the first free `<slug>-copy` address.
- Access follows Drive sharing, directly or through a folder. People who can view a site see its draft and versions. People who can edit it can change the draft and its settings, publish, unpublish and make an earlier version live. Only the owner can share, move or trash it. A site made in someone else's shared folder belongs to that folder's owner, like any item made there, so it uses their handle in its address and counts toward their quota.
- A site in trash, or in a folder in trash, isn't served. Restoring it puts its live version back online. When the trash retention period ends, the site, its draft and its versions are deleted.
- The `sites` Compose service serves each site's live version at `/<handle>/<slug>`, and a files site's files below it. It only reads PostgreSQL. Its port is published on host loopback (`127.0.0.1:3100` by default).
- The host's Tailscale client serves that port to the tailnet as a [Tailscale Service](https://tailscale.com/docs/features/tailscale-services) named `svc:sites`. The Service has its own name and Tailscale address. No extra machine joins the tailnet.
- Markdown is rendered to a themed page (GitHub-flavoured Markdown, highlighted code, light and dark) when it is published. It can include [HTML and CSS](#html-and-css-in-markdown-sites). HTML is served exactly as written. A document can be up to 2,000,000 bytes. Drafts and stored versions count toward the owner's storage quota.
- [AI agents](../agents.md#sites) connected over MCP can make sites for the person who approved them, with the same rules. Drafting needs their **Change your files** access. Publishing, unpublishing and making an earlier version live need **Publish sites**, which is off unless the person ticks it. Agents can't delete sites, and can't trash or restore a published one. The site tools exist only while `SITES_URL` is set.
- The site editor and agents check that a draft hasn't changed since they read it, so neither overwrites the other. When it has, the editor shows a warning and lets the person load the latest draft or keep theirs.

## Files sites

A site with the **Files** format holds a repository of files instead of one document, for example a Next.js or Vite app you've built. There's no draft. Every push stores all the files as a new numbered version, and one version is live:

- **Push** adds a version. Only people with access to the site see it.
- **Publish** makes the newest version live, and **Versions → Make live** goes back to an earlier one. You can also publish as part of a push.
- The last 20 versions are kept, plus the live one. Files that didn't change between versions are stored once. A push with exactly the same files as the newest version adds nothing.

It isn't a Git repository: you push finished builds, not commits. Keep the source in Git as usual.

### Building for a site

A site is served below `/<handle>/<slug>/`, and it's served as static files: nothing runs on the server. So the build has to be a static export made for that path. For a site at `/ann/app`:

| Tool | Setting | Folder to push |
| --- | --- | --- |
| Next.js | `output: 'export'` and `basePath: '/ann/app'` in `next.config`, then `next build` | `out` |
| Vite | `vite build --base=/ann/app/` | `dist` |
| Astro | `site` and `base: '/ann/app'` in `astro.config` | `dist` |

Next.js features that need a server (API routes that aren't static, middleware, server actions, on-demand rendering and image optimization) don't work in a static export. After each push DevDrive says if the build has no `index.html`, looks like source or a server build, or loads files from outside its address. If you change the site's address, push a build made for the new one.

### Pushing

- **In the app:** open the site and choose **Upload folder** (the build's output folder) or **Upload archive** (`.zip`, `.tar` or `.tar.gz`).
- **From a terminal or a script:** **Use a terminal** gives a command that packs a folder and uploads it with `tar` and `curl`. It works for 30 minutes and only for that site. Anyone who has it can push to the site during that time.
- **With an AI agent:** ask it to build the app and push it. See [AI agents](../agents.md#sites).

`.env` files, `.git`, a top-level `node_modules`, links and system files such as `.DS_Store` are left out of every push. Everything else in the folder can be read by everyone who can open the site, so check it for secrets.

A version can have up to 10,000 files, 25 MB each and 100 MB together. If a reverse proxy in front of `PUBLIC_URL` limits request sizes, allow at least 120 MB there, or larger pushes fail with status 413.

### How files are served

- `/about` serves `about.html`, and `/docs/` serves `docs/index.html`.
- An address that matches nothing gets the site's `404.html`. If there isn't one, the site is treated as a single-page app: its `index.html` answers page addresses, so routes like `/users/7` work.
- Pages run in the same sandbox as other sites, which has no lasting storage. Because many apps crash without it, DevDrive adds a small script to each page that provides `localStorage` and `sessionStorage` until the page is left or reloaded, and makes client-side navigation load the new page. So apps work, but they can't remember anything between pages.

## HTML and CSS in Markdown sites

HTML in a Markdown site goes into the page as written, and the editor's preview shows it as you type.

**CSS.** Put it in a `<style>` block anywhere in the page. Your CSS wins over the built-in theme, whatever selectors the theme uses. The page's content is inside `<main>`. The theme's colours are variables: `--bg`, `--fg` (text), `--muted`, `--line` (borders), `--soft` (code and table headings), `--link` and `--mark`.

```html
<style>
  :root { --link: #b4530a; }
  @media (prefers-color-scheme: dark) { :root { --link: #ffb45c; } }
  main { max-width: 64rem; }
  .card { padding: 1rem; border: 1px solid var(--line); border-radius: 8px; }
</style>

# Release plan

<div class="card">

This is still **Markdown**, because of the blank lines around it.

</div>
```

A variable set outside a media query applies in light and dark, so set both, as above, when one value doesn't suit both.

**Diagrams.** Paste an `<svg>` drawing as it is. To draw from text, load a library, for example Mermaid:

```html
<pre class="mermaid">
flowchart LR
  Draft --> Preview --> Publish
</pre>

<script type="module">
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs'
  mermaid.initialize({ startOnLoad: true })
</script>
```

Things to know:

- Start embedded HTML on its own line, with a blank line before it. A blank line inside it returns to Markdown, where lines indented by four spaces or more become code. `<style>`, `<script>`, `<pre>` and `<svg>` are exceptions: they are kept whole up to their closing tag.
- To show a tag instead of using it, put it in backticks or a code block, or write `&lt;` for `<`. Text such as `<name>` is otherwise read as a tag and disappears.
- Scripts run in the sandbox described below. Pages embedded with `<iframe>` run in it too, so ones that need cookies or storage, such as some video players, may not work.
- Older releases showed HTML in Markdown as text. Pages published then stay as they were until someone changes the draft and publishes it again.

## Security model

- Sites are served from their own origin, never from DevDrive's. The web service ignores `SITES_URL` when it has the same origin as `PUBLIC_URL`.
- Every page is sent with `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. JavaScript runs, but in an opaque origin: it can't read or set cookies, use `localStorage` or `IndexedDB`, or read other sites on the host. Pages can still load scripts, styles and images from other addresses, and send requests to them.
- A files site's scripts, styles, fonts and data files are sent with `Access-Control-Allow-Origin: *`, because its own pages have an opaque origin and couldn't load them otherwise. So another website that a viewer has open could read such a file if it knows the exact address. HTML pages are never sent with that header.
- Files pushed to a site are never opened on DevDrive's own origin. There they can only be downloaded, or shown as plain text.
- Unpublished, trashed, deleted and unknown addresses all get the same 404, and so does every address while Sites are turned off.
- A draft is visible only to people the site, or a folder it's in, is shared with. Sharing with edit access lets that person publish under the owner's address.
- Tailscale Services don't support Funnel, so sites can't be reached from the public internet. Who on the tailnet can reach them is set by your tailnet policy.
- Published pages, Markdown ones included, run whatever scripts their author wrote, so viewers should open sites only from people they trust.

## Requirements

- The DevDrive host runs Tailscale **v1.86.0 or later**.
- The host has a **tag-based identity**, for example `tag:devdrive`. Tailscale doesn't let a device signed in as a user host a Service. If the host is signed in as a person today, add the tag to `tagOwners` in the tailnet policy and sign the host in again with it (for example `sudo tailscale up --advertise-tags=tag:devdrive --force-reauth`). Once a device is tagged, the tag owns it instead of your account, and policy rules that match it by user stop applying.
- **MagicDNS** and **HTTPS certificates** are turned on for the tailnet (admin console → DNS).

## Setting up

1. **Define the Service.** In the Tailscale admin console, open **Services → Advertise → Define a Service**. Name it `sites` and add the port `tcp:443`.
2. **Allow access and approve the host.** In the tailnet policy file, grant access to the Service, and either let tagged hosts advertise it automatically or plan to approve the host by hand on the Services page:

   ```json
   {
     "grants": [{ "src": ["autogroup:member"], "dst": ["svc:sites"], "ip": ["443"] }],
     "autoApprovers": { "services": { "svc:sites": ["tag:devdrive"] } }
   }
   ```

   Merge these into your existing `grants` and `autoApprovers` rather than replacing them. Narrow `src` to a group if not everyone on the tailnet should see sites.

3. **Start the sites service.** In `.env`:

   ```sh
   COMPOSE_PROFILES=sites
   SITES_URL=https://sites.<tailnet>.ts.net
   # SITES_PORT=3100   # loopback port, if 3100 is taken
   ```

   Then run `docker compose up -d`. `scripts/update` keeps the service running on later updates, because Compose reads `COMPOSE_PROFILES` from `.env`.

4. **Serve it on the tailnet.** On the host:

   ```sh
   tailscale serve --service=svc:sites --https=443 http://127.0.0.1:3100
   tailscale serve status
   ```

   With `--service`, the configuration runs in the background without `--bg`. Approve the host on the Services page if you didn't set up auto-approval.

5. **Check it.** From another device on the tailnet, open `https://sites.<tailnet>.ts.net/_health`. It should answer `ok`. Then open DevDrive: **New** in All files offers **Site**, and Administration → Sites lists every site.

## Running Sites

- **Turning Sites off:** Administration → Sites → clear **Let people publish sites**. Every site goes offline and nothing is deleted. Sites stay in people's files, where they can still be renamed, moved and trashed, but they can't be opened, changed or published, and agents can only list them. Turn it back on to republish everything that was live.
- **Taking a site down:** people who can edit a site use **Unpublish** in the site editor, and owners can also move it to trash. Administrators can unpublish or permanently delete any site in Administration → Sites, including sites agents published. That list marks sites in trash. Each site's versions list shows the agent that published a version, and the audit activity records agents' site changes.
- **Taking the Service offline:** `tailscale serve drain svc:sites`, then `tailscale serve clear svc:sites` once open connections have finished.
- **Renaming the Service** changes the address. Define the new Service, move the `tailscale serve` configuration to it, and update `SITES_URL`. Existing links stop working.
- **Moving to another host:** define nothing new. Tag the new host, run step 4 there, and `tailscale serve clear svc:sites` on the old one.

## Backups and upgrades

Sites, their drafts, versions and pushed files are stored in PostgreSQL, so `scripts/backup` includes them. Large files sites make the database and its backups larger. The Tailscale Service definition, the policy file and the host's `tailscale serve` configuration belong to Tailscale and aren't part of the backup. After restoring to a new host, repeat steps 2 to 4 there.

`scripts/update` doesn't stop the sites service. It only reads the database, so it keeps serving while the backup runs, and `docker compose up -d` restarts it on the new release.

## Troubleshooting

- **New doesn't offer Site:** Sites are turned off, the open folder is a mounted folder, or `SITES_URL` is unset, isn't a bare `http://host` or `https://host` origin, or has the same origin as `PUBLIC_URL`. Administration → Sites shows setup steps when the server has no usable address. Recreate the web service after changing `.env` (`docker compose up -d`).
- **The address doesn't resolve or connect:** check `tailscale serve status`, that the host is tagged and approved on the Services page, that the client is v1.86.0 or later, and that your grant covers the viewer. Linux clients older than v1.94 may need `sudo tailscale set --accept-routes` to reach Services.
- **Certificate errors:** HTTPS certificates must be turned on for the tailnet. The first request can take a few seconds while Tailscale issues the certificate.
- **Every site is a 404:** Sites are turned off in Administration → Sites, or the site isn't published or is in trash (check the folders above it too). `docker compose ps sites` should show the service as healthy.
- **A pushed app shows a blank or unstyled page:** it was built for another address. Push it again from the site's page and read the notes, then set the base path as described in [Building for a site](#building-for-a-site).
- **"Quota exceeded" when saving, publishing or pushing:** drafts and every kept version count toward the owner's quota. Move old sites to trash (their space is freed when trash is emptied), or raise the quota in Administration → Users.
