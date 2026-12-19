# DevDrive implementation plan

Approved scope for Owen Qwen • December 15, 2026 • Private project

## Starting point and release boundary

The repository began empty, with no commits, package manifests, application code or infrastructure. The 14 approved visual concepts live in a separate local design gallery. All implementation paths below are new. This document is the only planning deliverable in the repository. Implementation progress is tracked in [status.md](status.md).

Each account owns a personal drive. Shared folders connect people. A repository appears in its containing folder and the global Repositories view. Documents, spreadsheets and presentations use native DevDrive editors. Desktop combines the complete interface with selective synchronization and browser-based OAuth. Deployment targets one self-hosted machine first.

**First useful release** covers accounts, private files, sharing, recovery, lightweight Git over HTTPS, manual Merge queue, Docs and the administration needed to operate and back up the instance. **Full design scope** adds Sheets, Slides, desktop and offline sync. Plan SSH as the next Git transport. Keep enterprise groups, CI runners, registries, automated merges, LFS and public hosting out of the first release. These release boundaries are proposals.

## Architecture and data ownership

Use strict TypeScript and pnpm workspaces with Turborepo. Keep the Next.js App Router web process, a background worker and a narrow Git service in one repository. PostgreSQL stores metadata through Prisma and backs the job queue. Use local persistent volumes for blobs and bare Git repositories. An optional S3-compatible blob adapter follows after local recovery works. No mandatory external identity provider or cloud service.

- Browser → Next.js pages and /api/v1. Server components call domain services directly. Route handlers validate inputs and return stable typed errors. Both paths enforce identical access checks.
- Electron → packaged React renderer sharing UI and feature components → typed API client → the chosen instance. Native operations pass through a small preload bridge.
- Git client → /git/<owner>/<slug>.git → streaming HTTP gateway → private Git service. Only the Git service mounts the repository volume. Normal web requests use its authorized metadata and diff endpoints.
- Worker → leased PostgreSQL jobs → storage, previews, search indexing, retention and reconciliation. Commit work requests with metadata changes. Retry idempotently, track attempts and surface failed jobs to the administrator.

## Build sequence and files

### 1. Workspace and first reviewable screen

- Add package.json, pnpm-workspace.yaml, pnpm-lock.yaml, turbo.json, tsconfig.base.json, eslint.config.mjs, vitest.config.ts, .gitignore and .env.example. Pin compatible package and runtime versions during setup. Use private packages, placeholder configuration and a dedicated in-memory test command.
- Create apps/web/{package.json,next.config.ts,app/layout.tsx,app/page.tsx} and app/(drive)/{layout.tsx,files/page.tsx,files/[id]/page.tsx}. Root opens All files. Folder IDs preserve links across renames.
- Create packages/ui/src/{tokens.css,Shell.tsx,Toolbar.tsx,Menu.tsx,Dialog.tsx,CommandPalette.tsx} and packages/features/src/drive/{FileBrowser,FileGrid,FileTable,FolderTree,SelectionBar}.tsx. Share the components with Electron. Add original logo, icons and banner assets under packages/ui/assets. Keep mockup text, illustrative data and flattened screenshots out of the application.
- Use near-black surfaces, subtle dividers, Geist Sans and Mono, shallow pixel-art panorama, orange selection indicators and restrained white primary actions. Keep the folder tree closed by default. Collapse it into a drawer on narrow screens. Preserve visible focus, reduced motion, keyboard navigation and text labels for status.
- Add packages/features/src/drive/fixtures.ts for development only. Both views consume the same typed sample items. Switching layouts preserves selection and location. Test selection, sorting, keyboard movement and breadcrumbs in memory.

**Review point** — All files grid and list, optional tree, filters, selection and command palette. This milestone has no persistence, accounts or working uploads. Review the shared shell before building additional pages.

### 2. Persistence, identity and permission boundaries

- Add packages/database/prisma/schema.prisma, versioned prisma/migrations, prisma.config.ts and src/client.ts. Introduce tables with each milestone. Add packages/domain/src/{items,permissions,events,errors}.ts and packages/contracts/src/{schemas,client}.ts. Keep Prisma, filesystem and secrets out of client bundles.
- Add packages/auth/src/{server,session,policy,tokens}.ts and apps/web/app/{setup,login,settings/security}/page.tsx plus app/api/auth/[...all]/route.ts. Evaluate Better Auth against local sign-in, invitation, session revocation, Prisma and native OAuth requirements before locking the provider. Use a maintained OAuth implementation.
- Initial setup requires a one-time bootstrap secret and atomically creates exactly one administrator. Subsequent accounts use invitations by default. Separate instance administration from access to private user content. Use revocable sessions, secure cookies, request origin checks, rate limits and redacted logs.
- Centralize access decisions for browse, search, previews, downloads, revisions, Git and sync. Grants inherit down folders. A move recomputes inherited access and warns about changes before applying. Disallow cycles and cross-owner moves initially.

**Acceptance** — In-memory tests cover concurrent setup decisions, revoked access, missing grants, shared ancestors, moves and direct item-ID access. Database constraints and transaction races require separate integration verification later.

### 3. Drive, worker and sharing

- Create packages/storage/src/{adapter,local,memory,uploads,versions}.ts. Implement initiate, append by offset, resume, finalize and abort under apps/web/app/api/v1/uploads. Stream bounded chunks to staging, reserve quota, verify length and digest, promote immutable content and commit the new revision. Use opaque server keys. Reconcile abandoned staging files and failed metadata writes.
- Add packages/domain/src/drive/{commands,queries,trash,shares,search}.ts and api/v1/{items,shares,search,changes}. Implement folder creation, uploads, downloads with range support, moves, renames, copying, favorites, tags, trash, restore, version history and cursor pagination. Restore a revision by creating a new head. Resolve name conflicts without silent replacement.
- Add app/(drive)/{recent,starred,shared,trash,search}/page.tsx and packages/features/src/drive/{UploadTray,ShareDialog,VersionHistory,DetailsPane}.tsx. Start with invited users. Optional public links use separate expiring, revocable grants and never grant Git transport access.
- Add apps/worker/src/{main,queue,cleanup,indexing,previews}.ts. Add packages/features/src/preview/{Viewer,Media,Code,Archive,Image,Pdf}.tsx and app/(drive)/preview/[id]/page.tsx. Support metadata, tags, filmstrip and revision selection. Preview archives by listing entries with size and nesting limits. Isolate untrusted conversion, render source as text and recheck permission on derived content.

**Acceptance** — Test interrupted transfers, duplicate completion, quota races in a fake store, restore conflicts, revoked previews, archive path rejection, retry behavior and pagination. A failed upload leaves the prior revision intact.

### 4. Lightweight repositories and Merge queue

- Create apps/git/src/{server,http,repository,refs,diff,merge,reconcile}.ts, packages/domain/src/git/{access,queue,history}.ts and apps/web/app/git/[...path]/route.ts. Stream authenticated smart HTTP to native Git. Use scoped personal tokens for Git clients. Keep stable owner/slug remotes independent of Drive folders. Store repositories by opaque ID. Never run user-supplied hooks or project code.
- Create app/(drive)/repositories/page.tsx and repositories/[id]/{page.tsx,tree/[...path]/page.tsx,commits/page.tsx,branches/page.tsx,releases/page.tsx,settings/page.tsx}. Reuse the same repository ID when opened from a folder. Include README, file viewer, history, branch selection, clone URLs, tags and lightweight releases.
- Add repositories/[id]/queue/{page.tsx,[number]/page.tsx} and packages/features/src/git/{QueueList,QueueChange,DiffViewer,Discussion}.tsx. Prefill the title from commits. Description, reviewers and discussion are optional. Show active/history, reorder handles, conflict status, unified and split diffs. Keep a manual Merge action with configurable merge strategy. No mandatory review for a solo project.
- Reordering sets review priority. Only an explicit merge changes the target. Recheck access, branch rules, source and target object IDs at merge time. Atomically verify the source and update the expected target ref. Reject stale reviews and refresh the diff. Record durable operation IDs for recovery if Git succeeds before PostgreSQL records completion. Recompute remaining entries for that target. Never delete a changed source branch.
- Add SSH via apps/git/src/ssh.ts and account key management after HTTPS parity. Keep the same permissions and repository resolution across transports.

**Acceptance** — Fake Git adapter tests cover denied pushes, unchanged clone URLs after moves, stale refs, concurrent merge attempts, conflicts, order changes and recovery. Real clone, fetch, push and merge verification remains a separate gate.

### 5. Native editors

- Add packages/editors/src/{schema,history,autosave,clipboard}.ts and apps/web/app/(drive)/{docs,sheets,slides}/[id]/page.tsx. Store versioned native content with stable IDs for embedded assets. Separate recoverable autosave drafts from named revisions. A stale save must preserve both versions.
- Docs first — packages/editors/src/docs/{Editor,Outline,Comments,Blocks}.tsx. Use Tiptap/ProseMirror as a candidate. Support headings, inline formatting, lists, tables, code, Markdown import/export, anchored comments and document history. Design for Yjs collaboration. Add apps/collab/src/{server,rooms,persistence}.ts when simultaneous editing ships, with permission checks on join and revocation.
- Sheets — packages/editors/src/sheets/{Grid,FormulaBar,Chart,Workbook}.tsx and formulas.ts. Evaluate engine license, formula coverage and offline support before adoption. Start with typed cells, references, ranges, arithmetic, common aggregates, cycle errors, formatting, tabs, CSV and basic charts. Disallow arbitrary script evaluation.
- Slides — packages/editors/src/slides/{Canvas,Filmstrip,Inspector,Presenter}.tsx and scene.ts. Version an editable scene graph with text, shapes, images, order, alignment, notes, themes, transitions and presentation mode. Preserve original uploads separately from imported native copies.
- Treat Office import/export fidelity as a distinct compatibility project. Never silently discard unsupported content.

**Acceptance** — Test schema migrations, autosave conflicts, undo, comment anchors, formula dependency updates, circular references, scene serialization and slide ordering using synthetic documents.

### 6. Electron and synchronization

- Create apps/desktop/src/{main,preload,renderer,oauth,credentials,transfers}.ts or .tsx and electron-builder.yml. Reuse shared feature components. Start with macOS. Keep the renderer sandboxed and isolated, with narrowly scoped validated IPC and no Node access. Make the instance entry screen match the approved cabin artwork.
- Configure the instance as OAuth issuer. Use a public native client with authorization code, PKCE S256, system browser, state validation and a temporary loopback callback. Bind each attempt to its chosen instance. Store refresh credentials in the OS credential store, rotate them and support device revocation. Never embed a client secret.
- Add packages/sync/src/{manifest,planner,conflicts,cursor,transfers}.ts and apps/desktop/src/{filesystem,tray,notifications}.ts. Track stable IDs, local paths, hashes and last synced versions. Combine filesystem changes with a server change feed and periodic reconciliation. Pause on missing roots or mass deletion. Preserve divergent edits as conflict copies. Moving out of sync scope must not delete server data.
- Sync regular files first. Use explicit Git clones for repositories. Keep native editor offline drafts in an app-managed cache. Show these distinctions in selective sync. Add background transfers, offline status, retry and pause controls.

**Acceptance** — In-memory OAuth and filesystem doubles cover canceled login, incorrect state, expired credentials, case collisions, interrupted transfers, duplicate events, concurrent edits, permission removal and disconnected disks. OS credential storage and actual desktop flows remain unverified until separately authorized.

### 7. Administration and deployment

- Add apps/web/app/admin/{page.tsx,instance/page.tsx,users/page.tsx,storage/page.tsx,git/page.tsx,backups/page.tsx,logs/page.tsx}. Build instance URL and banner settings, invitations, quotas, retention, storage locations, failure visibility and audit records. Keep secrets out of settings responses.
- Introduce compose.yaml, .dockerignore and docker/{web,worker,git}.Dockerfile alongside their services. Add a one-shot database migration service, database readiness checks, private networking, persistent database, blob and Git volumes, non-root runtime users and minimal mounts. Expose the web gateway by default. Document TLS termination, upload limits and streaming for a reverse proxy.
- Add README.md, docs/self-hosting/{install,upgrades,backup-restore,troubleshooting}.md and scripts/{backup,restore}. Create consistent backups by pausing writes and draining active jobs before capturing PostgreSQL, blobs, Git refs and objects, editor state and required configuration. Record versions and checksums. Restore into fresh volumes and verify before switching. Avoid destructive default scripts.
- Add release packaging and signing instructions separately. Production keys, publishing, deployments and environment testing require explicit authorization.

**Acceptance** — In-memory checks cover configuration validation, retention boundaries, backup manifests and role restrictions. A release still requires approved fresh-install, upgrade, backup and isolated restore exercises.

### 8. Mounted folders

Administrators expose host directories configured as named MOUNT_ROOTS to all administrators and selected users. Files stay on the host. A storage dispatcher routes managed and mounted items behind the same item API and access checks. Mounted metadata is indexed per folder, never copied into blob storage. Release 1 (storage and permissions, management, Drive integration, updates and recovery), Release 2 (search, comments and activity, Notify, per-mount public links and cross-storage transfers), Release 3 (native documents on the host, editing and version history, see [the Release 3 plan](mounted-folders-release-3-plan.md)) and Release 4 (desktop sync, read-only Git for existing repositories and a My Drive comparison, see [the Release 4 plan](mounted-folders-release-4-plan.md)) are implemented and documented in [mounted-folders.md](self-hosting/mounted-folders.md).

**Acceptance** — In-memory database and filesystem doubles cover roles, revocation, read-only enforcement, traversal and link escapes, reserved paths, overlapping roots, replacement files, conflicts, failed trash moves, restore, retention, disconnection, unexpected filesystems, reconnection without mass deletion, pagination and bounded background work. Host filesystem, watcher and container behavior remain a separate gate.

### 9. Videos (YouTube archive)

People archive YouTube videos, channels and playlists into their drive and watch them in a Videos section. Archived videos are ordinary Drive files; metadata, subtitles and thumbnails live in their own tables and an asset store, and the worker downloads in a separate loop. The design, its phases and the deviations made while building it are in [the YouTube archive plan](youtube-archive-plan.md), and operations are documented in [youtube.md](self-hosting/youtube.md).

**Acceptance** — In-memory doubles cover link parsing, argument building, error classes, subtitle cleanup, queueing and leases, imports into managed and mounted storage, visibility through sharing, retention, the tool updater's signature and checksum checks, the API, the agent tools and the UI. Running yt-dlp, ffmpeg and YouTube, and building the worker image, remain a separate gate.

## Data model and invariants

| Prisma entities | Ownership and integrity |
| --- | --- |
| User, Session, Invitation, Device, Instance | One instance configuration, private account roots, expiring invitations and revocable devices |
| Drive, Item, Grant, Favorite, Tag, ItemTag | One hierarchy per owner, stable item IDs, unique active sibling names, owner-scoped tags, explicit access levels |
| Blob, Revision, Upload, ShareLink | Immutable content, ordered revisions, quota reservations, revocable link hashes |
| Repository, AccessToken, SshKey, Release | One repository per repository item, stable remote slug, scoped credentials, Git owns refs and commits |
| QueueEntry, MergeAttempt, Comment | Unique number per repository, priority per target, reviewed commit IDs, recoverable completion and anchored discussion |
| EditorDocument, Snapshot, EditorUpdate | Schema version, revision references, durable drafts and compactable collaboration updates |
| Change, Job, AuditEvent | Ordered change cursors, replay-safe jobs, redacted administrative history |
| Mount, MountGrant, MountedEntry, MountTrashEntry, MountScan, MountOperation | Named root plus relative path, unique location, per-user role, filesystem identity per item, recoverable trash with expiry, scan progress, durable operation state, per-mount version limits and desktop sync setting, and per entry the Git repository kind and a cached content digest. Mounted versions are `Revision` rows with `mount` set and a `path` under `.devdrive/versions` when a snapshot is kept |

Use explicit SQL migrations where Prisma cannot express a needed constraint. Handle root-level uniqueness, soft deletion and concurrent moves deliberately. Search and change feeds must account for permission changes, including removal of previously visible items.

## Verification and approval boundaries

During implementation, write and run only code-level tests operating entirely in memory with synthetic fixtures. Keep tests adjacent to the module under test. No live database, host filesystem synchronization, native Git execution, browser testing, Docker builds or runs, external services, production credentials or deployment validation without separate authorization. Report unverified behavior honestly at every milestone.

## Technical references

- [Git smart HTTP backend](https://git-scm.com/docs/git-http-backend) and [atomic reference updates](https://git-scm.com/docs/git-update-ref)
- [OAuth for native apps](https://www.rfc-editor.org/rfc/rfc8252.html) and [OAuth security practices](https://www.rfc-editor.org/rfc/rfc9700.html)
- [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security)
- [Compose startup ordering](https://docs.docker.com/compose/how-tos/startup-order/)
