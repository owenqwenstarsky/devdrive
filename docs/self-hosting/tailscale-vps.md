# Tailnet-only install on a VPS (plain HTTP)

This guide takes a VPS that already runs Docker to a complete DevDrive install that only your tailnet can reach. You won't need a public domain, a reverse proxy or certificates, and nothing on the VPS listens on the public internet. It covers every step: preparing the host and the tailnet, installing, the first administrator, Sites, Git over HTTP and SSH, mounted folders, backups, updates, restores and removal.

These instructions have not been deployment-tested. Rehearse on a disposable VPS before you put real data in.

## Contents

- [What you'll end up with](#what-youll-end-up-with)
- [Limits of plain HTTP](#limits-of-plain-http)
- [Conventions](#conventions)
- [Part 1: Prepare the VPS](#part-1-prepare-the-vps)
- [Part 2: Prepare the tailnet](#part-2-prepare-the-tailnet)
- [Part 3: Install DevDrive](#part-3-install-devdrive)
- [Part 4: First administrator and instance settings](#part-4-first-administrator-and-instance-settings)
- [Part 5: Sites](#part-5-sites)
- [Part 6: Git](#part-6-git)
- [Part 7: Mounted folders](#part-7-mounted-folders)
- [Part 8: Desktop app and AI agents](#part-8-desktop-app-and-ai-agents)
- [Part 9: Backups](#part-9-backups)
- [Part 10: Updating](#part-10-updating)
- [Part 11: Restoring from a backup](#part-11-restoring-from-a-backup)
- [Part 12: Optional host firewall](#part-12-optional-host-firewall)
- [Part 13: Switching to HTTPS later](#part-13-switching-to-https-later)
- [Part 14: Stopping and removing DevDrive](#part-14-stopping-and-removing-devdrive)
- [Troubleshooting](#troubleshooting)
- [Reference](#reference)

## What you'll end up with

| What                | Address on the tailnet                                | Served from (VPS loopback) |
| ------------------- | ----------------------------------------------------- | -------------------------- |
| DevDrive (web, API) | `http://myvps.tail1234.ts.net:3200`                   | `127.0.0.1:3201` (`web`)   |
| Git over HTTP       | `http://myvps.tail1234.ts.net:3200/git/<handle>/<slug>.git` | same as DevDrive      |
| Sites (optional)    | `http://sites.tail1234.ts.net`                        | `127.0.0.1:3100` (`sites`) |
| Git over SSH (optional) | `ssh://git@myvps.tail1234.ts.net:2222/<handle>/<slug>.git` | `127.0.0.1:2223` (`git`) |

- Every container port is bound to `127.0.0.1` on the VPS. The Tailscale client on the VPS forwards tailnet ports to them with `tailscale serve`, so nothing gets a public port.
- DevDrive itself speaks plain HTTP. Tailscale (WireGuard) encrypts the traffic between tailnet devices, so passwords, session cookies and Git tokens never cross the internet in cleartext.
- PostgreSQL and the worker have no published ports, and neither does the Git service's internal HTTP port. Only its SSH port is published on loopback, and only if you set up Git over SSH.

## Limits of plain HTTP

- **The desktop app can't sign in.** It accepts `http://` only for `localhost` and `127.0.0.1`, and otherwise stops with "Use HTTPS". Use the browser, or switch to HTTPS ([Part 13](#part-13-switching-to-https-later)), which needs no domain either.
- **AI agents will probably fail to sign in.** Agent sign-in uses OAuth, and agents generally require HTTPS for servers that aren't local. This is untested. Part 13 fixes it too.
- **The browser UI works.** It supports plain-HTTP origins. Copying text uses the legacy copy command, because browsers don't offer the async clipboard API there.

## Conventions

Replace these placeholders everywhere:

| Placeholder             | Meaning                                                                 |
| ----------------------- | ----------------------------------------------------------------------- |
| `myvps.tail1234.ts.net` | The VPS's full MagicDNS name. You'll look it up in [step 2.3](#23-look-up-the-vpss-tailnet-name). |
| `tail1234.ts.net`       | Your tailnet's DNS name (the part after the machine name).               |
| `<version>`             | A DevDrive release number, such as `0.3.16`, without a leading `v`.     |
| `<handle>`, `<slug>`    | A DevDrive account handle and a repository's slug.                      |
| `you`                   | Your non-root login on the VPS.                                         |

Each command block says where it runs:

- **VPS:** in an SSH session on the VPS, as your normal user (not root). Use `sudo` only where it's shown.
- **Laptop:** on a computer of yours that is on the tailnet.
- **Admin console:** in the Tailscale admin console at <https://login.tailscale.com/admin>.

The commands assume Debian or Ubuntu. On other distributions, swap `apt-get` for your package manager.

## Part 1: Prepare the VPS

### 1.1 Check Docker and Compose

**VPS:**

```sh
docker --version
docker compose version     # must say v2 or later
```

If `docker compose` isn't found but `docker-compose` is, you have the old Compose v1. Install the Compose plugin (`sudo apt-get install -y docker-compose-plugin` from Docker's repository) before going on.

### 1.2 Let your user run Docker without sudo

The DevDrive scripts call `docker compose` directly, and they must run as the user who owns the checkout. Running them with `sudo` leaves root-owned files in the checkout and breaks Git.

**VPS:**

```sh
docker ps
```

If that fails with "permission denied while trying to connect to the Docker daemon socket", add yourself to the `docker` group, then log out and back in:

```sh
sudo usermod -aG docker "$USER"
exit
```

SSH in again and confirm that `docker ps` now works without `sudo`. Membership of the `docker` group is equivalent to root on this machine, so grant it only to administrators.

### 1.3 Install Git, jq, OpenSSL, GnuPG and Node 24

`scripts/update`, `scripts/backup` and `scripts/restore` run on the host with plain Node. Node 18 is the minimum for `scripts/update`; backups and restores verify their manifest with Node 24.

**VPS:**

```sh
sudo apt-get update
sudo apt-get install -y git jq openssl gnupg ca-certificates curl
node --version 2>/dev/null || echo "Node not installed"
```

If Node is missing or older than v24, install Node 24 from NodeSource. Read the script before you run it:

```sh
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
less /tmp/nodesource_setup.sh
sudo bash /tmp/nodesource_setup.sh
sudo apt-get install -y nodejs
node --version             # v24.x
```

### 1.4 Check Tailscale on the VPS

**VPS:**

```sh
tailscale version          # Sites need v1.86.0 or later
tailscale status           # the VPS must be listed, and not "Logged out"
```

If Tailscale is older than v1.86.0 and you want Sites, update it first (`sudo apt-get install --only-upgrade tailscale` with Tailscale's repository configured).

### 1.5 Check that the ports are free

**VPS:**

```sh
sudo ss -ltnp | grep -E ':(3100|3200|3201|2222|2223)\b' || echo "All free"
```

If something already uses one of these ports, pick another number and use it consistently wherever this guide uses that port.

### 1.6 Keep a way in that doesn't depend on Tailscale

[Part 2](#part-2-prepare-the-tailnet) changes the VPS's Tailscale identity, and [Part 12](#part-12-optional-host-firewall) can change its firewall. If you SSH in over Tailscale today, make sure your VPS provider's web console works, or that public SSH still works, before you continue. You can close public SSH again at the end.

## Part 2: Prepare the tailnet

### 2.1 Turn on MagicDNS

**Admin console:** open **DNS** and make sure **MagicDNS** is enabled. Note the **Tailnet DNS name** shown on that page (for example `tail1234.ts.net`).

HTTPS certificates are not needed for this guide. You'll only turn them on if you switch to HTTPS later.

### 2.2 Give the VPS a tag

Sites are served as a Tailscale Service, and Tailscale only lets tagged devices host Services. A tag is also the cleanest way to write policy rules for the VPS, and tagging normally turns off key expiry, so the server doesn't drop off the tailnet when its key expires. Check **Machines** afterwards: the VPS should say **Expiry disabled**; if it doesn't, choose **⋯ → Disable key expiry**. Do this even if you skip Sites for now.

1. **Admin console:** open **Access controls** and edit the policy file. Add a tag owner. If the file already has a `tagOwners` section, merge the line into it rather than adding a second one:

   ```json
   "tagOwners": {
     "tag:devdrive": ["autogroup:admin"]
   }
   ```

   Save the policy.

2. **Admin console:** open **Machines**, click **⋯** next to the VPS, choose **Edit ACL tags…**, add `tag:devdrive` and save.

   Alternatively, on the VPS, run `sudo tailscale up --advertise-tags=tag:devdrive --force-reauth` and open the sign-in link it prints. This signs the VPS in again and will cut off an SSH session that runs over Tailscale. If `tailscale up` complains that you must mention all non-default flags, repeat the flags it lists.

Once tagged, the device belongs to the tag instead of your account. Policy rules, including Tailscale SSH rules, that match it by user stop applying. Add rules for `tag:devdrive` in [step 2.5](#25-grant-access-in-the-tailnet-policy) if you rely on them.

### 2.3 Look up the VPS's tailnet name

**VPS:**

```sh
tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//'
```

It prints something like `myvps.tail1234.ts.net`. If tagging renamed the machine (for example to `myvps-1`), rename it back in **Machines → ⋯ → Edit machine name** now, because this name becomes part of DevDrive's permanent address.

**That name plus `:3200` is the only address DevDrive will accept changes from.** Pages loaded under the `100.x.y.z` IP, the short name `myvps` or another port fail to sign in or save with "Invalid origin". Make sure everyone uses the full name.

### 2.4 Define the Sites Service (skip if you don't want Sites)

**Admin console:** open **Services**, choose **Advertise → Define a Service**, name it `sites` and add the port `tcp:80`. Save it.

### 2.5 Grant access in the tailnet policy

**Admin console:** edit the policy file again and merge in these entries. If the policy already has a `grants` or `autoApprovers` section, add the items to it rather than creating a second one:

```json
"grants": [
  { "src": ["autogroup:member"], "dst": ["tag:devdrive"], "ip": ["3200", "2222"] },
  { "src": ["autogroup:member"], "dst": ["svc:sites"], "ip": ["80"] }
],
"autoApprovers": {
  "services": { "svc:sites": ["tag:devdrive"] }
}
```

- The first grant lets every member of your tailnet reach DevDrive (3200) and Git over SSH (2222). Add `"22"` to its list if you SSH to the VPS over the tailnet. If your policy still has the default allow-all `acls` rule, members can already reach them, but the explicit grant keeps working if you tighten the policy later.
- The second grant lets members open Sites.
- `autoApprovers` lets the tagged VPS host `svc:sites` without approving it by hand.
- To limit access to some people, replace `autogroup:member` with a group, for example `group:devdrive`, defined in the policy's `groups` section.

Save the policy. Leave out the `svc:sites` lines if you skipped step 2.4.

## Part 3: Install DevDrive

### 3.1 Clone the repository

**VPS:**

```sh
sudo mkdir -p /opt/devdrive
sudo chown "$USER": /opt/devdrive
git clone https://github.com/owenqwenstarsky/devdrive.git /opt/devdrive
cd /opt/devdrive
```

Every later command on the VPS runs from `/opt/devdrive` unless it says otherwise. Keep this checkout: `scripts/update`, `scripts/backup` and `scripts/restore` live in it, and `scripts/update` keeps it on the right release.

### 3.2 Create `.env` with random secrets

**VPS:**

```sh
cp .env.example .env
chmod 600 .env
for k in POSTGRES_PASSWORD BETTER_AUTH_SECRET GIT_SECRET BOOTSTRAP_SECRET; do
  sed -i "s|^$k=.*|$k=$(openssl rand -hex 32)|" .env
done
grep -E '^(POSTGRES_PASSWORD|BETTER_AUTH_SECRET|GIT_SECRET|BOOTSTRAP_SECRET)=' .env
```

The last command should show four different 64-character values. What they're for:

- `POSTGRES_PASSWORD`: the database password. Compose builds the database address from it.
- `BETTER_AUTH_SECRET`: signs sign-in sessions. Changing it signs everyone out.
- `GIT_SECRET`: authenticates the web and worker services to the internal Git service.
- `BOOTSTRAP_SECRET`: lets the first person create the administrator account ([Part 4](#part-4-first-administrator-and-instance-settings)).

Keep `.env` private. Anyone who reads it can take over the instance. You'll copy it into your encrypted backups in [Part 9](#part-9-backups).

### 3.3 Set the address and port

**VPS:** open `.env` in an editor (`nano .env`) and set these lines, using your name from step 2.3. Add `PORT`, which isn't in the example file:

```ini
PUBLIC_URL=http://myvps.tail1234.ts.net:3200
PORT=3201
```

- `PUBLIC_URL` is the exact origin people and agents use: `http://`, the full MagicDNS name and `:3200`, with no trailing slash and no path.
- `PORT` is the loopback port the `web` container is published on. `tailscale serve` forwards tailnet port 3200 to it in [step 3.7](#37-serve-devdrive-on-the-tailnet), and `scripts/update` checks health on it.

Leave these lines as they are. They're only used by developers running DevDrive outside Docker:

```ini
DATABASE_URL=postgresql://drive:REPLACE@localhost:5432/drive
GIT_URL=http://127.0.0.1:4100
BLOB_ROOT=/data/files
REPO_ROOT=/data/git
```

Leave these at their defaults too unless you have a reason to change them:

- `DEVDRIVE_UPDATE_CHECK=1`: Administration → Instance shows when a newer release exists. Set `0` to stop it asking GitHub.
- `DEVDRIVE_AGENT_DISCOVERY=1`: set `0` if the VPS can't reach the internet.
- `MOUNT_ROOTS=` and `SITES_URL=`: empty until [Part 7](#part-7-mounted-folders) and [Part 5](#part-5-sites).

### 3.4 Pick the release

**VPS:**

```sh
scripts/update --check
```

It prints something like:

```text
Running: unknown
Newest:  0.3.16
Update with: scripts/update 0.3.16
```

Put the newest version in `.env`:

```ini
DEVDRIVE_VERSION=<version>
```

Then check out the matching tag, so `compose.yaml` and the scripts match the images:

```sh
git checkout --detach v<version>
git describe --tags        # v<version>
```

Git prints a note about a "detached HEAD". That's expected.

### 3.5 Pull the images and start

**VPS:**

```sh
docker compose pull
docker compose up -d
docker compose ps -a
```

The images are public on GitHub Container Registry, so no `docker login` is needed. What `ps -a` should show after a minute:

| Service   | Expected state                              |
| --------- | ------------------------------------------- |
| `db`      | `Up … (healthy)`                            |
| `migrate` | `Exited (0)`. It runs once and stops.       |
| `web`     | `Up`                                        |
| `worker`  | `Up`                                        |
| `git`     | `Up`                                        |

If `migrate` shows any other exit code, stop and read its log before going on:

```sh
docker compose logs migrate
```

If `web`, `worker` or `git` keep restarting, read their logs with `docker compose logs --tail=100 web worker git`.

### 3.6 Check DevDrive on the VPS

**VPS:**

```sh
curl -s http://127.0.0.1:3201/api/v1/version; echo
```

It should print JSON that includes your `<version>`.

### 3.7 Serve DevDrive on the tailnet

**VPS:**

```sh
sudo tailscale serve --bg --http=3200 http://127.0.0.1:3201
tailscale serve status
```

- `--bg` saves the configuration in Tailscale's state, so it survives reboots and Tailscale restarts. You don't need a systemd unit.
- It's served on the tailnet only. Don't use `tailscale funnel`, which would publish DevDrive on the internet.

### 3.8 Check from your laptop

**Laptop:**

```sh
curl -s http://myvps.tail1234.ts.net:3200/api/v1/version; echo
```

It should print the same JSON as step 3.6.

### 3.9 Check that nothing is public

**VPS:**

```sh
sudo ss -ltnp | grep -E ':(3100|3201|2223)\b'
```

Every line must show `127.0.0.1:`, never `0.0.0.0:` or `[::]:`. Then, from a device that is **not** on the tailnet (for example your phone with Tailscale switched off), try `http://<VPS public IP>:3200` and `http://<VPS public IP>:3201`. Both must fail to connect.

## Part 4: First administrator and instance settings

### 4.1 Create the administrator

1. **VPS:** print the bootstrap secret with `grep ^BOOTSTRAP_SECRET= /opt/devdrive/.env` and copy the value after `=`.
2. **Laptop:** open `http://myvps.tail1234.ts.net:3200` in a browser.
3. Fill in the first-setup form, and paste the bootstrap secret into **Setup code**. Only this first setup can create an administrator.

### 4.2 Replace the bootstrap secret

The bootstrap secret has done its job. Replace it so a leaked copy is useless. It must stay nonempty.

**VPS:**

```sh
sed -i "s|^BOOTSTRAP_SECRET=.*|BOOTSTRAP_SECRET=$(openssl rand -hex 32)|" .env
docker compose up -d
```

`up -d` recreates only the containers whose settings changed, here `web`.

### 4.3 Review the instance settings

In DevDrive, open **Administration**:

- **Instance:** shows the running version and, when there is one, a newer release with the command to install it. **Allow AI agents** is on by default. Over plain HTTP agents probably can't sign in anyway ([Part 8](#part-8-desktop-app-and-ai-agents)), so you can turn it off until you switch to HTTPS.
- **Users:** invitations, accounts and storage quotas.
- **Storage:** mounted folders ([Part 7](#part-7-mounted-folders)).
- **Sites:** shows setup steps until [Part 5](#part-5-sites) is done, then lists every site.
- **Logs:** failed worker jobs, for example search indexing.

### 4.4 Invite people

1. Make sure the person can reach the VPS over Tailscale: they're a member of your tailnet (admin console → **Users → Invite users**) and the policy from step 2.5 covers them.
2. In DevDrive, open **Administration → Users** and create an invitation for their email address.
3. Send them the invitation link privately. It works once, expires after 24 hours, and opens the sign-up form with the code and email filled in. The code travels in the link's fragment, so it never reaches server logs.
4. The person opens the link on a tailnet device and signs up.

There's no outgoing email, so DevDrive never sends the link itself.

## Part 5: Sites

Sites let people publish a Markdown or HTML page at `http://sites.tail1234.ts.net/<handle>/<slug>`. Anyone on the tailnet who can reach that address can open it without a DevDrive account. The `sites` service only reads the database. It's served from its own origin, never DevDrive's, because published pages run scripts. See [Sites](sites.md) for what Sites do and their security model.

You need steps [2.2](#22-give-the-vps-a-tag), [2.4](#24-define-the-sites-service-skip-if-you-dont-want-sites) and [2.5](#25-grant-access-in-the-tailnet-policy) done, and Tailscale v1.86.0 or later on the VPS.

### 5.1 Turn on the sites service

**VPS:** in `.env`, set:

```ini
COMPOSE_PROFILES=sites
SITES_URL=http://sites.tail1234.ts.net
SITES_PORT=3100
```

- `COMPOSE_PROFILES=sites` makes Compose start the `sites` service. `scripts/update` reads `.env` too, so the service keeps running after updates.
- `SITES_URL` is the Service's address. It must be a bare `http://host` or `https://host` origin, and it must not be the same origin as `PUBLIC_URL`. DevDrive ignores it otherwise.
- `SITES_PORT` is the loopback port the service is published on.

Start it and recreate `web` so it picks up `SITES_URL`:

```sh
docker compose up -d
docker compose ps sites                           # Up … (healthy) after about 30 s
curl -s http://127.0.0.1:3100/_health; echo       # ok
```

### 5.2 Serve the Service on the tailnet

**VPS:**

```sh
sudo tailscale serve --service=svc:sites --http=80 http://127.0.0.1:3100
tailscale serve status
```

With `--service`, the configuration runs in the background and persists without `--bg`. If you didn't set up `autoApprovers` in step 2.5, approve the VPS for `svc:sites` on the admin console's **Services** page.

If your Tailscale version refuses `--http` together with `--service`, serve the Service over HTTPS instead, as [Sites](sites.md#setting-up) describes: turn on HTTPS certificates, define the Service with `tcp:443`, grant `443`, run `sudo tailscale serve --service=svc:sites --https=443 http://127.0.0.1:3100`, and set `SITES_URL=https://sites.tail1234.ts.net`.

### 5.3 Check it

**Laptop:**

```sh
curl -s http://sites.tail1234.ts.net/_health; echo     # ok
```

Then, in DevDrive:

1. Reload the page. **New** in All files should offer **Site**, and **Administration → Sites** should list sites instead of setup steps.
2. Create a site, type a line of Markdown, choose **Publish**, and open its address. You should see the page.

If the address doesn't resolve on a Linux laptop with Tailscale older than v1.94, run `sudo tailscale set --accept-routes` there.

## Part 6: Git

### 6.1 Create a repository and a token

1. In DevDrive, create a repository with **New → Repository**. Give it a lowercase slug. The first branch should be `main`.
2. Open **Settings → Security & devices**. Under Git credentials, choose **HTTPS access token**, give it a label, tick **Allow pushes** if you want to push, and choose **Create token**. Copy the token, because it's shown once.

### 6.2 Clone and push over HTTP

**Laptop:**

```sh
git clone http://myvps.tail1234.ts.net:3200/git/<handle>/<slug>.git
```

Git asks for a username and password. Enter your DevDrive handle as the username (any username works) and the token as the password. The clone URL stays the same when you rename or move the repository in DevDrive.

To stop Git asking every time, let it store the token. On macOS the system keychain does this by default; elsewhere use:

```sh
git config --global credential.helper store    # saves it in ~/.git-credentials in plain text
```

Push protection currently covers every branch of a repository, so leave it off if you push branches directly.

### 6.3 Git over SSH (optional)

The `git` service has an SSH server built in. It turns on when `SSH_HOST_KEY` points to a host key, and listens on port 2222 inside the container. It only accepts Ed25519 keys, and it never offers a shell.

**1. Make a host key.** This key is the server's SSH identity. Keep it across updates and restores, or every client warns that the host changed.

**VPS:**

```sh
sudo mkdir -p /opt/devdrive-secrets
sudo chmod 700 /opt/devdrive-secrets
sudo ssh-keygen -t ed25519 -N '' -C devdrive-git -f /opt/devdrive-secrets/ssh_host_ed25519_key
sudo chown 1000:1000 /opt/devdrive-secrets/ssh_host_ed25519_key
sudo chmod 600 /opt/devdrive-secrets/ssh_host_ed25519_key
sudo ssh-keygen -lf /opt/devdrive-secrets/ssh_host_ed25519_key.pub
```

The containers run as the `node` user, UID 1000, so that user must own the key. Write down the `SHA256:…` fingerprint the last command prints.

**2. Mount it into the `git` service.** Create `compose.override.yaml` next to `compose.yaml`. If you already made one for mounted folders in [Part 7](#part-7-mounted-folders), add the `git` lines to it instead; the [Reference](#reference) shows a combined file.

**VPS:** `nano compose.override.yaml`:

```yaml
services:
  git:
    environment:
      SSH_HOST_KEY: /run/secrets/ssh_host_ed25519_key
    volumes:
      - /opt/devdrive-secrets/ssh_host_ed25519_key:/run/secrets/ssh_host_ed25519_key:ro
    ports:
      - '127.0.0.1:2223:2222'
```

Compose reads `compose.override.yaml` automatically, and so does `scripts/update`. Keep your changes there and never edit `compose.yaml`, because `scripts/update` refuses to run when tracked files are changed.

Apply it:

```sh
docker compose config --quiet && echo "Compose file OK"
docker compose up -d
docker compose logs --tail=20 git
sudo ss -ltnp | grep ':2223\b'                   # 127.0.0.1:2223
```

**3. Serve it on the tailnet.**

**VPS:**

```sh
sudo tailscale serve --bg --tcp=2222 tcp://127.0.0.1:2223
tailscale serve status
```

**4. Register your key in DevDrive.** **Laptop:** if you don't have an Ed25519 key yet, make one with `ssh-keygen -t ed25519`. Print the public key with `cat ~/.ssh/id_ed25519.pub`. In DevDrive, open **Settings → Security & devices**, choose **SSH key** under Git credentials, give it a label, paste the key into **SSH public key**, tick **Allow pushes** if you want to push, and choose **Add SSH key**. Only Ed25519 keys are accepted.

**5. Verify the host key and clone.**

**Laptop:**

```sh
ssh-keyscan -p 2222 -t ed25519 myvps.tail1234.ts.net 2>/dev/null | ssh-keygen -lf -
```

The fingerprint must match the one from step 1. Only then clone, and answer `yes` when SSH asks to trust the host:

```sh
git clone ssh://git@myvps.tail1234.ts.net:2222/<handle>/<slug>.git
```

## Part 7: Mounted folders

Mounted folders show existing directories on the VPS in DevDrive. The files stay on the VPS: changes made in DevDrive change the originals, and changes made on the VPS appear in DevDrive. Git repositories inside them can be browsed and cloned, read-only. Read [Mounted folders](mounted-folders.md) before you register anything writable.

This example exposes two directories:

| Root name | Host directory | Container path   | Mode       |
| --------- | -------------- | ---------------- | ---------- |
| `media`   | `/srv/media`   | `/mounts/media`  | read-only  |
| `storage` | `/srv/storage` | `/mounts/storage`| read-write |

### 7.1 Create the host directories and set permissions

Create every host directory before Compose starts. Docker creates a missing bind source as an empty, root-owned directory, which DevDrive then treats as unavailable or unwritable.

**VPS:**

```sh
sudo mkdir -p /srv/media /srv/storage
sudo chmod -R a+rX /srv/media              # read-only root: UID 1000 must be able to read
sudo chown -R 1000:1000 /srv/storage       # writable root: UID 1000 must be able to write
```

If the directory holds existing files that must keep their owner, grant UID 1000 access with ACLs instead of `chown`:

```sh
sudo apt-get install -y acl
sudo setfacl -R -m u:1000:rwX -m d:u:1000:rwX /srv/storage
```

### 7.2 Name the roots in `.env`

**VPS:** in `.env`:

```ini
MOUNT_ROOTS=media=/mounts/media,storage=/mounts/storage
```

Names use lowercase letters, digits and hyphens, up to 32 characters. Paths are container paths, absolute and not overlapping.

### 7.3 Bind the directories into the containers

The `web` and `worker` services need each root at the same container path with the same mode. The `git` service needs it read-only, to browse and clone repositories found in it.

**VPS:** add to `compose.override.yaml` (create it if it doesn't exist; the [Reference](#reference) shows a combined file with SSH):

```yaml
services:
  web:
    volumes:
      - /srv/media:/mounts/media:ro
      - /srv/storage:/mounts/storage:rw
  worker:
    volumes:
      - /srv/media:/mounts/media:ro
      - /srv/storage:/mounts/storage:rw
  git:
    volumes:
      - /srv/media:/mounts/media:ro
      - /srv/storage:/mounts/storage:ro
```

Apply and check:

```sh
docker compose config --quiet && echo "Compose file OK"
docker compose up -d
docker compose exec web ls /mounts/media /mounts/storage
docker compose exec worker touch /mounts/storage/.write-test && docker compose exec worker rm /mounts/storage/.write-test && echo writable
```

### 7.4 Raise the file-watch limit

The worker watches mounted folders for changes. Large trees exceed Linux's default inotify limit, and DevDrive then falls back to reconciling every 15 minutes.

**VPS:**

```sh
echo 'fs.inotify.max_user_watches=524288' | sudo tee /etc/sysctl.d/60-devdrive-inotify.conf
sudo sysctl --system | grep max_user_watches
```

### 7.5 Register the folders in DevDrive

In DevDrive, open **Administration → Storage → Mounted folders → Add mount**:

1. Choose a directory inside a root. The picker shows whether it's available and writable, and its free space.
2. Set the display name, the access mode (**Read-only** or **Read and write**), hidden files, automatic updates, trash retention, version history, **Allow public links** (off by default) and **Allow desktop sync** (on by default).
3. Add members as Viewer or Editor. Administrators always have access.
4. Review and confirm. The folder opens right away while the worker indexes it in the background.

DevDrive keeps trash and version history for a writable mount in a `.devdrive` directory inside it. Unregistering a mount never deletes host files.

## Part 8: Desktop app and AI agents

Over plain HTTP:

- **Desktop app:** sign-in fails with "Use HTTPS". Use the browser, or switch to HTTPS in [Part 13](#part-13-switching-to-https-later).
- **AI agents:** the MCP server is at `http://myvps.tail1234.ts.net:3200/mcp`, and **Settings → AI agents** shows the exact commands, for example:

  ```sh
  claude mcp add --transport http --scope user devdrive http://myvps.tail1234.ts.net:3200/mcp
  claude mcp login devdrive
  ```

  Agents usually refuse to sign in with OAuth over plain HTTP to a server that isn't local, so expect this to fail until you switch to HTTPS. See [AI agents](../agents.md) for what agents can do once connected.

## Part 9: Backups

`scripts/backup` writes a database dump, an archive of uploaded files, an archive of Git repositories, the image list, the schema and SHA-256 checksums into a new directory. It stops `web`, `worker` and `git` while it runs, keeps PostgreSQL running, and starts them again when it finishes, so DevDrive is offline for the duration.

### 9.1 Take a backup by hand

Pick a quiet moment: wait for uploads, Git pushes, merges and transfers to finish.

**VPS:**

```sh
cd /opt/devdrive
scripts/backup backups/manual-$(date +%Y%m%d-%H%M)
ls -l backups/
```

The destination must not exist yet. `backups/` is ignored by Git and Docker, and `scripts/update` puts its own pre-update backups there too. A backup without a verified manifest (for example after an interruption) is incomplete; delete it and take another.

### 9.2 What a backup does not include

Copy these separately into encrypted storage, once now and again whenever they change:

- `/opt/devdrive/.env` (secrets and settings)
- `/opt/devdrive/compose.override.yaml`
- `/opt/devdrive-secrets/` (the Git SSH host key)
- The files in mounted folders, including each mount's `.devdrive` directory (back them up with your usual host tools)
- The Tailscale policy, the `svc:sites` definition and the `tailscale serve` configuration (`tailscale serve status` shows it). These live in Tailscale.

**VPS:**

```sh
sudo tar -C /opt -cf - devdrive/.env devdrive/compose.override.yaml devdrive-secrets \
  | gpg --symmetric --cipher-algo AES256 -o ~/devdrive-config-$(date +%Y%m%d).tar.gpg
```

Leave `devdrive/compose.override.yaml` or `devdrive-secrets` out of the command if you didn't create them. Remember the passphrase; nobody can recover it.

### 9.3 Copy backups off the VPS

A backup on the same disk doesn't survive losing the VPS. Encrypt each backup and copy it to another machine, for example over the tailnet.

**VPS:**

```sh
name=manual-20261218-0300      # the backup directory's name
tar -C /opt/devdrive/backups -cf - "$name" \
  | gpg --symmetric --cipher-algo AES256 -o ~/"$name".tar.gpg
```

**Laptop** (or another backup host; use the VPS's public address instead if you don't SSH over the tailnet):

```sh
scp you@myvps.tail1234.ts.net:~/manual-20261218-0300.tar.gpg ~/devdrive-backups/
scp you@myvps.tail1234.ts.net:~/devdrive-config-*.tar.gpg ~/devdrive-backups/
```

Then delete the `.tar.gpg` copies on the VPS. The archives contain all private data, so keep them encrypted.

### 9.4 Schedule nightly backups (optional)

Each run takes DevDrive offline while it copies, so schedule it for a quiet hour.

**VPS:** `crontab -e`, then add:

```cron
0 3 * * * cd /opt/devdrive && scripts/backup backups/nightly-$(date +\%Y\%m\%d) >> $HOME/devdrive-backup.log 2>&1
```

- `%` must be escaped as `\%` in crontab.
- The job runs as you, so you need to be in the `docker` group ([step 1.2](#12-let-your-user-run-docker-without-sudo)).
- Backups accumulate. Check free space with `df -h /opt/devdrive` and remove old ones you've copied off the VPS with `rm -r backups/nightly-<date>`.

## Part 10: Updating

### 10.1 Find out about new releases

- **Administration → Instance** shows a newer release with its notes and the command to install it. The server asks GitHub at most every six hours.
- **VPS:** `cd /opt/devdrive && scripts/update --check`.

### 10.2 Before updating

1. Read the release notes and [Upgrades](upgrades.md) for manual steps. Releases that change the minor version (for example 0.3 → 0.4) may need desktop apps updated at the same time.
2. Check free space: the automatic backup needs room for the database, files and repositories. Run `df -h /opt/devdrive /var/lib/docker`.
3. Ask people who are live-editing to choose **Save version**.

### 10.3 Update

**VPS:**

```sh
cd /opt/devdrive
scripts/update              # the newest release
# or: scripts/update <version>
```

It shows what it will do and asks first. Then it:

1. Fetches the release tags and refuses if tracked files in the checkout were changed.
2. Pulls the new images while the current version keeps running.
3. Backs up into `backups/pre-<version>-<time>`. Web, worker and Git stop here.
4. Checks out the release tag and sets `DEVDRIVE_VERSION` in `.env`.
5. Starts the release. `migrate` applies database migrations before web, worker and Git start. `sites` restarts on the new image too.
6. Waits up to three minutes for `http://127.0.0.1:3201/api/v1/version` to report the new version.

If a step after the backup fails, it stops web, worker and Git again and prints the exact rollback steps. Your `.env`, `compose.override.yaml` and `tailscale serve` configuration stay as they are.

### 10.4 After updating

**VPS:**

```sh
docker compose ps -a        # migrate Exited (0); everything else Up
scripts/update --check      # Up to date.
```

Then sign in, download a file, clone and push a test repository, open a site, and open a document's version history. Copy the `backups/pre-<version>-<time>` backup off the VPS as in [step 9.3](#93-copy-backups-off-the-vps).

### 10.5 Rolling back

Migrations only move forward, so going back means restoring the pre-update backup:

1. `docker compose stop web worker git`
2. Check out the previous revision that `scripts/update` printed, and set `DEVDRIVE_VERSION` back in `.env`.
3. If `migrate` had already run, restore `backups/pre-<version>-<time>` as in [Part 11](#part-11-restoring-from-a-backup). If it never ran, `docker compose up -d` is enough.

## Part 11: Restoring from a backup

`scripts/restore` loads a backup into a **new** Compose project whose name starts with `restore-`. The original project and its volumes are never touched, so they stay your rollback point until you switch over.

### 11.1 Prepare the host

- **Same VPS:** nothing to do.
- **New VPS:** do [Part 1](#part-1-prepare-the-vps), tag it as in [step 2.2](#22-give-the-vps-a-tag), clone the repository as in [step 3.1](#31-clone-the-repository), and copy your backup and config archive to it. Decrypt them:

  ```sh
  gpg -d ~/devdrive-config-<date>.tar.gpg | sudo tar -C /opt -xf -
  mkdir -p /opt/devdrive/backups
  gpg -d ~/<backup name>.tar.gpg | tar -C /opt/devdrive/backups -xf -
  ```

  If the new VPS has a different MagicDNS name, either rename it to the old name in the admin console, or change `PUBLIC_URL` (and invitations, Git remotes and bookmarks) to the new one.

### 11.2 Check out the backup's release

The checkout's database schema must match the backup's. Find the version the backup was taken with:

**VPS:**

```sh
cd /opt/devdrive
grep devdrive-web backups/<backup name>/images.txt
```

The tag column shows the version. Check it out and pin it:

```sh
git fetch --tags
git checkout --detach v<version>
sed -i "s|^DEVDRIVE_VERSION=.*|DEVDRIVE_VERSION=<version>|" .env
docker compose pull
```

### 11.3 Restore into a new project

**VPS:**

```sh
scripts/restore backups/<backup name> restore-1
```

It verifies the checksums and the schema, creates the `restore-1` project's volumes, starts only its database, and loads the dump, files and repositories. If anything fails, keep the original instance and repeat with a new name, such as `restore-2`.

### 11.4 Check the restored copy

Start the restored project on its own loopback port, without `compose.override.yaml` and without Sites, so it can't clash with the running instance or write to mounted folders:

**VPS:**

```sh
COMPOSE_PROJECT_NAME=restore-1 PORT=3202 PUBLIC_URL=http://127.0.0.1:3202 COMPOSE_PROFILES= \
  docker compose -f compose.yaml up -d
```

**Laptop:** forward the port over SSH and open it:

```sh
ssh -L 3202:127.0.0.1:3202 you@myvps.tail1234.ts.net
# then browse to http://127.0.0.1:3202
```

Sign in and check accounts, files (download a few), Git repositories (clone one), document versions and shared folders. Don't connect desktop sync to it. When you're done:

```sh
COMPOSE_PROJECT_NAME=restore-1 docker compose -f compose.yaml stop
```

### 11.5 Switch over

**VPS:**

```sh
docker compose stop                               # stop the old instance; its volumes stay
echo 'COMPOSE_PROJECT_NAME=restore-1' >> .env     # make restore-1 the project from now on
docker compose up -d                              # now with your override and Sites
docker compose ps -a
curl -s http://127.0.0.1:3201/api/v1/version; echo
```

`tailscale serve` forwards to the same loopback ports, so the tailnet addresses keep working. `scripts/update` and `scripts/backup` read `COMPOSE_PROJECT_NAME` from `.env` and use the restored project.

If you use mounted folders, open **Administration → Storage**, choose **Trust this filesystem** for each mount that reports an unexpected filesystem (after checking the directory on the VPS), then **Rescan**.

To roll back to the old instance: `docker compose stop`, delete the `COMPOSE_PROJECT_NAME` line from `.env`, then `docker compose up -d`.

Keep the old project's volumes until you're sure. When you are, list them with `docker volume ls --filter label=com.docker.compose.project=devdrive` and remove them with `docker volume rm`. That deletes the old data for good.

## Part 12: Optional host firewall

DevDrive publishes nothing publicly, so a host firewall is extra protection for everything else on the VPS. Your provider's cloud firewall works too; with it, allow inbound SSH (if you still want public SSH) and UDP 41641, and nothing else.

To use `ufw` instead, keep the console access from [step 1.6](#16-keep-a-way-in-that-doesnt-depend-on-tailscale) ready, then:

**VPS:**

```sh
sudo apt-get install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH                 # public SSH; skip it if you only SSH over Tailscale
sudo ufw allow 41641/udp               # lets Tailscale make direct connections instead of relaying
sudo ufw allow in on tailscale0        # everything from the tailnet
sudo ufw enable
sudo ufw status verbose
```

Containers published on `127.0.0.1` aren't affected. Ports Docker publishes on public addresses would bypass `ufw`, which is one more reason this guide keeps every binding on loopback.

## Part 13: Switching to HTTPS later

Tailscale issues certificates for `*.ts.net` names, so HTTPS doesn't need a public domain either. It makes the desktop app and AI agents work.

1. **Admin console:** open **DNS** and turn on **HTTPS Certificates**. Your machine names are then published in Certificate Transparency logs.
2. **VPS:** replace the HTTP listener:

   ```sh
   sudo tailscale serve --http=3200 off
   sudo tailscale serve --bg --https=3200 http://127.0.0.1:3201
   ```

3. **VPS:** in `.env`, set `PUBLIC_URL=https://myvps.tail1234.ts.net:3200`, then run `docker compose up -d`.
4. **Laptop:** open `https://myvps.tail1234.ts.net:3200`. The first request can take a few seconds while Tailscale gets the certificate. Update Git remotes with `git remote set-url origin https://myvps.tail1234.ts.net:3200/git/<handle>/<slug>.git`.

To move Sites to HTTPS as well: add `tcp:443` to the `sites` Service, change its grant to `443`, run `sudo tailscale serve --service=svc:sites --http=80 off` and `sudo tailscale serve --service=svc:sites --https=443 http://127.0.0.1:3100`, set `SITES_URL=https://sites.tail1234.ts.net`, and run `docker compose up -d`.

## Part 14: Stopping and removing DevDrive

- **Stop everything, keep all data:**

  ```sh
  cd /opt/devdrive && docker compose stop
  ```

  Start again with `docker compose up -d`.

- **Take DevDrive off the tailnet, keep it running on the VPS:**

  ```sh
  sudo tailscale serve --http=3200 off
  sudo tailscale serve --tcp=2222 off
  sudo tailscale serve drain svc:sites     # then, once connections have finished:
  sudo tailscale serve clear svc:sites
  ```

- **Remove the containers, keep the data volumes:** `docker compose down`. A later `docker compose up -d` brings the same data back.

- **Delete everything, irreversibly.** Take and copy off a backup first. `docker compose down -v` deletes the database, uploaded files and Git repositories. Then remove `/opt/devdrive` and `/opt/devdrive-secrets`, the `tailscale serve` configuration above, the `svc:sites` Service and the policy entries. Never run `down -v` for routine maintenance.

## Troubleshooting

- **"Invalid origin" when signing in or saving:** the browser's address isn't exactly `PUBLIC_URL`. Use the full MagicDNS name with `:3200`, not the IP or the short name.
- **The address doesn't load from the laptop:** on the laptop, check `tailscale status` and `tailscale ping myvps`. On the VPS, check `tailscale serve status` and `curl http://127.0.0.1:3201/api/v1/version`. Check that the policy grants port `3200` on `tag:devdrive` to you.
- **The browser shows a 502 or "connection refused" through Tailscale:** `web` isn't answering on `127.0.0.1:3201`. Run `docker compose ps -a` and `docker compose logs --tail=100 web`, and check that `PORT=3201` is in `.env`.
- **`migrate` didn't exit with 0:** run `docker compose logs migrate`. Fix the cause (often a wrong `POSTGRES_PASSWORD` after the database was created with another one), then `docker compose up -d`.
- **"permission denied while trying to connect to the Docker daemon socket":** see [step 1.2](#12-let-your-user-run-docker-without-sudo).
- **`scripts/update` says the checkout has changes:** run `git status`. Move local changes to `.env` or `compose.override.yaml`, then `git checkout -- <file>`.
- **New doesn't offer Site:** `SITES_URL` is unset, isn't a bare origin, or equals `PUBLIC_URL`'s origin, or Sites are turned off in Administration → Sites. Run `docker compose up -d` after changing `.env`.
- **The sites address doesn't resolve:** check `tailscale serve status`, that the VPS is tagged and approved on the Services page, that Tailscale is v1.86.0 or later, and the `svc:sites` grant. Linux clients older than v1.94 may need `sudo tailscale set --accept-routes`.
- **SSH clone fails:** run `docker compose logs git`. Check that the key is owned by UID 1000 with mode 600, that `SSH_HOST_KEY` matches the mounted path, that your key is Ed25519 and registered in DevDrive, and that you use the user `git` and port `2222`.
- **A mounted folder shows offline or read-only:** check that the host directory exists, that it's bound into both `web` and `worker` at the path in `MOUNT_ROOTS`, and that UID 1000 can read (or write) it. See [Troubleshooting](troubleshooting.md) for more.
- **Desktop app says "Use HTTPS":** expected over plain HTTP. See [Part 13](#part-13-switching-to-https-later).

## Reference

### Files on the VPS

| Path                                       | Contents                                         | In `scripts/backup`? |
| ------------------------------------------ | ------------------------------------------------ | -------------------- |
| `/opt/devdrive`                            | The checkout, on a release tag                   | No (re-clone it)     |
| `/opt/devdrive/.env`                       | Secrets and settings                             | No                   |
| `/opt/devdrive/compose.override.yaml`      | Your Compose additions                           | No                   |
| `/opt/devdrive/backups/`                   | Backups from `scripts/backup` and `scripts/update` | n/a                |
| `/opt/devdrive-secrets/`                   | Git SSH host key                                 | No                   |
| Docker volumes `database`, `blobs`, `repositories` | PostgreSQL, uploaded files, Git repositories | Yes              |
| Mounted host directories                   | Your files and their `.devdrive` directories     | No                   |

### Complete `.env` settings for this guide

```ini
PUBLIC_URL=http://myvps.tail1234.ts.net:3200
PORT=3201
DEVDRIVE_VERSION=<version>
DEVDRIVE_UPDATE_CHECK=1
DEVDRIVE_AGENT_DISCOVERY=1
POSTGRES_PASSWORD=<64 hex characters>
BETTER_AUTH_SECRET=<64 hex characters>
BOOTSTRAP_SECRET=<64 hex characters>
GIT_SECRET=<64 hex characters>
MOUNT_ROOTS=media=/mounts/media,storage=/mounts/storage
COMPOSE_PROFILES=sites
SITES_URL=http://sites.tail1234.ts.net
SITES_PORT=3100
```

Plus the unchanged developer lines (`DATABASE_URL`, `GIT_URL`, `BLOB_ROOT`, `REPO_ROOT`), and `COMPOSE_PROJECT_NAME` only after a restore.

### Complete `compose.override.yaml` with SSH and mounted folders

```yaml
services:
  web:
    volumes:
      - /srv/media:/mounts/media:ro
      - /srv/storage:/mounts/storage:rw
  worker:
    volumes:
      - /srv/media:/mounts/media:ro
      - /srv/storage:/mounts/storage:rw
  git:
    environment:
      SSH_HOST_KEY: /run/secrets/ssh_host_ed25519_key
    volumes:
      - /opt/devdrive-secrets/ssh_host_ed25519_key:/run/secrets/ssh_host_ed25519_key:ro
      - /srv/media:/mounts/media:ro
      - /srv/storage:/mounts/storage:ro
    ports:
      - '127.0.0.1:2223:2222'
```

### Complete `tailscale serve` configuration

```sh
sudo tailscale serve --bg --http=3200 http://127.0.0.1:3201              # DevDrive
sudo tailscale serve --bg --tcp=2222 tcp://127.0.0.1:2223                # Git over SSH
sudo tailscale serve --service=svc:sites --http=80 http://127.0.0.1:3100 # Sites
tailscale serve status
```

### Everyday commands

| Task                         | Command (VPS, in `/opt/devdrive`)                   |
| ---------------------------- | --------------------------------------------------- |
| Service states               | `docker compose ps -a`                              |
| Follow logs                  | `docker compose logs -f web worker git`             |
| Apply `.env` or override changes | `docker compose up -d`                          |
| Restart one service          | `docker compose restart web`                        |
| Check for updates            | `scripts/update --check`                            |
| Update                       | `scripts/update`                                    |
| Back up                      | `scripts/backup backups/manual-$(date +%Y%m%d-%H%M)` |
| Tailscale forwarding         | `tailscale serve status`                            |
| Disk usage                   | `df -h /opt/devdrive /var/lib/docker` and `docker system df` |
