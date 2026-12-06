$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$report = Join-Path $root 'stress-report'
$fixture = Join-Path $env:RUNNER_TEMP 'tuberx-bench-fixture.cjs'
@'
const { DatabaseSync } = require('node:sqlite')
const { createServer } = require('node:http')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
if (process.argv[2] === 'serve') {
  const data = readFileSync(process.argv[3])
  createServer((req, res) => {
    res.setHeader('Content-Type', 'video/mp4')
    res.setHeader('Content-Length', data.length)
    res.end(req.method === 'HEAD' ? undefined : data)
  }).listen(18881, '127.0.0.1')
} else {
  const db = new DatabaseSync(join(process.env.TUBERX_USER_DATA, 'tuberx.db'))
  if (process.argv[2] === 'seed') {
    db.exec('CREATE TABLE queue (id TEXT PRIMARY KEY,url TEXT NOT NULL,added_at INTEGER NOT NULL,status TEXT NOT NULL,format_id TEXT,destination TEXT NOT NULL,media_json TEXT,output_path TEXT,error TEXT,position INTEGER NOT NULL DEFAULT 0)')
    const insert = db.prepare('INSERT INTO queue (id,url,added_at,status,destination,position) VALUES (?,?,?,?,?,?)')
    for (let i=0;i<3;i++) insert.run('bench-'+i,'http://127.0.0.1:18881/clip-'+i+'.mp4',Date.now(),'fetching',join(process.env.TUBERX_USER_DATA,'downloads'),i)
  } else console.log(JSON.stringify(db.prepare('SELECT id,status,media_json IS NOT NULL AS has_media,error FROM queue ORDER BY position').all()))
  db.close()
}
'@ | Set-Content $fixture -Encoding utf8
$sample = Join-Path $env:RUNNER_TEMP 'tuberx-bench-clip.mp4'
& "$root/v2/release/win-unpacked/resources/bin/ffmpeg.exe" -hide_banner -loglevel error -y -f lavfi -i 'color=c=black:s=160x90:r=5' -t 1 -c:v libx264 -pix_fmt yuv420p $sample
if ($LASTEXITCODE -ne 0) { throw 'Fixture encoding failed' }
$server = Start-Process node -ArgumentList @($fixture,'serve',$sample) -PassThru
function Marker($lines, $pattern) {
  $line = $lines | Where-Object { $_ -match $pattern } | Select-Object -First 1
  if ($line -and $line -match '^(\S+) ') { return [DateTimeOffset]::Parse($Matches[1]) }
  return $null
}
function Delta($start, $end) {
  if ($null -eq $start -or $null -eq $end) { return $null }
  [math]::Round(($end - $start).TotalMilliseconds)
}
$results = [Collections.Generic.List[object]]::new()
try {
  Start-Sleep -Seconds 1
  Invoke-WebRequest http://127.0.0.1:18881/check.mp4 -Method Head | Out-Null
  $orders = @(@('baseline','v2','v3'), @('v2','v3','baseline'), @('v3','baseline','v2'))
  foreach ($pair in 1,2,3) {
    $order = $orders[$pair-1]
    foreach ($scenario in @('normal-fresh','normal-warm','slow-tools','slow-db-queue')) {
      foreach ($variant in $order) {
        $id = "$pair-$variant-$scenario"
        $profileScenario = if ($scenario -eq 'normal-warm') { 'normal-fresh' } else { $scenario }
        $profile = Join-Path $env:RUNNER_TEMP "TuberX-stress-$pair-$variant-$profileScenario"
        New-Item -ItemType Directory -Force $profile | Out-Null
        $env:TUBERX_USER_DATA = $profile
        $env:TUBERX_BENCH_TRACE = '1'
        $env:TUBERX_BENCH_SPAWN_MS = if ($scenario.StartsWith('slow')) { '700' } else { '0' }
        $env:TUBERX_BENCH_DB_MS = if ($scenario -eq 'slow-db-queue') { '500' } else { '0' }
        if ($scenario -ne 'normal-warm') {
          @{settings=@{settingsVersion=14;autoUpdateEngine=$false;updateCheckEvery='never';potHelper='off';destination=(Join-Path $profile 'downloads')}} |
            ConvertTo-Json -Depth 4 | Set-Content (Join-Path $profile 'settings.json')
        }
        if ($scenario -eq 'slow-db-queue') { node $fixture seed; if ($LASTEXITCODE -ne 0) { throw 'Queue seed failed' } }
        $log = Join-Path $profile 'logs/engine.log'
        $trace = Join-Path $profile 'spawn-trace.log'
        foreach ($file in @($log,$trace)) { if (Test-Path $file) { Remove-Item $file } }
        $exe = (Resolve-Path "$variant/release/win-unpacked/TuberX.exe").Path
        $wall = [DateTimeOffset]::UtcNow
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $p = Start-Process -FilePath $exe -PassThru
        $pattern = if ($variant -eq 'baseline') { '\[app\] first paint \(' } else { '\[app\] ready-to-show \(' }
        $observed = $null
        try {
          while ($sw.Elapsed.TotalSeconds -lt 90) {
            if (Test-Path $log) {
              $lines = @(Get-Content $log -ErrorAction SilentlyContinue)
              if ($lines -match $pattern) { $observed = [int]$sw.ElapsedMilliseconds; break }
            }
            Start-Sleep -Milliseconds 100
          }
          if ($null -ne $observed) { Start-Sleep -Seconds 15 }
        } finally {
          Get-Process -Name TuberX -ErrorAction SilentlyContinue | ForEach-Object { if ($_.MainWindowHandle -ne 0) { [void]$_.CloseMainWindow() } }
          Start-Sleep -Seconds 2
          if (!$p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
          Get-Process -Name TuberX -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
          $lines = @(); $events = @()
          if (Test-Path $log) { $lines = @(Get-Content $log); Copy-Item $log (Join-Path $report "$id-engine.log") }
          if (Test-Path $trace) { $events = @(Get-Content $trace | ForEach-Object { ConvertFrom-Json $_ }); Copy-Item $trace (Join-Path $report "$id-spawn.jsonl") }
          $launch = Marker $lines '\[app\] launch '
          $shown = Marker $lines '\[app\] window shown:'
          $paint = Marker $lines $pattern
          $frame = Marker $lines '\[app\] renderer frame opportunity'
          $begin = @($events | Where-Object { $_.event -eq 'begin' })
          $before = if ($null -ne $paint) { @($begin | Where-Object { $_.at -lt $paint.ToUnixTimeMilliseconds() }) } else { @() }
          $states = @()
          if ($scenario -eq 'slow-db-queue') {
            $raw = node $fixture report
            if ($LASTEXITCODE -eq 0) { $states = @(ConvertFrom-Json ($raw -join "`n")) }
          }
          $entry = [pscustomobject]@{
            variant=$variant; scenario=$scenario; pair=$pair
            launch_to_show_log_ms=(Delta $wall $shown)
            electron_to_show_log_ms=(Delta $launch $shown)
            electron_to_paint_log_ms=(Delta $launch $paint)
            electron_to_frame_ms=(Delta $launch $frame)
            poll_paint_ms=$observed
            version_starts=@($begin | Where-Object kind -eq 'version').Count
            metadata_starts=@($begin | Where-Object kind -eq 'metadata').Count
            version_before_paint=@($before | Where-Object kind -eq 'version').Count
            metadata_before_paint=@($before | Where-Object kind -eq 'metadata').Count
            stalls=@($lines | Where-Object { $_ -match 'main thread stalled' }).Count
            fatal=@($lines | Where-Object { $_ -match 'uncaught:|renderer gone:|GPU process gone:|page failed to load:' }).Count
            queue_rows=$states.Count
            queue_ready=@($states | Where-Object { $_.status -eq 'ready' -and $_.has_media -eq 1 }).Count
            queue_states=$states
          }
          $results.Add($entry)
          ConvertTo-Json -InputObject @($results.ToArray()) -Depth 8 | Set-Content (Join-Path $report 'results.json')
          $entry | ConvertTo-Json -Compress -Depth 8 | Write-Host
        }
      }
    }
  }
  $summary = foreach ($group in ($results | Group-Object variant,scenario)) {
    $valid = @($group.Group | Where-Object { $null -ne $_.electron_to_paint_log_ms })
    $paint = @($valid | ForEach-Object electron_to_paint_log_ms | Sort-Object)
    $shown = @($valid | ForEach-Object electron_to_show_log_ms | Sort-Object)
    [pscustomobject]@{
      group=$group.Name; valid=$valid.Count; attempted=$group.Count
      median_show_ms=if($valid.Count -eq 3){$shown[1]}else{$null}
      median_paint_ms=if($valid.Count -eq 3){$paint[1]}else{$null}
      versions=($group.Group | Measure-Object version_starts -Sum).Sum
      metadata_before_paint=($group.Group | Measure-Object metadata_before_paint -Sum).Sum
      queue_ready=($group.Group | Measure-Object queue_ready -Sum).Sum
      stalls=($group.Group | Measure-Object stalls -Sum).Sum
    }
  }
  $summary | Format-Table -AutoSize | Out-String -Width 200 | Tee-Object -FilePath (Join-Path $report 'summary.txt')
  if ($results.Count -ne 36 -or @($results | Where-Object { $null -eq $_.electron_to_paint_log_ms -or $_.fatal -gt 0 }).Count -gt 0) { throw 'Missing startup marker or fatal event' }
} finally {
  if (!$server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
}
