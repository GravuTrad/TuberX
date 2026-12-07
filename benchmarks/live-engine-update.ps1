$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
New-Item -ItemType Directory -Force validation | Out-Null
$env:TUBERX_USER_DATA = Join-Path $env:RUNNER_TEMP 'tuberx-live-engine'
$env:TEST_BIN = Join-Path $env:TUBERX_USER_DATA 'bin'
$env:TEST_OLD_ID = [guid]::NewGuid().ToString()
$pointer = Join-Path $env:TEST_BIN 'yt-dlp.active.json'
$oldDir = Join-Path $env:TEST_BIN "yt-dlp-versions/$env:TEST_OLD_ID"
New-Item -ItemType Directory -Force $oldDir | Out-Null
@{settings=@{settingsVersion=14;autoUpdateEngine=$false;updateCheckEvery='never';potHelper='off';destination=(Join-Path $env:TUBERX_USER_DATA 'downloads')}} |
  ConvertTo-Json -Depth 4 | Set-Content (Join-Path $env:TUBERX_USER_DATA 'settings.json')
# Use real upstream release assets, not fake binaries or a mocked update endpoint.
$releases = @(gh api 'repos/yt-dlp/yt-dlp/releases?per_page=20' | ConvertFrom-Json | Where-Object { !$_.prerelease -and !$_.draft -and ($_.assets.name -contains 'yt-dlp_win.zip') -and ($_.assets.name -contains 'SHA2-256SUMS') })
if ($releases.Count -lt 2) { throw 'Need two stable releases' }
$old = $releases[1]
$env:TEST_OLD_VERSION = $old.tag_name
$env:TEST_LATEST_VERSION = $releases[0].tag_name
gh release download $old.tag_name -R yt-dlp/yt-dlp -p yt-dlp_win.zip -p SHA2-256SUMS -D validation
$line = Get-Content validation/SHA2-256SUMS | Where-Object { $_ -match '^([a-fA-F0-9]{64})\s+\*?yt-dlp_win\.zip$' } | Select-Object -First 1
if (!$line -or ($line.Split(' ')[0] -ne (Get-FileHash validation/yt-dlp_win.zip -Algorithm SHA256).Hash)) { throw 'Old release checksum mismatch' }
$asset = $old.assets | Where-Object name -eq 'yt-dlp_win.zip'
if ($asset.digest -and ($asset.digest -ne ('sha256:'+(Get-FileHash validation/yt-dlp_win.zip -Algorithm SHA256).Hash.ToLowerInvariant()))) { throw 'Old API digest mismatch' }
tar -xf validation/yt-dlp_win.zip -C $oldDir
Remove-Item validation/yt-dlp_win.zip
$oldExe = Join-Path $oldDir 'yt-dlp.exe'
if ((& $oldExe --version | Select-Object -First 1) -ne $env:TEST_OLD_VERSION) { throw 'Seed release not executable' }
$oldHash = (Get-FileHash $oldExe -Algorithm SHA256).Hash
[IO.File]::WriteAllText($pointer, (@{schema=1;active=$env:TEST_OLD_ID} | ConvertTo-Json -Compress))
$exe = (Resolve-Path app/TuberX.exe).Path
$log = Join-Path $env:TUBERX_USER_DATA 'logs/engine.log'
function Launch {
  Start-Process $exe -ArgumentList '--remote-debugging-port=9334' -PassThru | Out-Null
}
function StopApp {
  Get-Process -Name TuberX -ErrorAction SilentlyContinue | ForEach-Object { if ($_.MainWindowHandle -ne 0) { [void]$_.CloseMainWindow() } }
  Start-Sleep -Seconds 2
  Get-Process -Name TuberX -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}
function Phase($phase) {
  bun benchmarks/live-engine-cdp.ts $phase | Tee-Object -FilePath "validation/$phase.txt"
  if ($LASTEXITCODE -ne 0) { throw "Phase failed: $phase" }
}
try {
  Launch
  Phase 'initial'
  $before = [IO.File]::ReadAllText($pointer)
  $lock = [IO.File]::Open($pointer, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try { Phase 'locked' } finally { $lock.Dispose() }
  if ([IO.File]::ReadAllText($pointer) -ne $before) { throw 'Failed activation changed pointer' }
  if ((Get-FileHash $oldExe -Algorithm SHA256).Hash -ne $oldHash) { throw 'Failed activation changed old executable' }
  if (@(Get-ChildItem (Join-Path $env:TEST_BIN 'yt-dlp-versions') -Directory).Count -ne 1) { throw 'Failed activation left a candidate generation' }
  Write-Host 'PASS: locked pointer, old generation preserved, unsuccessful candidate cleaned'
  Phase 'update'
  $active = Get-Content $pointer -Raw | ConvertFrom-Json
  if ($active.active -eq $env:TEST_OLD_ID -or $active.previous -ne $env:TEST_OLD_ID) { throw 'Wrong active/previous pointer' }
  $newDir = Join-Path $env:TEST_BIN "yt-dlp-versions/$($active.active)"
  $newExe = Join-Path $newDir 'yt-dlp.exe'
  if ((& $newExe --version | Select-Object -First 1) -ne $env:TEST_LATEST_VERSION) { throw 'New generation cannot execute' }
  if ((Get-FileHash $oldExe -Algorithm SHA256).Hash -ne $oldHash -or (& $oldExe --version | Select-Object -First 1) -ne $env:TEST_OLD_VERSION) { throw 'Previous generation not usable' }
  Copy-Item $pointer validation/activated-pointer.json
  StopApp
  Launch
  Phase 'restart'
  Phase 'unchanged'
  StopApp
  # Real runtime fault: remove the active PyInstaller dependency directory, leaving exe present.
  Rename-Item (Join-Path $newDir '_internal') '_internal-broken'
  Launch
  Phase 'rollback'
  $recovered = Get-Content $pointer -Raw | ConvertFrom-Json
  if ($recovered.active -ne $env:TEST_OLD_ID -or $recovered.previous) { throw 'Rollback pointer not restored' }
  Copy-Item $pointer validation/recovered-pointer.json
  StopApp
  Launch
  Phase 'rollback-restart'
  Write-Host 'PASS: live update, restart, no-op update, confirmed runtime failure, rollback and restart'
} finally {
  StopApp
  if (Test-Path $log) { Copy-Item $log validation/engine.log }
  if (Test-Path $pointer) { Copy-Item $pointer validation/final-pointer.json }
}
