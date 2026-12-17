# DevDrive mounted folders implementation plan

**Status** — Planning only. Implementation awaits approval.

Administrators can expose existing host directories to all administrators and selected users. Files stay on the host. Changes made through DevDrive affect the originals, and changes made outside DevDrive appear automatically while users browse.

The first release covers everyday file management and recovery. The long-term goal is full My Drive parity across web and desktop. Evaluate future My Drive features against both storage backends.

## Setup and everyday use

### Expose directories

The operator can bind individual directories or expose a parent root so administrators can register its subdirectories without restarting DevDrive. Example Compose volume entries for a service that needs access follow.

```yaml
volumes:
  - blobs:/data/files
  - /mnt/media:/mounts/media:ro
  - /mnt/storage:/mounts/storage:rw
```

Expose only the required directories to the web and worker services. Docker and host permissions always limit what DevDrive can do. Restrict the picker to configured roots, exclude internal storage, and reject overlapping registrations. Keep absolute server paths out of regular user responses.

### Register a folder

Open **Administration → Storage → Mounted Folders → Add Mount** or use the administrator shortcut in the sidebar.

1. **Choose a directory.** Browse allowed roots with a visual picker. Show the selected location, availability and free space.
2. **Configure access.** Suggest the directory name as a display name. Start with administrators only and read-only access. Search for users by name or email. Offer Editor only when writes are enabled.
3. **Review and confirm.** Summarize the directory, access mode, members and retention. Explain that writes change original files. Validate the directory and permissions before registration. Allow browsing immediately while metadata indexing runs in the background.

The management list shows name, directory, mode, user count and availability. Administrators can edit, rescan, disable or unregister a mount. Explain the effects before removal. **Unregistering never deletes host files.**

### Browse in Drive

Show a collapsible **Mounted Folders** section with expandable trees. Hide it when the user has no accessible mounts. Mark read-only folders with a lock and unavailable folders with an offline indicator. Reuse My Drive breadcrumbs, grid and list views, sorting, filters, previews, selection, shortcuts, drag and drop, and context menus. Include accessible items in Starred and Recent.

## Access and defaults

| Capability | Administrator | Editor | Viewer |
| --- | --- | --- | --- |
| Discover, browse, preview, download and star | Yes | Yes | Yes |
| Upload, create folders, edit, rename and move within a mount | Yes | Yes | No |
| Move to trash and restore | Yes | Yes | No |
| Permanently delete | Yes | No | No |
| Configure mounts and manage grants | Yes | No | No |

All administrators automatically have access. A read-only mount blocks filesystem writes for everyone. Check current permissions on every request, including direct downloads, previews, search, sharing and synchronization. Revocation must block subsequent requests immediately. Already downloaded copies may remain on a user's device.

Show advanced controls only when their features ship.

| Setting | Default |
| --- | --- |
| Access and mode | Administrators only, read-only |
| Automatic updates | On |
| Recoverable trash | On for writable mounts, 30 days per mount, configurable |
| Hidden files and symbolic links | Hide hidden files and do not follow links |
| Previews and search | On, including full-text indexing for supported formats |
| Internal sharing | On within existing mount access |
| Public links | Off, configurable per mount |
| Desktop sync | Available, opt in per mount, no automatic download |
| Version history | On, up to 30 versions per file for up to 30 days, configurable limits |
| Personal quotas | Exclude mounted content |
| Backups | Include database metadata, manage host content separately |

## File operations and recovery

| Action | Default behavior |
| --- | --- |
| Drag within a writable mount | Move |
| Drag between mounts or between My Drive and a mount | Copy when cross-storage transfers ship |
| Drag from read-only storage to a writable destination | Copy only |
| Drag from the local computer | Upload |
| Explicit cross-storage Move to | Verify the destination before removing the original |

For name collisions, default to **Keep both** and offer **Replace**, **Skip** and **Apply to all conflicts**. If a file changed externally during editing, preserve unsaved work and offer **Save as a copy**, **Reload latest** or explicit **Replace latest**. Never silently overwrite files. Stream large transfers with bounded memory, use atomic writes where supported and preserve filesystem permissions where possible.

### Trash

Move deleted entries into `.devdrive/trash/<unique-entry-id>/` on the same filesystem. Reserve this directory and exclude it from browsing, search and sync. Record the item ID, original path and filename, actor, deletion time and expiry. If the move fails, preserve the original and report the error.

Show mounted and managed entries together in Trash with location filters and expiry dates. Restore to the original location, recreating missing parents when permitted. Offer alternate destinations when needed and keep both files by default on conflicts. Restrict manual permanent deletion to administrators. Apply configured retention and alert administrators to excessive usage. Files deleted outside DevDrive may require independent backups.

### External changes and outages

Use filesystem watchers where supported, polling for open directories as a fallback, periodic reconciliation and administrator-triggered rescans. Validate changes, update metadata, invalidate stale previews and publish changes through the existing client notification mechanism. Bound background work and paginate large directories.

If storage disappears, retain metadata and grants. Show the last successful connection and **Try again**. Suspend destructive operations and synchronization, including deletion propagation. Retry with increasing delays. Verify the expected filesystem before resuming reconciliation and refresh connected clients automatically. Never interpret an unavailable mount as an empty directory.

### Storage reporting

Report mounted capacity separately from My Drive quotas. Deduplicate capacity totals for mounts sharing a filesystem. Show trash, historical versions, previews, indexes and cached metadata separately. Explain which data a DevDrive backup can restore and which requires a host backup.

## Architecture

DevDrive currently stores managed files as database items with revisions and blob storage. Authorization follows ownership and inherited grants. The web service currently mounts the managed blob volume at `/data/files`.

Keep a unified item API and apply authorization before dispatching to a managed or mounted storage adapter. The host filesystem remains authoritative for mounted contents. Index metadata without copying the entire directory into blob storage. Use stable item IDs to preserve relationships across confirmed renames and moves.

Track relative path, filesystem identity, reliable inode information, modification time, size and optional fingerprints. When identity is ambiguous, avoid transferring permissions or relationships to a replacement file. Validate path containment at operation time, reject unsafe links and special files, and protect reserved directories.

### Proposed database changes

| Model | Responsibility |
| --- | --- |
| `Mount` | Root reference, relative location, display name, mode, settings, creator and lifecycle |
| `MountGrant` | Unique user and mount pair with Viewer or Editor role |
| `MountedEntry` | Link an Item to filesystem identity and metadata |
| `MountTrashEntry` | Recovery information and expiry |
| `MountScan` | Reconciliation progress, availability and errors |
| `MountOperation` | Durable operation state for recovery after interruption |

Extend `Item` for backend selection and mount association. Preserve managed storage behavior for existing rows. Extend `Change` and `Job` for external events and maintenance, `Preview` for invalidation, `ShareLink` for mount policy and `Revision` for historical snapshots.

## Implementation roadmap

Paths are relative to the repository root. New module names are proposed.

### Release 1 — Core mounted folders

| Phase | Files and changes |
| --- | --- |
| 1. Storage and permissions | Extend `packages/database/prisma/schema.prisma` and add a migration under `packages/database/prisma/migrations/`. Add `backend.ts`, `managed.ts`, `mounted.ts` and `paths.ts` in `packages/storage/src/`. Adapt `local.ts` to preserve managed storage. Add `packages/domain/src/mounts.ts` and extend sibling `access.ts` and `policy.ts` for administrator access, grants and write restrictions. Document root configuration in `compose.yaml` and `.env.example`. |
| 2. Management | Extend `apps/web/app/api/v1/[...path]/route.ts` and `packages/contracts/src/client.ts` for discovery, registration, configuration, grants, status and removal. Connect `packages/features/src/Settings.tsx` to new `MountSettings.tsx`, `MountDialog.tsx` and `DirectoryPicker.tsx` in `packages/features/src/mounts/`. |
| 3. Drive integration | Route file operations through `packages/domain/src/items.ts`. Extend `App.tsx`, `drive/Drive.tsx`, `drive/model.ts` and `preview/Viewer.tsx` under `packages/features/src/`. Update `packages/ui/src/Shell.tsx` and `tokens.css` for navigation and state indicators. |
| 4. Updates and recovery | Add `watch.ts`, `trash.ts` and `operations.ts` under `packages/storage/src/`. Add `mounts.ts` and `reconciliation.ts` under `apps/worker/src/`, register jobs in `main.ts` and configure worker access in `compose.yaml`. Audit administrative and destructive actions. |

Release 1 is complete when administrators can register and grant folders, authorized users can browse and manage files according to their role, and external changes, outages and trash recovery behave as specified.

### Release 2 — Discovery and collaboration

Extend `apps/worker/src/indexing.ts`, domain access and item policies, API routes and Drive components. Add unified search with location filters, full-text indexing, cross-storage copy and move, comments and activity history. Restrict internal sharing to authorized members. Support expiring, revocable public links only on mounts where administrators enable them. Apply current policy to search suggestions, previews and link access.

### Release 3 — Editing and revisions

Extend `packages/editors/src/Editors.tsx`, `packages/editors/src/schema.ts`, mounted storage and item operations. Add a mounted revision adapter for document and spreadsheet editing, conflict handling, snapshots, restoration and retention. Store historical versions separately from live files and enforce configurable storage limits.

### Release 4 — Desktop and Git

Extend `packages/sync/src/planner.ts` and `filesystem.ts`, `main.ts` and `renderer.tsx` under `apps/desktop/src/`. Show per-mount sizes before selective sync and support offline availability. Extend `packages/domain/src/git.ts` and `apps/git/src/repository.ts` for Git integration. Review remaining My Drive features for parity.

## Verification and documentation

Write in-memory tests alongside each affected module using simulated database and filesystem adapters.

- Check administrator access, individual roles, revocation, hidden mounts and read-only enforcement.
- Exercise traversal attempts, symlink escapes, reserved paths, overlapping roots and replacement files.
- Simulate concurrent edits, interrupted transfers, failed trash moves, restore conflicts and retention.
- Simulate disconnection, an unexpected replacement filesystem and reconnection without mass deletion.
- Check pagination, bounded background work, preview invalidation and managed storage regressions.
- Cover permission-aware UI states and later sharing, search, revision and sync behavior as each ships.

Real filesystem, Docker, browser, desktop and deployment validation require separate authorization. In-memory tests alone cannot establish host-specific filesystem behavior.

Update `README.md`, `docs/implementation-plan.md` and `docs/status.md` as features ship. Add `docs/self-hosting/mounted-folders.md` and update `install.md`, `backup-restore.md` and `troubleshooting.md` in the same directory for root configuration, permissions, outages, recovery and backup boundaries.
