# Tailnet-only install on a VPS (plain HTTP)

This guide runs DevDrive on a VPS that already has Docker, and makes it reachable only from your tailnet at `http://<vps>.<tailnet>.ts.net:3200`. It needs no public domain, reverse proxy or certificates, and nothing listens on the public internet. It follows [Installing a private test instance](install.md) and changes only how DevDrive is reached.

These instructions have not been deployment-tested.

## How it works

- The `web` container stays on host loopback, as the stock `compose.yaml` publishes it. Only `PORT` changes, to `3201`.
- The host's Tailscale client serves that loopback port to the tailnet on port `3200` with `tailscale serve`. No `compose.override.yaml` is needed.
- DevDrive itself speaks plain HTTP. Tailscale (WireGuard) encrypts the traffic between tailnet devices, so passwords and Git tokens never cross the internet in cleartext.

## Limits of plain HTTP

- **The desktop app can't sign in.** It accepts `http://` only for `localhost` and `127.0.0.1`, and says "Use HTTPS" otherwise. Use the browser, or switch to HTTPS (see [Switching to HTTPS](#switching-to-https)).
- **AI agents will probably fail to sign in.** Agent sign-in uses OAuth, and agents generally require HTTPS for servers that aren't local. This is untested.
- **The browser UI works.** It supports plain-HTTP origins, where the async clipboard API isn't available and copying falls back to the legacy copy command.

## Requirements

- Docker with Compose v2, Git and Node 18 or newer (Node 24 for backup manifest verification) on the VPS.
- The VPS is signed in to your tailnet: `tailscale status` lists it.
- **MagicDNS** is on for the tailnet (admin console → DNS), so the VPS has a `*.ts.net` name.
- Port `3200` is free on the VPS's tailnet address, and port `3201` is free on loopback. Check with `sudo ss -ltnp | grep -E ':320[01]'`. Any other pair of ports works if you change them consistently below.

## Installing

1. **Clone the repository.** You'll run `scripts/update` and `scripts/backup` from this checkout later, so keep it.

   ```sh
   sudo mkdir -p /opt/devdrive && sudo chown "$USER" /opt/devdrive
   git clone https://github.com/owenqwenstarsky/devdrive.git /opt/devdrive
   cd /opt/devdrive
   ```

2. **Find the VPS's tailnet name.**

   ```sh
   tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//'
   # for example myvps.tail1234.ts.net
   ```

   That name plus `:3200` is the instance's one permanent address. DevDrive rejects changes from pages loaded under any other address, such as the `100.x.y.z` IP, the short name `myvps` or another port. Sign-in and saving then fail with "Invalid origin". Everyone must use the full name.

3. **Create `.env`.** Generate separate random values for the four secrets:

   ```sh
   cp .env.example .env
   chmod 600 .env
   for k in POSTGRES_PASSWORD BETTER_AUTH_SECRET GIT_SECRET BOOTSTRAP_SECRET; do
     sed -i "s|^$k=.*|$k=$(openssl rand -hex 32)|" .env
   done
   ```

   Then set:

   ```ini
   PUBLIC_URL=http://myvps.tail1234.ts.net:3200   # the name from step 2, with :3200 and no trailing slash
   PORT=3201                                      # loopback port for web; tailscale serve forwards to it
   DEVDRIVE_VERSION=<version>                     # newest release, from scripts/update --check
   ```

   Leave `DATABASE_URL`, `GIT_URL`, `BLOB_ROOT` and `REPO_ROOT` alone; they're only for local processes. Keep a note of `BOOTSTRAP_SECRET` for step 7. If the VPS can't reach the internet, also set `DEVDRIVE_AGENT_DISCOVERY=0`.

4. **Check out the release tag**, so `compose.yaml` and the scripts match the images:

   ```sh
   scripts/update --check
   git checkout --detach v<version>
   ```

5. **Start DevDrive.**

   ```sh
   docker compose up -d
   docker compose ps -a
   curl -s http://127.0.0.1:3201/api/v1/version
   ```

   `db` should be healthy, `migrate` should show `Exited (0)`, and `web`, `worker` and `git` should be up. If `migrate` exited with another status, read `docker compose logs migrate` before going on.

6. **Serve it on the tailnet.**

   ```sh
   sudo tailscale serve --bg --http=3200 http://127.0.0.1:3201
   tailscale serve status
   ```

   `--bg` saves the configuration, so it survives reboots and Tailscale restarts. It is served on the tailnet only. Don't use `tailscale funnel`, which would publish DevDrive to the internet. Who on the tailnet can reach it is set by your tailnet policy; to narrow it, grant port `3200` on the VPS to a group instead of everyone. From another tailnet device, check:

   ```sh
   curl -s http://myvps.tail1234.ts.net:3200/api/v1/version
   ```

7. **Create the first administrator.** On a tailnet device, open `http://myvps.tail1234.ts.net:3200` and sign up with `BOOTSTRAP_SECRET`. Only the first setup can create an administrator. Then replace `BOOTSTRAP_SECRET` in `.env` with a new nonempty random value and run `docker compose up -d`. Invite further people from Administration → Users; they need to be on the tailnet to open the invitation link.

8. **Close the public side.** Compose publishes `web` on `127.0.0.1` only and `tailscale serve` listens only on the tailnet, so DevDrive has no public port. The VPS provider's firewall can block all inbound traffic except SSH, or SSH too if you connect over Tailscale.

## Running it

- **Updating:** `scripts/update`, as described in [Upgrades](upgrades.md). It reads `PORT` from `.env`, so its health check uses `127.0.0.1:3201`.
- **Backups:** `scripts/backup`, as described in [Backup and recovery](backup-restore.md). The `tailscale serve` configuration belongs to Tailscale and isn't backed up; repeat step 6 on a new host.
- **Taking it off the tailnet:** `sudo tailscale serve --http=3200 off`. DevDrive keeps running on loopback.
- Keep local settings in `.env` or `compose.override.yaml`. `scripts/update` refuses to run when tracked files in the checkout are changed. Never use `docker compose down -v` for routine maintenance.

## Git

Clone over HTTP with `git clone http://myvps.tail1234.ts.net:3200/git/<handle>/<slug>.git`, using the account handle and a personal token from Security & devices as the password. The token travels inside the WireGuard tunnel.

## Switching to HTTPS

Tailscale can issue certificates for `*.ts.net` names, so HTTPS needs no public domain either. It makes the desktop app and AI agents work.

1. Turn on **HTTPS certificates** in the Tailscale admin console (DNS).
2. Replace the HTTP listener:

   ```sh
   sudo tailscale serve --http=3200 off
   sudo tailscale serve --bg --https=3200 http://127.0.0.1:3201
   ```

3. Set `PUBLIC_URL=https://myvps.tail1234.ts.net:3200` in `.env` and run `docker compose up -d`.

## Sites

[Sites](sites.md) already use Tailscale. They are served over HTTPS at their own `sites.<tailnet>.ts.net` address and need a tagged host and tailnet HTTPS certificates, independently of how DevDrive itself is reached.
