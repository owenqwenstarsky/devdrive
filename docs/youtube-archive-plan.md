# YouTube archive plan: channels, playlists and videos you keep

**Status:** Implemented (2026-12-19), all five phases. Owen answered the open questions and approved the plan on 2026-12-18 (see [Resolved questions](#resolved-questions)). Where the code differs from this plan, [As built](#as-built) says how and why. Operators should read [youtube.md](self-hosting/youtube.md).

People paste a YouTube link (a video, a channel or a playlist) into DevDrive. DevDrive downloads the video into their drive, along with its thumbnail, subtitles, chapters and description. For channels and playlists, it keeps downloading new uploads on its own. A new **Videos** section works like a private, ad-free YouTube built from what you've archived: channel pages, a watch page with chapters, captions and an interactive transcript, resume where you left off, Continue watching, search that covers what was said in each video, and a badge on videos that have since been taken down from YouTube.

Every archived video is a normal Drive file in a folder you choose. Quota, sharing, trash, versions, search, desktop sync and AI agents keep working with no special cases, and sharing the folder shares the videos.

## Current state

What exists today and what this plan relies on:

- **Background work.** `apps/worker/src/jobs.ts` runs one loop: `tick()` leases the next due `Job` row (`type`, `key`, unique together), runs it, and retries failed jobs with exponential backoff, marking them failed after six attempts. A lease lasts 90 seconds (`due = now + 90s`), and nothing renews it, so a job that runs longer gets leased again. The loop handles one job at a time. A two-hour download in it would hold up indexing, mounted-folder work and transfers. Downloads need their own loop and a lease that renews.
- **Uploads.** `packages/storage/src/backend.ts` sends uploads to managed blob storage (`local.ts`) or a mounted folder (`transfers.ts`), with the same steps on both: `begin()` reserves quota or checks free space and creates an `Upload` row. Chunks land in a staging file (`BLOB_ROOT/<upload>.part`, or `<mount>/.devdrive/uploads/<upload>.part`). `transfer(..., 'POST')` hashes the staged file, then creates the item and revision, queues indexing and writes the `upload` change. `writeBytes()` drives these steps from memory for agents. Nothing imports a large file that already sits on the server's disk.
- **Playback.** `respond()` in `local.ts` streams files with single-range support, so `<video>` can seek. The type table knows `mp4`, `webm`, `mp3` and `wav`, but not `m4a` or `vtt`. `packages/features/src/preview/Viewer.tsx` shows a plain `<video controls>`. The desktop app proxies `/api/v1/*` through its `drive:` protocol and forwards `range` and `content-range` (`apps/desktop/src/policy.ts`), so seeking works there too.
- **Inventory.** `list()` in `packages/domain/src/items.ts` returns `State` in pages of 250, built from `visible()`, a full in-memory snapshot of the items a person can open. A channel can have thousands of videos, so the Videos section must not depend on `State.items`. It needs its own paged queries, the way mounted folders use `browse`.
- **Search.** `Preview` holds up to 64 KB of text per item at its head revision, and `list()` runs a PostgreSQL full-text query over it. `indexRevision()` (`apps/worker/src/indexing.ts`) fills it for managed files, and `indexMounted()` does the same for mounted ones.
- **Deletion.** The `unlink` job deletes a blob only when no `Revision` row still references its key (`jobs.ts`). `purge.ts` purges items whose trash retention has run out. `scripts/backup` stops `web worker git`, dumps PostgreSQL and tars all of `/data/files`.
- **Images.** One Dockerfile (`docker/DevDrive.Dockerfile`) has the stages `base`, `worker`, `git` and `web` on `node:24-bookworm-slim`. The `sites` service reuses the worker image. Neither Python nor ffmpeg is installed. Node 24 is present.
- **Feature pattern.** Sites are the most recent feature built the way this plan proposes: an `Instance` switch, an op-based `/api/v1/sites` route that a domain module validates with zod, an optional `State.sites` that older apps ignore (rule 3 in `AGENTS.md`), a features folder, an admin tab and MCP tools.
- **Navigation.** `pages()` in `packages/ui/src/Shell.tsx` builds the left navigation from `views`/`routes` in `packages/features/src/drive/model.ts`. `App.tsx` sends each `view` to its screen. `pageViews` lists views whose second path part is their own record id.

### The downloader, as of December 2026

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) is the only maintained tool that keeps up with YouTube. It breaks every few weeks when YouTube changes, and the project ships fixes about as often. A version pinned in a DevDrive image goes stale between DevDrive releases.
- Since 2025.11.12, YouTube support in yt-dlp needs an external JavaScript runtime and the `yt-dlp-ejs` scripts. The official standalone Linux binaries (`yt-dlp_linux`, `yt-dlp_linux_aarch64`) bundle Python and EJS. Node 22 or later works, but only with `--js-runtimes node`, because yt-dlp only turns on Deno by default ([EJS](https://github.com/yt-dlp/ejs), [PyPI](https://pypi.org/project/yt-dlp/)). The image's Node 24 covers this, so Deno isn't needed.
- YouTube sometimes answers "Sign in to confirm you're not a bot". This happens most on datacenter IP addresses and after bursts of requests. A home server is usually fine at a gentle pace. Cookies from a signed-in account are the dependable workaround. Proof-of-origin token plugins help less and less ([bgutil provider](https://github.com/Brainicism/bgutil-ytdlp-pot-provider)), so this plan leaves them out.
- Channel RSS feeds (`feeds/videos.xml`) only list the latest 15 uploads, and there have been reports in 2026 of intermittent 404s. This plan uses yt-dlp's flat playlist listing for every check, which takes one request per channel tab.
- Merging separate video and audio streams, and embedding metadata, needs ffmpeg.

## Decisions

Owen confirmed 3, 5, 16 and 17 on 2026-12-18. The rest follow from the codebase or the request.

1. **Videos are Drive files.** Each archived video is an `Item` of kind `file` (`.mp4`, or `.m4a` for audio-only), created through the existing upload commit path. New tables hold what YouTube knows about the video and link it to the item. This avoids a new item kind: downloads, previews, transfers, desktop sync and agent file tools all already handle `file`.
2. **Access comes from Drive.** You see an archived video in Videos exactly when you can open its Drive item. Sharing the archive folder shares the archive. Subscriptions (sources) belong to the person who created them.
3. **Destinations.** By default each source saves to `My Drive/YouTube/<channel or playlist title>`, created on first use. The folder is tracked by id, so renaming or moving it is fine. Any folder can be chosen, including a folder in a **writable mounted folder** you can edit. Large archives belong on host disks rather than the 50 GB default quota, so mounted destinations ship in phase 1.
4. **Runs in the worker, in its own loop.** The worker image gains ffmpeg and a pinned, checksum-verified yt-dlp standalone binary. A second loop in the worker process handles only YouTube work, with its own concurrency (default 2 downloads) and renewing leases, so it never blocks the existing job loop. There is no new service, image, release job or backup step to stop. `scripts/backup` already stops the worker.
5. **yt-dlp keeps itself current.** Once a day the worker checks yt-dlp's latest stable release and downloads the binary for its architecture. It verifies `SHA2-256SUMS` against `SHA2-256SUMS.sig` with `gpgv` (which every Debian image already has, because apt depends on it) and yt-dlp's public key pinned in this repository. It smoke-tests the binary with `--version`, then switches to it, and keeps the previous binary for rollback. Updates live in a new `tools` volume. Administrators can turn updates off. Offline servers skip the check.
6. **Formats that play everywhere by default.** The default **Compatible** preset is H.264 + AAC in MP4, up to 1080p, which plays in Safari, Chrome, Firefox and the desktop app. **Best available** allows VP9 or AV1 with Opus up to a chosen resolution (up to 4K), remuxed into MP4. It plays in Chrome, Firefox and the desktop app, but Safari only plays it on some hardware, and the settings say so. **Audio only** saves M4A. ffmpeg embeds metadata, chapters, the thumbnail and subtitles, so each file stands on its own outside DevDrive.
7. **Thumbnails, subtitles and metadata aren't Drive items.** They're stored once per YouTube video in `BLOB_ROOT/.youtube/assets/` and shared by everyone who archived that video. This keeps a channel folder to one file per video. The raw `info.json` is kept gzipped for fidelity. These assets don't count toward any quota. They're small, about 0.2–1 MB a video, and the admin tab shows their total.
8. **Channels list everything, but only download what you ask for.** Indexing a channel records every video's id, title, duration and approximate date, then fetches a small thumbnail in the background through a fixed `i.ytimg.com/vi/<id>/mqdefault.jpg` address, so nothing hotlinks Google from the browser. You choose what to download: everything, everything since a date, the latest N, or only new uploads from now on. Any listed video can be archived with one click.
9. **New uploads.** Each source is checked every 3 hours (configurable): a flat listing of the newest 30 entries per tab. A full re-listing once a week catches anything missed and drives the **No longer on YouTube** check. Live streams and premieres wait until they've ended.
10. **Pacing and backoff.** By default: 2 concurrent downloads, a random 5–20 s pause between downloads, `--sleep-requests 1` and retries with backoff. Owners take turns, so one person's 3,000-video backfill doesn't starve someone else's single video. New uploads and one-off videos go ahead of backfill. When YouTube asks for bot confirmation or answers 429, all YouTube work pauses server-wide for 1 h, then 3 h, 12 h and 24 h. Administrators see why and can add cookies.
11. **Cookies are optional and admin-only.** An administrator can upload a Netscape `cookies.txt` for age-restricted or members-only videos, or to get past bot checks. It's stored `0600` in the tools volume and never sent back by any API. Each run gets its own temporary copy, because yt-dlp rewrites the cookie file. The docs recommend a separate Google account.
12. **SponsorBlock without editing files.** When turned on, segments come from the SponsorBlock API using its privacy-preserving hashed-prefix lookup and are stored with the video. The player can skip or mark them. The file itself is never cut.
13. **Comments are off by default.** A per-source option saves the top 100 comments.
14. **Names.** Files are named `<upload date> <title>.mp4` (for example `2026-11-03 How bridges fail.mp4`), cleaned of characters that aren't allowed and shortened to the 180-character limit. Folders then sort by date in Drive and in media servers. Clashes use Keep both. The YouTube id is stored in the database and embedded in the file's metadata.
15. **Deleting stays in the person's hands.** Trashing an archived file in Drive hides it from Videos. It is never downloaded again unless you choose **Archive again**. Removing a source keeps the downloaded files by default, and moving them to trash is a checkbox. Retention rules (keep the latest N, keep N days, remove N days after watching) move files to Drive trash, so they stay recoverable for the instance's retention period.
16. **Section name.** The navigation item is **Videos**, with a generic play-screen icon (lucide `MonitorPlay`) and no YouTube logo or colours. The text names YouTube where it means YouTube.
17. **Who can use it.** Every signed-in user can archive into folders they can edit, within their quota. Administrators can turn the feature off for the instance (`Instance.youtube`, on by default) and pause or remove any source.
18. **Compatibility contract.** All changes are additive: a new route, an optional `State.videos`, and older apps ignore both. That's rule 3 in `AGENTS.md`, so there's **no change file** and no `MIN_*` change.

## Behavior

### Adding something to the archive

- **Videos → Add** (and `A` on the Videos pages) opens a dialog with one field: "Paste a YouTube link".
- The web process sorts the link into a kind without any network request (`packages/youtube/src/urls.ts`):
  - **video**: `watch?v=`, `youtu.be/`, `shorts/`, `live/`, `embed/`
  - **channel**: `@handle`, `channel/UC…`, `c/…`, `user/…`, and channel tab links
  - **playlist**: `playlist?list=`, or `watch?…&list=`, which asks "Just this video, or the whole playlist?"
  
  It accepts `youtube.com`, `www.`, `m.` and `music.` hosts and `youtu.be`. It rebuilds a canonical URL from the parsed id. Anything else is refused with "Paste a link to a YouTube video, channel or playlist."
- **Video**: shows quality and destination (defaulting to the library folder `<root>/<channel>`) and an **Archive** button. The card fills in with the thumbnail, title, channel and duration once the worker resolves it, usually within seconds.
- **Channel**: the source is created in a *resolving* state. The dialog polls it and fills in the avatar, name, handle and an approximate video count. The options are:
  - **Include:** Videos (on), Shorts (off), Past live streams (on).
  - **Existing videos:** All · Since a date · Latest N · None, only new uploads.
  - **Keep downloading new uploads:** on.
  - **Quality, Subtitles, Destination**, plus an **Advanced** section for title include and exclude filters, minimum and maximum length, retention, SponsorBlock, comments and the check interval.
  
  After resolving, the dialog estimates the size from listed durations and the preset's typical bitrate ("about 1,284 videos · about 180 GB at 1080p"). It warns if that exceeds the remaining quota or free space on the mounted folder.
- **Playlist**: the same as a channel, without Include. It keeps the playlist's order, and **Keep in sync** is on.
- Adding a channel you already have opens its settings instead of creating a duplicate. Sources are unique per owner, kind and YouTube id.

### Videos section (DevDrive UI)

Routes live under `/videos` and use the `pageViews` mechanism: `/videos`, `/videos/channel/<channelId>`, `/videos/playlist/<playlistId>`, `/videos/watch/<videoId>`, `/videos/downloads`, `/videos/settings`.

- **Home (`/videos`)**:
  - A header with search and **Add**, and a status pill ("Downloading 2 · 14 queued", or "Paused: YouTube asked to confirm you're not a bot") that opens Downloads.
  - **Continue watching**: videos between 5% and 92% watched, most recent first.
  - **New**: unwatched videos from your sources, newest upload first. Unwatched cards have an orange dot.
  - **Channels**: a row of avatars with unwatched counts.
  - **Library**: a grid with chips for All · Unwatched · Shorts · Live · Audio · No longer on YouTube, and sorting by Recently added, Newest, Oldest or Longest. It's paged with infinite scroll (48 per page).
  - Empty state: a short explanation, an **Add** button and the destination folder.
- **Video card**:
  - A 16:9 thumbnail with lazy loading and a reserved aspect ratio so the layout doesn't jump.
  - A duration badge, and a progress bar along the bottom in the orange accent.
  - Title (two lines), channel, upload date ("3 weeks ago", exact date on hover), and the view count when it was archived.
  - States shown on the card: *Queued*, *Downloading 42%*, *Failed: Retry*, *Not archived: Archive*, *No longer on YouTube*, *In trash*.
  - A menu with Mark as watched or unwatched, Open in Drive, Download file, Open on YouTube, and Remove from archive (moves the file to trash).
- **Channel page**:
  - Banner, avatar, name, @handle, subscriber count at the last refresh, and "312 archived of 1,284 · 41.2 GB".
  - Buttons: **Archive settings**, **Check now**, **Open on YouTube**, and a **Paused** toggle.
  - Tabs: Videos · Shorts · Live · Playlists (the archived playlists from this channel) · About (description and links, archived as text).
  - Filters: All · Archived · Not archived · Unwatched · No longer on YouTube.
  - Sorting: Newest · Oldest · Most viewed · Longest.
  - Selecting several cards gives a bar with Archive, Ignore and Remove.
  - Channels show to anyone who can see at least one of their archived videos. The not-archived listing and the settings show only to the source's owner.
- **Watch page**:
  - **Player** (`packages/features/src/videos/Player.tsx`): custom controls over a native `<video>`:
    - Play, a seek bar with chapter segments, the buffered range and a hover time with the chapter title, volume, speed (0.25–3×), a captions menu (native `<track>` cues styled with `::cue`), quality info, theater mode, picture-in-picture and fullscreen.
    - Keyboard: `k`/Space play, `j`/`l` ±10 s, ←/→ ±5 s, ↑/↓ volume, `m` mute, `f` fullscreen, `t` theater, `c` captions, `<`/`>` speed, `0`–`9` jump to a tenth, `,`/`.` frame step while paused, Shift+N next.
    - Every control has a label. The seek slider has `aria-valuetext` ("12:04 of 41:30, chapter: Results"). Reduced-motion settings are respected.
    - The Media Session API supplies title, channel and artwork, so macOS Now Playing and the media keys work in browsers and the desktop app.
    - Shorts play in a vertical layout.
  - **Resume**: starts where you stopped (unless you were within 10 s of the end), and saves your position every 10 s, on pause and on leaving. A video counts as watched at 92% or the last chapter.
  - **Below the player**:
    - Title, a channel chip, upload date, views and likes at archive time.
    - Buttons for Download, Open in Drive, Open on YouTube, and Share (opens the Drive share dialog for the item).
    - The description, collapsed to four lines, with links made clickable and `1:23:45` timestamps that seek.
  - **Side panel** with tabs:
    - **Up next**: the next item in the playlist, or the next-older video from the channel, with an Autoplay toggle.
    - **Chapters**: a clickable list that follows playback.
    - **Transcript**: subtitle cues as text, highlighting and scrolling with playback. Clicking a line seeks, and you can search within it.
    - **Comments**: when they were saved.
  - **SponsorBlock**: segments show on the seek bar. Depending on your setting they're skipped automatically (with a "Skipped sponsor · Undo" toast) or only marked.
  - **Not downloaded yet**: the thumbnail, the metadata and an **Archive** button.
  - **No longer on YouTube**: a banner with the date DevDrive noticed and what YouTube now says (private, removed, terminated account).
- **Downloads (`/videos/downloads`)**:
  - Your active downloads with phase (Fetching info · Downloading video · Merging · Saving to Drive), percent, speed and time left.
  - Then queued downloads, which you can reorder (Move to top) or cancel.
  - Then failed downloads with a readable reason and **Retry**.
  - Then the last 50 finished.
  - **Pause my downloads** / **Resume**.
  - The page polls every 2 s while it's open, and every 15 s otherwise for the status pill.
- **Library settings (`/videos/settings`)**:
  - The root folder (default `My Drive/YouTube`).
  - Default quality and maximum resolution, and subtitle languages (default `en`, plus the browser's language).
  - Whether to include auto-generated captions (on, which makes the transcript possible).
  - Autoplay next, SponsorBlock (off, mark, or skip), and the "mark watched at" threshold.
- **Drive integration**:
  - Archived files show a small "YouTube" badge in Drive.
  - Opening one in Drive shows the watch page's player and an **Open in Videos** link in place of the generic `Viewer`.
  - Global search finds videos by title, description and transcript, because their `Preview` text is the video's metadata (see [Search](#search)).

### Administration → Videos tab

- An on/off switch for the instance.
- Tool status: yt-dlp version and channel, the last update check and its result, the ffmpeg version, and the JavaScript runtime (`node <version>`). **Check for updates now**, and an **Automatic updates** toggle.
- **Cookies**: whether a file is loaded, when, and how many cookies it has (never their values). Upload a `cookies.txt` (up to 1 MB) or Remove it.
- Pacing: concurrent downloads (1–4), the pause between downloads, the request pause, the largest file allowed (default 20 GB), the longest video allowed (default 12 h), and a daily download limit (default none).
- **Pause all YouTube work**, and the current server-wide backoff with its reason and when it ends.
- Every source (owner, title, kind, archived/listed counts, size, last check, status), with Pause and Remove.
- Recent failures across users, without private file names: the YouTube id, owner handle and error.
- Total size of archive metadata and thumbnails.

### Worker

`apps/worker/src/youtube/loop.ts` starts beside the existing loop in `run()` and stops with it on SIGTERM.

- **Scheduler** (every 30 s):
  - Queues `yt-index` jobs for sources that are due.
  - Queues `yt-tools` daily.
  - Queues `yt-channel` metadata refreshes weekly.
  - Then fills free download slots.
- **Download queue**: `YoutubeCopy` rows in state `queued` are the queue. They carry their own `lease`, `due` and `attempts`, so per-owner turn-taking and priority (new and one-off before backfill) are a single query. The global backoff (`YoutubeConfig.pausedUntil`) and per-owner pause are honoured.
- **Other work** uses ordinary `Job` rows with `yt-` types: `yt-index`, `yt-resolve`, `yt-channel`, `yt-thumbs`, `yt-tools`, `yt-recheck`. The existing `tick()` skips them (`NOT: { type: { startsWith: 'yt-' } }`), and the YouTube loop leases them with a renewing lease. Failures still show in the admin failed-jobs list.
- **Lease renewal**: while a download or index runs, its lease (`due`) moves 90 s ahead every 30 s. A worker that dies leaves a lease that expires, and the next worker resumes. yt-dlp continues from its partial files, because each copy has a stable work directory.
- **Download steps** for one `YoutubeCopy`:
  1. Re-check: the feature is on, the source isn't paused, the owner can still edit the destination folder (`need(…, 2)`), the folder isn't in trash, the video isn't already archived for this owner, and there's no backoff.
  2. **Probe**: `yt-dlp -J` for the video with the chosen format selection. This reads the metadata, the live status and the chosen formats' estimated size. Upcoming or live videos get a later `due` time. Videos over the size or length limits fail with a clear reason.
  3. **Space**: for managed storage, `quota()` must allow the estimate, and the blob volume needs twice the estimate plus 1 GB free, for the merge. For mounted folders, the mount's free space (`statfs`) must cover the estimate.
  4. **Download** into `BLOB_ROOT/.youtube/work/<copy>/` (see [yt-dlp invocation](#yt-dlp-invocation)). Progress lines are parsed and written to the copy at most every 2 s, with no `Change` rows. Cancelling or pausing kills the process at the next renewal.
  5. **Verify** with `ffprobe`: container, codecs, duration within 2 s of the expected length, and dimensions.
  6. **Assets**: the thumbnail (converted to JPEG), the subtitles (cleaned, see below), the gzipped `info.json`, chapters, and comments when enabled. These are written to `.youtube/assets/<uuid>` and recorded on the global `YoutubeVideo`/`YoutubeSubtitle` rows. If SponsorBlock is on, its segments are fetched.
  7. **Import** the media file into the destination through the new `importFile()` (see [Storage](#storage)). This creates the Drive item and revision, reserves quota, writes the `upload` change and queues indexing, exactly like an upload from the app, with the owner as the actor.
  8. Mark the copy `done` with the item id, format details and size. Delete the work directory.
- **Failures**: transient ones (network, 5xx, timeouts) retry with backoff up to 6 attempts. Permanent ones are not retried and show their reason: private, removed, members-only without cookies, age-restricted without cookies, a geo-block, too large or too long. A bot check or 429 sets the global backoff and puts the copy back in the queue without counting an attempt.
- **Indexing a source** (`yt-index`):
  - The **first run** resolves the canonical id: a handle becomes `UC…`, and a playlist gets its title and channel. It saves channel metadata (avatar, banner, description, subscriber count) and lists every included tab with `--flat-playlist --extractor-args youtubetab:approximate_date`.
  - For each entry it upserts a `YoutubeVideo` and creates a `YoutubeCopy` in state `listed` for the owner.
  - It then applies the backfill choice and the filters. Matching videos move to `queued` with backfill priority.
  - A **light check** lists the newest 30 entries per tab. New ids that match the filters are queued with high priority when Keep downloading new uploads is on.
  - The **weekly full check** relists everything. Archived ids that no longer appear go to `yt-recheck`, which asks for that single video. If YouTube says private, removed or unavailable, `availability` and `goneSince` are set on the video.
  - Retention runs after each check.
  - `yt-thumbs` follows a new listing and fetches missing small thumbnails 50 at a time with a short pause.
- **Startup and shutdown**: on SIGTERM, children get SIGTERM, then SIGKILL after 20 s (within Compose's 90 s grace period). Leases are released (`due = now`), and partial work directories are kept for resuming. Each cleanup cycle removes work directories that belong to no active copy and are older than a day.

### yt-dlp invocation

The binary is the newest of `/data/tools/yt-dlp/current` and the image's `/opt/yt-dlp/yt-dlp` (`packages/youtube/src/tools.ts`). The worker spawns it with an argument array (no shell) and a minimal environment: `PATH`, `HOME=<work dir>` and `LANG=C.UTF-8`. It never inherits `DATABASE_URL`, `GIT_SECRET` or other secrets. The URL is always rebuilt from a validated id and comes after `--`.

Arguments every run gets:

```
--ignore-config --no-plugin-dirs --no-exec --no-batch-file
--js-runtimes node:<process.execPath>
--cache-dir /data/tools/cache
--newline --progress-template "download:[devdrive] %(progress)j"
--retries 10 --fragment-retries 10 --socket-timeout 30
--sleep-requests <config>  [--limit-rate <config>]  [--cookies <temp copy>]
```

Downloads add:

```
-P <work> -o "%(id)s.%(ext)s" -o "thumbnail:%(id)s.%(ext)s" -o "subtitle:%(id)s.%(ext)s" -o "infojson:%(id)s"
--no-playlist --write-info-json --write-thumbnail --convert-thumbnails jpg
--write-subs [--write-auto-subs] --sub-langs "<langs>,-live_chat" --sub-format "vtt/best" --convert-subs vtt
--embed-metadata --embed-chapters --embed-thumbnail --embed-subs
--max-filesize <config> --match-filter "!is_live & live_status!=is_upcoming"
[--write-comments --extractor-args "youtube:max_comments=100,all,100,0;comment_sort=top"]
<preset> -- https://www.youtube.com/watch?v=<id>
```

The presets:

| Preset | Format arguments |
| --- | --- |
| Compatible (default) | `-S "res:<H≤1080>,vcodec:h264,acodec:aac,ext:mp4:m4a" --merge-output-format mp4` |
| Best available | `-S "res:<H>" --merge-output-format mp4` |
| Audio only | `-f "ba[acodec^=mp4a]/ba" -x --audio-format m4a` |

Exact option spellings are checked against the pinned yt-dlp version during implementation. The tests pin the argument list for each preset.

### Subtitles and transcript

- Manual subtitles are preferred to auto-generated ones in each language. Both are kept when both exist.
- YouTube's auto-generated VTT repeats each line as it scrolls. A cleaner in `packages/youtube/src/vtt.ts` merges the rolling cues into one cue per line and removes inline word timings. Both versions are stored: `key` holds the original and `clean` the cleaned cues. The player and transcript use the cleaned cues.
- The transcript text (cleaned, without timings) is part of the search text.

### Search

- `indexRevision()` and `indexMounted()` first check whether the item is an archived video (a `YoutubeCopy` with that item). If so, its `Preview` content is the title, channel, tags, description, chapter titles and transcript, cut to 64 KB. Global search then finds videos by what was said in them, and the result opens the Drive item, which opens the player.
- Videos search (`op: 'search'`) runs the same full-text query, limited to archived videos the person can see. It also matches listed videos in their own sources by title, and pages results 48 at a time.

### Security

- yt-dlp and ffmpeg handle untrusted network content. They run as the non-root `node` user in the worker, with no secrets in their environment, a fixed output template (no title-based paths), size and length limits, and a stall timeout: a process with no progress for 10 minutes is killed.
- URLs are parsed and rebuilt from ids (`[A-Za-z0-9_-]{11}` for videos, `UC[A-Za-z0-9_-]{22}` for channels, `[A-Za-z0-9_-]{10,64}` for playlists, `@[A-Za-z0-9._-]{3,30}` for handles). Nothing typed by a user reaches the command line except those ids.
- Thumbnail fetches only use `https://i.ytimg.com/vi/<id>/<fixed name>`, and channel images only `yt3.ggpht.com`/`yt3.googleusercontent.com` URLs taken from yt-dlp's metadata. There's no general fetch proxy. Responses must have an image type and be at most 5 MB.
- Assets (`GET /api/v1/video-assets/<id>`) are served only to people who can see a video or channel that uses them. Images are served as `image/jpeg`/`image/webp` and subtitles as `text/vtt`, with `nosniff` and `content-security-policy: sandbox; default-src 'none'`. They're cached `private, max-age=31536000, immutable`, since an asset id never changes content.
- The tool updater only accepts files whose checksum matches a `SHA2-256SUMS` signed by the pinned yt-dlp key.
- Cookies are written `0600` and excluded from every response and log. yt-dlp error text is redacted (cookie values, home paths) before it's stored or shown.
- Progress saves (`op: 'progress'`) are rate-limited per user (at most one every 2 s per video) and write no `Change` row.

## Data model

New Prisma models in `packages/database/prisma/schema.prisma` and migration `0013_youtube_archive`. The migration only adds tables and columns, so it's safe on a live install.

```prisma
model Instance { /* … */ youtube Boolean @default(true) }

/// Server-wide YouTube settings and state (one row, id 1).
model YoutubeConfig {
  id           Int       @id @default(1)
  concurrency  Int       @default(2)
  pauseMin     Int       @default(5)     // seconds between downloads, random in [pauseMin, pauseMax]
  pauseMax     Int       @default(20)
  requestPause Float     @default(1)
  rateLimit    String?                    // e.g. "8M"; null is unlimited
  maxBytes     BigInt    @default(21474836480)
  maxSeconds   Int       @default(43200)
  dailyLimit   Int       @default(0)      // 0 is unlimited
  autoUpdate   Boolean   @default(true)
  paused       Boolean   @default(false)  // administrator pause
  pausedUntil  DateTime?                  // automatic backoff
  pauseReason  String?
  backoffLevel Int       @default(0)
  cookiesAt    DateTime?
  toolVersion  String?
  toolChecked  DateTime?
  toolError    String?
}

/// Public channel metadata, shared by every owner who archives from the channel.
model YoutubeChannel {
  id          String    @id               // UC…
  handle      String?
  title       String
  description String    @default("")
  subscribers BigInt?
  avatar      String?                     // asset id
  banner      String?
  refreshed   DateTime  @default(now())
  videos      YoutubeVideo[]
}

/// Public video metadata, shared. Present for listed and archived videos alike.
model YoutubeVideo {
  id           String    @id              // 11-character video id
  channel      String?
  title        String
  description  String    @default("")
  published    DateTime?                  // exact, or approximate until probed
  approximate  Boolean   @default(true)
  duration     Int?                       // seconds
  kind         String    @default("video") // video, short, live
  liveStatus   String?
  views        BigInt?
  likes        BigInt?
  tags         String[]  @default([])
  chapters     Json?                      // [{ start, end, title }]
  sponsor      Json?                      // [{ start, end, category }]
  thumbSmall   String?                    // asset id (mqdefault)
  thumb        String?                    // asset id (full-size JPEG)
  info         String?                    // asset id (gzipped info.json)
  comments     String?                    // asset id (JSON, top comments)
  availability String    @default("public") // public, unlisted, private, removed, unavailable
  goneSince    DateTime?
  checked      DateTime?
  created      DateTime  @default(now())
  owner        YoutubeChannel? @relation(fields: [channel], references: [id])
  subtitles    YoutubeSubtitle[]

  @@index([channel, published])
}

model YoutubeSubtitle {
  video String
  lang  String
  auto  Boolean
  name  String                            // display name, e.g. "English (auto-generated)"
  key   String                            // original VTT asset
  clean String                            // cleaned VTT asset
  target YoutubeVideo @relation(fields: [video], references: [id], onDelete: Cascade)

  @@id([video, lang, auto])
}

model YoutubePlaylist {
  id        String   @id
  channel   String?
  title     String
  description String @default("")
  refreshed DateTime @default(now())
}

model YoutubePlaylistEntry {
  playlist String
  video    String
  position Int
  removed  DateTime?

  @@id([playlist, video])
  @@index([playlist, position])
}

/// A person's subscription: a channel or playlist they archive from.
model YoutubeSource {
  id          String    @id @default(uuid())
  owner       String
  kind        String                       // channel or playlist
  remote      String?                      // UC… or playlist id; null while resolving
  input       String                       // canonical URL from the link they pasted
  title       String    @default("")
  folder      String?                      // destination folder item; null = library default
  tabs        String[]  @default(["videos", "streams"])
  backfill    String    @default("none")   // all, since, latest, none
  since       DateTime?
  latest      Int?
  follow      Boolean   @default(true)     // download new uploads
  preset      String    @default("compatible")
  height      Int       @default(1080)
  subLangs    String[]  @default([])       // empty = library default
  autoSubs    Boolean   @default(true)
  comments    Boolean   @default(false)
  sponsor     Boolean   @default(false)
  include     String?                      // title regex (validated, length-capped)
  exclude     String?
  minSeconds  Int?
  maxSeconds  Int?
  keepLatest  Int?
  keepDays    Int?
  watchedDays Int?
  interval    Int       @default(180)      // minutes between light checks
  paused      Boolean   @default(false)
  state       String    @default("resolving") // resolving, ready, error
  error       String?
  checked     DateTime?
  fullChecked DateTime?
  due         DateTime  @default(now())
  created     DateTime  @default(now())

  @@unique([owner, kind, remote])
  @@index([due])
}

/// One owner's copy of one video: listed, queued, downloading, done, failed, ignored or deleted.
model YoutubeCopy {
  id        String    @id @default(uuid())
  owner     String
  video     String
  source    String?                        // null for one-off videos
  folder    String?                        // destination resolved when queued
  item      String?                        // the Drive file once archived
  state     String    @default("listed")
  priority  Int       @default(0)          // 2 one-off, 1 new upload, 0 backfill
  preset    String    @default("compatible")
  height    Int       @default(1080)
  phase     String?
  progress  Float?
  speed     Float?
  eta       Int?
  bytes     BigInt?
  width     Int?
  heightPx  Int?
  vcodec    String?
  acodec    String?
  error     String?
  attempts  Int       @default(0)
  due       DateTime  @default(now())
  lease     String?
  queued    DateTime?
  finished  DateTime?
  created   DateTime  @default(now())

  @@unique([owner, video])
  @@index([state, priority, due])
  @@index([item])
  @@index([source, state])
}

/// Where each person stopped watching a video, and whether they finished it.
model YoutubeProgress {
  user     String
  video    String
  position Float
  duration Float
  watched  Boolean  @default(false)
  updated  DateTime @updatedAt

  @@id([user, video])
  @@index([user, updated])
}

/// Per-person library preferences.
model YoutubeSettings {
  user      String   @id
  folder    String?                         // library root folder item
  preset    String   @default("compatible")
  height    Int      @default(1080)
  subLangs  String[] @default(["en"])
  autoSubs  Boolean  @default(true)
  autoplay  Boolean  @default(true)
  sponsor   String   @default("off")        // off, mark, skip
  watchedAt Int      @default(92)
}
```

Invariants:

- One copy per owner and video. A video that appears in two sources of the same owner downloads once, into the first source's folder, and still shows in both channel and playlist views through `YoutubeVideo.channel` and `YoutubePlaylistEntry`.
- When an item is purged, its copy becomes `deleted` with `item = null`, so it isn't downloaded again. `purge.ts` handles this. A mounted file that disappears from the host does the same through the reconciliation that marks entries missing.
- Global rows (`YoutubeVideo`, `YoutubeChannel`, assets) are never deleted while a copy, source or playlist entry refers to them. A weekly job deletes unreferenced rows and their asset files.
- Copies are visible to a viewer only through `need(viewer, copy.item, 1)`. Listed copies are visible only to their owner.

`packages/database/src/memory.ts` gains these models, cascades, the `startsWith` filter on `Job.type`, and `Instance.youtube` and `YoutubeConfig` defaults.

## Storage

- **`packages/storage/src/imports.ts` (new)**: `importFile(user, { parent, name, path, size })` creates a Drive file from a file on the worker's disk, using each backend's own commit:
  - **Managed**: `local.begin()` (quota), then `rename(path, file(upload.id + '.part'))`. This is a rename on the same volume, because the work directory is under `BLOB_ROOT`. Then set the upload's offset to its size and call `local.transfer(..., 'POST')`, which hashes the file and commits it.
  - **Mounted**: `transfers.begin()` (free space, edit access), then stream the file into the mount's staging path while hashing. Export `staging()` from `transfers.ts` for this. Set the offset and call `transfers.transfer(..., 'POST')` with Keep both.
  - On any failure the upload is cancelled, as in `writeBytes()`, and the work file is left for a retry.
- **`packages/storage/src/youtubeAssets.ts` (new)**: `assetPath(id)` maps to `BLOB_ROOT/.youtube/assets/<id>` (uuid-checked). It also provides `putAsset(buffer | path, type)`, `removeAsset(id)` and `workDir(copy)`, which maps to `BLOB_ROOT/.youtube/work/<copy>`. Nothing in the existing code lists `BLOB_ROOT`, so these folders don't interfere with blob cleanup.
- **`local.ts`**: add `m4a: 'audio/mp4'`, `m4v: 'video/mp4'`, `vtt: 'text/vtt'` and `jpeg`/`webp` (already present) to `types`. `m4a` and `vtt` count as media in `Viewer`.

## Changes by file

### Database

- `schema.prisma`, `migrations/0013_youtube_archive/migration.sql`, `src/memory.ts`, as described in [Data model](#data-model).

### Shared YouTube package (new, `packages/youtube`, `@drive/youtube`)

- `src/urls.ts`: `parseLink()` returns `{ kind: 'video' | 'channel' | 'playlist' | 'videoInPlaylist', id | handle, canonical }` or null. It also holds the id patterns and `watchUrl`/`channelUrl`/`playlistUrl` builders. It's pure and used by the web process, worker and UI.
- `src/rules.ts`: presets, resolutions, limits, retention bounds, the `fileName(published, title, ext)` builder, regex validation for title filters (length ≤ 200, compiled with a timeout-free safe subset: no backreferences or nested quantifiers), and the size estimate (`estimateBytes(duration, preset, height)`).
- `src/vtt.ts`: parses WebVTT, merges auto-generated rolling cues and serializes. `transcriptText()` produces the search text.
- `src/args.ts`: builds the yt-dlp arguments for probe, list and download from a typed request, and parses progress lines (`[devdrive] {json}`) into `{ phase, progress, speed, eta }`.
- `src/errors.ts`: classifies yt-dlp stderr into `transient`, `botCheck`, `rateLimited`, `private`, `removed`, `membersOnly`, `ageRestricted`, `geoBlocked`, `tooLarge` and `unknown`, with readable messages and redaction.
- `src/tools.ts` (server only): finds the binaries, `runYtDlp(args, { onLine, signal })` (spawn wrapper behind an injectable `Runner` interface so tests use a fake), `ffprobe(path)`, and the updater (`checkForUpdate()`, `verifySignature()` using `gpgv`, `install()`).
- `docker/yt-dlp-signing-key.asc`: yt-dlp's public release key. The fingerprint is checked against the yt-dlp repository and README during implementation and recorded in a comment.

### Domain

- `packages/domain/src/youtube.ts` (new): `videoCommand(me, body)`, with zod-validated ops, each in `write()` or a read transaction:
  - **Library reads**: `home`, `library` (filters, sort, cursor), `search`, `channel`, `playlist`, `video` (detail, subtitles, chapters, sponsor segments, progress, copy and item, up next), `downloads`.
  - **Viewing**: `progress` (no `Change` row; throttled), `watched` (mark watched or unwatched, one or many).
  - **Archiving**: `add` (link and options: creates a source, or a one-off copy and its `yt-resolve` job), `archive` (video ids: queue listed copies or create new ones), `retry`, `cancel`, `prioritize`, `ignore`, `unignore`, `remove` (move archived files to trash and mark them deleted), `pauseMine`, `resumeMine`.
  - **Sources**: `sources`, `source`, `updateSource`, `checkNow`, `pauseSource`, `removeSource` (option `trashFiles`).
  - **Settings**: `settings`, `saveSettings`. The folder must be one the person can edit.
  - **Admin** (`check(me.admin)`): `adminStatus`, `adminConfig`, `adminCookies`, `adminClearCookies`, `adminUpdate`, `adminSources`, `adminPauseSource`, `adminRemoveSource`, `adminPause`, `enable`.
  
  Every op except admin ops is refused with 403 "Videos are turned off" while `Instance.youtube` is false. Someone else's source or copy id gives 404. Adding, removing, pausing, enabling and cookie changes log `video*` change actions (no item id). Archived files log the normal `upload`.
- `packages/domain/src/youtubeScope.ts` (new): `visibleCopies(tx, user)` keeps managed copies whose item is in `visible()`'s set, and mounted copies whose mount role is at least 1. `canSeeAsset(tx, user, asset)` does the same for assets.
- `packages/domain/src/items.ts`: `list()` adds `videos: { enabled }` when the feature exists. It also adds a `video` marker (`{ id }`) to listed file items that are archived videos, used for the Drive badge and opening the player.
- `packages/domain/src/access.ts`: no quota change, since video files are ordinary revisions. A comment explains why assets are excluded.

### Worker

- `apps/worker/src/jobs.ts`: `tick()` skips `yt-` jobs. `run()` starts and stops `youtubeLoop()`. `cleanup()` calls `youtubeCleanup()` (stale work directories, unreferenced global rows).
- `apps/worker/src/purge.ts`: marks the item's copy as `deleted`.
- `apps/worker/src/indexing.ts`: archived video items get their metadata and transcript as preview text, in both functions.
- `apps/worker/src/youtube/loop.ts`: the loop, scheduler, leases, renewal and shutdown.
- `apps/worker/src/youtube/download.ts`: the [download steps](#worker).
- `apps/worker/src/youtube/index.ts`: resolve, list, light and full checks, filters, backfill, retention and rechecks.
- `apps/worker/src/youtube/assets.ts`: thumbnails, channel images, subtitles, comments and SponsorBlock fetches.
- `apps/worker/src/youtube/tools.ts`: the `yt-tools` job.

### Web

- `apps/web/app/api/v1/[...path]/route.ts`:
  - `if (route === 'videos') return json(await videoCommand(user, await body()))` among the POST routes.
  - A GET `video-assets` route that streams an asset after `canSeeAsset`.
  - Cookie uploads go through `videos` `adminCookies` as text, under the existing 5 MB request cap and a 1 MB check of its own.

### Contracts

- `packages/contracts/src/client.ts`: `State.videos?: { enabled: boolean }`, `Item.video?: { id: string }`, and the types `VideoCard`, `VideoDetail`, `ChannelPage`, `PlaylistPage`, `SourceInfo`, `SourceOptions`, `DownloadRow`, `VideoSettings` and `VideoAdminStatus`. Helpers `videoAction(op, body)` → `POST /api/v1/videos` and `videoAsset(id)`.
- `packages/contracts/src/version.ts`: **no change** (additive, rule 3).

### UI

- `packages/features/src/drive/model.ts` and `packages/ui/src/Shell.tsx`: a **Videos** navigation entry (`MonitorPlay`, route `videos`) when `s.videos?.enabled`, added outside `views`/`routes` the way Sites first did, so Drive filters stay unchanged. `pageTitle` handles `videos`.
- `packages/features/src/App.tsx`: `pageViews` includes `videos`, and `view === 'videos'` dispatches to `<Videos {...props} />`. Drive items with `video` open the video player inside the Viewer.
- `packages/features/src/videos/` (new):
  - `Videos.tsx`: the router for home, channel, playlist, watch, downloads and settings.
  - `Home.tsx` and `Library.tsx`.
  - `ChannelPage.tsx` and `PlaylistPage.tsx`.
  - `Watch.tsx`, `Player.tsx` (controls, keyboard, Media Session, SponsorBlock, resume) and `SidePanel.tsx` (Up next, Chapters, Transcript, Comments).
  - `VideoCard.tsx`/`VideoGrid.tsx` (virtualized past 300 cards, infinite scroll).
  - `AddDialog.tsx`, `SourceSettings.tsx`, `Downloads.tsx` and `LibrarySettings.tsx`.
  - `AdminVideos.tsx`.
  - `format.ts` (durations, relative dates, compact counts) and `description.tsx` (linkify and timestamps without `dangerouslySetInnerHTML`).
- `packages/features/src/preview/Viewer.tsx`: for `x.video`, render `Player` with the video's tracks and chapters, plus an **Open in Videos** link. `m4a` and `vtt` handling.
- `packages/features/src/Settings.tsx`: an admin **Videos** tab (`AdminVideos`).
- `packages/ui/src/tokens.css`: grid, card, player, side panel, chapter bar and Shorts layout. It uses existing tokens (near-black surfaces, orange accent, Geist), and layouts are responsive down to phone width: the side panel moves under the player and the grid goes to one column.

### Agents (MCP)

- `packages/agents/src/tools/videos.ts` (new), registered when the feature is on:
  - `search_videos` (`drive.read`): query, channel and paging.
  - `get_video` (`drive.read`): metadata, chapters, and a paged plain transcript with timestamps. Agents can then summarize or quote archived videos.
  - `archive_youtube` (`drive.write`): link and the same options as `add`. Shown as made through the agent.
- `docs/agents.md`: the new tools.

### Image, Compose and scripts

- `docker/DevDrive.Dockerfile`:
  - The `worker` stage becomes `FROM base AS worker`, with a root step that installs `ffmpeg` (`--no-install-recommends`).
  - It downloads `yt-dlp_linux` or `yt-dlp_linux_aarch64` (by `TARGETARCH`) at `ARG YTDLP_VERSION`, verifies it against pinned per-architecture `ARG YTDLP_SHA256_AMD64/ARM64` values, and installs it to `/opt/yt-dlp/yt-dlp`.
  - It creates `/data/tools` owned by `node`.
  - The version is the newest stable release that's at least two weeks old at implementation time.
  - `git`, `web` and `base` (migrate) are unchanged. `sites` gets the bigger worker image, which is harmless.
- `compose.yaml`: the worker gets `tools:/data/tools` and `YOUTUBE_TOOL_UPDATES: ${YOUTUBE_TOOL_UPDATES:-1}`. A new `tools` volume is added.
- `.env.example`: `YOUTUBE_TOOL_UPDATES` with a comment (set it to 0 on servers that can't reach GitHub).
- `scripts/backup`: `archive worker /data/files` excludes `./.youtube/work` (partial downloads). The tools volume isn't backed up, because it's rebuilt on its own. The cookie file lives there, so the docs say to keep your own copy.
- `scripts/update.mjs`, the release workflow and `compose.build.yaml`: **no change**. The worker image name and targets stay the same.

### Docs

- `docs/self-hosting/youtube.md` (new):
  - What it does, and where files go.
  - Storage planning: mounted folders for large archives, and work space on the blob volume.
  - Pacing, bot checks and cookies (export from a separate account, and how).
  - Tool updates and offline servers.
  - Troubleshooting by error class.
  - A note that operators are responsible for complying with YouTube's terms and copyright law where they live.
- `docs/self-hosting/backup-restore.md`: `.youtube/assets` is backed up with blobs, the work directory and tools volume aren't, and cookies need re-uploading after a restore.
- `docs/self-hosting/upgrades.md`: migration `0013_youtube_archive` is additive with no manual step. The worker image is larger (ffmpeg and yt-dlp).
- `README.md`: a Start-here link and the source-map row for `packages/youtube`. `docs/status.md`: a Videos row. `docs/implementation-plan.md`: a section 9 pointer. This plan: mark it implemented and record deviations.

## Delivery in phases

Each phase ends with `pnpm check`, `pnpm lint`, `pnpm format:check` and `pnpm test` passing at the coverage thresholds, and is reviewable by itself.

1. **Foundation and single videos.** Schema and migration, `packages/youtube` (urls, args, errors, vtt, rules), Dockerfile tools, the worker loop with leases, `importFile` for both managed and mounted destinations, the asset store, `add`/`archive` for one-off videos into My Drive or a writable mounted folder (including handling of purged and missing files), a basic watch page with the custom player, chapters, captions and resume, the Drive badge and Viewer handoff, and the Instance switch.
2. **Channels and playlists.** Sources, resolve, listing, backfill choices, filters, light and full checks, the scheduler with turn-taking and priority, the Downloads page, the Add dialog with estimates, channel and playlist pages, and thumbnails for listed videos.
3. **Viewing experience.** Home (Continue watching, New, Channels), library filters and sorting, the transcript panel and search text, Videos search, keyboard shortcuts, Media Session, Up next and autoplay, Shorts layout, and library settings.
4. **Archive care.** Retention rules, the No longer on YouTube rechecks, SponsorBlock, comments, and Remove and Archive again.
5. **Operations and agents.** The admin tab, pacing settings, global backoff, cookies, the signed tool updater, MCP tools, and all docs.

## Tests (in memory only)

All in Vitest with the memory database, mocked `node:fs`/`fs()` and a fake `Runner` that replays recorded yt-dlp JSON and progress lines. Nothing touches the network, a real binary, Docker, PostgreSQL or a browser.

- `packages/youtube/src/urls.test.ts`:
  - Every accepted link shape and host.
  - Shorts, live and embed links.
  - `list=` with and without `v=`.
  - Rejecting other hosts, look-alike hosts (`youtube.com.evil.test`), `javascript:`, ids of the wrong length, and values starting with `-`.
- `args.test.ts`:
  - The exact argument list per preset and option.
  - Cookies and rate limits.
  - That the URL always follows `--`, and that the child environment holds no secrets.
  - Progress-line parsing, including malformed lines.
- `errors.test.ts`: classification of recorded stderr samples (bot check, 429, private, removed, members-only, age gate, geo, too large) and redaction.
- `vtt.test.ts`: rolling auto-caption merge, manual subtitles left unchanged, inline timing tags removed, the transcript text, and broken input never throwing.
- `rules.test.ts`: file names (dates, characters that aren't allowed, length, emoji, empty titles), size estimates, and rejecting unsafe filter regexes.
- `tools.test.ts`: binary selection, update check against a fake release, a signature failure leaving the old binary in place, a checksum mismatch, a failed smoke test rolling back, and updates turned off.
- `packages/storage/src/imports.test.ts`:
  - Managed import: rename, hash, revision, the quota refusal that cancels the upload, and an interrupted commit that can be retried.
  - Mounted import: staging, Keep both, read-only mount refused, and free space checked.
- `packages/domain/src/youtube.test.ts`:
  - Op validation.
  - Source uniqueness and adding again opening the existing source.
  - One copy per owner and video across sources.
  - Ownership isolation (404).
  - Visibility through Drive grants and mount roles (a shared folder shows the videos, revoking hides them).
  - Listed copies visible only to the owner.
  - The switch off blocking user ops but not admin ops.
  - Admin ops refused for others.
  - Progress throttling with no `Change` rows.
  - Watched thresholds.
  - Cookie values never returned.
  - The settings folder needing edit access.
  - `list()` adding `videos` and `video` markers.
- `apps/worker/src/youtube/*.test.ts`:
  - The full download path with the fake runner: probe, progress writes throttled, ffprobe check, assets, import and done.
  - Lease renewal, and a lost lease stopping the run.
  - Cancel and pause killing the child.
  - SIGTERM releasing leases and keeping the work directory.
  - Resume after restart.
  - Each failure class (retry, permanent, global backoff escalation and recovery).
  - Turn-taking between owners and priority ordering.
  - The daily limit.
  - Upcoming and live videos deferred.
  - Quota and free-space refusals before download.
  - Destination in trash pausing the source.
  - Indexing: handle resolution, tabs, approximate dates, backfill modes, filters, light checks queueing only new ids, the full check marking gone videos after a recheck, retention moving files to trash, and ignored or deleted copies never requeued.
  - Thumbnail batching.
  - Cleanup of stale work directories and unreferenced rows.
- `apps/worker/src/jobs.test.ts`: `tick()` never leases `yt-` jobs. `purge.test.ts`: purge marks copies deleted. `indexing.test.ts`: archived videos index their metadata and transcript.
- `apps/web/test/v1-route.test.ts`: `/api/v1/videos` requires a session, enforces same-origin on POST and dispatches. `video-assets` enforces access and sends the headers listed under [Security](#security).
- `packages/features/src/videos/*.test.tsx`:
  - Add dialog: link kinds, the playlist question, resolving and polling, the estimate warning.
  - Home rows and empty state.
  - Card states and menu.
  - Channel tabs, filters, selection bar, and owner-only controls.
  - Player: keyboard shortcuts, chapter seeking, captions menu, speed, resume and progress saves, the watched threshold, SponsorBlock skip and undo, and Media Session metadata.
  - Transcript sync and click-to-seek, and description timestamps.
  - Downloads polling, reorder, cancel and retry.
  - Library settings.
  - Admin tab: switch, cookies (no values shown), tool status, pacing, pause.
- `packages/agents/src/tools/videos.test.ts`: scopes, transcript paging, archiving through the agent, and the feature-off case.
- `packages/ui/src/Shell.test.tsx` and `packages/features/src/App.test.tsx`: the Videos entry appears only when `State.videos.enabled`. The Viewer hands off for `video` items.
- `scripts/backup.test.mjs`: the work directory is excluded. `scripts/update.test.mjs` keeps passing unchanged.

## Out of scope

- Sites other than YouTube. yt-dlp supports many, but URL rules, tabs and metadata here are YouTube-specific. The tables could gain a `site` column later.
- Live stream recording while it's live. Past streams are archived once they end.
- Live chat replay, storyboards and hover previews, and community posts.
- Media-server sidecar files (`.nfo`, `-thumb.jpg`, `.vtt` next to the video). Metadata is embedded in the file instead. This is a natural follow-up for mounted folders used by Jellyfin or Plex.
- Proof-of-origin token plugins and proxies.
- Transcoding. The presets pick formats that play without it.
- Recursive downloads of a channel's playlists as separate sources, beyond showing the playlists you've added.
- Running the downloader in its own container. That can be revisited if the worker's isolation proves insufficient.

## Resolved questions

Owen answered these on 2026-12-18:

1. **Who can archive:** every signed-in user, into folders they can edit, within quota. Administrators can turn the feature off (on by default) and pause or remove any source.
2. **yt-dlp self-updates:** on by default, signature-verified, with an admin toggle and `YOUTUBE_TOOL_UPDATES=0` for offline servers.
3. **Mounted-folder destinations:** in phase 1.
4. **Section name:** **Videos**.

## As built

The implementation follows this plan except for these changes, found while building it:

- **Cookies live in the database**, in `YoutubeConfig.cookies`, not in a file on the tools volume. They're written to each run's working directory with mode `0600` and removed with it. This keeps them in the backup (the database dump) and out of the volume that isn't backed up.
- **A `YoutubeAsset` table** records every stored thumbnail, image, subtitle, info file and comment list (type and size). It drives the admin page's size total, the content type assets are served with, and the sweep of orphaned asset files.
- **Contracts** for the Videos API are in `packages/contracts/src/videos.ts`, not in `client.ts`. `client.ts` gains only `Item.video` and `State.videos`.
- **The tool updater** is `apps/worker/src/youtube/tools.ts`, and the worker's YouTube loop is `apps/worker/src/youtube/loop.ts`, with `sources.ts`, `download.ts`, `assets.ts`, `folders.ts` and `text.ts` beside it. The existing job loop skips `yt-*` jobs; the YouTube loop leases them. A job requested again while it runs has its lease cleared, so the running attempt leaves it queued and it runs again with the newer settings.
- **yt-dlp option spellings** were corrected against the pinned release: `--color no_color`, `--match-filters`, and `youtube:max_comments=100,100,0,0;comment_sort=top` for comments.
- **Relisting.** `YoutubeSource.checked = null` asks the worker for a full listing. Only a change of tabs relists. Changing which existing videos to download (all, since, latest, none) queues straight from the videos already listed, so the Add dialog can show sizes and the change takes effect at once. The choice logic is `chooseBackfill` in `packages/youtube/src/rules.ts`, shared by the domain and the worker.
- **Adding a channel or playlist takes two steps.** The Add dialog first creates the source with nothing downloaded and following off, polls it while the worker looks it up, then shows the choices with size estimates. **Start archiving** saves them. Closing the dialog first removes the source.
- **`YOUTUBE_TOOL_UPDATES`** accepts `0`, `off`, `false` or `no` to turn updates off; anything else, or unset, leaves them on.
- **The signing key** (`docker/yt-dlp-signing-key.asc`, fingerprint `AC0C BBE6 848D 6A87 3464 AF4E 57CF 6593 3B5A 7581`) came from yt-dlp's repository. No second, independent source for the fingerprint was available, and the docs say so.
- **Files.** `Library` lives in `Home.tsx`, and `VideoGrid` in `VideoCard.tsx`. The grid pages 48 cards at a time with infinite scroll and a **Show more** button. Past 300 cards it renders only the rows near the viewport (`useRows`), and every row is as tall as the tallest card measured, so the space kept above and below is exact.
- **In trash.** A person's own archived file that is in trash, or under a folder in trash, isn't playable. Library and Continue watching leave it out. Channel, playlist, video and Downloads pages show it as *In trash*, with **Restore**. The `restore` op restores each trashed item on the file's path, outermost first. Mounted files go through the mount's trash.
- **Tool versions.** Before each update check the worker records `ffmpeg -version` and its Node.js version in `YoutubeConfig.ffmpegVersion` and `runtime`. The admin page shows them under the yt-dlp version.
- **Watched.** A video counts as watched at the person's percentage (92% by default), or once playback reaches the last chapter when there are at least two chapters and the last starts in the final 15% (`reachedEnding`).
- **Subtitle languages on first run.** The first time someone opens Videos in a session, and only if they have never saved library settings, the app sets their subtitle languages to English plus their browser's languages (at most three).
- **Gone videos** record `terminated` as well as `private`, `removed` and `unavailable`, taken from yt-dlp's message, so the banner can say the channel's account was terminated.
- **The description** shows four lines, faded, with **Show more**. Tags appear when it's expanded.
- **yt-dlp is pinned to 2026.11.23**, the newest stable release at least two weeks old when Videos was finished.
- **Agent tools** are registered per request, while `Instance.youtube` is on. A call made from an older tool list while Videos is off fails with a hint.

## Verification limits

As with every other feature, only in-memory tests run. Nobody runs yt-dlp against YouTube, builds the image or starts containers without Owen's go-ahead. Real downloads, format playback in Safari, the tool updater and the Docker image stay unverified until Owen authorizes an integration run.
