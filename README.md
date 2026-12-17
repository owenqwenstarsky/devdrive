# DevDrive

Private, single-host file and Git workspace for individuals and small groups. Next.js, React, Prisma, PostgreSQL, native Git and Electron.

**Development status** — The source covers the seven planned areas. Type checks and synthetic, in-memory tests are available. Deployment, native Git transport, editor rendering, sync against real files and backup restoration have not been exercised. Use disposable data for future integration testing.

## Start here

- [Installation and instance setup](docs/self-hosting/install.md)
- [Backup and recovery](docs/self-hosting/backup-restore.md)
- [Mounted folders](docs/self-hosting/mounted-folders.md)
- [Upgrades](docs/self-hosting/upgrades.md)
- [Troubleshooting](docs/self-hosting/troubleshooting.md)
- [Desktop packaging](docs/desktop.md)
- [Implementation plan](docs/implementation-plan.md)
- [Mounted folders plan](docs/mounted-folders-plan.md)
- [Coverage and remaining work](docs/status.md)

## Source map

| Location | Responsibility |
| --- | --- |
| apps/web | Next.js entry, API handlers and streaming Git gateway |
| apps/git | Git RPC, SSH and bare repository storage |
| apps/worker | Preview indexing, cleanup, merge recovery and mounted-folder reconciliation |
| apps/desktop | Packaged renderer, OAuth loopback, credential vault and filesystem |
| packages/database | Prisma schema, SQL migrations and write serialization |
| packages/auth, domain, storage | Authentication, permissions, transactions, files, revisions and mounted host folders |
| packages/contracts, features, ui | Shared API, screens, components and artwork |
| packages/editors, sync | Native document formats, calculation and sync planning |

For local code work use Node 24 and pnpm 10.34.5 at the root. Install with `pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm generate`. Schema changes require regenerating the client. Run `pnpm check` and `pnpm test`. No database or running server is needed for these checks. The test suite substitutes memory adapters for storage, authentication and Git operations.

For a separately authorized development environment, inject the settings in .env.example into the process environment. Use accessible, separate BLOB_ROOT and REPO_ROOT directories and a disposable PostgreSQL instance. MOUNT_ROOTS is optional. Point it only at disposable directories. Run migrations before starting the web, worker and Git processes. Never put real credentials in a client-side variable.
