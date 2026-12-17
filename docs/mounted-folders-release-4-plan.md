# Mounted folders Release 4 plan: desktop sync, Git and parity

**Status:** Implemented (2026-12-17) with the options marked **(Recommended)**, on the same branch as Releases 1–3. See [Deviations from this plan](#deviations-from-this-plan) for where the implementation differs. Operator documentation is in [Mounted folders](self-hosting/mounted-folders.md#desktop-sync).

This expands the Release 4 paragraph in [the mounted folders plan](mounted-folders-plan.md): "Extend `packages/sync/src/planner.ts` and `filesystem.ts`, `main.ts` and `renderer.tsx` under `apps/desktop/src/`. Show per-mount sizes before selective sync and support offline availability. Extend `packages/domain/src/git.ts` and `apps/git/src/repository.ts` for Git integration. Review remaining My Drive features for parity." The plan's default also applies: desktop sync is "available, opt in per mount, no automatic download".

## Current state

### Desktop sync

- **Planner** (`packages/sync/src/planner.ts`): a pure function decides `hold`, `upload`, `skip`, `record`, `download` or `conflict` from the last synced record (`{id, head, digest}`), the local SHA-256 and the remote record. Deletions never propagate in either direction. `safeSegment` refuses names beginning with `.git` or `.devdrive`.
- **Engine** (`apps/desktop/src/filesystem.ts`):
  - Every 60 seconds and on macOS file events, it pages the whole inventory with `GET changes`, then walks the selected top-level folders by parent id.
  - For a changed remote file it reads the head digest from `items {op:'detail'}`, then downloads and checks it, or uploads with `uploads` (begin, `PATCH` chunks, finish with `x-sha256`).
  - The manifest (`userData/<key>.json`) keeps the selected folder ids and one record per local path under `~/DevDrive/<key>/`.
  - **Mounted items are filtered out** (`!t.mount`). Selected roots must be top-level My Drive folders, otherwise sync stops with "Folder access changed".
- **Inventory**: mounted content is browsed per folder and is not in `changes`; the inventory carries only mount roots, starred and recent mounted items, top-level mounted trash and search hits.
- **Digests**: a mounted file's head usually has no digest. New entries and host changes bump `head` without a `Revision` row, so `detail` reports no digest for the current version.
- **Settings → Sync** (`packages/features/src/Settings.tsx`) lists top-level My Drive folders only (`!x.mount`).
- **Sizes**: nothing reports the size of a mounted folder. `MountedEntry` stores per-file sizes but not paths; folders link to their parent through `Item.parent`.

### Git

- The Git service (`apps/git`) owns bare repositories under `REPO_ROOT/<item-id>`. `repository(id)` runs `git init --bare` and `git config` on every call, so it can't be pointed at an existing repository.
- Commands run with `core.hooksPath=/dev/null`, `HOME=/nonexistent` and `GIT_CONFIG_NOSYSTEM=1`. A repository's own config is still read.
- `transport()` (`packages/domain/src/git.ts`) resolves `handle/slug.git` through the unique `Repository.remote`, checks the credential and the item level, and blocks pushes to protected repositories. HTTPS (`apps/web/app/git/[...path]/route.ts`) and SSH (`apps/git/src/ssh.ts`) both use it.
- Only the `git` image has a `git` binary, and only the `git` service lacks the mounted folder binds.
- Mounted listings hide names starting with `.` unless the mount shows hidden files. With hidden files on, `.git` is indexed and searchable like any folder. A bare repository's internals (`HEAD`, `objects`, `refs`…) always appear as ordinary files.
- Repositories can't be created in mounts (Release 3).

## Decisions

1. **Mount sync.** **(Recommended)** Pick folders, sizes shown.
   - Mounts get their own section in Settings → Sync. People tick a whole mount, or folders inside it, and see each one's size first. Nothing downloads until they choose.
   - Editors on writable mounts upload changes; read-only mounts and Viewers only download.
   - Local deletions never propagate, and neither do deletions on the server, as in My Drive.
   - Sync is allowed by default. Administrators can turn it off per mount.
2. **Git.** **(Recommended)** Browse and clone existing repositories.
   - DevDrive detects repositories already on the host: a folder containing a `.git` directory, or a bare repository.
   - Members can browse branches, files, commits and the README, and clone over HTTPS or SSH with their existing tokens and keys.
   - Git internals are hidden from Drive, search, transfers and sync. Nothing can push.
3. **Parity.** **(Recommended)** Document and fix small gaps. Add a parity table to the docs, fix small safe gaps now, and list larger gaps (such as live editing) as future work.

Derived decisions, chosen here for consistency with the code:

- **Digests are computed on demand and cached.** A new `digest` item operation hashes a mounted file's current content (checking identity before and after reading), caches it on `MountedEntry` with the head it belongs to, and returns `{head, digest}`. The desktop calls it only for files whose head changed. A file that changes while being hashed is reported as changed on the host, and that file waits until the next cycle.
- **Turning sync off** for a mount refuses `digest` (403), so desktops can't sync it, and the mount summary carries `sync: false` so clients explain why. Browsing and downloads in the browser are unaffected.
- **Sizes come from DevDrive's index**, not the disk: a `sizes` operation sums indexed file sizes under a folder in bounded breadth-first batches, and returns the folder's children with their sizes. It reports `complete: false` when the mount hasn't finished a full scan, or when the walk hit its limit (200,000 items), so the UI can say "at least".
- **Local layout**: a mounted selection syncs to `~/DevDrive/<key>/<mount name>/<path inside the mount>`, beside the My Drive folders. Selected names must stay unique. A folder and one of its descendants can't both be selected; the descendant is dropped.
- **Offline, disabled or revoked mounts never look empty**: their files are held, other selections keep syncing, and the status names the mount. A file that fails to transfer (for example because it changed on the host) is held and retried next cycle instead of stopping all sync.
- **Docs, Sheets and Slides** (`.devdoc`, `.devsheet`, `.devslides`) are not synced, as in My Drive: they are edited in DevDrive.
- **Repository detection** happens whenever DevDrive lists a mounted folder (browsing and scans). The folder keeps `kind: 'folder'` (so browsing, moves and transfers keep working), and `MountedEntry.repo` records `work` or `bare`.
  - `.git` is never listed, even with hidden files on.
  - A bare repository's contents are never listed. Its folder opens as a repository, and transfers skip it.
  - A `.git` *file* (worktrees, submodules), a symlinked `.git`, or a repository with `objects/info/alternates` is not treated as a repository, because it can point outside the mount.
- **Clone URLs** are `<origin>/git/_mount/<item-id>.git` (HTTPS) and `ssh://git@<host>:2222/_mount/<item-id>.git`. Handles can't begin with `_`, so this never collides with a My Drive repository. Pushes to these URLs are refused before any Git process runs.
- **The Git service reads mounted repositories directly.** It gets the same `MOUNT_ROOTS` and the same binds as web and worker, read-only. The web app sends a descriptor (storage root name, relative path, bare or not, device and inode); the Git service resolves it against its own roots, checks it stays inside the root and is the same directory, and never initializes or changes it.
- **Untrusted repositories run hardened.** For mounted repositories every Git command uses `--git-dir`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_NO_REPLACE_OBJECTS=1`, `GIT_OPTIONAL_LOCKS=0`, and `-c` overrides for `core.hooksPath`, `core.fsmonitor`, `safe.directory`, `log.showSignature` and the `uploadpack.allow*` settings. Diffs use `--no-ext-diff --no-textconv`. Command-line settings take precedence over the repository's own config.
- **Repositories view**: mounted repositories the person can open appear there with a "Mounted" location (up to 200, like recent mounted items).

## Behavior

### Settings → Sync

- **My Drive folders** are listed as today.
- **Mounted folders** lists each mount the person can open, with its size and file count, a Read-only badge when they can't upload, and an expander that loads child folders with their sizes. Offline mounts and mounts with sync turned off are shown but can't be ticked, with the reason.
- Ticking a folder disables ticking its descendants. Applying shows the usual confirmation, then syncs.

### Sync cycle for a mounted selection

1. Read the selection's first page with `browse/<id>`. If the mount is offline, sync is off, or the folder is gone or no longer accessible, hold its files and continue with the next selection.
2. Walk each folder by paging `browse/<folder>?after=…` (500 entries a page). Browsing reconciles with the host as it goes, so heads are current.
3. For each file, ask the planner. For a remote file whose `{id, head}` changed, get the digest with `digest`.
4. Download with `download/<id>?v=<head>` and verify the digest. Upload (Editors on writable mounts) through the mounted upload path, which keeps the replaced content in version history.
5. Local-only directories are not created on the server, as in My Drive.

### Repositories in mounted folders

- Drive shows a Git badge on repository folders and adds **Open repository** to their actions. Opening a bare repository's folder opens the repository.
- The repository page shows Code, Commits and Branches with a Read-only badge and **Copy clone URL**. Merge queue, Releases and Settings are hidden. The default branch is the repository's `HEAD` when it is a branch.
- `gitAction` allows only `browse` for mounted repositories; other operations are refused with "Repositories in mounted folders are read-only".
- Access follows the mount: anyone who can open the folder can browse and clone. Revoking access or disabling the mount stops clones immediately.

## Changes by file

### Database

- `packages/database/prisma/schema.prisma`: `Mount.sync Boolean @default(true)`; `MountedEntry.repo String?`, `MountedEntry.digest String?`, `MountedEntry.hashed Int?` and an index on `[mount, repo]`.
- New migration `0007_mount_sync_git`.
- `packages/database/src/memory.ts`: defaults for the new fields.

### Contracts

- `packages/contracts/src/client.ts`: `Item.repo?: 'work' | 'bare'`; `MountSummary.sync`; `MountRow.sync`; `FolderSizes` type; `Desktop.sync` unchanged (folder ids now include mounted folders).

### Domain

- `packages/domain/src/mounts.ts`: `sync` in settings and summaries; `digest` and `sizes` operations; `repo` on serialized items; repository creation stays refused.
- `packages/domain/src/access.ts`: mounted repositories in the inventory.
- `packages/domain/src/git.ts`: `transport()` returns `{id, mount?}` and recognizes `_mount/<id>.git` (pull only); `mountedRepo()` builds the descriptor; `gitAction` browses mounted repositories read-only; `rpc()` passes the descriptor.

### Storage

- `packages/storage/src/mounted.ts`: `read()` lists a directory and detects repositories (always hiding `.git` and bare internals); `page()` and `sweep()` record `MountedEntry.repo`; `digest()` hashes with identity checks; `sizes()` sums the indexed tree.
- `packages/storage/src/crossing.ts`: transfers skip bare repositories.

### Git service and web

- `apps/git/src/repository.ts`: `mountedRepository(descriptor)` resolves and verifies the directory; hardened `run` and `pack` variants; `execute()` handles mounted `browse`.
- `apps/git/src/server.ts`: `/_mount/<service>/<mode>` with an `x-devdrive-repo` descriptor header, upload-pack only.
- `apps/git/src/ssh.ts`: accepts `_mount/<id>.git` for upload-pack.
- `apps/web/app/git/[...path]/route.ts`: proxies mounted descriptors.
- `compose.yaml`: the `git` service gets `MOUNT_ROOTS` and read-only binds.

### Desktop

- `apps/desktop/src/filesystem.ts`: split selections into My Drive roots and mounted folders; page mounted folders with `browse`; digests from `digest`; per-file holds for mounted transfers; skip unavailable mounts; skip native kinds.
- `apps/desktop/src/main.ts`: the confirmation mentions mounted folders.
- `packages/sync/src/planner.ts`: unchanged decisions; a `covered()` helper drops selections inside other selections.

### UI

- `packages/features/src/Settings.tsx`: Mounted folders section in Sync with sizes and expanders.
- `packages/features/src/mounts/MountDialog.tsx` and `MountSettings.tsx`: **Allow desktop sync** setting.
- `packages/features/src/drive/*`: Git badge, **Open repository**, bare repository opening.
- `packages/features/src/App.tsx`: route mounted repositories to `Repository`.
- `packages/features/src/git/Repository.tsx`: read-only mode.

### Docs

- `docs/self-hosting/mounted-folders.md`: desktop sync, Git and a parity table. `install.md` and `compose.yaml` comments: the Git service binds. `troubleshooting.md`, `docs/status.md`, `docs/implementation-plan.md`, `docs/desktop.md`.

## Tests (in memory only)

- Storage: repository detection (work tree, bare, `.git` file, symlinked `.git`, alternates), `.git` hidden with hidden files on, bare internals hidden and their old entries marked missing, digest caching and change detection, sizes with nesting, trash and limits, transfers skipping bare repositories.
- Domain: `digest` and `sizes` permissions and sync-off refusal; `transport()` for `_mount` URLs (pull allowed, push refused, revoked access, offline mount); `gitAction` read-only.
- Git service: mounted repository resolution (outside root, identity mismatch, missing `.git`), hardened arguments and environment, upload-pack only.
- Desktop: mounted selection download, upload, read-only hold, offline and sync-off holds, per-file failure hold, nested selection dropping, native files skipped.
- UI: Sync section with sizes and expansion, mount setting, Git badge and Open repository, read-only repository page.

## Out of scope

- Pushing to mounted repositories, merge queues or releases for them, and creating repositories in mounts.
- Live editing in mounts, virtual filesystem placeholders and propagated deletions.
- Content-based (rather than index-based) folder sizes.

## Deviations from this plan

- **Moves of work trees are refused too.** `.git` is never listed, so a cross-storage move of a work tree would copy its files and send the original, history included, to trash. Transfers now re-check every folder they expand: a folder holding anything named `.git` (a usable repository or not) can be copied, without its Git history, but not moved, and a bare repository is refused even if DevDrive hasn't recorded it yet. Moves within one mount are renames and are unaffected.
- **Repository detection** also runs on each child folder when its parent is listed, so Drive can mark repositories before they are opened.
- **No diff flags are needed.** Mounted repositories only run `browse`, which reads files and the README with `cat-file blob` (no conversion filters). Diffs are only for merge-queue reviews, which mounted repositories don't have.
- **Further hardening.** `uploadpack.allowRefInWant=false`, `GIT_TERMINAL_PROMPT=0` and `upload-pack --strict` are added, and a repository with `commondir` is refused like one with alternates. The Git service also checks that the Git directory is a real directory.
- **Nested selections** are dropped in `apps/desktop/src/filesystem.ts`, where selections are validated, instead of a `covered()` helper in the planner, which stays unchanged.
- **Allow desktop sync** lives in `MountDialog.tsx`, which handles both registration and editing. `MountSettings.tsx` is unchanged.
- **Repositories view** lists mounted repositories with the same "Git repository" label Drive uses, rather than a separate "Mounted" location.
- **Git service binds** are commented examples in `compose.yaml`, like the web and worker binds, so operators opt in.
