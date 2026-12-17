# Notes for coding agents

## Releases and versions

Every push to `master` that passes CI is released as `<major>.<minor>.<run number>`. Major and minor come from `version` in the root `package.json`. One release covers both the server images and the macOS app. Desktop apps update themselves from GitHub Releases, and servers update with `scripts/update`, so apps and servers in use are often on different releases.

## Keep the server/desktop compatibility contract current (do this automatically)

`packages/contracts/src/version.ts` declares two minimums:

- `MIN_DESKTOP` is the oldest desktop app this server works with. `GET /api/v1/version` reports it, and older apps warn their users to update.
- `MIN_SERVER` is the oldest server this desktop app works with. Apps warn when the signed-in server is older.

Whenever you make a change that affects this contract, update it as part of that same change. Don't wait for the developer to ask, and mention it in your summary:

1. **Server change that breaks older desktop apps.** Examples: you remove or rename an `/api/v1/` or `/api/collab/` route, a request field, a response field the app reads, or an error code. You change the desktop OAuth flow (`/api/auth/oauth2/*`, client `desktop`, scopes). You change the live-editing protocol or the native file formats in a way older editors can't read. In that case, raise `minor` in the root `package.json` (for example 0.3 → 0.4) and set `MIN_DESKTOP` to the new `<major>.<minor>.0`.
2. **Desktop or editor change that needs newer server behaviour.** Examples: a new route, field, op or protocol message that older servers don't have. In that case, raise `minor` in the root `package.json` and set `MIN_SERVER` to the new `<major>.<minor>.0`. If the server half ships in the same change, older servers still lack it, so the rule still applies.
3. **Additive, backwards-compatible changes** need no bump. Examples: new optional fields, or new routes that older apps simply don't call. Prefer designs like this when they're practical.

Only one minor bump is needed per release line. If `package.json` was already raised on this branch, reuse that version. Never lower either minimum. Never edit the patch number, because CI sets it.

## Updating

- `scripts/update` (wrapping `scripts/update.mjs`) updates a Docker Compose install. It uses plain Node with no dependencies. Keep it that way, and keep its version parsing in step with `packages/contracts/src/version.ts`; `scripts/update.test.mjs` checks this.
- Database migrations run automatically from the `migrate` service on every update. Make them safe to apply to a live install's data, and describe any manual step in `docs/self-hosting/upgrades.md`.
- The desktop updater lives in `apps/desktop/src/updater.ts`. It reads the `latest-mac.json` file the release workflow publishes. Don't change asset names or that file's fields without changing both sides.
