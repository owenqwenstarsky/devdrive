# Mounted folders Release 3 plan: editing and version history

**Status:** Implemented (2026-12-17) with the options marked **(Recommended)**. See [Deviations from this plan](#deviations-from-this-plan) for where the implementation differs. Operator documentation is in [Mounted folders](self-hosting/mounted-folders.md#documents-and-version-history).

This expands the Release 3 paragraph in [the mounted folders plan](mounted-folders-plan.md): "Add a mounted revision adapter for document and spreadsheet editing, conflict handling, snapshots, restoration and retention. Store historical versions separately from live files and enforce configurable storage limits." The plan's defaults also apply:

- Version history is on, keeping up to 30 versions per file for up to 30 days, with configurable limits.
- If a file changes on the host during editing, DevDrive keeps the unsaved work and offers **Save as a copy**, **Reload latest** or an explicit **Replace latest**. It never silently overwrites a file.

## Current state

### My Drive

- **Native files** (Docs, Sheets, Slides) are database-only. Each saved version is a `Revision` row whose `body` holds the native JSON (format v2, at most `BODY_LIMIT` = 4,000,000 bytes). `Item.head` points to the current version.
- **Editing** works in two layers (`packages/editors/src/session/`):
  - Drafts autosave per editor session into `Draft` rows (`draft` op).
  - An explicit **Save version** creates a revision (`save` op in `packages/domain/src/items.ts`). It is idempotent per request and refuses a stale base (`decideSave` and `acceptDraft` in `packages/domain/src/drafts.ts`).
  - **Name version** is the `label` op. **Restore** is `restoreVersion`, which copies an old revision to a new head.
- **Live editing** is opt-in per file. It stores operations in `EditorRoom` and `EditorUpdate` and makes revisions at checkpoints (`packages/domain/src/live.ts`).
- **Plain files** get a new revision with a blob `key` on every uploaded version. The viewer lists versions and restores them.
- My Drive never prunes revisions. Every revision counts toward the owner's quota.
- **Office files** (DOCX, XLSX, PPTX) never become native in place. Import (`packages/editors/src/interop/office.ts`, `ImportPreview`) creates a new native file and leaves the original untouched. Export converts in the browser and downloads. Conversion is lossy and comes with a report.

### Mounted folders (after Releases 1 and 2)

- Every host entry is a `file` or `folder` item. `Item.head` counts content changes, whether made by DevDrive or detected on the host by reconciliation.
- `packages/domain/src/mounts.ts` refuses `draft`, `save`, `restoreVersion` and `label` (the `later` set). It allows only folders from New.
- Cross-storage transfers refuse Docs, Sheets, Slides and repositories (`NATIVE` in `packages/domain/src/crossing.ts`).
- "Upload new version" (`packages/storage/src/transfers.ts`) moves the current content to mounted trash as a separate item and keeps the original item's identity. So, today, a mounted file's only history is its trash.
- The viewer shows only "Current version" for mounted files.
- Mounted content never counts toward personal quotas. Trash lives in `.devdrive/trash` on the same filesystem.

## Decisions

1. **What becomes editable in mounts.**
   - **(Recommended)** DevDrive Docs, Sheets and Slides stored on the host as native files (`.devdoc`, `.devsheet`, `.devslides`, containing the v2 JSON). Office files open as a new native copy beside the original, as in My Drive. Nothing is converted in place.
   - Alternative: edit DOCX, XLSX and PPTX in place through import and export. That rewrites the host original with the conversion's losses, which the plan's "never silently overwrite" rule argues against.
   - Plain text and code editing is not included. My Drive has no plain-text editor either.
2. **What version history captures.**
   - **(Recommended)** Keep the version DevDrive replaces, whenever it replaces one: Save version, Upload new version, Restore and Replace on conflict. This also keeps a host-made version once DevDrive overwrites it. Intermediate edits made and overwritten on the host are not kept, and history shows where they happened.
   - Alternative: copy every version as soon as it is detected, host edits included. That doubles disk use for active files, adds a copy to every reconciliation, and still misses edits between scans.
3. **Where old versions live.**
   - **(Recommended)** In `.devdrive/versions/<item-id>/` on the mounted filesystem, beside trash. Snapshots are atomic renames on the same disk, need no space in DevDrive's blob storage, and travel with host backups.
   - Alternative: DevDrive's blob storage, which needs a copy per version and adds to DevDrive's disk and backups.
4. **Live (simultaneous) editing of mounted files.**
   - **(Recommended)** Not in Release 3. Mounted files use drafts plus Save version. Live editing would need the web process to write host files from room checkpoints, with host-conflict handling inside a live session. That is a separate piece of work.
5. **Limits.**
   - **(Recommended)** Per mount: versions on for writable mounts, 30 versions and 30 days per file, and a total cap of 10% of the filesystem (0 means no cap).
   - Named versions are exempt from the count and age limits but count toward the cap.
   - When the cap is reached, the oldest unnamed versions are pruned first. If the cap still can't be met, the replaced version goes to mounted trash instead, so nothing is lost silently, and the person is told.

The rest of this plan follows the chosen options.

## Behavior

### Native files on the host

- Kind is decided by extension at indexing: `.devdoc` is a `doc`, `.devsheet` a `sheet` and `.devslides` a `slides` item. Other files stay `file`.
  - Drive lists the full host filename.
  - Rename edits only the part before the extension, and the server keeps the extension, so a rename can't turn a document into a plain file by accident. A host rename that changes the extension changes the kind at the next reconciliation.
- Content is UTF-8 JSON in the v2 native format, at most `BODY_LIMIT`. Opening reads the host file, then checks its identity, size and mtime against the indexed entry, then validates it with `openBody` (`packages/editors/src/schema.ts`).
  - An invalid, oversized or future-format file opens read-only with a clear notice, and can still be downloaded.
  - The v1 format is migrated in memory, and the migration is written back only by an explicit save, as in My Drive.
- **New** in a writable mount offers Folder, Document, Spreadsheet and Presentation to Editors and administrators, including from templates. Repositories stay unavailable (Release 4).
- **Duplicate** within a mount copies the host file. Office **Import** in a mount creates the native file in the same folder (Keep both naming). **Export** is unchanged and downloads.
- Read-only and offline mounts open native files read-only.

### Editing and saving

- **Drafts** stay in the `Draft` table, keyed by item, user and session as today. The host file changes only when someone saves.
- **Save version** checks three things before writing:
  - the user has level 2 or higher on a writable, available mount;
  - the draft's base equals `Item.head`;
  - the host file still matches the indexed identity, size and mtime. The server reconciles that one file first.

  The write then runs as a recorded `MountOperation` (kind `save`):
  1. Write the body to `.devdrive/uploads/<uuid>.part` and verify it.
  2. Rename the current host file into `.devdrive/versions/<item>/<head>`, recording a `Revision` row for it.
  3. Place the new file at the original name and restore the original mode.
  4. Update the entry identity, bump `head`, record the `Change`, and queue indexing.

  If the mount has versions turned off, or the cap can't be met, step 2 moves the old content to trash instead. Interrupted saves are completed or reversed by the existing operation recovery in `apps/worker/src/mounts.ts`.

- **Host changed during editing:** if the host check fails, the server answers 409 with code `host_changed`. The editor keeps the draft and offers:
  - **Save as a copy**: a new native file beside the original (Keep both naming), with the draft as its first version.
  - **Reload latest**: open the host version. The draft stays in recovery, as for other discarded drafts.
  - **Replace latest**: confirm, then save over it. The host's current content is kept as a version first.

  While a mounted file is open, the editor also watches the existing change feed and shows "This file changed on the host" as soon as reconciliation sees a change.

- **Name version** and **Restore** work as in My Drive:
  - Restore needs the expected head and a matching host file.
  - It keeps the current content as a version, then copies the chosen version back to the original name.
  - Restoring an older-format native version upgrades it, as `upgradeForRestore` does today.
- Permissions follow Release 2:
  - Viewers can view, comment and download.
  - Editors and administrators can edit, save, name and restore versions.
  - Only administrators can delete an individual version.
  - Suggestions (tracked changes) are stored inside the document, so they need edit access in mounts. Viewers comment only.
- Live editing is refused for mounted files with an explanation. The Live toggle is hidden.

### Version history for every mounted file

- Plain files get history too. **Upload new version** keeps the replaced content as a version instead of creating a trash item. **Replace** on an upload or transfer name conflict does the same when it replaces a file with the same item identity. A conflict that replaces a different item still uses trash.
- The viewer's history lists the current host version plus stored versions, with author, time, size and name. Gaps where the host changed content without DevDrive keeping it show as "Changed on the host (not kept)". A version whose file has gone missing (for example after a host restore) shows as unavailable.
- Versions follow their item:
  - They are kept when the item is moved or renamed inside the mount, and while it is in trash.
  - Restoring the item from trash keeps them.
  - Permanent deletion and unregistering remove the `Revision` rows. Permanent deletion also removes the files. Unregistering leaves `.devdrive/versions` on the host, like trash.
  - Cross-storage transfers copy only the current version, as Release 2 does for comments.
- The worker prunes by count, age and cap in the cleanup cycle (`mount-versions` job per mount) and measures `versionBytes` for Administration, like `measure` does for trash. Pruning pauses while a mount is offline, read-only or disabled.

### Search, previews and transfers

- Indexing native mounted files parses the body and stores `extractText` output (`packages/editors/src/model/extractText.ts`), with the same head and identity checks as Release 2. Invalid files index as empty.
- Copy and move between storage locations now include Docs, Sheets and Slides:
  - Into a mount, the current body is written as a `.devdoc`, `.devsheet` or `.devslides` file.
  - Out of a mount, a native item is created with that body as revision 1, after validation.
  - Repositories are still refused.
- Public links stay limited to plain files, as today.

## Changes by file

### Database

- **`packages/database/prisma/schema.prisma`**:
  - `Revision.path String?`: the snapshot's location relative to the mount directory. `body` and `key` stay null for mounted rows, and `digest` holds the snapshot's SHA-256.
  - `Mount`: `versions Boolean @default(true)`, `versionCount Int @default(30)`, `versionDays Int @default(30)`, `versionShare Int @default(10)` (percent of the filesystem; 0 means no cap) and `versionBytes BigInt @default(0)`.
- **New migration `0006_mount_versions`.**
- **`packages/database/src/memory.ts`**: new defaults.

### Domain

- **`packages/domain/src/policy.ts`**: `nativeKind(name)` and `nativeExtension(kind)`. `mountedCapabilities` gains `suggest: level >= 2`.
- **`packages/domain/src/mounts.ts`**:
  - Remove the `later` refusals.
  - Implement for mounted items:
    - `detail`: revisions from `Revision` rows plus the current version; the body read from the host for native kinds; drafts.
    - `draft`, `discardDraft`, `save`, `label`, `restoreVersion`, and a new admin-only `deleteVersion`.
  - Allow `create` of native kinds. Make rename keep the extension.
  - Add version settings to `settings` and `changes`, and `versionBytes` to the admin list.
  - Reuse `acceptDraft`, `decideSave` and `copiedRevision` from `drafts.ts`, and `checkBody` and `upgradeForRestore` from `formats.ts`, rather than copying them.
- **`packages/domain/src/live.ts`**: refuse mounted items.
- **`packages/domain/src/crossing.ts`**: allow native kinds and keep refusing `repo`.
- **`packages/domain/src/items.ts`**: route mounted native ops. Make Duplicate of mounted native files copy the host file.

### Storage

- **New `packages/storage/src/versions.ts`**:
  - `keep(tx, m, base, item)`: rename into `.devdrive/versions`, record the `Revision`, enforce the cap, fall back to trash.
  - `writeNative(...)`: the staged, verified save described above.
  - `restore`, `remove` (delete one version), `prune`, `measure` and `forget` (rows and files).
- **`packages/storage/src/mounted.ts`**:
  - Kind by extension in `index` and `reconcile`.
  - `readNative(x)` with identity and size checks.
  - `relocate` and rename keep native extensions.
- **`packages/storage/src/transfers.ts`**: Upload new version uses `versions.keep` instead of `trash`.
- **`packages/storage/src/trash.ts`**: purge and `forget` remove versions. Trash keeps them.
- **`packages/storage/src/crossing.ts`**: serialize and deserialize native kinds, validating out of mounts. Stage native bodies through the existing staging records.
- **`packages/storage/src/operations.ts`**: recovery for the `save` and `restore-version` operation kinds.
- `packages/storage/src/paths.ts` needs no change. `.devdrive` is already reserved, which covers `.devdrive/versions`.

### Worker

- **`apps/worker/src/indexing.ts`**: native mounted indexing through `extractText`.
- **`apps/worker/src/mounts.ts` and `main.ts`**: the `mount-versions` prune and measure job, queued from `expire()`.
- **`apps/worker/src/reconciliation.ts`**: update the kind when a host rename changes the extension.

### Contracts and UI

- **`packages/contracts/src/client.ts`**:
  - `RevisionInfo.available` and `host` (a gap marker).
  - Version fields on `MountRow`.
  - `host_changed` in `ErrorCode`, following the existing `stale_head` style.
- **`packages/editors/src/Editors.tsx`, `session/useEditorSession.ts`, `session/autosave.ts` and `shell/EditorShell.tsx`**:
  - Treat `host_changed` like a stale base, but with the three-choice dialog.
  - A "changed on the host" banner.
  - Read-only for read-only, offline or invalid mounted files.
  - Hide Live for mounted files.
  - The History panel shows gaps, unavailable versions and admin Delete.
- **`packages/editors/src/schema.ts`**: reused through `openBody`; extended only if host files need extra handling, such as a byte-order mark.
- **`packages/features/src/drive/Drive.tsx` and `model.ts`**: native kinds in New for writable mounts; rename keeps extensions.
- **`packages/features/src/preview/Viewer.tsx`**: full history for mounted plain files, with restore, name and admin delete.
- **`packages/features/src/mounts/MountDialog.tsx` and `MountSettings.tsx`**: version settings and usage.

### Docs

- `docs/self-hosting/mounted-folders.md` (editing, versions, limits, conflicts)
- `troubleshooting.md` and `backup-restore.md` (versions live on the host and are not in the DevDrive backup)
- `docs/status.md`, `docs/implementation-plan.md` and `docs/editor-coverage.md` if editor behavior changes

## Tests (in memory only)

- **Domain and storage, using the memory database and `MemoryFs`:**
  - Creating, opening, drafting and saving native files in a mount. An interrupted save at each step recovers or reverses.
  - Host change before save gives `host_changed`, and each of Save as a copy, Reload latest and Replace latest behaves as described.
  - Stale base, read-only, offline, Viewer and revoked access are refused.
  - Name, restore (including an older-format upgrade) and admin delete work.
  - Upload new version keeps a version.
  - Count, age and cap pruning works, named versions are exempt, and the trash fallback is used when the cap can't be met.
  - Versions survive rename, move, trash and restore, and are removed on purge and unregister.
  - Native transfers work into and out of mounts, and invalid bodies are refused.
  - Indexing of native files works, and invalid files index as empty.
- **Worker:** prune and measure jobs, and kind updates after host renames.
- **UI (jsdom):** native kinds in New for mounts, the host-changed dialog choices, the history list with gaps and unavailable versions, version settings in the mount dialog, and Live hidden for mounted files.
- **Regression:** My Drive editing, saving, restoring and live editing are unchanged.

Real filesystem, Docker and browser checks need separate approval, as before.

## Out of scope

- Live editing of mounted files.
- In-place Office editing.
- A plain-text editor.
- Capturing host edits as they happen.
- Desktop sync and Git (Release 4).

## Deviations from this plan

- **History gaps.** Any version DevDrive did not keep shows as "Changed on the host (not kept)". This covers host edits and versions pruned by the limits, which are indistinguishable once gone. Consecutive gaps collapse into one row with a count.
- **Live editing** is shown as unavailable with an explanation ("Live editing isn’t available for files in mounted folders") rather than hidden, so the command stays discoverable.
- **Offline mounts** can't open native files, rather than opening them read-only: the body lives on the host, and DevDrive keeps no copy to show.
- **Sheet protection** is enforced on Save version for Editors. Drafts are stored without the check, as they never reach the host.
- **Orphaned version folders** (in `.devdrive/versions` with no matching item, for example after a crash during permanent deletion) are removed by the pruning job once older than the mount's age limit.
- **Empty files** are never kept as a version. A newly created document is an empty host file until its first save.
