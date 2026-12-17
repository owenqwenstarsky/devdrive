# Sites

Sites let people publish a single Markdown or HTML document from DevDrive to an address on your tailnet, such as `https://sites.<tailnet>.ts.net/owen/notes`. Anyone on the tailnet who can reach that address can open it without a DevDrive account. Sites are separate from Drive files and Git repositories.

These instructions have not been deployment-tested. Tailscale Services were in public beta when this was written.

## How it works

- People create sites under **Sites** in DevDrive. A site is one Markdown or HTML document with a private draft. **Publish** stores a numbered version and makes it live. The last 20 versions are kept, and the owner can make an earlier one live again or copy it into the draft.
- The `sites` Compose service serves each site's live version at `/<handle>/<slug>`. It only reads PostgreSQL. Its port is published on host loopback (`127.0.0.1:3100` by default).
- The host's Tailscale client serves that port to the tailnet as a [Tailscale Service](https://tailscale.com/docs/features/tailscale-services) named `svc:sites`. The Service has its own name and Tailscale address. No extra machine joins the tailnet.
- Markdown is rendered to a themed page (GitHub-flavoured Markdown, highlighted code, light and dark) when it is published. HTML is served exactly as written. A document can be up to 2,000,000 bytes. Drafts and stored versions count toward the owner's storage quota.
- [AI agents](../agents.md#sites) connected over MCP can make sites for the person who approved them, with the same rules. Drafting needs their **Change your files** access. Publishing, unpublishing and making an earlier version live need **Publish sites**, which is off unless the person ticks it. Agents can't delete sites. The site tools exist only while `SITES_URL` is set.
- The site editor and agents check that a draft hasn't changed since they read it, so neither overwrites the other. When it has, the editor shows a warning and lets the person load the latest draft or keep theirs.

## Security model

- Sites are served from their own origin, never from DevDrive's. The web service ignores `SITES_URL` when it has the same origin as `PUBLIC_URL`.
- Every page is sent with `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. JavaScript runs, but in an opaque origin: it can't read or set cookies, use `localStorage` or `IndexedDB`, or read other sites on the host. Pages can still load scripts, styles and images from other addresses, and send requests to them.
- Unpublished, deleted and unknown addresses all get the same 404, and so does every address while Sites are turned off.
- Tailscale Services don't support Funnel, so sites can't be reached from the public internet. Who on the tailnet can reach them is set by your tailnet policy.
- Published HTML runs whatever scripts its author wrote, so viewers should open sites only from people they trust.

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

5. **Check it.** From another device on the tailnet, open `https://sites.<tailnet>.ts.net/_health`. It should answer `ok`. Then open DevDrive: **Sites** appears in the navigation, and Administration → Sites lists every site.

## Running Sites

- **Turning Sites off:** Administration → Sites → clear **Let people publish sites**. Every site goes offline, owners and their agents can only see their list, and nothing is deleted. Turn it back on to republish everything that was live.
- **Taking a site down:** owners use **Unpublish** or **Delete** in the site editor. Administrators can do the same for any site in Administration → Sites, including sites agents published. Each site's versions list shows the agent that published a version, and the audit activity records agents' site changes.
- **Taking the Service offline:** `tailscale serve drain svc:sites`, then `tailscale serve clear svc:sites` once open connections have finished.
- **Renaming the Service** changes the address. Define the new Service, move the `tailscale serve` configuration to it, and update `SITES_URL`. Existing links stop working.
- **Moving to another host:** define nothing new. Tag the new host, run step 4 there, and `tailscale serve clear svc:sites` on the old one.

## Backups and upgrades

Sites, their drafts and versions are stored in PostgreSQL, so `scripts/backup` includes them. The Tailscale Service definition, the policy file and the host's `tailscale serve` configuration belong to Tailscale and aren't part of the backup. After restoring to a new host, repeat steps 2 to 4 there.

`scripts/update` doesn't stop the sites service. It only reads the database, so it keeps serving while the backup runs, and `docker compose up -d` restarts it on the new release.

## Troubleshooting

- **Sites doesn't appear in DevDrive:** `SITES_URL` is unset, isn't a bare `https://host` origin, or has the same origin as `PUBLIC_URL`. Administration → Sites shows setup steps when the server has no usable address. Recreate the web service after changing `.env` (`docker compose up -d`).
- **The address doesn't resolve or connect:** check `tailscale serve status`, that the host is tagged and approved on the Services page, that the client is v1.86.0 or later, and that your grant covers the viewer. Linux clients older than v1.94 may need `sudo tailscale set --accept-routes` to reach Services.
- **Certificate errors:** HTTPS certificates must be turned on for the tailnet. The first request can take a few seconds while Tailscale issues the certificate.
- **Every site is a 404:** Sites are turned off in Administration → Sites, or the site isn't published. `docker compose ps sites` should show the service as healthy.
- **"Quota exceeded" when saving or publishing:** drafts and every kept version count toward the owner's quota. Delete old sites, or raise the quota in Administration → Users.
