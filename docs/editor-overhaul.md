# DevDrive editor overhaul

Planning proposal • December 16, 2026 • Web and macOS desktop

This expands [stage 5](implementation-plan.md#5-native-editors). [Status](status.md) describes what has shipped. All milestones, file additions, budgets and product choices below are proposed. The baseline comes from source inspection. No interface or performance measurements have been taken.

## What success looks like

A writer can turn rough notes into a reviewed, printable brief. An analyst can paste a budget, build a forecast, find a bad formula and share a chart. A presenter can turn that chart into a polished deck, revise it with someone else and present it without exposing notes. Each person can start cold, discover the next action, make mistakes safely and finish without leaving DevDrive.

Use [Google Docs](https://support.google.com/docs/answer/7068618?hl=en), [Google Sheets](https://support.google.com/docs/answer/6000292?hl=en) and [Google Slides](https://support.google.com/docs/answer/2763168?hl=en) as references for authoring, organization and collaboration. Judge parity by the same tasks with the same inputs. Track feature coverage and ease of use separately. Keep DevDrive's visual identity, private hosting, native formats and Drive permissions.

### Release scorecard

| Area | Proposed gate |
| --- | --- |
| Correctness | Every critical journey below produces the expected content after save, reopen, undo/redo where applicable and export. No silent loss, stale overwrites or unauthorized changes. |
| Discoverability | At least 9 of 10 first-time users per editor finish each core task without hints. Record first wrong turn, command searches, backtracking and abandoned tasks. |
| Efficiency | For each task, median completion time within 15% of the reference or faster, success within 5 percentage points or better. Track keyboard and pointer paths separately. Investigate any routine operation needing more than one extra action. |
| Accessibility | Complete every core task by keyboard, with visible focus and useful announcements. Check VoiceOver, high contrast, reduced motion, 200% zoom, text composition and right-to-left input. Target WCAG 2.2 AA. |
| Responsiveness | Target p95 input to paint under 50 ms for typing and selection, under 100 ms for ordinary commands, smooth 60 Hz drag and scroll with no repeated stalls. First edit within 2 s on a warm local connection. |
| Reliability | Interrupt every save stage. Recover all acknowledged edits, identify the last durable edit, preserve divergent drafts and distinguish local, server and shared state. |

Use synthetic 30-page briefs, 10,000-row sparse workbooks with 50,000 populated cells and 5,000 dependent formulas, and 100-slide decks with 20 objects per slide. Measure serialized sizes first. Include separate near-limit and over-limit cases. Establish hardware, build, network, fonts and viewport baselines before reporting performance. Run paired, counterbalanced tasks with new and experienced users, report raw counts and repeat borderline results with larger samples. Ten participants are a formative check, insufficient to establish a five-point difference. Mark unmeasured gates **unknown**.

## Starting point and sequence

All editor paths below are relative to `packages/editors/src/` unless rooted at `apps/`, `packages/` or `docs/`. Extend existing shared entry points. New module names describe the proposed split.

| Milestone | Current constraint | Deliverable and dependency |
| --- | --- | --- |
| 0 • Protect existing work | `Editors.tsx` owns opening, drafts, history and three editors. UI parses JSON directly. | Characterization fixtures, module extraction, safe session lifecycle. Ship independently on v1. |
| 1 • Shared workspace | Horizontal button rows, global styles, inconsistent read-only controls, browser recovery prompt. | One responsive shell, command system, save and history experience using milestone 0. |
| 2 • Native models | v1 requires sheets and slides on every file. Nodes and tabs lack persistent identities. | Dual readers, typed models, migration and collaboration prototypes. Gate new writes independently by kind. |
| 3 • Daily authoring | Limited formatting, single-cell input and slider positioning. | Deliver D1, W1 and P1 below as separate releases. Start with Docs to prove the shared controls. |
| 4 • Professional workflows | Missing page layout, analysis, design systems and structured review. | D2, W2 and P2, anchored threads, cross-editor paste, print and templates. Each depends on its own daily authoring release. |
| 5 • Shared editing | A private draft and explicit revision are the only persistence paths for edits. | Durable live sessions, suggestions, offline reconciliation and shared history across all three. Prototype before finalizing milestone 2. |
| 6 • Compatibility and parity | Markdown and CSV cover narrow exchanges. | D3, W3 and P3, Office compatibility matrix, measured usability passes and rollout. Start format fixtures during milestone 2. |

Ship behind per-kind read, write and collaboration switches. Never switch a file back to an incompatible writer. The first useful release ends after milestone 1. The first parity candidate needs all seven milestones.

## 0. Preserve work before changing interaction

- Extract `docs/Editor.tsx`, `sheets/Workbook.tsx` and `slides/Editor.tsx`. Keep `Editors.tsx` as the file-kind dispatcher. Put shared editor props in `session/types.ts` so leaf components no longer import the whole feature app. Keep the keyed route in `packages/features/src/App.tsx`.
- Build `session/{useEditorSession,autosave,recovery,history}.ts`. Today the 700 ms draft timer can still fire after Save version, an earlier response can report success over newer edits, and local recovery wins over a different server draft. Use a monotonic edit sequence, one queue per file/session, explicit flush, cancel and retry. Cancel pending timers before checkpointing. Acknowledge only the matching sequence, rebase subsequent edits and ignore stale responses after navigation.
- Journal changes locally in IndexedDB scoped to instance, account, item and session. Import existing localStorage drafts only after validation and successful read-back. Preserve malformed data for recovery. Handle quota, denied storage, logout and multiple tabs explicitly. Guard navigation when neither store has acknowledged edits. Do not depend on a final network request at unload.
- In `packages/database/prisma/schema.prisma` and a new additive migration under `packages/database/prisma/migrations/`, extend Draft identity beyond item/user to session, add sequence and base metadata, preserve existing rows as legacy drafts. In `packages/domain/src/items.ts` reject stale draft writes, return typed conflict details, deduplicate retried saves and clear only the acknowledged draft. Update `packages/contracts/src/client.ts` and the API error mapping together. Distinguish stale head, storage full, quota and revoked access.
- Replace confirm with a recovery comparison showing timestamp, device/session, base version and a content preview for each candidate. Offer resume, save separate copy, keep current and explicit discard. Opening history previews an immutable snapshot. Restore creates a new head after a fresh-head check and retains current work. Add version labels, author and per-kind diffs. Retain manual Save version as a checkpoint.
- Replace the 30-snapshot stack and remount on undo with bounded reversible transactions carrying before/after selections, active tab or slide, and viewport. Group typing, drag, fill and paste into meaningful undo steps. Use ProseMirror history for text, route shortcuts by focus, clear redo only on a new edit. Never put navigation or remote changes on local undo.

**Gate** — Simulate typing during save, save before debounce, late draft, lost response, two tabs, stale head, quota failure, permission downgrade, corrupt cache and restore while dirty. Undo a paste on tab 3 and a drag on slide 8 without losing position.

## 1. Make the workspace predictable

### Layout contract

| Region | Default desktop behavior | Narrow or zoomed behavior |
| --- | --- | --- |
| File header | Back to containing folder, kind icon, inline title, star/move, save status. History, comments, collaborators and Share at right. Present is prominent in Slides. | Keep back, truncated editable title, status and primary action visible. Move secondary items into a labeled menu. |
| Menu and toolbar | File, Edit, View, Insert, Format, editor-specific menus, Tools and Help. Compact grouped controls, separators, current values, zoom and command search. | Collapse low-use groups into More in priority order. Preserve selection and visible undo. No horizontally hidden primary commands. |
| Work surface | Collapse Drive navigation while editing. Center paper, maximize grid or fit slide. Panels resize without moving the caret offscreen. | One dismissible overlay at a time. Use a touch formatting bar and account for the software keyboard. Only the grid or canvas pans horizontally. |
| Context and status | Selection-specific actions nearby. One right panel for threads, history or properties. Bottom edge reserved for word count, sheet aggregates or slide count and zoom. | Show relevant selection summary on demand. Return focus and scroll position on close. |

Start with 44 px file row, 28 px menu row, 40 px toolbar, 32 px desktop controls and 44 px touch targets. Use neutral work surfaces, distinct paper edges, subdued gridlines, one accent for active selection, separate focus rings and labeled collaborator colors. At 1280 px allow both side panels when space permits, below 1024 collapse secondary panels, below 720 use compact controls. Base decisions on available container width. Keep the editing surface stable as status text changes.

- Update `packages/ui/src/Shell.tsx`, `packages/features/src/App.tsx` and `packages/features/src/drive/Drive.tsx` for focused editing, folder return, rename, template entry and consistent sharing. Preserve a blank-file shortcut. Scope rules in `shell/editor.css` under an editor root. Remove editor-only overrides from `packages/ui/src/tokens.css` after extraction, preserving shared viewer and repository selectors. Import styles in `apps/web/app/layout.tsx` and `apps/desktop/src/renderer.tsx`. Match fonts with `apps/desktop/src/fonts.css`.
- Add `shell/{EditorShell,MenuBar,Toolbar,CommandSearch,Panel,Status,History}.tsx` and `commands/{registry,shortcuts,focus}.ts`. Each command declares label, search aliases, shortcut, scope, enabled reason, checked/mixed state and handler. Use the same registry for menus, tooltips, context menus and keyboard. Search “line spacing”, “freeze” or “align” to run the command directly. Restore selections after menus, avoid stealing shortcuts from inputs, respect IME composition and expose shortcut help.
- Make Save status actionable. Show “Saving draft”, “Draft saved · only you”, “Offline · stored on this device”, “Version saved”, “Changes shared” or “Couldn’t save” only when true. Before live editing, make publishing explicit and show which version others see. Use inline retry for recoverable errors. Reserve blocking dialogs for decisions that could lose work.
- Centralize capabilities in `session/permissions.ts` backed by `packages/domain/src/{access,items}.ts`. Today comment requires edit and several mutation controls remain visible to viewers. Disable or omit invalid actions at every entry point. Keep find, select, permitted copying and presentation available. Provide a clear view-only indicator. Add comment-only grants later without reinterpreting existing numeric levels.
- Build `clipboard.ts` and `shell/{FindReplace,InsertAsset,ImportPreview}.tsx`. Prefer native typed fragments within DevDrive, then sanitized HTML, TSV or plain text. Keep paste without formatting, explain transformations, preview destructive replacement and support cancellation. Resolve Drive assets by ID and permission independently of the currently loaded inventory. Show a replaceable placeholder for missing assets.

**Gate** — Open from Drive, rename, find a command without knowing its shortcut, use it, undo, save, inspect history and return to the same folder. Repeat with keyboard alone. Viewers must never appear to edit successfully. Check loading, empty, failed, offline and permission-changed states for every panel.

## 2. Evolve the native formats safely

1. Split `schema.ts` into a version dispatcher and `model/{v1,v2,migrate,validate,extractText}.ts`. Infer types from schemas. Use a discriminated payload per kind, stable IDs for blocks, tabs, axes, slides, objects and assets, explicit units and shared style references. Bound nested structures, strings, ranges and object counts. Validate rich-text nodes, marks, links and asset references on both sides.
2. Preserve v1 snapshots byte-for-byte. Derive deterministic legacy IDs from file, original revision and structural position. Reuse IDs through edits and generate new IDs for duplicates. Migrate in memory on open, persist on an explicit successful write. Unknown future versions open safely with download and upgrade guidance. Never strip unknown content on save.
3. Change the v1-only check in `packages/domain/src/items.ts`. Add expected format and minimum writer capability to detail and mutation contracts. Reject incompatible old writes server-side even with a fresh head. Verify copy, restore, draft recovery and revision indexing. Replace the single-letter cell regex in `apps/worker/src/indexing.ts` with bounded, format-aware text extraction.
4. Keep the domain’s 4,000,000-byte body cap and the 5,000,000-byte JSON request cap in `apps/web/app/api/v1/[...path]/route.ts` during initial rollout. Check both UTF-8 sizes including escaping before import and save. Keep binary assets outside JSON. Before larger files ship, add immutable chunk manifests for grid blocks, slide groups and document sections in `packages/storage/src/`, atomic revision pointers, quota accounting, retention, orphan cleanup and backup coverage. Test interrupted writes before enabling. Avoid raising limits globally.
5. Prototype two-client changes in memory for paragraph splits, concurrent row insertion and grouped shape transforms. Freeze identity and undo semantics only after convergence tests. Review licenses, offline behavior, bundle size and maintenance before adding dependencies to `packages/editors/package.json` or the workspace manifest and updating `pnpm-lock.yaml`.

**Gate** — Golden fixtures for blank, existing, malformed, oversized and future files. Include v1 cells beyond row 100 that the schema accepts but the grid hides. Assert deterministic migration, content preservation, indexability, old-client rejection and rollback to a compatible reader.

## Documents

Keep Tiptap and ProseMirror. Today StarterKit, TableKit and Markdown supply a starting point, with a short toolbar, flat heading list and comments attached to a copied quote. Prioritize a steady caret and readable typography.

### D1 • Write and revise

- `docs/{extensions,commands,styles}.ts` and `docs/{Editor,FormatBar,LinkPopover}.tsx` — expose title, subtitle, normal and headings 1–6, font family and size, emphasis, strike, sub/superscript, highlight, text color, clear and paint format. Add alignment, line and paragraph spacing, indents, nested numbered/bulleted/check lists, quote and code. Show actual selection values and mixed states. Preserve inline marks on split and predictable Enter, Tab and Backspace at list boundaries.
- `docs/{Outline,Search,Statistics}.tsx` — derive a nested outline from transactions, highlight the visible section, collapse branches and jump without losing the return location. Add find/replace with match counts, case and whole-word options, word/character counts for document and selection, bookmarks and internal links.
- `docs/{Paste,Markdown}.ts` — paste rich lists, links and tables, normalize foreign styles, support plain text and Markdown shortcuts. Separate insert from replace on import. Preview Markdown losses. Keep native spellcheck and composition intact.

### D2 • Lay out and review

- `docs/{PageView,Ruler,PageSetup,PrintPreview}.tsx` and `docs/layout.ts` — offer pageless and paged modes, paper size, orientation, margins, ruler stops, breaks, section headers/footers, page numbers and columns. Keep one logical text stream. Derive page boundaries from measured line boxes, invalidate from the changed block, handle oversized rows and images, keep headings with following text and avoid isolated lines. Use the same measurements and fonts for print. Prototype caret movement across breaks before committing to pagination.
- `docs/{Tables,Media,References}.tsx` — row and column handles, resize, insert/delete, merge/split, header rows, border and fill. Add image paste/upload/Drive insertion, aspect-preserving resizing, wrap, captions and alt text. Generate linked contents from heading IDs. Add footnotes and cross-references.
- `docs/{Anchors,Suggestions}.ts` and `docs/Review.tsx` — highlight anchored discussions beside text. Track proposed insertion, deletion and style edits with author and time. Accept/reject individually or in bulk with preview. Track ranges through remote edits and retain displaced discussions.

### D3 • Long documents

Add reusable paragraph styles with update-all, section navigation, document tabs, templates, citations, compare versions, read-aloud friendly structure and DOCX exchange. Stress large tables across pages, multilingual text and incremental layout. Preserve navigation links during section moves.

**Journey** — Paste meeting notes, turn three lines into headings, rearrange a section, insert a table and wrapped image, link the contents, comment on the second of two identical phrases, edit above it, accept a suggestion and print. The thread stays on the intended phrase, page numbers agree with preview and undo restores the previous selection.

## Spreadsheets

Replace 2,600 controlled inputs with a virtualized grid, a selection overlay and one active editor. The current calculator supports arithmetic and five aggregates. The current line chart follows the selected column. A trustworthy grid and calculation engine must precede advanced analysis.

### W1 • Navigate and manipulate data

- `sheets/{Grid,SelectionOverlay,CellEditor,FormulaBar,Tabs}.tsx` and `sheets/{selection,viewport,addresses}.ts` — sparse typed cells, multi-letter columns, adjustable dimensions, sticky headers, frozen panes, overscan, zoom and scroll anchoring. Use accessible grid semantics with logical row/column counts, a mounted active cell and an accessible reading mode. Preserve selection and scroll per tab. Rename, duplicate, move, color, hide and delete tabs with last-tab protection.
- Distinguish navigation, range selection, editing and formula reference picking. Click selects, double-click or F2 edits, typing replaces, Escape cancels, Enter commits down and Tab commits right. Shift extends, modifier-arrows jump to edges. Support drag autoscroll, row/column selection, disjoint ranges, name-box jumps and selection totals. Formula bar and in-cell editor share one draft and caret.
- `sheets/{operations,fill,clipboard,format,csv}.ts` — insert, delete, resize, autofit, hide and move axes. Add fill handle with series preview, relative copy, cut/move, transpose, paste values/formulas/styles, merge warning, borders, wrap, alignment, colors and number/date/currency/percent formats. Keep raw values separate from display. Preview delimiter, encoding, inferred types, leading zeros and destination. Preserve blank rows, default untrusted CSV formulas to literal text and retain safe CSV export.
- `sheets/calc/{lexer,parser,references,graph,evaluate,functions,worker}.ts` — keep `formulas.ts` as a compatibility facade. Parse an expression tree, resolve relative, absolute, mixed, named and quoted cross-tab references, rewrite on structural edits, invalidate dependents only and discard stale worker results. Define blank, text, boolean, date, precision, locale and error behavior. Bound range expansion, recursion and evaluation time. No script execution or external requests.
- First function set includes existing aggregates plus ROUND, IF, IFERROR, AND, OR, SUMIF(S), COUNTIF(S), lookup, text and date functions. Add autocomplete, argument hints, colored references, click-to-insert ranges, cycle paths and actionable error explanations. Compare extending the existing engine with a compatible embedded library against the same fixtures before choosing.

### W2 • Analyze and communicate

- `sheets/{SortFilter,Validation,ConditionalFormat,NamedRanges}.tsx` — header-aware stable multi-key sorting with expand-selection warning, personal filter views, dropdowns, validation messages, checkboxes, duplicate removal, ordered conditional rules, protected ranges enforced on the server and named ranges.
- `sheets/{Chart,ChartEditor,Pivot,PrintSetup}.tsx` — persist source ranges, series, labels, colors, chart type and bounds. Add line, bar, column, pie and scatter charts with accessible data tables. Add pivot rows, columns, values, aggregation, filters and drilldown. Print selected ranges with repeated headers, scale and page breaks.

### W3 • Complex workbooks

Extend the function corpus to dynamic arrays, FILTER, SORT, UNIQUE, INDEX/MATCH, advanced lookup, financial and statistical families. Add spill errors, formula auditing, array-aware recalculation, slicers, grouped axes, custom formats and XLSX exchange. Publish a tested per-function compatibility table. Benchmark long dependency chains, wide pastes and sparse far-away cells.

**Journey** — Import a budget with blank lines and zero-prefixed IDs, freeze headers, fill a mixed-reference tax formula across tabs, filter by category, sort whole records, build a pivot and chart, then change one source value. Verify totals, chart refresh, fixed references, stable filtering and one-step undo. Moving the selection must never change the chart source.

## Slides

Replace slider-driven positioning with a stage users can manipulate directly. Today objects use percentages, rectangles have fixed height, text is edited in a side panel and the filmstrip only offers Move up.

### P1 • Compose on the stage

- `slides/{scene,geometry,transforms,selection}.ts` — stable object IDs, logical slide coordinates, bounds, rotation, z-order, text runs, crop, grouping and aspect ratio. Convert legacy percentages and container-relative font sizes against a reference slide width. Preserve legacy automatic text height and image proportions. Share one scene renderer across thumbnails, stage, presentation and export.
- `slides/{Canvas,Handles,Guides,InlineText,Inspector}.tsx` — click to select, double-click to edit, Shift-select, marquee, drag, corner/edge resize, rotate, keyboard nudge, duplicate, group, lock, order, align and distribute. Snap to edges, centers and equal gaps with a temporary bypass. Map pointers through zoom and pan, capture until release, cancel on Escape and commit one undo step. Provide numeric fields and keyboard equivalents. Show text overflow before export.
- `slides/{Filmstrip,Notes,Zoom}.tsx` — insert after selection, multi-select, copy, duplicate, drag reorder with insertion marker, keyboard reorder both directions, skip, delete and undo. Keep active slide by ID. Virtualize thumbnails, resize notes, zoom to fit and restore focus after presentation. Blank decks start with an editable title layout.

### P2 • Design and deliver

- `slides/{Theme,Layouts,Master,Insert,ImageCrop}.tsx` — title, section, comparison, image, chart and blank layouts. Define theme fonts, colors, spacing and inherited placeholders. Apply a new theme without overwriting explicit overrides. Reset layout without losing content. Add shapes, lines, connectors, tables, rich text, image masks, opacity, borders, shadows and accessible reading order.
- `slides/{Presenter,PresenterView,Transitions}.tsx` — present from start or selection, fullscreen with fallback, arrow/space navigation, slide jump, laser pointer, blank screen, timer, next-slide preview and private notes. Keep presenter controls isolated from the audience surface. Handle blocked windows and disconnection. Preview transitions only on request or slide advance, honor reduced motion and return to the same selection.

### P3 • Reuse and motion

Add ordered entrance, emphasis and exit effects, click/after/with sequencing, timings, rehearsal, reusable master libraries, media playback with accessible controls, handouts, per-slide image export and PPTX exchange. Make the timeline deterministic and printable in its final state.

**Journey** — Build six slides from a theme, paste a chart, crop a photo, align three objects, duplicate and reorder a slide, edit notes, present from slide 3 and exit. Verify stage, thumbnail, audience and PDF geometry match, notes remain private, and editing resumes on the intended slide.

## Review, simultaneous editing and offline work

**Threads first.** Add `review/{Threads,Composer,Activity}.tsx` and `review/anchors.ts`. Extend Comment through additive Prisma migrations with thread, author ID, timestamps, resolution, mentions and versioned targets. Preserve legacy quote-only anchors as unplaced until attached manually. Store document relative positions with quote context, sheet and axis IDs for ranges, slide and object IDs plus optional text ranges. Keep deleted targets visible in an unplaced list. Support reply, resolve, reopen, assign, filter, deep link and notification preferences. Never expose private draft text in shared comments. Require a checkpoint or shared session before posting against unpublished changes.

**Permissions.** Extend grants in the Prisma schema, `packages/domain/src/access.ts`, contracts and the sharing UI in `packages/features/src/App.tsx`. Add a separate comment capability, inherited consistently through folders. Distinguish proposing changes from accepting them. Check access on reads, writes, replies, mentions, presence, linked assets and exports. Revoke live access promptly. Keep protected sheet ranges server-authoritative even for bulk edits and imports.

**Live editing.** Follow the original plan's Yjs direction with `apps/collab/src/{server,rooms,persistence}.ts` and `collab/{provider,awareness,bindings,undo}.ts`. Add workspace package/configuration, authenticated room routing, self-hosting and backup instructions, and deployment definitions in `compose.yaml` only when ready. Prototype bounded room costs before adopting.

1. Seed a room once from a known revision. Bind rich text to shared fragments, sheets to stable axes and sparse cells, and slides to ordered IDs with object properties. Keep cursors, selections, names and follow mode ephemeral. Recompute formulas locally from shared inputs.
2. Validate authorized operations against the resulting model before persistence. Use server-validated structured commands for protected cells and schema-sensitive operations. Persist updates with sequence and idempotency keys before acknowledging. Batch writes around the current database transaction lock. Compact into checked snapshots with recoverable update tails.
3. Switch to one authoritative shared state per live file. Disable whole-body draft publication against live heads. Make Save version a named checkpoint at a durable sequence. Coordinate restore as a new room generation. Reject obsolete updates and offer recovery copies. Keep local undo scoped to the originating editor.
4. Reconnect from the last acknowledged sequence. Merge independent changes, surface competing same-cell values and delete-versus-edit conflicts with both alternatives preserved. Recheck permissions before replay. Mark offline edits pending until acknowledged. For offline restart add an account-scoped native editor cache through `apps/desktop/src/{main.ts,preload.ts,renderer.tsx}`. Keep native documents separate from ordinary file sync.
5. Test duplicate, delayed, reordered and dropped updates, restart after acknowledgement, compaction, simultaneous restore, revoked permissions and reconnect from older clients. Assert convergence of both visible content and serialized state, including comments and formula results.

## Cross-editor workflows and external formats

- Add `interop/{fragments,links,assets}.ts`. Paste a Sheets range into Docs as a table or Slides as an editable table. Offer chart snapshot or explicit live link with source, last refresh and unlink. Default to snapshot. Explain who can see embedded values. Require source access for refresh, show stale status and preserve the last authorized snapshot. Keep external links inert until activated.
- Add `templates/{catalog,instantiate}.ts` for local brief, project plan, budget, tracker, pitch and report starters. Include realistic editable content, consistent styles and useful blank states. Regenerate IDs and remove original sharing, threads and history on creation.
- Add `interop/{docx,xlsx,pptx,report}.ts` and isolated conversion workers. Preserve uploaded originals separately. Inventory each feature as editable, approximated, preserved-only or unsupported. Preview losses before conversion and export. Offer cancel, native copy or original download. Disable macros, remote fetches and active embedded content. Limit archive expansion, processing time and memory.
- Build synthetic reference files spanning styles, page breaks, merged cells, formula errors, charts, masters, cropping, notes and missing fonts. Compare normalized content and relationships after round trips. Separately compare rendered pages, printed grids and slides when authorized. Never advertise unrestricted Office fidelity based on successful parsing.
- Track additional benchmark gaps in `docs/editor-coverage.md` during implementation. Include smart inserts, voice input, advanced data connectors, automation, add-ons and mobile-specific workflows. Record user demand, privacy implications, task evidence and disposition. Cloud services, macros and third-party execution require separate architecture decisions. Keep core workflows functional on a private host.

## Verification and rollout

### Code-level work for each change

Extend `schema.test.ts`, `formulas.test.ts`, `packages/features/src/App.test.tsx` and `packages/features/src/drive/Drive.test.tsx`. Place focused Vitest suites alongside each new module. Use synthetic data, memory storage and transport adapters, fake clocks and deterministic IDs. Add domain tests under `packages/domain/src/` and extraction tests under `apps/worker/src/`. Avoid real files, accounts, databases and services.

| Suite | Key invariants |
| --- | --- |
| Session and commands | Acknowledgements never advance beyond durable edits. Every command has a valid focus target, capability and discoverable route. Undo/redo reproduces selection and data. |
| Docs | Split, join, paste, delete and undo map positions correctly. Duplicate quote text never steals an anchor. Layout fixtures preserve text order and terminate on oversized blocks. |
| Sheets | Compare incremental and full recalculation after randomized edits. Test Z/AA, relative/absolute fills, mixed types, cycles, division by zero, invalid references, sorting, hidden rows and external paste. |
| Slides | Transform and inverse agree across zoom levels. Grouping preserves geometry. Reordering preserves identity. Audience render data excludes notes and edit controls. |
| Interop and collaboration | No unsupported field disappears silently. Replay and duplicate delivery are idempotent. Every role is tested for every mutation, including permission changes mid-session. |

### Separately authorized evaluation

Browser, desktop, real assistive technology, printing, service, database migration, deployment and user-comparison work require separate authorization. Code-level tests cannot prove visual polish. When authorized, compare identical synthetic tasks in both products, capturing outcomes without document contents or keystrokes. Review web and desktop at 1440×900, 1280×720, 768×1024 and 390×844, with long titles, empty and crowded panels, zoom, slow saves and offline transitions. Include trackpad, mouse, touch and keyboard. Inspect alignment, clipping, scroll jumps, focus, selection contrast, typography and feedback after each action.

Maintain a scorecard per journey with build, platform, fixture, expected result, actual result, completion rate, median time, p95 latency, blockers and next fix. Prioritize lost work and incorrect results first, blocked tasks second, repeated friction third and cosmetic inconsistencies fourth. Re-run the affected journey after each fix. Publish measured gaps in `docs/status.md` before claiming parity.

### Delivery order and rollback

1. Land synthetic baseline fixtures and extract the three editors without changing v1 behavior. Follow with session fixes, undo and read-only enforcement, then the shell. This is the first implementation batch.
2. Run the three model prototypes. Ship compatible readers and migration fixtures before enabling writers. Add each daily authoring release independently. Keep legacy sources available for recovery.
3. Add layout, calculation, presentation, review and interchange in vertical slices. Each slice includes command discovery, shortcuts, empty/error states, serialization, undo and tests. A toolbar button alone never completes a slice.
4. Introduce live editing on new opt-in files first. Require successful snapshot replay, backup recovery and revocation checks before migrating existing files. Preserve a final checkpoint before each transition.
5. If a gate fails, disable the affected writer or room, preserve queued updates and expose a compatible read-only view with recovery export. Never downgrade stored data in place. Update `docs/self-hosting/{upgrades,backup-restore}.md`, `docs/desktop.md` and `docs/status.md` with supported versions and recovery procedures.

No calendar estimate is assumed. Size the remaining work after measuring pagination, calculation and collaboration prototypes. These three decisions determine the largest implementation and performance risks.
