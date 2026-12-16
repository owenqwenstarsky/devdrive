# Implementation coverage

The approved concepts guide a shared React interface. Routes use a common Next.js catch-all page and path dispatcher so Electron can render the same screens. API mutations use validated operation names under /api/v1. A single multi-stage Dockerfile provides the four Compose build targets. The root pins shared dependencies. Administrative identity and effective file permissions are separate.

| Area | Current boundary |
| --- | --- |
| Drive | Personal folders, inherited grants, expiring file downloads, trash, versions, tags, stars, upload offsets and bounded previews. Duplicate copies a file or editor revision. Recursive folder copies, ZIP extraction and arbitrary format conversion are pending. |
| Persistence | PostgreSQL and local disks. Writes serialize under a transaction lock. Inventory pagination currently filters a full metadata snapshot in memory. S3, distributed locks and large-instance tuning are pending. Quotas count file and editor revisions, excluding Git objects and drafts. Trashed repositories are retained for manual recovery. |
| Search | Names and tags plus PostgreSQL full-text indexing of bounded text, archive paths and editor text. No OCR or transcoding. |
| Git | HTTPS and optional SSH adapters, repository tree, log, branches, release notes for tags, merge/squash, discussions and ref recovery. Reorder with Move up. History is limited to 60 commits in the viewer. Direct push protection is repository-wide. No rebase, automatic merging, LFS, CI, per-line review or browser conflict resolution. |
| Editors | Native format v2 for Docs, Sheets and Slides with stable IDs. Version 1 files open through an in-memory migration and are rewritten only by an explicit save. `DEVDRIVE_EDITOR_FLAGS` switches writers and live editing per kind. Shared shell with menus, toolbar, command search, focus-scoped shortcuts, one right panel, per-session drafts, recovery and undo history. Docs has tabs, page setup and pagination, styles, tables, media, footnotes, outline, find and replace, suggestions and print preview. Sheets has a virtualized grid up to 200,000 × 18,278, an incremental calculation engine, sorting, filter views, validation, conditional formatting, protected ranges, charts and pivot tables. Slides has a 1920 × 1080 stage with direct manipulation, themes, layouts, transitions, presenter view and saved auto-advance timings. Comment threads with anchors, mentions and notifications. Opt-in live editing per file through the web process. Office import and export with conversion reports, clipboard fragments, cross-file chart links and templates. Formulas have no `:` range operator outside function arguments and no INDIRECT, OFFSET or LET. Docs footnotes render at the end of the document, not per page. Office conversion runs on the main thread. Live rooms run in one web process, so only one web instance is supported. Commenters can suggest only on files that are not live. Chunked storage for files above the 4,000,000-byte body cap is not built. See [editor coverage](editor-coverage.md) for reference gaps and Office fidelity. |
| Desktop | macOS target. Browser OAuth and encrypted refresh credentials. Sync regular files in selected server folders. Uses periodic inventory comparisons and a macOS watcher. No propagated deletions, new local directory creation on the server, transparent remote moves, virtual filesystem placeholders or full offline app restart. Existing local draft recovery requires reconnecting to load the editor. |
| Administration | Instance name, banner, invitations, aggregate revision usage, quota, retention, failed jobs and audit activity. Operator configuration controls the URL, storage mounts, SSH and backups. No browser-based restore or live storage reconfiguration. |
| Release gate | No integration, browser, real Git, PostgreSQL, Docker, filesystem sync, backup/restore or packaged application validation has been performed. Complete isolated integration testing and a security review before trusting private data. |

## Editor release scorecard

These are the gates from the [editor overhaul plan](editor-overhaul.md#release-scorecard). Code-level Vitest suites run entirely in memory with synthetic fixtures. They check correctness invariants only, so they do not measure any gate below. No browser, desktop, assistive technology, printing, database migration, live service or user testing has been performed.

| Gate | Result |
| --- | --- |
| Correctness | **Unknown.** In-memory suites cover migration, validation, ops and their inverses, session saves and recovery, formulas, layout, anchors, Office round trips and server permission checks for each role. No end-to-end save, reopen and export run has been performed. |
| Discoverability | **Unknown.** No user sessions run. |
| Efficiency | **Unknown.** No paired task comparisons run. |
| Accessibility | **Unknown.** Keyboard paths and ARIA roles have unit coverage. No screen reader, contrast, zoom or composition checks have been performed. |
| Responsiveness | **Unknown.** No hardware baseline has been established. Applying 5,000 cell edits to a 50,000-cell sheet finishes under 2 s in a unit test, but that is not an input-to-paint measurement. |
| Reliability | **Unknown.** Interrupted saves, retries, duplicate delivery and divergent drafts are simulated with in-memory transports. PostgreSQL migration `0003_editor_overhaul` has not been applied to a real database, and the interrupted-write and backup-recovery checks the plan requires before live migration of existing files have not been run. |

Do not claim parity with the reference products until these gates are measured.
