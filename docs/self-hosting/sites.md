# Sites

Sites let people publish a single Markdown or HTML document from DevDrive to an address on your tailnet, such as `https://sites.<tailnet>.ts.net/owen/notes`. Anyone on the tailnet who can reach that address can open it without a DevDrive account. Each site is also an item in the owner's files, like a document or a repository.

These instructions have not been deployment-tested. Tailscale Services were in public beta when this was written.

## How it works

- People create sites from **New → Site** in All files, in My Drive or in a folder. A site is one Markdown or HTML document with a draft. **Publish** stores a numbered version and makes it live. The last 20 versions are kept, and an earlier one can be made live again or copied into the draft.
- Sites are Drive items, so they can be renamed (the name is the page title), moved between folders, starred, tagged, duplicated and moved to trash. They can't go in mounted folders. **Duplicate** makes an unpublished copy of the draft at the first free `<slug>-copy` address.
- Access follows Drive sharing, directly or through a folder. People who can view a site see its draft and versions. People who can edit it can change the draft and its settings, publish, unpublish and make an earlier version live. Only the owner can share, move or trash it. A site made in someone else's shared folder belongs to that folder's owner, like any item made there, so it uses their handle in its address and counts toward their quota.
- A site in trash, or in a folder in trash, isn't served. Restoring it puts its live version back online. When the trash retention period ends, the site, its draft and its versions are deleted.
- The `sites` Compose service serves each site's live version at `/<handle>/<slug>`. It only reads PostgreSQL. Its port is published on host loopback (`127.0.0.1:3100` by default).
- The host's Tailscale client serves that port to the tailnet as a [Tailscale Service](https://tailscale.com/docs/features/tailscale-services) named `svc:sites`. The Service has its own name and Tailscale address. No extra machine joins the tailnet.
- Markdown is rendered to a themed page (GitHub-flavoured Markdown, highlighted code, light and dark) when it is published. It can include [HTML and CSS](#html-and-css-in-markdown-sites). HTML is served exactly as written. A document can be up to 2,000,000 bytes. Drafts and stored versions count toward the owner's storage quota.
- [AI agents](../agents.md#sites) connected over MCP can make sites for the person who approved them, with the same rules. Drafting needs their **Change your files** access. Publishing, unpublishing and making an earlier version live need **Publish sites**, which is off unless the person ticks it. Agents can't delete sites, and can't trash or restore a published one. The site tools exist only while `SITES_URL` is set.
- The site editor and agents check that a draft hasn't changed since they read it, so neither overwrites the other. When it has, the editor shows a warning and lets the person load the latest draft or keep theirs.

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

Sites, their drafts and versions are stored in PostgreSQL, so `scripts/backup` includes them. The Tailscale Service definition, the policy file and the host's `tailscale serve` configuration belong to Tailscale and aren't part of the backup. After restoring to a new host, repeat steps 2 to 4 there.

`scripts/update` doesn't stop the sites service. It only reads the database, so it keeps serving while the backup runs, and `docker compose up -d` restarts it on the new release.

## Troubleshooting

- **New doesn't offer Site:** Sites are turned off, the open folder is a mounted folder, or `SITES_URL` is unset, isn't a bare `https://host` origin, or has the same origin as `PUBLIC_URL`. Administration → Sites shows setup steps when the server has no usable address. Recreate the web service after changing `.env` (`docker compose up -d`).
- **The address doesn't resolve or connect:** check `tailscale serve status`, that the host is tagged and approved on the Services page, that the client is v1.86.0 or later, and that your grant covers the viewer. Linux clients older than v1.94 may need `sudo tailscale set --accept-routes` to reach Services.
- **Certificate errors:** HTTPS certificates must be turned on for the tailnet. The first request can take a few seconds while Tailscale issues the certificate.
- **Every site is a 404:** Sites are turned off in Administration → Sites, or the site isn't published or is in trash (check the folders above it too). `docker compose ps sites` should show the service as healthy.
- **"Quota exceeded" when saving or publishing:** drafts and every kept version count toward the owner's quota. Move old sites to trash (their space is freed when trash is emptied), or raise the quota in Administration → Users.
