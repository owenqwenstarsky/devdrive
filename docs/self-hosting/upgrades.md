# Upgrades

Every change merged to `master` that passes CI is published as a release, for example `0.4.19`. Most releases raise the last number. The middle number rises, and the last one restarts at 0 (for example `0.5.0`), when servers and desktop apps from before it no longer work fully together. The app and Administration → Instance then say which side to update. Each release has prebuilt server images on GitHub Container Registry (`ghcr.io/owenqwenstarsky/devdrive-{migrate,web,worker,git}`, for linux/amd64 and linux/arm64) and a macOS app. A server runs the release named by `DEVDRIVE_VERSION` in `.env`.

## Finding out about updates

Administration → Instance shows the running version and, when a newer release exists, its release notes and the command to install it. The server asks GitHub at most every six hours. Set `DEVDRIVE_UPDATE_CHECK=0` to turn this off. From the server, `scripts/update --check` prints the running and newest versions without changing anything.

## Updating the server

From the DevDrive checkout on the server, run:

```sh
scripts/update            # newest release
scripts/update 0.4.19     # a specific release
```

It shows what will happen and asks before doing anything. Then it:

1. Fetches release tags and checks that the release exists. It refuses if tracked files in the checkout were changed; keep local settings in `.env` or `compose.override.yaml` instead.
2. Downloads the new images while the current version keeps running. The images are public, so if Docker can't read its saved registry logins (for example, the macOS keychain is locked in an SSH session), it downloads them again without a login.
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

The desktop app checks for a new release when it starts and every six hours. It asks before downloading, and again before restarting. It also warns when it is too old for the server it is signed in to, or the server is too old for it. See [Desktop packaging](../desktop.md#updates).

## Editor overhaul (migration 0003)

The migration adds the `EditorRoom`, `EditorUpdate`, `Notification` and `Preference` tables and new comment columns. It does not rewrite stored files: older documents, spreadsheets and presentations open as they are and move to the new format the next time someone saves them.

Live editing keeps shared changes in `EditorRoom` and `EditorUpdate` until someone chooses Save version. Before an upgrade, ask editors to choose Save version on each live file. Then stop the web process, which hosts the live rooms, so no update arrives while the migration runs. Connected editors show "Reconnecting" and keep their unsent changes in the browser or the desktop cache, then send them when the server is back. Changes from an older generation of a room are rejected rather than applied, so restoring a version during the upgrade window cannot silently mix content.

Live rooms run inside the web process, so run one web instance per deployment. A second instance would host its own rooms and its editors would not see each other. Set `DEVDRIVE_EDITOR_FLAGS`, for example `doc:collab=0`, to stop new live sessions for a kind of file. Rooms that are already live keep working until someone turns live editing off.

## Mounted folder sync and Git (migration 0007, release 0.2)

The migration adds the **Allow desktop sync** setting to mounts (on for every existing mount) and, per mounted entry, the Git repository kind and a cached content digest. It changes no host files. Repositories in existing mounts are recognized as their folders are next listed: when someone opens them, or at the next full reconciliation (every 6 hours, or **Rescan**). To browse and clone those repositories, bind each storage root into the `git` service read-only, as described in [Mounted folders](mounted-folders.md#configure-storage-roots).

Desktop apps from 0.2 need a 0.2 server. Update the server first. Older desktop apps keep working with a 0.2 server.

## Sites (migration 0008)

Migration `0008_sites` adds the `Site` and `SiteVersion` tables and an `Instance.sites` column that defaults to on. It only adds things, so it's safe on a live install and needs no manual step. Nothing changes until an operator sets `COMPOSE_PROFILES=sites` and `SITES_URL`; see [Sites](sites.md). The `sites` service reuses the worker image, so `scripts/update` updates it with the rest of the release. Desktop apps of any version keep working: the Sites section appears only when the server reports a sites address.

## Files sites (migration 0013)

Migration `0013_site_files` adds the `SiteFile` and `SiteBlob` tables and two columns with defaults on `SiteVersion`. It only adds things, so it's safe on a live install and needs no manual step. Existing sites don't change. Pushed files are stored in PostgreSQL, so watch the free space for the database and its backups if people push large builds. Older desktop apps keep working, but they can't show or push files sites; they open one as an empty page and can't change it.

## Sites as Drive items (migration 0011, release 0.3)

Migration `0011_sites_as_items` makes every site an item in its owner's files. For each existing site it adds an item with the same id at the top of the owner's My Drive, named after the site's title, with slashes and control characters replaced by `-`. It then links each site to its item, so deleting the item deletes the site, and drops the old `Site.title` column, because the item's name is now the title. Addresses, drafts, versions and what is live don't change. It's safe on a live install and needs no manual step. Sites in a mounted folder aren't possible, so the migration never touches mounts.

Release 0.3 needs desktop apps from 0.3, and desktop apps from 0.3 need a 0.3 server, because the Sites page moved into All files and sites are now opened, created and trashed as items. Update the server and the desktop apps together; each warns while the other is too old. Rolling back to 0.2 after this migration means restoring the pre-update backup, as described above.

## API keys (migration 0014)

Migration `0014_api_keys` adds the `ApiKey` and `ApiKeyUse` tables and moves Git access tokens into `ApiKey` as keys that only work for Git. It keeps each token's hash, so existing clones and saved Git logins keep working, and it needs no manual step. SSH keys don't change. See [API keys](../api-keys.md#git-access-tokens-from-before-api-keys).

Update the server before the desktop apps. The new app makes Git credentials on the API keys page, which older servers don't have, and it warns when the server is too old. Older apps keep working with the new server.

Moving the tokens changes stored data, so going back to an older release means restoring the backup made before the update, as described under [Rolling back](#rolling-back). An older release on the migrated database would refuse every HTTPS token.
