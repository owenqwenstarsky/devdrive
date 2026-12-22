# Notes for coding agents

## Releases and versions

Every push to `master` that passes CI is released. One release covers the server images and the macOS and Windows apps, and they share its version. Desktop apps update themselves from GitHub Releases, and servers update with `scripts/update`, so apps and servers in use are often on different releases.

Versions are `<major>.<minor>.<patch>`, and CI assigns them. `scripts/release.mjs` takes the latest `vX.Y.Z` tag and bumps it by the change files in `.changes/` that haven't shipped yet. With no new change files it's a patch (0.4.18 → 0.4.19). A minor gives 0.5.0 and a major gives 1.0.0. Never write a version number by hand: the root `package.json` has none, and the `MIN_*` literals are floors that CI overrides. `node scripts/release.mjs plan` previews the next release after `git fetch --tags`. `.changes/README.md` has the file format.

## Keep the server/desktop compatibility contract current (do this automatically)

`packages/contracts/src/version.ts` declares two minimums:

- `MIN_DESKTOP` is the oldest desktop app this server works with. `GET /api/v1/version` reports it, and older apps warn their users to update.
- `MIN_SERVER` is the oldest server this desktop app works with. Apps warn when the signed-in server is older.

You decide the bump from what your change touches. Whenever a change affects this contract, add a change file in that same change. Don't wait for the developer to ask, and mention it in your summary:

1. **Server change that breaks older desktop apps.** Examples: you remove or rename an `/api/v1/` or `/api/collab/` route, a request field, a response field the app reads, or an error code. You change the desktop OAuth flow (`/api/auth/oauth2/*`, client `desktop`, scopes). You change the live-editing protocol or the native file formats in a way older editors can't read. Add `.changes/<slug>.md` with `bump: minor` and `raises: min-desktop`.
2. **Desktop or editor change that needs newer server behaviour.** Examples: a new route, field, op or protocol message that older servers don't have. Add a change file with `bump: minor` and `raises: min-server`. If the server half ships in the same change, older servers still lack it, so the rule still applies. A change that does both uses `raises: [min-desktop, min-server]`.
3. **Additive, backwards-compatible changes** need no file and ship as a patch. Examples: new optional fields, or new routes that older apps simply don't call. Prefer designs like this when they're practical.

Minor is only for these contract changes. Use `bump: major` only when Owen explicitly asks for a major release. Give each change file a name of its own, after the change, so branches never collide. One file per change is enough, and several files before a release still make one bump. Never edit, rename or delete a change file once it has shipped, because the release refuses to lower a minimum. Never edit the `MIN_*` values by hand.

## Updating

- `scripts/update` (wrapping `scripts/update.mjs`) updates a Docker Compose install. It uses plain Node with no dependencies. Keep it that way, and keep its version parsing in step with `packages/contracts/src/version.ts`; `scripts/update.test.mjs` checks this.
- Database migrations run automatically from the `migrate` service on every update. Make them safe to apply to a live install's data, and describe any manual step in `docs/self-hosting/upgrades.md`.
- The desktop updater lives in `apps/desktop/src/updater.ts`. It reads the `latest-mac.json` file the release workflow publishes. `updaterWindows.ts` has the Windows half and reads `latest-win.json`. Don't change asset names or those files' fields without changing both sides.
- Existing Windows installs depend on the installer settings in `apps/desktop/electron-builder.yml` and on `extraMetadata.name=devdrive` in `package:win`. Changing the app ID, that name, or the one-click, per-user setup strands them.
