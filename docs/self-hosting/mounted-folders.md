# Mounted folders

Mounted folders expose existing host directories in Drive. Files stay on the host. Changes made through DevDrive change the originals, and changes made outside DevDrive appear automatically. All administrators can open every mount. Other accounts see only mounts they are granted. These instructions have not been deployment-tested. Rehearse with disposable directories first.

## Configure storage roots

A root is a container directory that administrators may register folders from. Name each root in `MOUNT_ROOTS` as a comma-separated list of `name=absolute-container-path` pairs:

```sh
MOUNT_ROOTS=media=/mounts/media,storage=/mounts/storage
```

Names use lowercase letters, digits and hyphens, up to 32 characters. Paths must be absolute and must not overlap each other. Mounts store the root name plus a path relative to it, so a root can move to a new container path by changing only this setting. Users never see absolute server paths. An invalid value stops mounted-folder requests with a server error until it is corrected. DevDrive refuses any directory that overlaps its internal storage (`BLOB_ROOT` and `REPO_ROOT`) or an existing mount.

Bind each root into **both** the web and worker services at the same container path. Compose already passes `MOUNT_ROOTS` to those two services. Uncomment and adapt the example binds in `compose.yaml`:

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

New files are created with mode 0644. Replaced files keep the original file's mode. Ownership follows the container user. Symbolic links and special files are never shown or followed. Hidden files (names starting with `.`) are hidden by default and can be enabled per mount. `.devdrive` is always hidden and reserved.

## Register a folder

Open **Administration → Storage → Mounted folders → Add mount**, or use **Add mount** in the Drive sidebar.

1. Choose a directory inside a configured root. The picker shows availability, free space and whether the location is writable.
2. Set a display name, the access mode, hidden files, automatic updates and trash retention (30 days by default). DevDrive refuses **Read and write** when the container cannot write to the directory.
3. Add members as Viewer or Editor. Editors require writable mode. Administrators always have access and are not listed.
4. Review and confirm. The folder opens immediately while the worker indexes metadata in the background.

| Capability                                                         | Administrator | Editor | Viewer |
| ------------------------------------------------------------------ | ------------- | ------ | ------ |
| Browse, preview, download and star                                 | Yes           | Yes    | Yes    |
| Upload, create folders, rename, move, duplicate, trash and restore | Yes           | Yes    | No     |
| Permanently delete from trash                                      | Yes           | No     | No     |
| Configure mounts and members                                       | Yes           | No     | No     |

Read-only mode blocks writes for everyone, including administrators. Access is checked on every request, so a removed grant or disabled mount blocks the next browse, download or preview immediately. Files already downloaded stay on that device.

Release 1 limitations: public links, internal sharing, documents, spreadsheets, slides and repositories are not available inside mounts. Moves and copies between mounts, or between My Drive and a mount, are refused. Desktop sync skips mounts. Search matches indexed mounted file names. Full-text search of mounted content is not available yet. Mounted content does not count toward personal quotas.

**Unregistering never deletes host files.** It removes DevDrive metadata, grants, stars and trash records. The `.devdrive` directory, including any trashed files, remains on the host for the operator to inspect or remove.

## Conflicts and trash

When an upload, move, copy or restore meets an existing name, DevDrive asks the user to **Keep both** (the default, adding ` (1)`), **Replace** or **Skip**. Replace never overwrites in place. The existing file moves to DevDrive trash and the new file is placed atomically. DevDrive refuses a change if the file changed on the host since it was last listed. The user can then refresh and retry.

Trash moves entries into `.devdrive/trash/<entry-id>/` on the same filesystem and records the original location, actor, time and expiry. If the move fails, the original stays where it was and the user sees the error. Trash shows My Drive and mounted entries together. Use the location filter to narrow it, and check each entry's deletion date. Restore returns an entry to its original folder and recreates missing parents. Users can also choose another folder. The worker permanently deletes expired entries using each mount's retention. Expiry pauses while a mount is offline, read-only or disabled. Administration warns when trash exceeds 10% of a mount's filesystem. Files deleted outside DevDrive bypass this trash.

## External changes and outages

The worker watches writable and read-only mounts where the platform supports it and reconciles affected folders after a short delay. Large bursts trigger a full rescan. Open folders also refresh every 15 seconds, and every mount is fully reconciled every 6 hours, or every 15 minutes if watching is off or failed. Administrators can rescan at any time. A file is kept as the same item across renames and moves only when its filesystem identity confirms it. A replaced file becomes a new item, so stars and other metadata do not transfer to the replacement.

Every 30 seconds the worker checks each mount. Before reconciling, it confirms that the directory exists, stays inside its root and is the same filesystem object that was registered. If storage disappears, DevDrive marks the mount offline, keeps all metadata and grants, shows the last successful connection with **Try again**, and suspends changes, trash expiry and deletion propagation. Retries back off from 15 seconds up to one hour. An offline mount is never shown as an empty folder. Entries missing from a scan are removed only after a later complete scan of a reachable mount confirms they are gone.

If the expected identity does not match, for example after a disk is replaced or restored, the mount stays offline with **Unexpected filesystem at this location**. Writable mounts first check the `.devdrive/mount.json` marker, so a restored copy carrying the marker reconnects automatically. Otherwise verify the host directory, then choose **Trust this filesystem** in Administration.

Interrupted operations are recorded before they touch the host. The worker completes or reverses them after two minutes. Operations it cannot resolve are marked failed for review.

## Storage and backups

Administration shows each mount's filesystem capacity, deduplicated when several mounts share a filesystem, plus trash usage per mount. Mounted capacity is separate from My Drive quotas.

The DevDrive backup (`scripts/backup`) captures mount registrations, grants, stars, tags, trash records and other metadata in PostgreSQL. It **does not** copy host files, `.devdrive` trash or upload staging. Back up mounted directories with host tools on their own schedule. After restoring DevDrive, mount the same host directories at the same container paths. Then trust each filesystem that reports an unexpected identity, and rescan.
