# Desktop packaging

The macOS package uses the shared renderer, a sandboxed preload and a private drive://app origin. The main process handles network credentials, system-browser authorization, file transfers and sync. The local loopback callback is created per attempt. Tokens are encrypted by Electron safeStorage. Use a trusted instance over HTTPS or loopback HTTP for development.

With workspace dependencies installed and the Prisma client generated, the desktop bundle script builds renderer, preload and main with esbuild. The root desktop command invokes electron-builder for macOS. Packaging may download Electron binaries. For a local unsigned artifact disable automatic certificate discovery with CSC_IDENTITY_AUTO_DISCOVERY=false. Never distribute an unsigned development artifact as a verified release.

For a separately approved release, use a dedicated signing environment with Developer ID credentials, hardened runtime, reviewed entitlements and Apple notarization. Verify the signature, stapled ticket and clean-machine installation. Keep signing secrets outside the repository and shell history. Windows and Linux packaging profiles and automatic updates are future work.

Select folders only after checking the account and destination. Local files inside selected paths can upload. The root is ~/DevDrive followed by a per-account directory. The client compares hashes and server revision IDs. Hidden files and Git internals are skipped. Do not point a second sync product at these paths.
