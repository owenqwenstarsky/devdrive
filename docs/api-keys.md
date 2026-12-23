# API keys

An API key lets a script, Git or an AI agent use DevDrive without signing in through a browser. Each key has scopes, and can do only what they allow. Keys replace Git access tokens; tokens you already have [keep working](#git-access-tokens-from-before-api-keys).

There are two kinds:

| Kind | Made in | Acts as |
| --- | --- | --- |
| Personal key | **Settings → API keys**, by anyone | Always the person who made it |
| Instance key | **Administration → Instance API keys**, by administrators | The instance itself, or [people it names](#acting-as-people) |

A key is shown once, when you create it. DevDrive stores only its SHA-256 hash, so a lost key can't be recovered: revoke it and make another. Keys last 90 days unless you choose 30 days, a year or never. **Revoke** ends a key at once, and stops copies and moves it started that are still running. A key's scopes can't be changed, so make a new key when you need different ones.

Treat a key like a password. Give it the fewest scopes that work, keep it out of repositories, and make one for each use so you can revoke them separately.

## Scopes

A scope never gives more than the person has. A key with `drive.write` can't change a file its person can only view.

| Scope | What it allows |
| --- | --- |
| `mcp` | Connect to the [MCP server](#mcp). The other scopes decide which tools there are, so it needs `drive.read` or `git.read` too. |
| `drive.read` | Browse, search and download files, folders, comments and versions. |
| `drive.write` | Upload, create, edit, rename, move and trash, and comment. Includes `drive.read`. |
| `drive.share` | Give people access and create public links. Includes `drive.read`. |
| `sites.publish` | Publish [sites](self-hosting/sites.md), take them down, and make an earlier version live. Includes `drive.read`. Without it, a key also can't trash, restore, re-address or replace a published site. |
| `git.read` | Clone and fetch over HTTPS, and browse repositories. |
| `git.write` | Push over HTTPS, merge, and manage branches, releases and repository settings. Includes `git.read`. |

Only instance keys can have these:

| Scope | What it allows |
| --- | --- |
| `users.impersonate` | Act as people. The scopes above then say what the key may do as them. |
| `instance.read` | See accounts, activity, failed jobs, mounted folders and everyone's list of sites. |
| `instance.write` | Change instance settings, and unpublish or delete anyone's site. |
| `users.write` | Create invitations and change storage quotas. |
| `mounts.write` | Add and remove mounted folders, and choose who can open them. |

No key can manage API keys, SSH keys, sessions, connected agents or OAuth applications, open live-editing rooms, or delete anything permanently. A leaked key can't make itself another way in, and what it trashes or overwrites can be restored.

## REST API

Send the key as a Bearer token to `<PUBLIC_URL>/api/v1`:

```sh
export DEVDRIVE_API_KEY=ddkey_…

# List files (drive.read)
curl -H "Authorization: Bearer $DEVDRIVE_API_KEY" https://drive.example.com/api/v1/items

# Download one (drive.read)
curl -H "Authorization: Bearer $DEVDRIVE_API_KEY" -o report.pdf https://drive.example.com/api/v1/download/<id>

# Create a folder (drive.write)
curl -H "Authorization: Bearer $DEVDRIVE_API_KEY" -d '{"op":"create","kind":"folder","name":"Reports"}' \
  https://drive.example.com/api/v1/items
```

These are the operations DevDrive's own apps use. They change between releases, so check scripts after an update. `packages/domain/src/keyAccess.ts` lists every operation with the scope it needs.

| Answer | Meaning |
| --- | --- |
| 401 | The key is wrong, expired or revoked, or the administrator who made an instance key no longer is one. |
| 403 | The key lacks the scope the message names, the operation isn't open to keys, or the person doesn't have access. |
| 400 | An instance key didn't name a person, or named one for administration. |
| 429 | More than 600 requests in a minute for the key and person. Wait a minute. |

## Git

When Git asks for a password over HTTPS, paste a key with `git.read`, or `git.write` to push. With a personal key, any username works. SSH uses SSH keys, which are still under **Settings → Security & devices**.

## MCP

Agents that can open a browser should [sign in with OAuth](agents.md#connecting-an-agent), which needs no key. For the rest, such as an agent on a server or in CI, make a key with `mcp` and the scopes for the tools it needs. DevDrive shows the commands with the new key filled in:

```sh
claude mcp add --transport http --scope user devdrive https://drive.example.com/mcp \
  --header 'Authorization: Bearer ddkey_…'

export DEVDRIVE_API_KEY=ddkey_…
codex mcp add devdrive --url https://drive.example.com/mcp --bearer-token-env-var DEVDRIVE_API_KEY
```

Claude Code keeps the key in its settings. Codex keeps only the variable's name, so set the variable wherever Codex runs. Other clients need a setting for an `Authorization` header or a bearer token.

The agent sees only the tools its key allows. The [repository tools](agents.md#what-agents-can-do) need `git.read`; the other tools need the scopes listed there. Keys stop working for MCP while an administrator has [agents turned off](agents.md#turning-agents-off), and work again when they're turned on.

## Instance keys

Administrators can list and revoke every instance key, not only their own. A key stops working when the person who made it is no longer an administrator.

With administration scopes, a key works on the instance as the administrator who made it. For example, to invite someone with `users.write`:

```sh
curl -H "Authorization: Bearer $DEVDRIVE_API_KEY" -d '{"op":"invite","value":"ann@example.com"}' \
  https://drive.example.com/api/v1/items
```

### Acting as people

A key with **Act as people** (`users.impersonate`) sends requests as someone else. When you make it, you choose who: certain people, or anyone, including people who join later. Name the person in each request, by handle or email:

```sh
curl -H "Authorization: Bearer $DEVDRIVE_API_KEY" -H 'X-DevDrive-User: ann' \
  https://drive.example.com/api/v1/items
```

- **The request has that person's access**, limited to the key's scopes. It can't reach what they can't open, and it never gets administration through them, even if they're an administrator.
- **Every request must name someone.** The key never falls back to the administrator who made it. Administration requests are the opposite: they refuse the header.
- **Over Git**, the username is the person: `https://ann@drive.example.com/git/<owner>/<repository>.git`.
- **Over MCP**, add the header when you connect: `--header 'X-DevDrive-User: ann'` for Claude Code, or `http_headers` in Codex's `config.toml`.
- **Personal keys refuse the header**, so a script can't believe it's acting as someone when it isn't.

A key that can act as anyone can open everyone's private files. Prefer naming the people, and a short lifetime.

### What people see

**Settings → API keys** shows each person the instance keys that acted as them, who made each key, and when it was first and last used. Changes made with any key show its name in activity, for example "ann via Nightly backup".

## Git access tokens from before API keys

Updating the server turns each Git access token into an API key with only Git scopes. Clones keep working with the token they have, and nothing needs to be entered again. The keys are listed under **Settings → API keys** with the token's label. Like the tokens, they never expire, so replace them when convenient.

Older desktop apps still make and revoke tokens from their Security page. Those are Git-only keys too.
