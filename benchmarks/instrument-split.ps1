$ErrorActionPreference = 'Stop'
# Instrument only the disposable Windows build; no candidate source branch is modified.
$run = 'electron/engine/run.ts'
$code = Get-Content $run -Raw
$needle = '  const child = spawn(cmd, args, {'
if ([regex]::Matches($code, [regex]::Escape($needle)).Count -ne 1) { throw 'Unexpected run() source' }
$prefix = @'
import { appendFileSync as benchAppend } from 'node:fs'
import { join as benchJoin, basename as benchBasename } from 'node:path'
'@
$inject = @'
  if (process.env.TUBERX_BENCH_TRACE && process.env.TUBERX_USER_DATA) {
    const kind = args.includes('--dump-single-json') ? 'metadata' : (args.includes('--version') || args.includes('-version') ? 'version' : 'other')
    benchAppend(benchJoin(process.env.TUBERX_USER_DATA, 'spawn-trace.log'), JSON.stringify({ at: Date.now(), kind, tool: benchBasename(cmd) }) + '\n')
    if (kind === 'metadata') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700)
  }
'@
Set-Content $run ($prefix + "`n" + $code.Replace($needle, $inject + "`n" + $needle)) -Encoding utf8
$main = 'electron/main.ts'
$code = Get-Content $main -Raw
if ($env:VARIANT -eq 'queue') {
  $needle = '    if (painted === true) {'
  if (!$code.Contains($needle)) { throw 'Missing readiness handler' }
  $code = $code.Replace($needle, $needle + "`n" + "      engineLog('bench', 'renderer frame signal')")
} else {
  $needle = "import { checkAllTools, holdToolStartsUntil }"
  if (!$code.Contains($needle)) { throw 'Missing tools import' }
  $code = $code.Replace($needle, "import { checkAllTools, checkTool, holdToolStartsUntil }")
  $needle = '  void checkAllTools().then((status) => {'
  if (!$code.Contains($needle)) { throw 'Missing startup check' }
  $inject = @'
  if (process.env.TUBERX_BENCH_TRACE) {
    void Promise.all([checkTool('yt-dlp'), checkTool('yt-dlp'), checkAllTools()]).then(results => {
      engineLog('bench', 'concurrent callers: ' + JSON.stringify(results))
    })
  }
'@
  $code = $code.Replace($needle, $inject + "`n" + $needle)
}
Set-Content $main $code -Encoding utf8
