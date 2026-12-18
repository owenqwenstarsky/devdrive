# Mounted folders

Mounted folders expose existing host directories in Drive. Files stay on the host. Changes made through DevDrive change the originals, and changes made outside DevDrive appear automatically. All administrators can open every mount. Other accounts see only mounts they are granted. These instructions have not been deployment-tested. Rehearse with disposable directories first.

## Configure storage roots

A root is a container directory that administrators may register folders from. Name each root in `MOUNT_ROOTS` as a comma-separated list of `name=absolute-container-path` pairs:

```sh
MOUNT_ROOTS=media=/mounts/media,storage=/mounts/storage
```

Names use lowercase letters, digits and hyphens, up to 32 characters. Paths must be absolute and must not overlap each other. Mounts store the root name plus a path relative to it, so a root can move to a new container path by changing only this setting. Users never see absolute server paths. An invalid value stops mounted-folder requests with a server error until it is corrected. DevDrive refuses any directory that overlaps its internal storage (`BLOB_ROOT` and `REPO_ROOT`) or an existing mount.

Bind each root into the web and worker services at the same container path. Compose already passes `MOUNT_ROOTS` to them and to the git service. To browse and clone Git repositories found in mounted folders, also bind each root into the git service at the same path, always read-only (`:ro`). Uncomment and adapt the example binds in `compose.yaml`:

```yaml
volumes:
  - blobs:/data/files
  - /mnt/media:/mounts/media:ro
  - /mnt/storage:/mounts/storage:rw
```

Create each host directory before starting Compose. Docker creates a missing bind source as an empty root-owned directory, which DevDrive would then treat as unavailable or unwritable. You can bind a parent directory once and register its subdirectories later without restarting. You can also bind individual directories. Expose only what DevDrive needs.

## Permissions

The containers run as the `node` user (UID 1000 in the official Node image). Docker and host permissions always limit what DevDrive can do, regardless of its own roles.

- **Read-only** — Bind with `:ro`, or choose the **Read-only** access mode when registering. The host files must be readable by UID 1000.
- **Writable** — Bind with `:rw` and grant UID 1000 write access to the directory and its contents. DevDrive creates a reserved `.devdrive` directory inside each writable mount. That directory holds the identity marker, upload staging and trash on the same filesystem.

New files are created with mode 0644. Replaced files keep the original file's mode. Ownership follows the container user. Symbolic links and special files are never shown or followed. Hidden files (names starting with `.`) are hidden by default and can be enabled per mount. `.devdrive` is always hidden and reserved. `.git` is always hidden, too (see [Git repositories](#git-repositories)).

## Register a folder

Open **Administration → Storage → Mounted folders → Add mount**, or use **Add mount** in the Drive sidebar.

1. Choose a directory inside a configured root. The picker shows availability and whether the location is writable.
2. Set a display name, the access mode, the [capacity](#capacity) (required), hidden files, automatic updates, trash retention (30 days by default), version history (on, 30 versions, 30 days and 10% of the capacity by default), **Allow public links** (off by default) and **Allow desktop sync** (on by default). DevDrive refuses **Read and write** when the container cannot write to the directory.
3. Add members as Viewer or Editor. Editors require writable mode. Administrators always have access and are not listed.
4. Review and confirm. The folder opens immediately while the worker indexes metadata in the background.

| Capability                                                         | Administrator | Editor | Viewer |
| ------------------------------------------------------------------ | ------------- | ------ | ------ |
| Browse, search, preview, download and star                         | Yes           | Yes    | Yes    |
| Comment, see activity and notify other members                     | Yes           | Yes    | Yes    |
| Copy out to My Drive or another mount                              | Yes           | Yes    | Yes    |
| Sync to the desktop app (download)                                 | Yes           | Yes    | Yes    |
| Browse and clone Git repositories                                  | Yes           | Yes    | Yes    |
| Upload, create folders, rename, move, duplicate, trash and restore | Yes           | Yes    | No     |
| Create and edit documents, spreadsheets and presentations          | Yes           | Yes    | No     |
| Save, name and restore versions                                    | Yes           | Yes    | No     |
| Delete an individual version                                       | Yes           | No     | No     |
| Copy in, and move out to other storage                             | Yes           | Yes    | No     |
| Create and revoke public links, where the mount allows them        | Yes           | Yes    | No     |
| Permanently delete from trash                                      | Yes           | No     | No     |
| Configure mounts and members                                       | Yes           | No     | No     |

Read-only mode blocks writes for everyone, including administrators. Access is checked on every request, so a removed grant or disabled mount blocks the next browse, download or preview immediately. Files already downloaded stay on that device.

See [Compared with My Drive](#compared-with-my-drive) for what works differently. Mounted content does not count toward personal quotas. Copies into My Drive count toward the quota of the person who owns the destination folder.

### Capacity

Every mount needs a capacity: the most it may hold, in GB or TB. DevDrive asks for it because the free space a filesystem reports isn't always true. Docker Desktop on macOS, for example, reports the size of its virtual machine's disk rather than the Mac's.

- **Usage** is what DevDrive has recorded in the mount: indexed files (trashed ones included, since trash stays on the same disk), kept versions and uploads in progress. Files the worker hasn't indexed yet aren't counted, so usage is complete only after the first full scan.
- **Free space** is the capacity minus usage, but never more than the disk itself reports free, so a disk that really is full still stops writes.
- **Uploads and copies in** are refused when they don't fit. Saving a document, duplicating within a mount and creating new files aren't checked in advance; if the disk itself fills up they fail with the disk's own error.
- **The version history cap and the trash warning** are shares of the capacity.
- **Without a capacity**, nobody can change files in the mount, administrators included. Browsing, downloads, comments and desktop sync downloads still work. Mounts registered before capacities were required start this way; choose **Edit** in Administration to set one.

Read-only mounts need a capacity too. For them it only sets the figures Administration shows.

**Unregistering never deletes host files.** It removes DevDrive metadata, grants, stars, trash records, comments, notifications, search index entries and public links. The `.devdrive` directory, including any trashed files, remains on the host for the operator to inspect or remove.

## Documents and version history

DevDrive Docs, Sheets and Slides live on the host as ordinary files: `.devdoc`, `.devsheet` and `.devslides`, each holding the native JSON format (at most 4,000,000 bytes). The extension decides the kind, so a host rename that changes it changes the kind at the next reconciliation. Drive shows the full filename. Renaming in DevDrive keeps the extension. Editors and administrators can create them with **New** in a writable mount, from a template or by importing an Office file. Imports create a new native file and never convert the Office original in place.

Editing works as in My Drive, without live editing. Changes autosave as drafts in the DevDrive database, and the host file changes only when someone chooses **Save version**. A save checks that nobody saved since the editor loaded, and that the host file still matches what DevDrive last indexed. Then it writes the new content through staging, moves the replaced content into version history and places the new file atomically with the original permissions. A file that is too large, is not valid UTF-8 or uses a newer format opens read-only and can still be downloaded. Older formats are upgraded only by an explicit save. Documents in read-only mounts open read-only. Documents in offline mounts cannot be opened until the mount reconnects.

**Changed on the host.** If another program changes an open file, the editor says so as soon as DevDrive notices, or when saving. Unsaved work stays on the device, and the editor offers:

- **Save as a copy** creates a new file beside the original with your changes.
- **Reload latest** opens the host's version. Your draft stays in recovery.
- **Replace latest…** asks for confirmation, then saves over the host's version, keeping it in version history.

If the file was deleted or replaced on the host, only Save as a copy is offered.

**Version history** covers every mounted file, not only documents. DevDrive keeps the version it replaces whenever it replaces one: Save version, Upload new version, Restore and Replace latest. Host edits that were overwritten on the host before DevDrive replaced them are not kept, and history shows those gaps as **Changed on the host (not kept)**. A kept version whose file has gone missing, for example after a host restore, shows as unavailable. Restore first keeps the current content as a version, then copies the chosen version back.

Versions live in `.devdrive/versions/<item-id>/` on the mounted filesystem. They follow the item through renames, moves and trash, and are permanently deleted with it. Cross-storage copies and moves take only the current version. Each mount has its own limits under **Version history** in its settings:

- Up to 30 unnamed versions per file, each kept for up to 30 days. Named versions are exempt from both limits.
- A total cap of 10% of the mount's [capacity](#capacity) (0 means no cap). When a save would exceed it, the oldest unnamed versions are removed first. If the cap still can't be met, the replaced content goes to mounted trash instead, so nothing is lost silently.
- Turning version history off sends replaced content to trash.

The worker applies the limits hourly while a mount is writable and online, and right away when an administrator tightens them. Administration shows the space versions use. Only administrators can delete an individual version.

## Search, comments and activity

Search covers My Drive and every mounted folder the person can open. Use the **Location** filter to narrow results to My Drive or one mount. The ⌘K palette uses the same server search. Results, suggestions, previews and downloads are checked against current access on every request, so a removed grant hides an item immediately.

The worker indexes mounted files with the same formats as My Drive: the first 64 KB of text and code files, the text of Docs, Sheets and Slides, and the names inside ZIP archives. It does not extract PDF or Office text. A file is indexed after an upload, a copy, or a change detected by the watcher or a rescan. The index is used only while it matches the current file. A changed file drops out of content results until it is indexed again.

Viewers, Editors and administrators can comment on mounted files, reply, mention other members and resolve discussions. Mentions and replies notify people through the bell in the header. Comments belong to one item: a file replaced on the host, or through **Replace**, becomes a new item and starts without comments. Saving a version or uploading a new version keeps the item, its comments and its history. Suggestions are stored inside the document, so they need Editor access in a mount.

The file viewer's **Activity** panel lists uploads, renames, moves, transfers, comments, links and other actions with the person who made them. Changes detected on disk read **Changed on the host**, because DevDrive cannot tell who made them.

## Sharing and public links

Administrators control who can open a mounted folder. **Share** never grants access to a mounted item. Instead it lists the people who can already open the item and their roles (email addresses are shown to administrators only), copies an internal link, and offers **Notify**. Notify sends an in-app notification, with an optional note, to someone who already has access.

Public links are off for every mount until an administrator turns on **Allow public links** in the mount's settings. Then administrators and Editors can create 24-hour download links for files. The Share dialog lists active links with their creator and expiry, and each link can be revoked on its own. Every request through a link checks current policy. The link stops working when:

- it expires or is revoked;
- the mount is disabled, unregistered or has public links turned off (turning the setting off also deletes every link in that mount);
- the person who created it is no longer an administrator or Editor;
- the file or one of its folders is moved to trash;
- the file changes on the host. A link serves one exact version and checks its size and modification time on every download.

## Copying and moving between storage

**Copy to…** and **Move to…** accept any writable destination: a My Drive folder or a mounted folder. Dragging an item onto a folder in another storage location starts a copy. Moves within one mount, or within My Drive, stay instant. Anything that crosses storage runs as a background transfer in the worker. Choose **Keep both**, **Replace** or **Skip** for name conflicts at the destination, as with uploads.

A transfer first plans every file and folder, then checks free space on the destination mount (see [Capacity](#capacity)) or the destination owner's quota. It copies each file through staging (`.devdrive/uploads` on a mount), verifies the SHA-256 of the copy and confirms the source did not change, then places it. A move trashes the originals only after every file has been copied and verified. Originals go to DevDrive trash on their own storage, so a move can be undone by restoring them. Access is checked again for every slice of work. Progress appears at the top of Drive, where the person who started a transfer can cancel it. Canceling or a failure removes partial copies.

Copying out of a read-only mount is allowed. Moving out of one, moving a mount's root folder and copying repositories into a mount are refused. Folders that contain them are skipped for copies and refused for moves. Git repositories found in a mount follow the same rule: a copy of a work tree takes its files but not its Git history, a bare repository is skipped (clone it instead), and moving either to other storage is refused so the history is never sent to trash. Documents, spreadsheets and presentations copied into a mount become `.devdoc`, `.devsheet` and `.devslides` files. Copied out to My Drive, they are validated and become ordinary DevDrive documents.

## Desktop sync

The desktop app can keep mounted folders on a computer, beside My Drive folders. Open **Settings → Sync** in the app. Under **Mounted folders**, each mount you can open is listed with its size and file count from DevDrive's index. Expand a mount to see the folders inside it with their sizes, then tick a whole mount or any folders inside it. Nothing downloads until you choose **Apply changes** and confirm. Ticking a folder covers everything inside it.

Files sync to `~/DevDrive/<account>/<mount name>/<path>`. They download with a checksum check, as in My Drive.

- **Editors on writable mounts** upload new and changed files. The replaced content is kept in the mount's [version history](#documents-and-version-history), or in its trash when version history is off.
- **Read-only mounts and Viewers** only download. Local changes there wait as **files need review** and are never uploaded.
- **Deletions never propagate**, in either direction.
- **Docs, Sheets and Slides** are not synced. Edit them in DevDrive.
- **Git internals** (`.git` and bare repositories) are never synced.

DevDrive hashes a mounted file the first time a desktop asks for it and caches the result until the file changes. If a file changes on the host while it is being read, that file waits until the next sync, and everything else keeps syncing. If a mount is offline, or an administrator turns off **Allow desktop sync** for it, the app shows **Waiting** with the mount's name. It keeps the local copies and leaves them untouched until the mount is back. Turning sync off doesn't delete anything from computers that already synced. Sizes say **At least** until the worker finishes the mount's first full scan.

## Git repositories

DevDrive recognizes Git repositories that already exist in mounted folders: a folder containing a `.git` directory (a work tree), or a bare repository. Drive marks them **Git repository**, and they appear under **Repositories** for everyone who can open the mount.

- **Work trees** open as ordinary folders of files. **Open repository** shows the Git view.
- **Bare repositories** open straight in the Git view, because they have no files to browse.

The Git view shows the code on the repository's `HEAD` branch (or any other branch), commits, branches, tags and the README. It is marked **Read-only** and has no merge queue, releases or settings.

Anyone who can open the mount can clone with their usual access token or SSH key:

- HTTPS: `<origin>/git/_mount/<item-id>.git`
- SSH: `ssh://git@<host>:2222/_mount/<item-id>.git`

Pushes are always refused; commit on the host instead. Removing someone's access or disabling the mount stops their next clone or fetch.

Repositories on the host belong to whoever controls the host, so DevDrive doesn't trust their configuration:

- Git runs with no global or system config and with hooks, fsmonitor and replace objects turned off.
- `upload-pack` serves only the advertised refs.
- DevDrive never creates, initializes or changes a mounted repository.
- A `.git` file (linked worktrees, submodules), a symlinked `.git`, or a repository that borrows objects from elsewhere (`objects/info/alternates`, `commondir`) is not treated as a repository.
- `.git` is never listed, searched, synced or copied, even when the mount shows hidden files.
- A bare repository's contents are never listed.

Git access needs the git service bind described in [Configure storage roots](#configure-storage-roots).

## Conflicts and trash

When an upload, move, copy or restore meets an existing name, DevDrive asks the user to **Keep both** (the default, adding ` (1)`), **Replace** or **Skip**. Replace never overwrites in place. The existing file moves to DevDrive trash and the new file is placed atomically. **Upload new version** on a file keeps the replaced content in version history instead. DevDrive refuses a change if the file changed on the host since it was last listed. The user can then refresh and retry.

Trash moves entries into `.devdrive/trash/<entry-id>/` on the same filesystem and records the original location, actor, time and expiry. If the move fails, the original stays where it was and the user sees the error. Trash shows My Drive and mounted entries together. Use the location filter to narrow it, and check each entry's deletion date. Restore returns an entry to its original folder and recreates missing parents. Users can also choose another folder. The worker permanently deletes expired entries using each mount's retention. Expiry pauses while a mount is offline, read-only or disabled. Administration warns when trash exceeds 10% of a mount's capacity. Files deleted outside DevDrive bypass this trash.

## External changes and outages

The worker watches writable and read-only mounts where the platform supports it and reconciles affected folders after a short delay. Large bursts trigger a full rescan. Open folders also refresh every 15 seconds, and every mount is fully reconciled every 6 hours, or every 15 minutes if watching is off or failed. Administrators can rescan at any time. A file is kept as the same item across renames and moves only when its filesystem identity confirms it. A replaced file becomes a new item, so stars and other metadata do not transfer to the replacement.

Every 30 seconds the worker checks each mount. Before reconciling, it confirms that the directory exists, stays inside its root and is the same filesystem object that was registered. If storage disappears, DevDrive marks the mount offline, keeps all metadata and grants, shows the last successful connection with **Try again**, and suspends changes, trash expiry and deletion propagation. Retries back off from 15 seconds up to one hour. An offline mount is never shown as an empty folder. Entries missing from a scan are removed only after a later complete scan of a reachable mount confirms they are gone.

If the expected identity does not match, for example after a disk is replaced or restored, the mount stays offline with **Unexpected filesystem at this location**. Writable mounts first check the `.devdrive/mount.json` marker, so a restored copy carrying the marker reconnects automatically. Otherwise verify the host directory, then choose **Trust this filesystem** in Administration.

Interrupted operations, saves included, are recorded before they touch the host. The worker completes or reverses them after two minutes. Operations it cannot resolve are marked failed for review.

## Storage and backups

Administration shows each mount's [capacity](#capacity), usage and free space, plus trash and version history usage per mount. Mounted capacity is separate from My Drive quotas.

The DevDrive backup (`scripts/backup`) captures mount registrations, grants, stars, tags, trash records and other metadata in PostgreSQL. It **does not** copy host files, `.devdrive` trash, `.devdrive/versions` or upload staging. Version history lives on the host, so host backups of the mounted directory carry it, as long as they include `.devdrive`. Version records in PostgreSQL point to those files; a version whose file is missing after a restore shows as unavailable. Back up mounted directories with host tools on their own schedule. After restoring DevDrive, mount the same host directories at the same container paths. Then trust each filesystem that reports an unexpected identity, and rescan.

## Compared with My Drive

| Feature                                   | My Drive                                     | Mounted folders                                                                                         |
| ----------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Browse, preview, download, star and tags  | Yes                                          | Yes. Large folders load 500 entries at a time; sorting applies to the entries loaded so far             |
| Search by name, tag and content           | Yes                                          | Yes, once the worker has indexed the file                                                               |
| Comments, mentions and activity           | Yes                                          | Yes. Changes made on the host show as **Changed on the host**                                           |
| Docs, Sheets and Slides                   | Live editing with others                     | Editing with drafts and **Save version**; no live editing                                               |
| Version history                           | Every upload and save                        | Whenever DevDrive replaces content; host edits overwritten on the host are not kept                     |
| Access                                    | Owner shares with people                     | Administrators grant Viewer or Editor per mount; **Share** lists members and sends **Notify**           |
| Public links                              | Yes                                          | Per mount, off by default; 24-hour file links                                                           |
| Upload, rename, move, trash and restore   | Yes                                          | Editors on writable mounts                                                                              |
| Copy and move between storage             | Yes                                          | Yes, as background transfers                                                                            |
| **Move to…** and **Copy to…** folder list | Every folder                                 | Mount roots and the mounted folders already opened                                                      |
| Desktop sync                              | Top-level folders                            | A whole mount or any folder inside it; Editors upload, deletions never propagate                        |
| Git repositories                          | Create, push, merge queue, releases, protection | Existing repositories only: browse and clone, read-only                                              |
| Storage limits                            | Personal quota                               | The mount's capacity, and never more than the host filesystem's free space                              |
| Backups                                   | `scripts/backup` includes files              | Host tools; `scripts/backup` covers metadata only                                                       |

Not yet available in mounted folders, and planned as future work:

- Live editing of Docs, Sheets and Slides.
- Pushing to, or merge queues and releases for, repositories found in mounts, and creating repositories in mounts.
- Choosing any mounted folder in the **Move to…** and **Copy to…** list without opening it first.
- Sorting and filtering a large folder across pages that haven't loaded yet. Search covers the whole mount.
- Folder sizes measured on disk rather than from DevDrive's index.
