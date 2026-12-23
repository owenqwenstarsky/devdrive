# DevDrive

Private, single-host file and Git workspace for individuals and small groups. Next.js, React, Prisma, PostgreSQL, native Git and Electron.

**Development status** — The source covers the seven planned areas. Type checks and synthetic, in-memory tests are available. Deployment, native Git transport, editor rendering, sync against real files and backup restoration have not been exercised. Use disposable data for future integration testing.

## Start here

- [Installation and instance setup](docs/self-hosting/install.md)
- [Tailnet-only install on a VPS](docs/self-hosting/tailscale-vps.md): plain HTTP on a port of your choice, no domain or reverse proxy
- [Backup and recovery](docs/self-hosting/backup-restore.md)
- [Mounted folders](docs/self-hosting/mounted-folders.md)
- [AI agents](docs/agents.md): connect Claude Code, Codex and other MCP clients to your drive and sites
- [API keys](docs/api-keys.md): scoped keys for scripts, Git, MCP and administration
- [Sites](docs/self-hosting/sites.md): publish Markdown and HTML pages, and built websites, to your tailnet
- [Upgrades](docs/self-hosting/upgrades.md): `scripts/update` installs the newest release, and the desktop app updates itself
- [Troubleshooting](docs/self-hosting/troubleshooting.md)
- [Desktop packaging](docs/desktop.md)
- [Implementation plan](docs/implementation-plan.md)
- [Mounted folders plan](docs/mounted-folders-plan.md)
- [AI agents plan](docs/agents-mcp-plan.md)
- [Sites plan](docs/sites-plan.md)
- [Files sites plan](docs/site-files-plan.md)
- [Sites for AI agents plan](docs/agents-sites-plan.md)
- [API keys plan](docs/api-keys-plan.md)
- [Coverage and remaining work](docs/status.md)

## Source map

| Location | Responsibility |
| --- | --- |
| apps/web | Next.js entry, API handlers and streaming Git gateway |
| apps/git | Git RPC, SSH and bare repository storage |
| apps/worker | Preview indexing, cleanup, merge recovery and mounted-folder reconciliation |
| apps/sites | Read-only server for published sites, exposed as a Tailscale Service |
| apps/desktop | Packaged renderer, OAuth loopback, credential vault, filesystem and agent setup |
| packages/database | Prisma schema, SQL migrations and write serialization |
| packages/auth, domain, storage | Authentication, permissions, transactions, files, revisions and mounted host folders |
| packages/agents | MCP server and tools for AI agents |
| packages/contracts, features, ui | Shared API, screens, components and artwork |
| packages/editors, sync | Native document formats, calculation and sync planning |
| packages/sites | Site rendering, sandbox headers and limits shared by the server, sites service and UI |

For local code work use Node 24 and pnpm 10.34.5 at the root. Install with `pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm generate`. Schema changes require regenerating the client. Run `pnpm check`, `pnpm lint`, `pnpm format:check` and `pnpm test`, or `pnpm test:coverage` for an HTML report in `coverage/`. No database or running server is needed for these checks. The test suite substitutes memory adapters for storage, authentication and Git operations.

GitHub Actions runs the same checks, the web build and the desktop bundle on every branch and pull request (`.github/workflows/ci.yml`). Coverage below 90% lines, statements and functions or 80% branches fails the build. Each green push to `master` publishes a release, the macOS and Windows desktop apps on GitHub Releases and the server images on GHCR (`.github/workflows/release.yml`). CI assigns the version number. Changes that alter the server/desktop compatibility contract add a file in `.changes/` (see `.changes/README.md`).

For a separately authorized development environment, inject the settings in .env.example into the process environment. Use accessible, separate BLOB_ROOT and REPO_ROOT directories and a disposable PostgreSQL instance. MOUNT_ROOTS is optional. Point it only at disposable directories. Run migrations before starting the web, worker and Git processes. Never put real credentials in a client-side variable.
