# Files sites plan: pushing built websites

**Status:** Implemented. Operator and user documentation is in [Sites](self-hosting/sites.md#files-sites) and [AI agents](agents.md#sites).

A site could only be one Markdown or HTML document. A site can now also hold a repository of files, and people and AI agents can push a build of a Next.js, Vite or similar app to it as a new version.

## Decisions

1. **A third format, `files`.** It's the same kind of Drive item, with the same address, sharing, trash, quota, versions and permissions. Changing a site's format keeps both its draft and its pushed versions.
2. **Versions are snapshots, not Git commits.** Builds are generated output, and what people need from them is "make this one live" and "go back". Git would also have meant giving agents Git credentials, and giving the sites service access to the Git service, which can read every private repository.
3. **No draft.** A push stores a version, and publishing moves the live pointer. Pushing needs `drive.write`; making a version live needs `sites.publish`, as for pages.
4. **Contents live in PostgreSQL**, in `SiteBlob`, stored once per site by SHA-256. The sites service still reads only the database: it needs no volume holding people's private files and no new secret. Backups and `compose.yaml` don't change. The limits (25 MB a file, 100 MB a version) keep that reasonable.
5. **Builds don't pass through the model.** `push_site_build` returns a `tar | curl` command with a signed key for one site. The key lasts 30 minutes, and the person's access and the agent's connection are checked again when it's used. `push_site_files` sends files in the call, for small changes and for agents without a shell.
6. **Static files only.** Running server code that people or agents push would be a different and much riskier product.
7. **The sandbox stays.** All sites share one host, so giving pages a real origin would let sites read each other's storage. Instead, assets are sent with `Access-Control-Allow-Origin: *` (HTML isn't), and a small script in each page stands in for storage and refused history changes (`packages/sites/src/shim.ts`).
8. **Tell people what's wrong with a build.** The usual failure is a missing base path, so each push checks `index.html` for addresses outside the site and answers with the setting to change.
9. **No compatibility bump.** Servers report `State.sites.files`, and apps offer the format only then. Older apps can't show files sites, and the server refuses the changes they might send for one by mistake.

## Where things are

| Part | Files |
| --- | --- |
| Path rules, content types, address resolution, build checks | `packages/sites/src/files.ts` |
| Reading tar, gzip and ZIP; writing tar | `packages/sites/src/archive.ts`, `tar.ts` |
| Pushes, versions, contents, downloads | `packages/domain/src/siteFiles.ts` |
| Upload keys and request handling | `packages/domain/src/siteUpload.ts` |
| Shared site helpers | `packages/domain/src/siteCore.ts` |
| Routes: `POST /api/v1/sites/<id>`, `POST /api/v1/site-upload`, `GET /api/v1/download/<id>?site` | `apps/web/app/api/v1/[...path]/route.ts` |
| Serving | `apps/sites/src/server.ts` |
| Agent tools | `packages/agents/src/tools/sites.ts` |
| Site page | `packages/features/src/sites/SiteFiles.tsx` |
| Tables | migration `0013_site_files` |

## Not included

- Building on the server, and server-side rendering.
- Opening a version before it's live. Its files can be read and downloaded.
- Pushing with Git, or publishing from a DevDrive repository.
- Addresses of their own for sites (custom domains or subdomains), which would allow lasting storage.
