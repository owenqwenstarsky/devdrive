# Upgrades

Every change merged to `master` that passes CI is published as a release, for example `0.1.57`. Each release has prebuilt server images on GitHub Container Registry (`ghcr.io/owenqwenstarsky/devdrive-{migrate,web,worker,git}`, for linux/amd64 and linux/arm64) and a macOS app. A server runs the release named by `DEVDRIVE_VERSION` in `.env`.

## Finding out about updates

Administration → Instance shows the running version and, when a newer release exists, its release notes and the command to install it. The server asks GitHub at most every six hours. Set `DEVDRIVE_UPDATE_CHECK=0` to turn this off. From the server, `scripts/update --check` prints the running and newest versions without changing anything.

## Updating the server

From the DevDrive checkout on the server, run:

```sh
scripts/update            # newest release
scripts/update 0.1.57     # a specific release
```

It shows what will happen and asks before doing anything. Then it:

1. Fetches release tags and checks that the release exists. It refuses if tracked files in the checkout were changed; keep local settings in `.env` or `compose.override.yaml` instead.
2. Downloads the new images while the current version keeps running.
3. Runs `scripts/backup` into `backups/pre-<version>-<time>`. Web, worker and Git stop here and stay stopped. PostgreSQL keeps running.
4. Checks out the release tag, so `compose.yaml` and the scripts match the images, and sets `DEVDRIVE_VERSION` in `.env`.
5. Starts the release. The `migrate` service applies database migrations before web, worker and Git start.
6. Waits up to three minutes for `/api/v1/version` on the local port to report the new version.

If any step after the backup fails, it stops web, worker and Git again so nothing more is written, and prints the exact rollback steps. Options: `--yes` skips the question (for unattended use), `--skip-backup` skips step 3 (not recommended), `--allow-downgrade` permits an older release, and `--help` lists them all.

Before a release with new migrations, read its notes for manual prerequisites and check free disk space: the backup needs room for the database, files and repositories. Move each backup to encrypted off-server storage (see [Backup and recovery](backup-restore.md)). Never use a schema reset against stored data.

After an update, check sign-in, a file download, a Git clone and push, and editor history using a dedicated test account.

## Rolling back

Migrations only move forward, so going back to an older release means restoring the backup made before the update:

1. Keep web, worker and Git stopped (`docker compose stop web worker git`).
2. Check out the previous revision (`scripts/update` prints it), and set `DEVDRIVE_VERSION` back in `.env`.
3. If the migration had already changed the database, restore `backups/pre-<version>-<time>` into a fresh project as described in [Backup and recovery](backup-restore.md), verify it, and switch over. If the migration never ran, `docker compose up -d` is enough.

## Building from source

To run unreleased changes, build the images from the checkout with `docker compose -f compose.yaml -f compose.build.yaml up -d --build`. Source builds report the version `dev`, so they show no update notice, and `scripts/update` treats them as unknown. Running `scripts/update` later switches the server back to release images. Before an upgrade between source builds, record the revision, review new SQL migrations, make a backup with `scripts/backup`, then build and start the new revision.

## Desktop app

The macOS app checks for a new release when it starts and every six hours. It asks before downloading, and again before restarting. It also warns when it is too old for the server it is signed in to, or the server is too old for it. See [Desktop packaging](../desktop.md#updates).

## Editor overhaul (migration 0003)

The migration adds the `EditorRoom`, `EditorUpdate`, `Notification` and `Preference` tables and new comment columns. It does not rewrite stored files: older documents, spreadsheets and presentations open as they are and move to the new format the next time someone saves them.

Live editing keeps shared changes in `EditorRoom` and `EditorUpdate` until someone chooses Save version. Before an upgrade, ask editors to choose Save version on each live file. Then stop the web process, which hosts the live rooms, so no update arrives while the migration runs. Connected editors show "Reconnecting" and keep their unsent changes in the browser or the desktop cache, then send them when the server is back. Changes from an older generation of a room are rejected rather than applied, so restoring a version during the upgrade window cannot silently mix content.

Live rooms run inside the web process, so run one web instance per deployment. A second instance would host its own rooms and its editors would not see each other. Set `DEVDRIVE_EDITOR_FLAGS`, for example `doc:collab=0`, to stop new live sessions for a kind of file. Rooms that are already live keep working until someone turns live editing off.

## Mounted folder sync and Git (migration 0007, release 0.2)

The migration adds the **Allow desktop sync** setting to mounts (on for every existing mount) and, per mounted entry, the Git repository kind and a cached content digest. It changes no host files. Repositories in existing mounts are recognized as their folders are next listed: when someone opens them, or at the next full reconciliation (every 6 hours, or **Rescan**). To browse and clone those repositories, bind each storage root into the `git` service read-only, as described in [Mounted folders](mounted-folders.md#configure-storage-roots).

Desktop apps from 0.2 need a 0.2 server. Update the server first. Older desktop apps keep working with a 0.2 server.

## Sites (migration 0008)

Migration `0008_sites` adds the `Site` and `SiteVersion` tables and an `Instance.sites` column that defaults to on. It only adds things, so it's safe on a live install and needs no manual step. Nothing changes until an operator sets `COMPOSE_PROFILES=sites` and `SITES_URL`; see [Sites](sites.md). The `sites` service reuses the worker image, so `scripts/update` updates it with the rest of the release. Desktop apps of any version keep working: the Sites section appears only when the server reports a sites address.

## Mount registration fix (migration 0010)

Migration `0010_mount_item_owner` removes a database rule that required every item's owner to be an account. Mounted folders own their items, so before this migration every **Register mount** failed with "Operation unavailable" on PostgreSQL. It changes no data and needs no manual step.

## Mount capacity (migration 0011, release 0.3)

Migration `0011_mount_capacity` adds a capacity to each mounted folder. DevDrive no longer trusts the free space a filesystem reports, because some setups report the wrong figures (Docker Desktop on macOS reports its VM's disk). Instead, an administrator sets each mount's capacity, and DevDrive measures usage from its own records. See [Capacity](mounted-folders.md#capacity).

**Manual step:** existing mounts start without a capacity. Until an administrator sets one, nobody can change files in them, administrators included, though browsing, downloads, comments and desktop sync downloads keep working. After updating, open **Administration → Storage → Mounted folders**, choose **Edit** on each mount marked **No capacity set**, enter its capacity and save.

Release 0.3 changes the mount administration API, so desktop apps older than 0.3 warn their users to update, and 0.3 desktop apps warn when the server is older than 0.3.
