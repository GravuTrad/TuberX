$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$report = Join-Path $root 'validation'
$variant = $env:VARIANT
$profile = Join-Path $env:RUNNER_TEMP "TuberX-split-$variant"
New-Item -ItemType Directory -Force $profile | Out-Null
$env:TUBERX_USER_DATA = $profile
$env:TUBERX_BENCH_TRACE = '1'
$update = if ($variant -eq 'zip') { 'launch' } else { 'never' }
@{settings=@{settingsVersion=14;autoUpdateEngine=$false;updateCheckEvery=$update;potHelper='off';destination=(Join-Path $profile 'downloads')}} |
  ConvertTo-Json -Depth 4 | Set-Content (Join-Path $profile 'settings.json')
$fixture = Join-Path $env:RUNNER_TEMP 'split-fixture.cjs'
@'
const { DatabaseSync } = require('node:sqlite')
const { createServer } = require('node:http')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
if (process.argv[2] === 'serve') {
  const data = readFileSync(process.argv[3])
  createServer((req,res) => {
    res.setHeader('Content-Type','video/mp4')
    res.setHeader('Content-Length', data.length)
    res.end(req.method === 'HEAD' ? undefined : data)
  }).listen(18881,'127.0.0.1')
} else {
  const db = new DatabaseSync(join(process.env.TUBERX_USER_DATA,'tuberx.db'))
  if (process.argv[2] === 'seed') {
    db.exec('CREATE TABLE queue (id TEXT PRIMARY KEY,url TEXT NOT NULL,added_at INTEGER NOT NULL,status TEXT NOT NULL,format_id TEXT,destination TEXT NOT NULL,media_json TEXT,output_path TEXT,error TEXT,position INTEGER NOT NULL DEFAULT 0)')
    const insert = db.prepare('INSERT INTO queue (id,url,added_at,status,destination,position) VALUES (?,?,?,?,?,?)')
    for(let i=0;i<3;i++) insert.run('bench-'+i,'http://127.0.0.1:18881/clip-'+i+'.mp4',Date.now(),'fetching',join(process.env.TUBERX_USER_DATA,'downloads'),i)
  } else console.log(JSON.stringify(db.prepare('SELECT id,status,media_json IS NOT NULL AS has_media,error FROM queue ORDER BY position').all()))
  db.close()
}
'@ | Set-Content $fixture -Encoding utf8
$server = $null
if ($variant -eq 'zip') {
  $archive = @(Get-ChildItem candidate/release-zip/TuberX-Portable-ZIP-*.zip)
  if ($archive.Count -ne 1) { throw 'Expected one named ZIP' }
  $sum = ((Get-Content "$($archive[0].FullName).sha256" -Raw).Trim() -split '\s+')[0]
  if ((Get-FileHash $archive[0].FullName -Algorithm SHA256).Hash -ne $sum) { throw 'ZIP checksum mismatch' }
  $dest = Join-Path $env:RUNNER_TEMP 'extracted-tuberx'
  Expand-Archive $archive[0].FullName -DestinationPath $dest
  $executables = @(Get-ChildItem $dest -Recurse -Filter TuberX.exe)
  if ($executables.Count -ne 1) { throw 'Expected one extracted executable' }
  $exe = $executables[0].FullName
  Copy-Item "$($archive[0].FullName).sha256" $report
} else {
  $exe = (Resolve-Path candidate/release/win-unpacked/TuberX.exe).Path
}
if ($variant -eq 'queue') {
  $sample = Join-Path $env:RUNNER_TEMP 'split-clip.mp4'
  & candidate/release/win-unpacked/resources/bin/ffmpeg.exe -hide_banner -loglevel error -y -f lavfi -i 'color=c=black:s=160x90:r=5' -t 1 -c:v libx264 -pix_fmt yuv420p $sample
  node $fixture seed
  $server = Start-Process node -ArgumentList @($fixture,'serve',$sample) -PassThru
  Start-Sleep -Seconds 1
  Invoke-WebRequest http://127.0.0.1:18881/check.mp4 -Method Head | Out-Null
}
$log = Join-Path $profile 'logs/engine.log'
$trace = Join-Path $profile 'spawn-trace.log'
try {
  $trials = if ($variant -eq 'cache') { @(1,2) } else { @(1) }
  foreach ($trial in $trials) {
    foreach ($f in @($log,$trace)) { if (Test-Path $f) { Remove-Item $f } }
    $p = Start-Process -FilePath $exe -PassThru
    try {
      $watch = [Diagnostics.Stopwatch]::StartNew()
      $ready = $false
      while ($watch.Elapsed.TotalSeconds -lt 90) {
        if ((Test-Path $log) -and (@(Get-Content $log) -match '\[app\] first paint')) { $ready = $true; break }
        Start-Sleep -Milliseconds 100
      }
      if (!$ready) { throw 'No first paint marker' }
      Start-Sleep -Seconds 22
    } finally {
      Get-Process -Name TuberX -ErrorAction SilentlyContinue | ForEach-Object { if ($_.MainWindowHandle -ne 0) { [void]$_.CloseMainWindow() } }
      Start-Sleep -Seconds 2
      Get-Process -Name TuberX -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
      if (Test-Path $log) { Copy-Item $log (Join-Path $report "$variant-$trial-engine.log") }
      if (Test-Path $trace) { Copy-Item $trace (Join-Path $report "$variant-$trial-trace.jsonl") }
    }
    $lines = @(Get-Content $log)
    if ($lines -match 'uncaught:|renderer gone:|GPU process gone:|page failed to load:') { throw 'Fatal application event' }
    $events = @()
    if (Test-Path $trace) { $events = @(Get-Content $trace | ForEach-Object { ConvertFrom-Json $_ }) }
    if ($variant -eq 'queue') {
      $signal = $lines | Where-Object { $_ -match '\[bench\] renderer frame signal' } | Select-Object -First 1
      if (!$signal) { throw 'Missing explicit renderer readiness signal' }
      $at = [DateTimeOffset]::Parse(($signal -split ' ')[0]).ToUnixTimeMilliseconds()
      $metadata = @($events | Where-Object kind -eq 'metadata')
      $states = @(ConvertFrom-Json ((node $fixture report) -join "`n"))
      $states | ConvertTo-Json -Depth 4 | Tee-Object -FilePath (Join-Path $report 'queue-states.json')
      if ($metadata.Count -ne 3 -or @($metadata | Where-Object { $_.at -lt $at }).Count -ne 0 -or @($states | Where-Object { $_.status -eq 'ready' -and $_.has_media -eq 1 }).Count -ne 3) { throw 'Queue recovery invariant failed' }
      Write-Host 'PASS: 3 metadata requests, zero before renderer frame signal, all 3 restored'
    } elseif ($variant -eq 'cache') {
      $versions = @($events | Where-Object kind -eq 'version')
      $expected = if ($trial -eq 1) { 4 } else { 0 }
      $line = $lines | Where-Object { $_ -match '\[bench\] concurrent callers:' } | Select-Object -First 1
      if (!$line) { throw 'Concurrent checks did not finish' }
      $checks = ConvertFrom-Json -NoEnumerate ($line -replace '^.*\[bench\] concurrent callers: ', '')
      if (!$checks[0].ok -or !$checks[1].ok -or @($checks[2] | Where-Object { !$_.ok }).Count -ne 0) { throw 'Tool checks did not succeed' }
      if ($versions.Count -ne $expected) { throw "Expected $expected version starts; observed $($versions.Count)" }
      Write-Host "PASS: trial $trial concurrent direct/batch checks: $($versions.Count) version starts"
    } else {
      if (!($lines -match 'install mode: manual \(unsupported\)')) { throw 'ZIP was not recognized as manual-update distribution' }
      Write-Host 'PASS: actual ZIP extracted, launched and recognized as manual update mode'
    }
  }
} finally {
  if ($server -and !$server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
}
