# Installs, updates and uninstalls the packaged app on the runner, and checks what
# apps/desktop/src/updaterWindows.ts relies on. With -Open it also starts the app: the window must
# appear, closing it must leave the app running, a second copy must hand over to the first, and an
# update must replace the running app and reopen it. Pictures of the window go to -Pictures.
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Version,
  [switch] $Open,
  [string] $Pictures
)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'Programs\devdrive'
$app = Join-Path $folder 'DevDrive.exe'
$uninstall = Join-Path $folder 'Uninstall DevDrive.exe'

function Wait-Until([string] $what, [scriptblock] $check, [int] $seconds = 60) {
  for ($i = 0; $i -lt $seconds * 2; $i++) {
    $found = & $check
    if ($found) { return $found }
    Start-Sleep -Milliseconds 500
  }
  throw "Gave up waiting for: $what"
}
function Install([string[]] $flags) {
  $run = Start-Process $Setup -ArgumentList $flags -PassThru
  $null = $run.Handle # Keeps the exit code readable.
  # Not Start-Process -Wait, which would also wait for the app the installer opens.
  if (-not $run.WaitForExit(180000)) { throw "The installer ($flags) did not finish" }
  if ($run.ExitCode -ne 0) { throw "The installer ($flags) ended with $($run.ExitCode)" }
  foreach ($file in $app, $uninstall, (Join-Path $folder 'resources\app.asar')) {
    if (-not (Test-Path $file)) { throw "The installer ($flags) left no $file" }
  }
  $found = (Get-Item $app).VersionInfo.ProductVersion
  if (-not $found.StartsWith(($Version -split '-')[0])) { throw "Installed $found, not $Version" }
  Write-Host "Installed $found with $flags"
}
# The app's process with a visible window. The window must be the app's own: an error at startup
# would show a dialog with another title.
function Get-Window {
  $shown = Get-Process DevDrive -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
  if ($shown -and $shown[0].MainWindowTitle -and $shown[0].MainWindowTitle -ne 'DevDrive') {
    throw "Unexpected window: $($shown[0].MainWindowTitle)"
  }
  $shown | Where-Object { $_.MainWindowTitle -eq 'DevDrive' } | Select-Object -First 1
}
function Save-Picture([Diagnostics.Process] $process, [string] $name) {
  if (-not $Pictures) { return }
  $null = New-Item -ItemType Directory -Force $Pictures
  # The runner's screen is smaller than the app's first window, so fit it on.
  $null = [Win32.Window]::MoveWindow($process.MainWindowHandle, 0, 0, 1000, 700, $true)
  $null = [Win32.Window]::SetForegroundWindow($process.MainWindowHandle)
  Start-Sleep 4
  $image = [Drawing.Bitmap]::new(1000, 700)
  $canvas = [Drawing.Graphics]::FromImage($image)
  $canvas.CopyFromScreen(0, 0, 0, 0, $image.Size)
  $image.Save((Join-Path $Pictures "$name.png"))
  $canvas.Dispose()
  $image.Dispose()
}

Install '/S'
if ($Open) {
  Add-Type -AssemblyName System.Drawing
  Add-Type -Namespace Win32 -Name Window -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr window, int x, int y, int width, int height, bool repaint);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
'@
  $null = Start-Process $app
  $first = Wait-Until 'the window to open' { Get-Window }
  Save-Picture $first 'opened'

  $null = $first.CloseMainWindow()
  $null = Wait-Until 'the window to hide' { -not (Get-Window) } 20
  $first.Refresh()
  if ($first.HasExited) { throw 'Closing the window ended the app' }
  Write-Host 'Closing hides the window and keeps the app running'

  $second = Start-Process $app -PassThru
  if (-not $second.WaitForExit(30000)) { throw 'A second copy kept running' }
  $shown = Wait-Until 'the first copy to show its window' { Get-Window } 20
  if ($shown.Id -ne $first.Id) { throw 'Another copy opened the window' }
  Write-Host 'A second copy hands over to the first'

  Install '--updated', '/S', '--force-run'
  $updated = Wait-Until 'the updated app to open' { Get-Window | Where-Object { $_.Id -ne $first.Id } }
  if (-not $first.HasExited) { throw 'The old version is still running after the update' }
  Save-Picture $updated 'updated'
  Write-Host 'An update replaces the running app and reopens it'
  Get-Process DevDrive -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $null = Wait-Until 'the app to end' { -not (Get-Process DevDrive -ErrorAction SilentlyContinue) } 20
} else {
  Install '--updated', '/S'
}
# The uninstaller continues from a temporary copy of itself, so wait for the app to go.
$null = Start-Process $uninstall -ArgumentList '/S'
$null = Wait-Until 'the uninstaller to remove the app' { -not (Test-Path $app) }
Write-Host 'Uninstalled'
