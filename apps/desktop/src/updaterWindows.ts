// The Windows half of the desktop updater (see updater.ts). The release workflow publishes an NSIS
// installer and a latest-win.json manifest. The app downloads the installer, checks its size and
// SHA-256, and runs it silently once the app quits. The installer waits for the app to close,
// replaces it in its own folder and, when asked to, opens the new version.
import { spawn } from 'node:child_process'
import { access, constants, mkdir } from 'node:fs/promises'
import { win32 } from 'node:path'
import { z } from 'zod'
import { RELEASE_REPO } from '../../../packages/contracts/src/version'
import { asset, clearUpdates, download, ReleaseFields, type Blocker, type Releases } from './updater'

const ManifestSchema = z
  .object({ ...ReleaseFields, exe: asset(/^DevDrive-Setup-[0-9.]+-x64\.exe$/) })
  .refine(
    (m) => m.exe.name === `DevDrive-Setup-${m.version}-x64.exe`,
    'Installer does not match the version',
  )
export type WindowsManifest = z.infer<typeof ManifestSchema>
export const WINDOWS_RELEASES: Releases<WindowsManifest> = {
  url: `https://github.com/${RELEASE_REPO}/releases/latest/download/latest-win.json`,
  parse: (value) => ManifestSchema.parse(value),
}

/** Why this copy of the app can't update itself, or null when it can. */
export function windowsBlocker(input: {
  packaged: boolean
  installed: boolean
  writable: boolean
}): Blocker | null {
  if (!input.packaged) return 'development'
  // A copied folder would stay as it is while the installer set up another one.
  if (!input.installed) return 'uninstalled'
  if (!input.writable) return 'readonly'
  return null
}

/** The real download and install steps, for main.ts. */
export function windowsSteps(input: { root: string; get: typeof fetch; execPath: string }) {
  const { root, get } = input
  const folder = win32.dirname(input.execPath)
  const can = (path: string, mode: number) =>
    access(path, mode).then(
      () => true,
      () => false,
    )
  const cleanup = () => clearUpdates(root)
  return {
    cleanup,
    /** Whether the installer put this copy here: it leaves its uninstaller beside the app. */
    installed: () => can(win32.join(folder, 'Uninstall DevDrive.exe'), constants.F_OK),
    writable: () => can(folder, constants.W_OK),
    async prepare(manifest: WindowsManifest, progress: (fraction: number) => void) {
      await cleanup()
      const dir = win32.join(root, manifest.version)
      await mkdir(dir, { recursive: true })
      const exe = win32.join(dir, manifest.exe.name)
      await download(get, manifest.version, manifest.exe, exe, progress)
      return exe
    },
    /** Synchronous, because it runs as the app exits. */
    install(exe: string, relaunch: boolean) {
      const args = ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])]
      const child = spawn(exe, args, {
        // Not the app's own folder, which the installer has to replace.
        cwd: win32.dirname(exe),
        detached: true,
        stdio: 'ignore',
      })
      // An installer that can't start leaves the current version in place, offered again next time.
      child.on('error', () => {})
      child.unref()
    },
  }
}
