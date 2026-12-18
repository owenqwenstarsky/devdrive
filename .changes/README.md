# Change files

Every green push to `master` becomes a release. By default it is a patch: 0.4.18 → 0.4.19. A change that needs more than a patch adds one file here, and the Release workflow (`scripts/release.mjs`) turns the files into the version number and the compatibility minimums. Nobody writes version numbers by hand, so branches never conflict over them and the merge order doesn't matter.

## When to add one

- **Server change that breaks older desktop apps** (see AGENTS.md for examples): `bump: minor` with `raises: min-desktop`.
- **Desktop or editor change that needs newer server behaviour**: `bump: minor` with `raises: min-server`.
- **Both at once**: `raises: [min-desktop, min-server]`.
- **Major release** (0.x → 1.0.0): `bump: major`, only when Owen asks for one. It can raise minimums too.
- **Anything else**, including additive, backwards-compatible changes: no file.

## Format

Name the file after the change, for example `.changes/desktop-oauth-pkce.md`, so no other branch picks the same name.

```md
---
bump: minor
raises: min-desktop
---
Desktop sign-in uses PKCE. Apps older than this release can't sign in and are asked to update.
```

The text after the front matter is one or two lines for people: what changed and who must update.

## What the release does with it

The next release is the latest `vX.Y.Z` tag bumped by the highest level among the files that no release contains yet: minor gives 0.5.0, major gives 1.0.0. Each minimum a file raises becomes the version of the first release that contains it. The workflow stamps the results into `packages/contracts/src/version.ts` for the build, and `GET /api/v1/version` and the desktop app use them from there. Several files between two releases still make one bump.

`node scripts/release.mjs plan` shows what the current commit would be released as. It needs the tags (`git fetch --tags`). The tests check every file here, so a malformed file fails CI on its pull request.

Never edit, rename or delete a file once it has shipped in a release. The release fails if a file from the latest release is missing or changed, because that could lower a minimum.
