# Videos (YouTube archive)

Videos lets everyone on your server keep copies of YouTube videos, channels and playlists in their drive, then watch, search and share them in DevDrive. Archived videos stay watchable after they leave YouTube.

These instructions have not been deployment-tested against YouTube.

**Your responsibility.** Downloading from YouTube may break YouTube's terms of service, and copying videos may be restricted by copyright law where you live. You and the people on your server are responsible for what they archive and how they use it.

## How it works

- People open **Videos** in the sidebar and paste a link with **Add** (or press <kbd>A</kbd>). A video link downloads that video. A channel or playlist link is looked up first. The person then chooses which existing videos to download (all, those since a date, the latest few, or none), whether to keep archiving new ones, the quality, and where the files go.
- Every archived video is an ordinary file in the person's drive: `My Drive/YouTube/<channel or playlist>/<upload date> <title>.mp4` by default, or any folder they can edit, including folders in writable [mounted folders](mounted-folders.md). Files count toward the owner's quota like any upload. Sharing a folder shares its videos, and people it's shared with see them in Videos too.
- The worker does the downloading in its own loop, next to its other jobs. It runs [yt-dlp](https://github.com/yt-dlp/yt-dlp) and ffmpeg as the unprivileged `node` user. yt-dlp uses the image's Node.js to solve YouTube's player challenges. Each download is checked with ffprobe before it's saved.
- Channels and playlists are checked every 3 hours by default (each one can be set from 30 minutes to a week). A check lists the newest 30 entries of each tab, and a full listing runs once a week to notice removed videos.
- Thumbnails, channel images, subtitles, video details and saved comments are kept in `BLOB_ROOT/.youtube/assets`. They're shared by everyone who archives the same video and don't count toward quotas. Administration → Videos shows how much space they use.
- The watch page plays the file from the drive, with chapters, captions, a transcript, SponsorBlock segments (optional, per person) and resume. Search covers titles, channels, descriptions and the transcripts of archived videos.
- When YouTube no longer has a video, DevDrive marks it **No longer on YouTube**, says what YouTube reports (private, removed, the channel's account terminated, or unavailable) and keeps the archived copy.
- Removing a video in Videos moves its file to trash and stops it being downloaded again. If the file, or a folder above it, is moved to trash in the drive, Videos shows the video as **In trash** with **Restore**, and leaves it out of the library until it's restored.
- [AI agents](../agents.md#videos) can search archived videos, read their transcripts and archive new ones for the person who approved them.

## Turning it on and off

Videos is on for everyone after the upgrade that adds it. An administrator can turn it off in **Administration → Videos**. While it's off, Videos is hidden, no downloads run and agents don't see the video tools. Files already archived stay in people's drives.

## Storage planning

- **Large archives belong on host disks.** Video files are big. DevDrive plans for about 1 GB an hour at 720p and 2 GB an hour at 1080p with the default **Compatible** quality, about 8 GB an hour at 4K with **Best available**, and about 60 MB an hour for audio only. The default 50 GB quota fills quickly, so for large channels choose a folder in a writable mounted folder, or raise the person's quota.
- **Downloads are assembled on the blob volume.** Each download is written to `BLOB_ROOT/.youtube/work/<download>` first, then moved into place. A download starts only when the blob volume has at least twice its estimated size plus 1 GB free, and a mounted destination its estimated size plus 1 GB. Otherwise it fails with "There isn't enough storage", and the person can retry once there's room.
- **Limits.** Administrators can cap the size (20 GB by default) and length (12 hours by default) of a single video, and the number of videos downloaded a day across the server (no limit by default).
- **Retention.** Each channel or playlist can keep only the latest N videos, only videos from the last N days, or remove videos N days after they're watched. Removed videos go to trash, so they can be restored until the trash retention period ends.

## Pacing, bot checks and cookies

YouTube limits how much one server downloads. DevDrive downloads 2 videos at a time by default and waits a random 5–20 seconds between downloads and 1 second between requests. Change these in **Administration → Videos → Downloading**; lower is gentler. You can also set a speed limit per download, such as `8M` for 8 MB/s.

If YouTube asks the server to confirm it isn't a bot, or answers "too many requests", every YouTube job pauses: for 1 hour the first time, then 3, 12 and 24 hours if it keeps happening. A successful download resets this. The pause and its reason show in Videos and on the admin page. **Resume now** clears it, but resuming early often makes YouTube stricter.

Some videos need a signed-in account: age-restricted and members-only videos, or any video once YouTube keeps asking for bot checks. To use an account:

1. Use a **separate YouTube account**, not your own. YouTube may restrict or close accounts used for downloading.
2. Sign in to it in a private browser window, open youtube.com, and export its cookies as a Netscape `cookies.txt` file with a cookies.txt browser extension or `yt-dlp --cookies-from-browser`. Then close the private window without signing out, because signing out ends the session the cookies belong to.
3. Upload the file in **Administration → Videos → YouTube cookies**. DevDrive checks its format, stores it in the database and writes it to each download's working directory with permissions `0600`. It's never shown again.

Cookies expire. When age-restricted videos start failing again, export and upload a fresh file. **Remove cookies** deletes them.

## Tool updates and offline servers

YouTube changes often, and yt-dlp versions older than a few weeks stop working. The worker image includes yt-dlp at a pinned version, verified against its published SHA-256 when the image is built. Once a day, and when an administrator clicks **Update now**, the worker checks GitHub for a newer yt-dlp release. It installs one only after:

1. the release's `SHA2-256SUMS` file verifies with `gpgv` against yt-dlp's signing key, which is pinned in the image (`docker/yt-dlp-signing-key.asc`, fingerprint `AC0C BBE6 848D 6A87 3464 AF4E 57CF 6593 3B5A 7581`), and
2. the downloaded binary matches its checksum in that file and runs.

Verified updates are kept in the `tools` volume, so they survive restarts. If an update fails, the worker keeps the version it has and shows the error on the admin page. The admin page also shows the ffmpeg version and the Node.js version yt-dlp uses for YouTube's player challenges, as the worker last recorded them.

- To stop automatic updates but keep **Update now**, untick **Keep the download tools up to date automatically**.
- On servers that can't reach GitHub, set `YOUTUBE_TOOL_UPDATES=0` in `.env` and run `docker compose up -d`. The worker then never contacts GitHub and uses the version in its image. Upgrading DevDrive brings a newer one.

The signing key was taken from yt-dlp's repository when Videos was built. DevDrive can't check it against a second, independent source, so if you need certainty, compare the fingerprint with the one published by the yt-dlp project yourself.

## Troubleshooting

Failed downloads show their reason in **Videos → Downloads**, and the latest failures across the server are listed in **Administration → Videos**.

| Message | What to do |
| --- | --- |
| YouTube asked to confirm this server isn't a bot | Wait for the automatic pause to end. If it keeps happening, lower the pace, and add cookies from a spare account. |
| YouTube is limiting requests from this server | As above. Fewer downloads at once and longer pauses help most. |
| This video is age-restricted / for channel members | Add cookies from an account that can watch it. |
| This video isn't available in this server's country | It can't be downloaded from this server. |
| This video is private / was removed / isn't available | Nothing to do; DevDrive won't retry it. |
| This video hasn't premiered or the stream hasn't ended yet | DevDrive tries again later on its own. |
| This video is larger / longer than the server allows | Raise the limit on the admin page, then **Retry**. |
| There isn't enough storage for this video | Free space on the blob volume or the destination, or raise the quota, then **Retry**. |
| The folder for this video is gone… | The destination was deleted, trashed or unshared. Choose another folder in the channel's settings, then **Retry**. |
| A network problem interrupted the download | DevDrive retries with increasing waits. |
| The download failed (with yt-dlp's message) | Often a sign that yt-dlp is out of date. Check **Download tools** on the admin page for an update error, click **Update now**, then **Retry**. |

A download that makes no progress for 10 minutes is stopped and retried. If the worker restarts in the middle of a download, the download starts again from its queue.
