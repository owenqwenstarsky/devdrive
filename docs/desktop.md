# Desktop packaging

DevDrive has a desktop app for macOS (Apple silicon) and Windows (x64). Both use the shared renderer, a sandboxed preload and a private drive://app origin. The main process handles network credentials, system-browser authorization, file transfers and sync. The local loopback callback is created per attempt. Tokens are encrypted by Electron safeStorage. Use a trusted instance over HTTPS or loopback HTTP for development.

With workspace dependencies installed and the Prisma client generated, the desktop bundle script builds renderer, preload and main with esbuild. The root desktop command invokes electron-builder for macOS, and `pnpm --filter @drive/desktop package:win` does for Windows, on a Windows computer. Packaging may download Electron binaries. Without a Developer ID, the build is signed ad hoc (`identity: '-'` in `apps/desktop/electron-builder.yml`). Set CSC_IDENTITY_AUTO_DISCOVERY=false so it never picks up a certificate from the keychain. An app with no signature over the whole bundle opens as "damaged" after a browser download, so the release workflow checks the signature of the app inside both the zip and the dmg. An ad-hoc signature is not a verified release.

To install a release on a Mac, open the dmg and drag DevDrive to Applications. The first time you open it, macOS says it could not verify DevDrive. Click Done, then go to System Settings → Privacy & Security, click Open Anyway next to the DevDrive message and confirm. After that it opens normally. You can instead clear the download flag with `xattr -dr com.apple.quarantine /Applications/DevDrive.app`.

For a separately approved release, use a dedicated signing environment with Developer ID credentials, hardened runtime, reviewed entitlements and Apple notarization. Verify the signature, stapled ticket and clean-machine installation. Keep signing secrets outside the repository and shell history. A Linux packaging profile is future work.

## Windows

To install a release, run `DevDrive-Setup-<version>-x64.exe`. It installs for you alone, in `%LOCALAPPDATA%\Programs\devdrive`, without questions or an administrator. The installer isn't signed, so a downloaded copy shows "Windows protected your PC". Click More info, then Run anyway. A PC with Smart App Control turned on blocks unsigned apps completely, and only a code-signing certificate would change that. Windows 11 on ARM runs the app through emulation. Uninstall it from Settings → Apps. That keeps the user data folder, `%APPDATA%\devdrive`, with your sign-ins and unsent drafts, and your synced files.

The app works as it does on a Mac, with these differences:

- **Window.** The app draws its own title bar, and Windows draws its minimize, maximize and close buttons over the right end. Closing the window leaves DevDrive in the system tray. Click the tray icon to open the window and right-click it for the menu. Opening DevDrive again from the Start menu shows the running copy instead of starting a second one.
- **Names.** Windows can't store names with `< > : " / \ | ? *`, names that end in a dot or a space, or device names such as `CON` and `NUL.txt`. Sync leaves those files and folders alone, and its status says how many it skipped. `desktop.ini` and `Thumbs.db` aren't synced.
- **Files in use.** Windows doesn't let anyone replace a file another program has open. Such a file counts as needing review and is tried again at the next sync. Other files carry on.
- **Watching.** Windows also reports files being read, so changes made during a sync, or within a second after it, wait for the sync that runs every minute.
- **Updates and AI agents.** See the sections below.

`apps/desktop/electron-builder.yml` has the installer settings. The build passes `extraMetadata.name=devdrive`, which names the install and user data folders, so changing it would strand existing installs. Pull requests build an installer too: download `desktop-windows-x64` from the CI run to try a change before merging. That build has no release number, so it never offers updates.

The pull request job also runs what only real Windows can answer. `apps/desktop/src/windows.system.test.ts` runs stand-ins for Claude Code and Codex through `cmd.exe` and in a console window, and tries to replace a file another program has open. It is skipped on other systems. `.github/actions/package-windows/check.ps1` then installs the app, opens it, closes it to the tray, starts a second copy, updates it while it runs and uninstalls it. Pictures of the window are in the `windows-screenshots` download. Release builds only install, update and uninstall, without opening the app.

## Several servers

The app can stay signed in to more than one server and shows one of them at a time. Every server has a name you choose when you add it: at most 60 characters, and different from your other servers' names regardless of case. The account menu lists your servers with the one shown checked. Click another to switch to it. **Add server…** signs in to another server through the browser, and **Manage servers…** renames servers or signs out of them. Signing in again to a server you already have replaces that sign-in and its name and keeps its place in the list.

- **Switching.** Switching, adding a server and signing out of the shown one all reload the window. The server changes only when the new page loads, after the "Leave with unsaved changes?" question if there is one. Choosing Stay keeps the current server, so an open editor never sends one server's changes to another. The logic is in `switchTo` and `applySwitch` in `apps/desktop/src/main.ts`.
- **Signing out.** Sign out in the account menu signs out of the shown server (it reads "Sign out of <name>" when there are several) and moves to the next server, or to the Connect screen when none is left. Signing out of another server in Manage servers leaves the window alone.
- **Sync.** Only the shown server syncs. Other servers' folders under `~/DevDrive` stay as they are until you switch back to that server. Switching, adding a server while another is shown, or signing out of the shown server waits for a running sync to finish. The menu bar tooltip and sync notifications name the server that is syncing.
- **Expired sign-ins.** When the shown server no longer accepts its sign-in, the Connect screen fills in that server's address and name and offers your other servers.
- **Storage.** Every server's refresh token, address and name, and which server is shown, live in one file, `servers`, in the user data folder, encrypted with Electron safeStorage. Apps from before this feature kept a single sign-in in `credentials`. The first start of a newer app moves it into `servers`, deletes the old file and asks you to name that server before anything else opens. Going back to an older app signs you out. Sign in again and your synced folders and offline drafts are picked up again, because they are stored per server and account.
- **AI agents.** Claude Code and Codex keep one `devdrive` server each. Settings › AI agents sets it up for the server the window shows, and setting it up from another server replaces it.

## Updates

CI publishes the app to GitHub Releases on every green push to `master`. For macOS, each release has `DevDrive-<version>-arm64.dmg` for first installs, `DevDrive-<version>-arm64.zip` for updates, and `latest-mac.json` with the version and each file's size and SHA-256. For Windows it has `DevDrive-Setup-<version>-x64.exe` for both, and `latest-win.json`. The Mac app is signed ad hoc, not with a Developer ID, so the first install needs Open Anyway as described above. Updates the app installs itself don't: it downloads them without the quarantine flag and clears it from the new copy. Because each build has a new ad-hoc signature, macOS may ask once after an update to let DevDrive use its saved sign-in from the keychain; choose Always Allow.

A release build checks its manifest, `releases/latest/download/latest-mac.json` or `latest-win.json`, 15 seconds after starting and every six hours. The menu bar or tray icon shows the version and offers Check for Updates at any time.

1. When a newer release exists, the app asks: Update, What’s New, or Later. Later doesn't ask again for that version until you choose Update to <version> in the menu bar or a newer release appears. Nothing downloads before you choose Update.
2. It downloads the ZIP into `updates` in the user data folder and refuses it unless the size and SHA-256 match `latest-mac.json`. Then it unpacks the ZIP with `ditto` and checks that the bundle is DevDrive and has the expected version.
3. It asks to Restart Now or Later. Later installs the update the next time you quit. Quitting still asks about unsaved changes first, and choosing Stay cancels the restart.
4. After the app quits, a small helper moves the old bundle aside and moves the new one in. If the move fails, it puts the old bundle back. Then it clears the quarantine flag and, for Restart Now, opens the app. Its output goes to `updates/install.log`.

On Windows, steps 2 and 4 differ (`apps/desktop/src/updaterWindows.ts`). The app downloads the installer and checks its size and SHA-256. After the app quits, the installer runs silently, replaces the app in its folder and, for Restart Now, opens it. Windows shows no warning for it, because the app downloads it without the mark browsers add.

Settings › Desktop app updates without waiting for that question. It shows the running version and when the app last checked, and its Check for Updates button looks for a release without any dialog. When one exists, Update downloads and verifies it as in step 2 with a progress bar on the page, and Restart to Update replaces the app as in step 4. If you leave without restarting, the update installs the next time you quit. Problems, such as a failed download or a copy that can't replace itself, appear on the page instead of in an alert. The menu bar and the background check share this state, so an update started in one place shows in the other.

The app can't replace itself when it is running from the disk image or from a translocated copy (opened from Downloads without moving it), or when its folder isn't writable. In those cases it offers the release page instead. Move DevDrive to Applications and update from there. On Windows, only a copy set up by the installer updates itself.

The app also compares itself with the server it shows through `GET /api/v1/version`, at the periodic check and after switching servers. If the server needs a newer app, it offers to check for updates. If the app needs a newer server, it tells you to ask the server's administrator. Each warning appears once per server and version while the app runs. Development builds (`app.isPackaged` false) skip automatic checks and these warnings.

Select folders only after checking the account and destination. Local files inside selected paths can upload. The root is ~/DevDrive followed by a per-account directory. Mounted folders sync beside My Drive folders under the mount's name; they upload only where the person is an Editor of a writable mount, and an offline mount or one with sync turned off waits without touching local copies (see [Mounted folders](self-hosting/mounted-folders.md#desktop-sync)). The client compares hashes and server revision IDs. Hidden files and Git internals are skipped. Do not point a second sync product at these paths.

The editors keep unsaved work in an offline cache so a crash, a lost connection or a quit before saving does not lose changes. The cache lives under the app's user data folder in `editor-cache`, separated by server and account (both hashed), one file per file being edited. Only the renderer for the private app origin can use it. An entry is at most 8 MB, at most 16 editor sessions are kept per file, and an account's cache is capped at 200 MB. Over the cap, writing to the cache fails with a "cache is full" error that the editor reports, and the changes stay in the open editor. A corrupt entry is set aside with a `.corrupt` suffix instead of being loaded. Entries are removed once the server confirms the changes or the person discards them. Signing out does not delete them, so unsent work survives until the same account signs in to the same server again. The cache holds document content, so treat the user data folder as private data. Live editing and review requests travel through the same authenticated proxy as other API calls.

The window only ever shows the app at drive://app. The decisions live in `apps/desktop/src/policy.ts` and have unit tests.

- **Permissions.** Only the main frame of the main window gets permissions: writing to the clipboard (copy buttons and links), reading it (paste from the Sheets menu) and full screen (presenting slides, video previews). Everything else is denied, including notifications, camera, microphone, screen capture, pointer lock and window placement.
- **Links and windows.** Web, mail and phone links open in the default browser or mail app, never inside DevDrive. Other schemes are refused. The only extra window is the Slides presenter view, which gets no permissions and no access to the desktop bridge. Links to app pages open in the main window.
- **Downloads.** Download buttons and the PDF viewer's save button download through the authenticated proxy and ask where to save. Exports the editors build (CSV, Markdown, Office files, slide images) use the normal save dialog. Other downloads are cancelled.
- **Unsaved changes.** Quitting, signing out or opening another page while changes are not yet stored on the server or this computer asks before leaving.
- **Proxy.** Only `/api/v1/` and `/api/collab/` are forwarded to the server the window shows, with the byte range, content type and accept headers. Responses are sandboxed, except inline PDFs so the preview can show them. When the instance can't be reached, requests fail the way they do in a browser that is offline, so the editors keep changes and retry. Only rejected credentials ask you to sign in again.
- **Page policy.** Images may come from the app, `data:` and `blob:` URLs, and HTTPS addresses (images linked by URL in documents). Everything else is limited to the app itself.

## AI agents

Settings → AI agents sets up Claude Code and Codex on this computer (see [AI agents](agents.md) for what agents can do). The main process does the work in `apps/desktop/src/agents.ts`. The pure rules are in `agentsPolicy.ts`, and the commands are shared with the web page in `packages/contracts/src/agents.ts`.

- **Finding the agents.** Apps opened from the Finder don't get the `PATH` from your shell profile. So the app asks your login shell (`$SHELL -ilc`, 5-second limit) to print `PATH` between markers, and adds its own `PATH` and the usual install folders: `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`, `~/.bun/bin` and `~/.volta/bin`. It runs the first `claude` and `codex` executables it finds with that `PATH`, so scripts that start with `#!/usr/bin/env node` work. Press Check again after installing one.
- **On Windows.** The rules are in `agentsWindows.ts`. The app reads your `PATH` from the registry (`HKCU\Environment`), so it also finds an agent installed while DevDrive was running. It adds its own `PATH` and the usual folders: `~\.local\bin`, `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`, WinGet, npm, pnpm, Volta, Bun and Scoop. It looks for `.exe` files, then `.cmd` files, which npm installs. Windows runs `.cmd` files only through `cmd.exe`, so the app refuses a server address with any character `cmd.exe` could act on.
- **What it runs.** The programs are started directly with fixed arguments, never through a shell (except `.cmd` files on Windows, described above). The only value that varies is the server address, which the main process reads from the signed-in server's `/.well-known/oauth-protected-resource/mcp`. It accepts only plain http(s) addresses without credentials, a query or a fragment, and never takes the address from the page.

  | Step | Claude Code | Codex |
  | --- | --- | --- |
  | Status | `claude --version`; reads `mcpServers.devdrive` from `~/.claude.json` (read only) | `codex --version`; `codex mcp get devdrive --json` |
  | Set up | `claude mcp add --transport http --scope user devdrive <url>` | `codex mcp add devdrive --url <url>` |
  | Sign in | `claude mcp login devdrive` | `codex mcp login devdrive` |
  | Remove | `claude mcp logout devdrive`, then `claude mcp remove devdrive --scope user` | `codex mcp logout devdrive`, then `codex mcp remove devdrive` |

  Set up removes an existing `devdrive` server first when it points elsewhere. Every other command may run for up to 20 seconds.
- **Asking first.** Set up and Remove ask in a native dialog the page can't answer for you. Status and Cancel never change anything.
- **One step at a time.** While a step runs, others are refused with "Wait for the current step to finish". Sign in waits up to five minutes for the browser. Cancel stops it, and only the sign-in on its own card. Claude Code signs in only in a terminal: on a Mac the app gives it a hidden one, and on Windows a console window opens and closes when the sign-in ends.
- **Sign-in status.** Codex reports whether it holds a DevDrive sign-in. Claude Code keeps its sign-in in the keychain and checking it would connect to the server, so the app never runs `claude mcp get`. Its card shows Connected when the server lists a connected agent named like Claude.
- **Older servers.** When the server is older than AI agent support, the page isn't shown. When agents are turned off on it, the page says so.
