# The fenced suite as the runner's own user (an administrator), one part of it: the slice win-parts.ts gives the part, each file under its own limit.
# A part whose file ran fewer rows than it has there fails, whatever bun's exit code was.
param([Parameter(Mandatory)][string]$Part, [int]$Seconds = 4800)
. "$PSScriptRoot/lib.ps1"
$files = Get-PartFiles "suite" $Part
$env:MOSS_WIN_FENCE_E2E = "1"
$env:MOSS_WIN_FENCE_TIMING = "1"
$env:MOSS_WIN_FENCE_PART = $Part
Push-Location (Join-Path $Root "packages/core")
try {
  foreach ($f in $files) {
    $code = Invoke-Streamed "the e2e suite, part $Part ($($f.rows) rows)" (Get-Command bun).Source @("test", "--timeout", "$($f.timeoutMs)", $f.path) $Seconds
    if ($code -ne 0) { throw "$($f.fails) ($($f.path), part $Part, exit $code)" }
    Assert-PartRows $Part $script:StreamedText @($f)
  }
} finally { Pop-Location }
exit 0
